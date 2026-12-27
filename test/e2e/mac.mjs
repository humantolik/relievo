// What only the app's real window on a real Mac shows, by keys and menus alone (the
// mouse isn't moved): the menus, their shortcuts against macOS's own and with the
// Ukrainian layout, ⌘Q in the middle of a sentence, printing and "Save as PDF", the
// looks with the title bar, and the planning worker under the app's own
// content-security policy.
//
//   pnpm tauri build --debug --bundles app --config test/e2e/mac.tauri.json
//   node test/e2e/mac.mjs <that Relievo.app> [names, as a pattern]
//
// A debug build made as a bundle has the page under the policy a release has (`tauri
// dev` hasn't: the development server gives the page) and tells what is on the screen
// (src/e2e.ts). With an identifier of its own it leaves the installed app's settings
// alone. Needs Accessibility permission for the terminal. The window has the front for
// about half a minute for each check. The first time a build prints, macOS asks whether
// it may look for devices on the local network (its printers): that is for the person to
// answer, and the question lies over the window until then; RELIEVO_E2E_PICTURES=<folder> keeps pictures.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { colourPng } from "./png.mjs";

const [GIVEN, ONLY = ""] = process.argv.slice(2);
const ID = "io.github.humantolik.relievo.window";
if (!GIVEN || !existsSync(path.join(GIVEN, "Contents/MacOS/relievo"))) throw new Error("say which Relievo.app: a debug bundle with an identifier of its own (see the top of this file)");
const itsId = execFileSync("plutil", ["-extract", "CFBundleIdentifier", "raw", path.join(GIVEN, "Contents/Info.plist")], { encoding: "utf8" }).trim();
if (itsId !== ID) throw new Error(`the app's identifier is ${itsId}: only a build with ${ID} is driven`);

const WORK = realpathSync(mkdtempSync(path.join(tmpdir(), "relievo-mac-")));
// (In a folder whose name is all ASCII: `pgrep` doesn't find a process by another's.)
const APP = path.join(WORK, "Relievo.app");
execFileSync("ditto", [GIVEN, APP]);
const REPORT = path.join(WORK, "report.json");
const SETTINGS = path.join(WORK, "settings.json");
const KEY = { a: 0, s: 1, f: 3, c: 8, q: 12, p: 35, n: 45, k: 40, comma: 43, slash: 44, zero: 29, equal: 24, minus: 27, one: 18, enter: 36, escape: 53, down: 125, up: 126, left: 123, right: 124, f2: 120, tab: 48 };

const osascript = (script) => spawnSync("osascript", ["-e", script], { encoding: "utf8" });
const said = (script) => osascript(script).stdout.trim();

let input;
let lines = [];
const waiting = [];
function startInput() {
  execFileSync("swiftc", ["-O", path.join(import.meta.dirname, "input.swift"), "-o", path.join(WORK, "input")], { stdio: "inherit" });
  input = spawn(path.join(WORK, "input"), [], { stdio: ["pipe", "pipe", "inherit"] });
  let buffer = "";
  input.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) {
      const line = buffer.slice(0, at);
      if (line === "ok") waiting.shift()?.();
      else lines.push(line);
    }
  });
}
const send = (line) => new Promise((resolve) => (waiting.push(resolve), input.stdin.write(`${line}\n`)));

let pid = null;
const report = () => {
  try {
    return JSON.parse(readFileSync(REPORT, "utf8"));
  } catch {
    return null;
  }
};
const ui = () => report()?.page?.ui ?? null;

async function until(what, check, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await check(ui());
      if (last) return last;
    } catch (e) {
      last = e.message;
    }
    await sleep(80);
  }
  throw new Error(`timed out waiting for ${what} (${JSON.stringify(last)})`);
}
const ok = (is, what) => {
  if (!is) throw new Error(what);
};
const equal = (is, wanted, what) => ok(is === wanted, `${what}: wanted ${JSON.stringify(wanted)}, is ${JSON.stringify(is)}`);

