// One headless app: the real page (src/, built by Vite in memory) in headless
// WebKit, Tauri's side answered by bridge.mjs on a copy of a folder, and a
// small server on 127.0.0.1 that takes app.mjs's commands (commands.mjs).
// Started by `app.mjs <name> open`, one process per app; it ends with `quit`,
// after a time without commands, or with its browser, and removes its folder.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import { build } from "vite";
import { createBridge, workspaceFile } from "./bridge.mjs";
import { createCommands, appearanceOf, openOptions } from "./commands.mjs";
import { copyFolder } from "./folders.mjs";
import { installInPage } from "./inPage.mjs";
import { BASE, crashNote, folderOf, removeFolder } from "./sessions.mjs";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const name = process.argv[2];
const { args, cwd } = JSON.parse(process.argv[3]);
const dir = folderOf(name);
/** quit.rs's QUIT_FALLBACK, and how long a command may take. */
const QUIT_LIMIT = 10_000;
const COMMAND_LIMIT = 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The client that started this one stops reading when the app is up.
process.stderr.on("error", () => undefined);

const session = {
  name,
  dir,
  /** The folders copied for it, by path, with what was in them (`files`). */
  folders: new Map(),
  /** The copy of each folder that was named, by the folder's real path. */
  copies: new Map(),
  /** `dark`: what macOS has; `appearance`: what the person chose in the app. */
  window: { width: 1200, height: 800, dark: false, appearance: null },
  title: "",
  page: null,
  /** The native panel that is up: { kind, multiple, filter, answer }. */
  panel: null,
  clipboard: null,
  /** What happened that the picture doesn't show, told with the next answer. */
  notices: [],
  /** Errors and warnings of the page; `told`: how many `console` has shown. */
  log: [],
  told: 0,
  zoom: null,
  notice: (text) => session.notices.push(text),
  record: (kind, text) => session.log.push({ kind, text, at: new Date().toTimeString().slice(0, 8) }),
};

/** The page's process gets no more answers: the app has ended. */
function appEnded() {
  const page = session.page;
  session.page = null;
  session.panel?.answer(null);
  session.panel = null;
  return page;
}

let quitAnswered = false;
const host = {
  panel: (ask) =>
    new Promise((resolve) => {
      session.panel = { ...ask, answer: resolve };
    }),
  openUrl: (url) => session.notice(`The app asked macOS to open ${url} (written down, not opened)`),
  setTitle: (title) => (session.title = title),
  copied: async (text) => {
    session.clipboard = { texts: { "text/plain": text }, files: [] };
  },
  setAppearance: async (appearance) => {
    session.window.appearance = appearance;
    await session.page?.emulateMedia({ colorScheme: appearanceOf(session.window) });
  },
  exit: () => {
    const page = appEnded();
    session.notice("The app has quit. `launch` starts it again on the same folder.");
    setImmediate(() => void page?.close().catch(() => undefined));
  },
  quitAnswered: () => (quitAnswered = true),
  pageTouched: (page) => void session.page?.evaluate((at) => window.__headless.emit("relievo://page-touched", at), page).catch(() => 0),
  unknown: (what) => session.record("harness", `the headless app has no answer for ${what}`),
};

const bridge = createBridge({ appData: path.join(dir, "app-data"), host });
session.bridge = bridge;

// --- The app's files, served as the app's own window gets them --------------

async function bundle() {
  const built = await build({ root: repo, configFile: path.join(repo, "vite.config.ts"), logLevel: "silent", build: { write: false, minify: false, reportCompressedSize: false } });
  const files = new Map();
  for (const { output } of [built].flat()) for (const file of output) files.set(`/${file.fileName}`, file.type === "chunk" ? file.code : file.source);
  return files;
}

const MIME = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf" };

/** The window's Content-Security-Policy, as src-tauri/tauri.conf.json has it. */
function contentSecurityPolicy() {
  const { csp } = JSON.parse(fs.readFileSync(path.join(repo, "src-tauri/tauri.conf.json"), "utf8")).app.security;
  return Object.entries(csp).map(([key, value]) => `${key} ${value}`).join("; ");
}

// --- The page ----------------------------------------------------------------

let browser;
let context;
let origin;