const frontPid = () => said(`tell application "System Events" to get unix id of first process whose frontmost is true`);
async function toFront() {
  for (let i = 0; i < 10; i++) {
    if (frontPid() === pid) return;
    said(`tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`);
    await sleep(300);
  }
  throw new Error("the app can't be brought to the front");
}

/** Only ever into the app: a key goes to whatever is in front. */
async function key(code, mods = "") {
  if (frontPid() !== pid) await toFront();
  await send(`key ${code} ${mods}`.trim());
  await sleep(250);
}
async function type(text) {
  if (frontPid() !== pid) await toFront();
  await send(`text ${text}`);
  await sleep(150);
}

const alive = () => spawnSync("kill", ["-0", pid]).status === 0;

async function launch(root, open, settings = {}) {
  rmSync(REPORT, { force: true });
  writeFileSync(SETTINGS, JSON.stringify(settings));
  const env = { RELIEVO_E2E_WORKSPACE: root, RELIEVO_E2E_REPORT: REPORT, RELIEVO_E2E_SETTINGS: SETTINGS, ...(open ? { RELIEVO_E2E_OPEN: open } : {}) };
  execFileSync("open", ["-n", ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]), APP]);
  await until("the app to start", () => {
    pid = spawnSync("pgrep", ["-f", `^${APP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/Contents/MacOS/relievo`], { encoding: "utf8" }).stdout.split("\n")[0] || null;
    return pid && report();
  }, 20000);
  await toFront();
  if (open) await until(`${open} to open`, (s) => s?.page === open && s.editor);
  await sleep(500);
}

const menu = (of, item) => {
  const it = osascript(`tell application "System Events" to tell (first process whose unix id is ${pid}) to click menu item "${item}" of menu 1 of menu bar item "${of}" of menu bar 1`);
  if (it.status !== 0) throw new Error(`the menu item ${of} > ${item}: ${it.stderr.trim()}`);
};

async function quit() {
  if (!pid || !alive()) return;
  menu("Relievo", "Quit Relievo");
  for (let i = 0; i < 80 && alive(); i++) await sleep(100);
  if (alive()) {
    spawnSync("kill", ["-9", pid]);
    throw new Error("the app didn't quit");
  }
}

/** What the app's windows hold, as a screen reader is told. */
async function parts() {
  lines = [];
  await send(`parts ${pid}`);
  return lines.filter((l) => l.startsWith("part "));
}

/** Presses what has that name, as a screen reader does. */
async function act(name) {
  lines = [];
  await send(`act ${pid} ${name}`);
  const done = lines.some((l) => l.startsWith("acted"));
  if (!done) {
    console.log(`\n    “${name}” isn't among: ${(await parts()).filter((l) => /Button|MenuItem/.test(l)).join(", ").slice(0, 900)}`);
  }
  return done;
}

const windows = async () => {
  lines = [];
  await send("windows");
  return lines.map((l) => /^win (\d+) (\d+) (\d+)x(\d+) (-?\d+) (-?\d+),(-?\d+)\|/.exec(l)).filter((m) => m?.[2] === pid).map((m) => ({ id: m[1], w: Number(m[3]), h: Number(m[4]), layer: Number(m[5]) }));
};
async function picture(name) {
  const folder = process.env.RELIEVO_E2E_PICTURES;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  const main = (await windows()).sort((a, b) => b.w * b.h - a.w * a.h)[0];
  if (main) spawnSync("screencapture", ["-x", "-o", "-l", main.id, path.join(folder, `${name}.png`)]);
}

/** The colour in the middle of the title bar, from a picture of the window: "r,g,b". */
async function barColour() {
  const main = (await windows()).sort((a, b) => b.w * b.h - a.w * a.h)[0];
  const [png, bmp] = [path.join(WORK, "bar.png"), path.join(WORK, "bar.bmp")];
  spawnSync("screencapture", ["-x", "-o", "-l", main.id, png]);
  spawnSync("sips", ["-s", "format", "bmp", "-c", "2", "2", "--cropOffset", "20", "1200", png, "--out", bmp]);
  const bytes = readFileSync(bmp);
  const at = bytes.readUInt32LE(10);
  return [bytes[at + 2], bytes[at + 1], bytes[at]].join(",");
}

// --- What is checked ------------------------------------------------------------

const folder = (name, files) => {
  const root = path.join(WORK, name);
  for (const [rel, text] of Object.entries({ ".notebook-app/format.json": '{"format": "0.9"}\n', ...files })) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
};
const LONG = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}, with enough words in it to take more than one line of a printed page when it is set in the size of the text that people read.`).join("\n\n");
const notes = () =>
  folder("notes", {
    "Start.md": "First line.\n\n- [ ] Buy milk\n\nLast line.\n",
    "Print me.md": `${LONG}\n\n\`\`\`js\nconst far = "from the screen";\n\`\`\`\n\nThe end of it.\n`,
    "Photos.md": "> [!gallery]\n> ![](Photos/_assets/a.png)\n> ![](Photos/_assets/b.png)\n> ![](Photos/_assets/c.png)\n",
    "Photos/_assets/a.png": colourPng(300, 200, [214, 69, 65]),
    "Photos/_assets/b.png": colourPng(200, 200, [64, 145, 108]),
    "Photos/_assets/c.png": colourPng(300, 200, [69, 123, 214]),
  });
const dialogTitled = (title) => until(`the window ${title}`, (s) => s.dialogs === 1 && s.dialog.title.startsWith(title));
const noDialog = () => until("no window", (s) => s.dialogs === 0);
async function closeDialog() {
  await key(KEY.escape);
  await noDialog();
}

/** The same shortcuts, by the place of their keys, with the layout the Mac has now. */
async function shortcuts() {
  await key(KEY.n, "cmd");
  await dialogTitled("New page");
  await sleep(500);
  equal(ui().dialogs, 1, "windows after one ⌘N");
  await closeDialog();
  await sleep(300);
  equal(ui().dialogs, 0, "windows after the one was closed");
  const shown = () => ui().sidebar.width > 0;
  ok(shown(), "the sidebar isn't there at first");
  await key(KEY.s, "cmd ctrl");
  await until("the sidebar to go", () => !shown());
  await sleep(700);
  ok(!shown(), "⌃⌘S brought the sidebar back by itself: it was heard twice");
  await key(KEY.s, "cmd ctrl");
  await until("the sidebar again", shown);
  await sleep(700);
  ok(shown(), "⌃⌘S was heard twice");
  await key(KEY.k, "cmd");
  await until("the search", (s) => s.search);
  await key(KEY.escape);
  await until("the search to go", (s) => !s.search);
  await key(KEY.f, "cmd");
  await until("Find on Page", (s) => s.find);
  await key(KEY.escape);
  await until("Find to go", (s) => !s.find);
  await key(KEY.comma, "cmd");
  await dialogTitled("Settings");
  await closeDialog();
  // macOS's own ⌘? opens the Help menu with its search field.
  await key(KEY.slash, "cmd shift");
  await dialogTitled("Keyboard shortcuts");
  await picture("shortcuts");
  await closeDialog();
  const size = () => ui().textSize;
  const normal = size();
  await key(KEY.equal, "cmd");
  await until("larger text", () => size() > normal);
  await key(KEY.minus, "cmd");
  await until("the text as it was", () => size() === normal);
  await key(KEY.minus, "cmd");
  await until("smaller text", () => size() < normal);
  await key(KEY.zero, "cmd");
  await until("the normal size", () => size() === normal);
}