async function startBrowser() {
  browser = await webkit.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  browser.on("disconnected", () => void end("WebKit ended by itself."));
  context = await browser.newContext({ viewport: { width: session.window.width, height: session.window.height }, deviceScaleFactor: 2, colorScheme: appearanceOf(session.window), locale: "en-US" });
  await context.exposeBinding("__headlessInvoke", ({ page }, cmd, args) => (page === session.page ? bridge.invoke(cmd, args) : new Promise(() => undefined)));
  await context.exposeBinding("__headlessClipboard", (_source, clip) => (clip ? void (session.clipboard = clip) : session.clipboard));
  await context.addInitScript(installInPage);
  await context.route(
    (url) => url.hostname === "relievo.localhost",
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const file = bridge.root() ? await workspaceFile(bridge.root(), pathname).catch(() => null) : null;
      await route.fulfill(file ? { status: 200, ...file } : { status: 404, body: "" });
    },
  );
  context.on("page", (page) => {
    if (session.starting) return;
    session.notice(`The page tried to open a window of its own: ${page.url()}`);
    void page.close();
  });
}

/** Starts the app (or starts it again after it quit), as opening it from the Dock. */
session.launch = async () => {
  session.starting = true;
  const page = await context.newPage().finally(() => (session.starting = false));
  page.setDefaultTimeout(15_000);
  page.on("console", (message) => {
    const kind = message.type();
    const from = message.text().startsWith("Failed to load") ? ` ${decodeURI(message.location().url).replaceAll("%2F", "/")}` : "";
    session.record(kind === "error" || kind === "warning" ? kind : "info", message.text() + from);
  });
  page.on("pageerror", (error) => session.record("error", `not caught: ${error.stack || error}`));
  page.on("dialog", (dialog) => {
    session.notice(`The page showed a ${dialog.type()} box: “${dialog.message()}” (cancelled)`);
    void dialog.dismiss();
  });
  page.on("crash", () => {
    session.record("error", "the page's process crashed");
    if (session.page === page) appEnded();
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame() && session.page === page && !frame.url().startsWith(origin)) session.notice(`The window left the app: it shows ${frame.url()} now`);
  });
  session.page = page;
  session.title = "Relievo";
  // In place of the blank page a tab starts with: the app's window has nothing
  // to go back to either (Backspace outside a text goes back in WebKit).
  await page.evaluate((url) => location.replace(url), `${origin}/`);
  await page.waitForURL(`${origin}/`);
  await session.ready();
};

/** Waits until the app has drawn itself. */
session.ready = async () => {
  await session.page.locator("#root > .app:not(.loading)").waitFor({ state: "attached" });
  await session.settle();
};

/** Waits (3 s at most) until the app has drawn what the last action changed:
 * nothing in the page changes any more and no command of its is running. */
session.settle = async () => {
  const until = Date.now() + 3000;
  do {
    await session.page?.evaluate(() => window.__headless.quiet()).catch(() => undefined);
  } while (session.page && bridge.busy() && Date.now() < until);
};

/** The app's own Quit, or the Dock's and a logout's (`system`), as quit.rs
 * asks the page; closing the window. Whether the app ended. */
session.ask = async (event, payload, limit) => {
  quitAnswered = false;
  const heard = await session.page.evaluate(([e, p]) => window.__headless.emit(e, p), [event, payload]).catch(() => 0);
  const until = Date.now() + QUIT_LIMIT;
  while (heard && session.page && Date.now() < until) {
    if (quitAnswered || !limit) {
      await session.settle();
      await sleep(300);
      if (session.page && !bridge.busy()) return false;
    }
    await sleep(20);
  }
  if (session.page) host.exit();
  return true;
};

/** The app dies at once: nothing it hasn't written is written. */
session.crash = async () => {
  await appEnded()?.close({ runBeforeUnload: false }).catch(() => undefined);
};

// --- Commands ------------------------------------------------------------------

const commands = createCommands(session);
let queue = Promise.resolve();
let idle = null;
let idleMinutes = 30;

function touchIdle() {
  clearTimeout(idle);
  idle = setTimeout(() => void end(`Nobody used it for ${idleMinutes} minutes.`), idleMinutes * 60_000);
}