const checks = [
  ["menus: every item is there, with its shortcut, and does what it says", async () => {
    await launch(notes(), "Start.md");
    const names = (of) => said(`tell application "System Events" to tell (first process whose unix id is ${pid}) to get name of menu items of menu 1 of menu bar item "${of}" of menu bar 1`);
    for (const of of ["Relievo", "File", "Edit", "View", "Window", "Help"]) console.log(`\n    ${of}: ${names(of)}`);
    menu("Help", "Keyboard Shortcuts");
    await dialogTitled("Keyboard shortcuts");
    await closeDialog();
    menu("File", "New Page");
    await dialogTitled("New page");
    await closeDialog();
    menu("File", "Search…");
    await until("the search", (s) => s.search);
    await key(KEY.escape);
    menu("File", "Earlier Versions…");
    await dialogTitled("Earlier versions of");
    await closeDialog();
    menu("File", "Clean Up Unused Images…");
    await until("the cleanup's answer", (s) => s.dialogs === 1 || /unused|nothing/i.test(s.note ?? ""));
    if (ui().dialogs) await closeDialog();
    menu("File", "Empty Trash…");
    await until("the Trash's answer", (s) => s.dialogs === 1 || /empty/i.test(s.note ?? ""));
    if (ui().dialogs) await closeDialog();
    menu("Edit", "Find on Page…");
    await until("Find on Page", (s) => s.find);
    await key(KEY.escape);
    menu("View", "Show or Hide Sidebar");
    await until("the sidebar to go", (s) => s.sidebar.width === 0);
    menu("View", "Show or Hide Sidebar");
    await until("the sidebar", (s) => s.sidebar.width > 0);
    const size = ui().textSize;
    menu("View", "Larger Text");
    await until("larger text", (s) => s.textSize > size);
    menu("View", "Normal Text Size");
    await until("the normal size", (s) => s.textSize === size);
    menu("View", "Smaller Text");
    await until("smaller text", (s) => s.textSize < size);
    menu("View", "Normal Text Size");
    const kept = execFileSync("pbpaste", { encoding: "utf8" });
    try {
      menu("Edit", "Copy as Markdown");
      await until("the page copied", () => execFileSync("pbpaste", { encoding: "utf8" }).includes("- [ ] Buy milk"));
    } finally {
      execFileSync("pbcopy", { input: kept });
    }
    menu("Relievo", "Settings…");
    await dialogTitled("Settings");
    await closeDialog();
    equal(ui().status, "clean", "the page");
  }],

  ["keys: each shortcut works once, macOS takes none of them", async () => {
    await launch(notes(), "Start.md");
    await shortcuts();
  }],

  ["keys: the same with the Ukrainian layout", async () => {
    await launch(notes(), "Start.md");
    lines = [];
    await send("layouts");
    const current = lines.find((l) => l.startsWith("current "))?.slice(8);
    const ukrainian = lines.filter((l) => l.startsWith("layout ")).map((l) => l.slice(7).split("|")).find(([id, name]) => /ukrain|solovina|\.ua\b/i.test(`${id} ${name}`));
    ok(ukrainian, "no Ukrainian layout is enabled");
    await send(`layout ${ukrainian[0]}`);
    try {
      await sleep(500);
      await shortcuts();
    } finally {
      await send(`layout ${current}`);
    }
  }],

  ["quit: ⌘Q in the middle of a sentence keeps every letter, and the app opens there again", async () => {
    const root = notes();
    await launch(root, "Start.md");
    await key(KEY.one, "cmd");
    await key(KEY.enter);
    await until("the caret in the page", (s) => s.editorFocused);
    await key(KEY.down, "cmd");
    await send("text  And a sentence that isn't fini");
    await send(`key ${KEY.q} cmd`);
    for (let i = 0; i < 100 && alive(); i++) await sleep(50);
    ok(!alive(), "the app is still there 5 s after ⌘Q");
    equal(readFileSync(path.join(root, "Start.md"), "utf8"), "First line.\n\n- [ ] Buy milk\n\nLast line. And a sentence that isn't fini\n", "the page");
    // Without a page asked for, as a person starts it.
    await launch(root, null);
    await until("the page it was left on", (s) => s.page === "Start.md" && s.editor.includes("isn't fini"));
    ok(!ui().banners.some((b) => /unsaved|recover/i.test(b.text)), `it offers a copy: ${ui().banners.map((b) => b.text).join(" | ")}`);
  }],

  ["print: ⌘P opens macOS's panel on the window, once, and Save as PDF gives the page's sheets", async () => {
    const root = notes();
    const out = path.join(WORK, "pdf");
    mkdirSync(out, { recursive: true });
    // The save panel starts there: only this build's own defaults are written.
    execFileSync("defaults", ["write", ID, "NSNavLastRootDirectory", "-string", out]);
    await launch(root, "Print me.md");
    const before = await windows();
    await key(KEY.p, "cmd");
    const sheet = `sheet 1 of window 1`;
    const inApp = (what) => osascript(`tell application "System Events" to tell (first process whose unix id is ${pid})\n${what}\nend tell`);
    try {
      await until("the print panel", () => inApp(`get size of ${sheet}`).status === 0, 15000);
      await sleep(2500);
      await picture("print-panel");
      console.log(`\n    the title bar's colour with the panel open: ${await barColour()}`);
      const more = (await windows()).filter((w) => !before.some((b) => b.id === w.id) && w.w > 300 && w.h > 200);
      equal(more.length, 1, "panels");
      // (Its button saves as PDF; its arrow has the other ways.)
      equal(await act("PDF"), true, "the PDF button");
      const field = await until("the save panel", async () => {
        const has = await parts();
        return has.some((l) => /AXPopUpButton\|Where/.test(l)) && has;
      });
      console.log(`    the save panel: ${field.filter((l) => /AXTextField|AXPopUpButton\|Where/.test(l)).join(", ")}`);
      // Never into a folder of the person's.
      ok(field.some((l) => l === "part AXPopUpButton|Where:|pdf"), "the save panel isn't in the check's own folder");
      await sleep(500);
      await picture("save-as-pdf");
      equal(await act("Save"), true, "the Save button");
      await until("the file", () => readdirSync(out).some((f) => f.endsWith(".pdf")), 15000);
      await sleep(500);
      const [file] = readdirSync(out);
      const pictures = process.env.RELIEVO_E2E_PICTURES;
      if (pictures) writeFileSync(path.join(pictures, "printed.pdf"), readFileSync(path.join(out, file)));
      equal(file, "Print me.pdf", "the file's name");
    } finally {
      for (let i = 0; i < 3 && inApp(`get size of ${sheet}`).status === 0; i++) await key(KEY.escape);
    }
    equal(ui().status, "clean", "the page");
  }],

  ["looks: light and dark, chosen in Settings, reach the page and the title bar; every look", async () => {
    const root = notes();
    for (const look of ["raised", "plain", "colour"]) for (const appearance of ["dark", "light"]) {
      await launch(root, "Start.md", { look, appearance });
      await until(`a ${appearance} page`, (s) => s.look.dark === (appearance === "dark"));
      await sleep(600);
      await picture(`look-${look}-${appearance}`);
      if (look === "plain" && appearance === "light") {
        // And switched in the open window: the radio buttons by keyboard alone.
        await key(KEY.comma, "cmd");
        await dialogTitled("Settings");
        equal(await act("Dark"), true, "the button Dark");
        await until("the page dark", (s) => s.look.dark);
        await sleep(500);
        await picture("switched-to-dark");
        await until("the choice kept", () => JSON.parse(readFileSync(SETTINGS, "utf8")).appearance === "dark");
        await closeDialog();
      }
      await quit();
    }
  }],

  ["worker: in a big notebook a rename is worked out in a worker, under the app's own policy", async () => {
    const filler = "слово за словом, a line of notes. ".repeat(420);
    const many = Object.fromEntries(Array.from({ length: 800 }, (_, i) => [`Notes/Page ${i}.md`, `[[Target ${i % 7}]] and [[Rename me]].\n\n${filler}\n`]));
    const root = folder("big", { "Rename me.md": "The page.\n", "Notes.md": "Notes.\n", ...many });
    await launch(root, "Rename me.md");
    await sleep(1500);
    // Its threads, while it works: macOS's own tool, no debugger. (Of the web processes, the app's own.)
    execFileSync("swiftc", ["-O", path.join(import.meta.dirname, "../perf/weigh.swift"), "-o", path.join(WORK, "weigh")], { stdio: "inherit" });
    const family = JSON.parse(execFileSync("sh", ["-c", `(echo "family ${pid}"; sleep 1) | "${path.join(WORK, "weigh")}"`], { encoding: "utf8" })).processes;
    const own = family.find((p) => p.name.includes("WebContent")).pid;
    const sample = path.join(WORK, "sample.txt");
    await key(KEY.f2);
    await until("the title to be edited", (s) => s.titleEdited);
    await key(KEY.a, "cmd");
    await type("Renamed");
    await send(`key ${KEY.enter}`);
    spawnSync("sample", [String(own), "2", "10", "-mayDie", "-file", sample], { stdio: "ignore" });
    await until("the page renamed", () => existsSync(path.join(root, "Renamed.md")), 60000);
    await until("every link to follow", () => readFileSync(path.join(root, "Notes/Page 799.md"), "utf8").includes("[[Renamed]]"), 60000);
    const threads = readFileSync(sample, "utf8").match(/Thread_\w+: .*Worker.*/g) ?? [];
    console.log(`\n    worker threads seen: ${[...new Set(threads.map((t) => t.replace(/Thread_\w+: /, "")))].join(" | ") || "none"}`);
    console.log(`    workers loaded: ${report().page.workers.join(" | ") || "none"}; stopped by the policy: ${report().page.refused.join(" | ") || "nothing"}`);
    ok(threads.length > 0, "no worker's thread was seen");
    equal(report().page.refused.length, 0, "what the policy stopped");
    equal(ui().dialogs, 0, "a message");
  }],
];

const results = [];
const front = frontPid();
/** Nothing of it stays: no app, no folder, no preferences. */
function tidy() {
  spawnSync("pkill", ["-9", "-f", `^${APP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/Contents/MacOS/relievo`]);
  said(`tell application "System Events" to set frontmost of (first process whose unix id is ${front}) to true`);
  input?.kill();
  spawnSync("defaults", ["delete", ID], { stdio: "ignore" });
  const library = path.join(homedir(), "Library");
  for (const left of [`Preferences/${ID}.plist`, `WebKit/${ID}`, `Caches/${ID}`, `HTTPStorages/${ID}`, `Saved Application State/${ID}.savedState`, `Application Support/${ID}`, `Application Support/${ID}.dev`]) rmSync(path.join(library, left), { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => {
    tidy();
    process.exit(130);
  });
startInput();
try {
  await send("screen");
  const blocked = lines.find((l) => l.startsWith("screen "));
  if (blocked) throw new Error(`The ${blocked}: no window can come to the front.`);
  for (const [name, run] of checks) {
    if (ONLY && !new RegExp(ONLY, "i").test(name)) continue;
    process.stdout.write(`  ${name} … `);
    try {
      await run();
      await quit();
      results.push(true);
      console.log("ok");
    } catch (e) {
      results.push(false);
      const s = ui();
      console.log(`FAILED: ${e.message}\n    on screen: page=${s?.page} dialogs=${s?.dialogs} ${s?.dialog?.title ?? ""} focused=${s?.editorFocused} banners=${s?.banners.map((b) => b.text.slice(0, 100)).join(" | ")}`);
      await picture(`failed-${results.length}`).catch(() => undefined);
      await quit().catch((why) => console.log(`    ${why.message}`));
    }
  }
} finally {
  tidy();
}
console.log(`${results.filter(Boolean).length} of ${results.length} passed.`);
process.exit(results.every(Boolean) ? 0 : 1);