async function answerCommand(body) {
  const run = Object.hasOwn(commands, body.command) ? commands[body.command] : null;
  if (!run) return { code: 1, out: `There is no command “${body.command}”. The commands: ${Object.keys(commands).join(", ")}, quit.` };
  const errorsBefore = session.log.filter((l) => l.kind !== "info").length;
  let timer;
  const late = new Promise((_, reject) => {
    // A long text takes its time to type.
    const limit = COMMAND_LIMIT + 100 * (body.args.join("").length + (body.stdin?.length ?? 0));
    timer = setTimeout(() => reject(new Error("No answer from the page for too long: it may hang. `crash` ends it, `launch` starts it again.")), limit);
  });
  let answer;
  try {
    const result = await Promise.race([run(body), late]);
    answer = typeof result === "string" ? { code: 0, out: result } : { code: 0, ...result };
  } catch (e) {
    const ended = !session.page && /has been closed/.test(e.message);
    answer = { code: 1, out: ended ? "The app ended before it answered." : e.expected ? e.message : String(e.stack ?? e).split("\n").slice(0, 6).join("\n") };
  } finally {
    clearTimeout(timer);
  }
  const errors = session.log.filter((l) => l.kind !== "info").length - errorsBefore;
  const notices = session.notices.splice(0);
  if (errors > 0 && body.command !== "console") notices.push(`${errors} new in \`console\``);
  if (session.panel && !answer.out?.includes(commands.panelText())) notices.push(commands.panelText());
  if (notices.length) answer.out = [answer.out, ...notices.map((n) => `! ${n}`)].filter(Boolean).join("\n");
  return answer;
}

function serve(files, token) {
  const csp = contentSecurityPolicy();
  return http.createServer((request, response) => {
    if (request.method === "POST" && request.url === "/__command" && request.headers["x-token"] === token) {
      const chunks = [];
      request.on("data", (c) => chunks.push(c));
      request.on("end", async () => {
        touchIdle();
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const reply = (answer) => new Promise((done) => response.end(JSON.stringify(answer), done));
        if (body.command === "quit") return void end(null, () => reply({ code: 0, out: `${name} is closed, its folder removed.` }));
        // One command at a time; a page that hangs can still be ended.
        const run = body.command === "crash" ? answerCommand(body) : (queue = queue.then(() => answerCommand(body)));
        await reply(await run);
        touchIdle();
      });
      return;
    }
    const url = new URL(request.url, "http://localhost").pathname;
    const file = request.method === "GET" ? files.get(url === "/" ? "/index.html" : decodeURIComponent(url)) : undefined;
    if (file === undefined) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": MIME[url === "/" ? "html" : url.split(".").pop()] ?? "application/octet-stream", "content-security-policy": csp, "x-content-type-options": "nosniff" });
    response.end(file);
  });
}

// --- Start and end -----------------------------------------------------------------

let ending = false;
async function end(why, reply) {
  if (ending) return;
  ending = true;
  clearTimeout(idle);
  // Whatever closing does, the process goes.
  setTimeout(() => process.exit(1), 8000).unref();
  appEnded();
  await browser?.close().catch(() => undefined);
  try {
    removeFolder(dir);
    if (why) fs.writeFileSync(crashNote(name), `${why}\n`);
  } catch (e) {
    process.stderr.write(`${e}\n`);
  }
  await reply?.();
  process.exit(why ? 1 : 0);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => void end(`Ended by ${signal}.`));
process.on("uncaughtException", (e) => void end(`The headless app's server failed: ${e.stack ?? e}`));
process.on("unhandledRejection", (e) => void end(`The headless app's server failed: ${e?.stack ?? e}`));

fs.mkdirSync(BASE, { recursive: true, mode: 0o700 });
try {
  fs.mkdirSync(dir, { mode: 0o700 });
} catch {
  process.stderr.write(`${name} is starting already. Choose another name.\n`);
  process.exit(1);
}
// The browser's profile and temp files go with the folder, whatever happens.
process.env.TMPDIR = path.join(dir, "tmp");
fs.mkdirSync(process.env.TMPDIR);
// The client that waits for the start went away: nobody would ever use this one.
let up = false;
process.on("disconnect", () => up || void end("The start was interrupted."));
try {
  const options = openOptions(args);
  Object.assign(session.window, options.window);
  idleMinutes = options.idle;
  if (options.folder) await bridge.openFolder(await copyFolder(session, path.resolve(cwd, options.folder)));
  const token = randomBytes(24).toString("hex");
  const server = serve(await bundle(), token);
  await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  origin = `http://127.0.0.1:${port}`;
  await startBrowser();
  await session.launch();
  const record = { pid: process.pid, port, token, folder: bridge.root(), started: new Date().toTimeString().slice(0, 5) };
  fs.writeFileSync(path.join(dir, "session.json"), JSON.stringify(record), { mode: 0o600 });
  touchIdle();
  up = true;
  const where = bridge.root() ? `On disk, a copy: ${bridge.root()}` : "No folder is chosen yet.";
  process.send({ code: 0, out: [`${name} is open, ${session.window.width}x${session.window.height}, on port ${port}.`, where, ...session.notices.splice(0).map((n) => `! ${n}`)].join("\n") });
} catch (e) {
  process.stderr.write(`${e.expected ? e.message : (e.stack ?? e)}\n`);
  await end(null, () => process.exit(1));
}
