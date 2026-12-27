// How heavy the app is on a Mac: a release build, in its real window, on made-up
// notes. Each state is measured for some seconds by what macOS itself counted for
// the app and its web processes (weigh.swift), so a busy Mac changes little.
//
//   pnpm tauri build --bundles app
//   node test/perf/weight.mjs <path to Relievo.app>
//     --parts start,front,behind,hidden,typing,scroll,minutes   (default: all but minutes)
//     --notebooks small,big      the headless app's notebook, and one of 5,000 generated pages
//     --looks raised,plain,colour
//     --scroll Pictures,Raised   what is scrolled: 24 large pictures, or cards, photo grids,
//                                subpages, code and tasks (what a look may give a shadow)
//     --appearance light       or dark; without it, as macOS is now (the results say which)
//     --glass off,on             macOS's glass behind the sidebar (Settings): each is measured
//     --behind photo.jpg         a plain window with that picture right under the app's, so every
//                                run has the same thing behind it; the part `video` plays a
//                                muted test video there instead (made here; needs ffmpeg)
//     --out results.json         also kept there
//
// A window opens and has the front for about a minute for each notebook and look. Only
// `scroll` moves the mouse (the owner's rule: hands-off.mjs warns out loud first, and says
// when it is over). The front goes back to the app that had it. Keys are sent to the
// app alone. It needs Accessibility permission for the terminal.
// The app given is copied, with an identifier and a home folder of its own, so the
// installed app's settings and notes are never touched; all of it goes at the end.

import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { done, interrupted, warn } from "../e2e/hands-off.mjs";
import { colourPng } from "../e2e/png.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    parts: { type: "string", default: "start,front,behind,hidden,typing,scroll" },
    notebooks: { type: "string", default: "small,big" },
    looks: { type: "string", default: "raised,plain,colour" },
    scroll: { type: "string", default: "Pictures" },
    glass: { type: "string", default: "off" },
    appearance: { type: "string" },
    behind: { type: "string" },
    out: { type: "string" },
    pictures: { type: "string" },
  },
});
const [given] = positionals;
if (!given || !existsSync(path.join(given, "Contents/MacOS/relievo"))) throw new Error("say which Relievo.app to weigh (a release build)");
if (/^(\/System\/Volumes\/Data)?\/Applications\//.test(realpathSync(given))) throw new Error("never the installed app: give it a build");
const list = (text) => text.split(",").filter(Boolean);
const parts = new Set(list(options.parts));

const ID = "io.github.humantolik.relievo.perf";
const WORK = realpathSync(mkdtempSync(path.join(tmpdir(), "relievo-weight-")));
const APP = path.join(WORK, "Relievo.app");
const HOME = path.join(WORK, "home");
/** Where macOS and WebKit keep things under an app's identifier, whatever HOME says. */
const LEFT_BEHIND = ["Preferences/io.github.humantolik.relievo.perf.plist", ...["WebKit", "Caches", "HTTPStorages", "Saved Application State", "Application Support", "Cookies"].map((d) => `${d}/${ID}${d.startsWith("Saved") ? ".savedState" : ""}`)].map((p) => path.join(homedir(), "Library", p));

// --- The notebooks ------------------------------------------------------------

const WORDS = "морква стіл вікно ранок план client letter window colour travel note річка робота дорога sketch market paper осінь coffee train".split(" ");
/** Numbers that are the same each time (mulberry32). */
function numbers(seed) {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

function writePage(root, rel, text) {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
}

/** The pages everything is measured on, the same in both notebooks. */
function measuredPages(root) {
  const rnd = numbers(7);
  const line = (n) => Array.from({ length: n }, () => WORDS[rnd(WORDS.length)]).join(" ");
  const blocks = ["Ready to be weighed.", ""];
  for (let i = 0; i < 12; i++) blocks.push(`## ${line(3)}`, "", `${line(30)}.`, "", `- [ ] ${line(4)}`, `- ${line(5)}`, "", `> [!card|blue]+ ${line(2)}`, `> ${line(12)}`, "");
  writePage(root, "Weight.md", blocks.join("\n"));
  const pictures = ["Ready to be weighed.", ""];
  mkdirSync(path.join(root, "Pictures/_assets"), { recursive: true });
  for (let i = 0; i < 24; i++) {
    const [r, g, b] = [rnd(200), rnd(200), rnd(200)];
    writeFileSync(path.join(root, `Pictures/_assets/p${i}.png`), colourPng(1600, 1000, (x, y) => [r + (x >> 5), g + (y >> 5), b + ((x ^ y) >> 5)]));
    pictures.push(`![](Pictures/_assets/p${i}.png)`, "", `${line(25)}.`, "");
  }
  writePage(root, "Pictures.md", pictures.join("\n"));
  const raised = ["Ready to be weighed.", ""];
  const colours = ["blue", "green", "amber", "red", "purple", "gray"];
  for (let i = 0; i < 24; i++) {
    const photo = (n) => `![](Pictures/_assets/p${(i * 3 + n) % 24}.png)`;
    raised.push(`## ${line(3)}`, "", `> [!card|${colours[i % 6]}]+ ${line(2)}`, `> ${line(12)}`, ">", ...[1, 2, 3, 4].map((n) => `> - [${n % 2 ? "x" : " "}] ${line(4)}`), "");
    raised.push(`> [!gallery]`, `> ${photo(0)} ${photo(1)} ${photo(2)}`, "", "[Weight](Weight.md)", "", "[Pictures](Pictures.md)", "", `> [!card] ${line(2)}`, `> ${line(12)}`, "", "```js", `const a${i} = 1;`, "```", "");
  }
  writePage(root, "Raised.md", raised.join("\n"));
}

function makeNotebook(kind) {
  const root = path.join(WORK, kind);
  if (existsSync(root)) return root;
  if (kind === "small") cpSync(path.join(here, "../headless/notebook"), root, { recursive: true });
  else {
    const rnd = numbers(1);
    const line = (n) => Array.from({ length: n }, () => WORDS[rnd(WORDS.length)]).join(" ");
    for (let i = 0; i < 5000; i++) {
      const of = Math.floor(i / 100);
      const text = Array.from({ length: 6 }, () => `${line(25)}.`).join("\n\n");
      writePage(root, i % 100 === 0 ? `Folder ${of}.md` : `Folder ${of}/Page ${i}.md`, `${text}\n\n- [ ] ${line(4)}\n- [[Page ${rnd(4999) + 1}]]\n`);
    }
  }
  measuredPages(root);
  mkdirSync(path.join(root, ".notebook-app"), { recursive: true });
  writeFileSync(path.join(root, ".notebook-app/format.json"), '{"format": "0.9"}\n');
  return root;
}

// --- The app -------------------------------------------------------------------

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const osascript = (script) => spawnSync("osascript", ["-e", script], { encoding: "utf8" }).stdout.trim();
const ofApp = (pid, what) => osascript(`tell application "System Events" to tell (first process whose unix id is ${pid}) to ${what}`);

/** The app the person was in: it gets the front back. */
const inFront = osascript(`tell application "System Events" to get unix id of first process whose frontmost is true`);
const frontBack = () => inFront && osascript(`tell application "System Events" to set frontmost of (first process whose unix id is ${inFront}) to true`);

let weigh;
let answers = [];
function startWeigh() {
  execFileSync("swiftc", ["-O", path.join(here, "weigh.swift"), "-o", path.join(WORK, "weigh")], { stdio: ["ignore", "ignore", "inherit"] });
  weigh = spawn(path.join(WORK, "weigh"), [], { stdio: ["pipe", "pipe", "inherit"] });
  let buffer = "";
  weigh.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) answers.shift()?.(JSON.parse(buffer.slice(0, at)));
  });
}
const ask = (line) => new Promise((resolve) => (answers.push(resolve), weigh.stdin.write(`${line}\n`)));
const must = async (line) => {
  const got = await ask(line);
  if (got.error) throw new Error(`${line}: ${got.error}`);
  return got;
};

const data = path.join(HOME, "Library/Application Support/io.github.humantolik.relievo");
const placeFile = (root) => path.join(data, "place", `${createHash("sha256").update(realpathSync(root)).digest("hex").slice(0, 32)}.json`);

/** Starts the app on `root` with `page` open; gives its pid. */
async function launch(root, look, page, glass = "off") {
  rmSync(HOME, { recursive: true, force: true });
  mkdirSync(path.dirname(placeFile(root)), { recursive: true });
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ workspace: root, look, glass: glass === "on" ? true : glass === "still" ? "still" : false, ...(options.appearance ? { appearance: options.appearance } : {}) }));
  writeFileSync(placeFile(root), JSON.stringify({ page, block: null, offset: 0, open: [], sidebarWidth: null, sidebarHidden: false }));
  execFileSync("open", ["-n", "--env", `HOME=${HOME}`, APP]);
  for (let i = 0; i < 400; i++) {
    const pid = spawnSync("pgrep", ["-f", `^${escaped(APP)}/Contents/MacOS/relievo`], { encoding: "utf8" }).stdout.split("\n")[0];
    if (pid) return pid;
    await sleep(20);
  }
  throw new Error("the app didn't start");
}

async function quit(pid) {
  ofApp(pid, `click menu item "Quit Relievo" of menu 1 of menu bar item 2 of menu bar 1`);
  for (let i = 0; i < 100; i++) {
    if (spawnSync("kill", ["-0", pid]).status !== 0) return;
    await sleep(100);
  }
  spawnSync("kill", ["-9", pid]);
  throw new Error("the app didn't quit by itself");
}

const toFront = async (pid) => {
  for (let i = 0; i < 10; i++) {
    if ((await ask(`front ${pid}`)).front) return;
    ofApp(pid, "set frontmost to true");
    await sleep(300);
  }
  throw new Error("the app can't be brought to the front");
};

/** The mouse was announced. */
let warned = false;
/** What was measured and means nothing. */
const wrong = [];

/** Somebody took the front for their own work: what was measured is no idle app in front. */
const stillFront = async (pid) => {
  if (!(await ask(`front ${pid}`)).front) throw new Error("another app came to the front meanwhile: this run says nothing, run it again");
};

// --- Measuring ------------------------------------------------------------------

/** What `ps` says of WindowServer's processor time (ms): it belongs to macOS, which tells nothing more without sudo. */
function windowServerTime(pid) {
  const [seconds, minutes, hours = 0] = execFileSync("ps", ["-o", "cputime=", "-p", String(pid)], { encoding: "utf8" }).trim().split(":").reverse().map(Number);
  return (hours * 3600 + minutes * 60 + seconds) * 1000;
}
const server = async () => {
  const s = await ask("windowserver");
  return { gpu: s.gpu, cpu: windowServerTime(s.pid) };
};

/** The graphics chip's "Device Utilization %" (what weigh.swift's `device` reads), asked without the helper. */
const deviceNow = () =>
  new Promise((resolve) => execFile("ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"], { encoding: "utf8" }, (_error, out) => resolve(Number(/"Device Utilization %"=(\d+)/.exec(out ?? "")?.[1] ?? -1))));

const round = (n, to = 2) => Number(n.toFixed(to));
const named = (name) => (name === "relievo" ? "app" : name.replace("com.apple.WebKit.", ""));

/** What the app costs over `seconds`, or while `work` runs. In hundredths of one processor core or of the graphics chip. */
async function cost(pid, seconds, work) {
  const [before, serverBefore, from] = [await ask(`family ${pid}`), await server(), performance.now()];
  const device = [];
  const end = work ? work() : sleep(seconds * 1000);
  let over = false;
  void end.finally(() => (over = true)).catch(() => undefined);
  while (!over) {
    // (While `work` types or scrolls, the helper is busy with it: macOS is asked from here.)
    const percent = work ? await deviceNow() : (await ask("device")).percent;
    if (percent >= 0 && !over) device.push(percent);
    await sleep(990);
  }
  await end;
  const [after, serverAfter, ms] = [await ask(`family ${pid}`), await server(), performance.now() - from];
  const out = { cpu: 0, gpu: 0, wakeups: 0, written: 0, instructions: 0, by: {} };
  for (const p of after.processes) {
    const was = before.processes.find((b) => b.pid === p.pid) ?? { cpu: 0, gpu: 0, wakeups: 0, written: 0, instructions: 0 };
    out.cpu += p.cpu - was.cpu;
    out.gpu += p.gpu - was.gpu;
    out.wakeups += p.wakeups - was.wakeups;
    out.written += p.written - was.written;
    out.instructions += p.instructions - was.instructions;
    out.by[named(p.name)] = round(((p.cpu - was.cpu) / ms) * 100);
  }
  return {
    cpu: round((out.cpu / ms) * 100),
    gpu: round((out.gpu / ms) * 100),
    wakeups: round((out.wakeups / ms) * 1000, 1),
    written: out.written,
    // Millions a second. (Processor time is twice as much for the same work on a slow core as on a fast one.)
    instructions: round(out.instructions / 1000 / ms, 1),
    by: out.by,
    windowServer: { cpu: round(((serverAfter.cpu - serverBefore.cpu) / ms) * 100, 1), gpu: round(((serverAfter.gpu - serverBefore.gpu) / ms) * 100, 1) },
    device: device.length ? round(device.reduce((a, b) => a + b, 0) / device.length, 1) : null,
    seconds: round(ms / 1000, 1),
  };
}

const memory = async (pid) => {
  const { processes } = await ask(`family ${pid}`);
  const mb = (n) => round(n / 1048576, 0);
  return { all: mb(processes.reduce((n, p) => n + p.memory, 0)), by: Object.fromEntries(processes.map((p) => [named(p.name), mb(p.memory)])) };
};

/** Every file under `dirs` with its size and time. */
function files(dirs) {
  const out = new Map();
  const walk = (dir) => {
    const own = statSync(dir, { throwIfNoEntry: false });
    if (own?.isFile()) return void out.set(dir, `${own.size} ${own.mtimeMs}`);
    for (const entry of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (entry.isFile()) {
        const s = statSync(at, { throwIfNoEntry: false });
        if (s) out.set(at, `${s.size} ${s.mtimeMs}`);
      }
    }
  };
  dirs.forEach(walk);
  return out;
}

/** A muted test video, made once: colours that move over the whole picture. */
let video;
function testVideo() {
  if (video) return video;
  video = path.join(WORK, "moving.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30", "-t", "12", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", video]);
  return video;
}

async function weighOne(kind, look, glass = "off") {
  const root = makeNotebook(kind);
  /** What stands right under the app's window: the same for every run. */
  const behind = async (pid) => {
    if (!options.behind) return;
    // (The window is listed a moment after the app has the front.)
    for (let i = 0; ; i++) {
      const got = await ask(`behind ${pid} photo ${path.resolve(options.behind)}`);
      if (!got.error) return;
      if (i === 15) throw new Error(`nothing could be put behind the window: ${got.error}`);
      await sleep(300);
    }
  };
  const result = {};
  const picture = async (pid, name) => {
    if (!options.pictures) return;
    mkdirSync(options.pictures, { recursive: true });
    const { id, frame } = await must(`window ${pid}`);
    const to = path.join(options.pictures, `${kind}-${look}${glass === "off" ? "" : `-${glass === "on" ? "glass" : glass}`}-${name}.png`);
    // (What shows through glass is the screen's, not the window's: that part of the screen then.)
    spawnSync("screencapture", glass === "on" ? ["-x", "-R", frame.map(Math.round).join(","), to] : ["-x", "-o", "-l", String(id), to]);
  };
  if (parts.has("start")) {
    // Apart from the rest: asking what the window shows makes WebKit describe it, which costs.
    const times = [];
    for (let i = 0; i < 3; i++) {
      const pid = await launch(root, look, "Weight.md", glass);
      times.push((await must(`usable ${pid} Ready to be weighed`)).ms);
      await sleep(500);
      await quit(pid);
      await sleep(500);
    }
    result.start = round(times.sort((a, b) => a - b)[1], 0);
    result.starts = times.map((t) => round(t, 0));
  }
  if (![...parts].some((p) => p !== "start" && p !== "size")) return result;

  let pid = await launch(root, look, "Weight.md", glass);
  try {
    await sleep(6000);
    await toFront(pid);
    await behind(pid);
    if (parts.has("typing")) {
      // The keyboard's way into the page: its row (⌘1), then Enter.
      await must(`key ${pid} 18 cmd`);
      await sleep(400);
      await must(`key ${pid} 36`);
    }
    await sleep(4000);
    result.memory = await memory(pid);
    await picture(pid, "front");
    if (parts.has("front")) {
      const watched = [HOME, root, ...LEFT_BEHIND];
      const was = files(watched);
      result.front = await cost(pid, 12);
      await stillFront(pid);
      result.front.files = [...files(watched)].filter(([name, stamp]) => was.get(name) !== stamp).map(([name]) => name.replace(HOME, "~").replace(root, "notebook").replace(homedir(), "(real) ~"));
    }
    if (parts.has("typing")) {
      const text = "вікно window стіл paper ";
      const length = () => readFileSync(path.join(root, "Weight.md"), "utf8").length;
      const before = length();
      result.typing = await cost(pid, 0, () => must(`type ${pid} 110 ${text.repeat(4).trim()} `));
      await stillFront(pid);
      await sleep(1500);
      if (length() < before + text.length * 3) throw new Error(`what was typed didn't reach the page (${length() - before} letters did)`);
    }
    if (parts.has("video")) {
      // The worst case for glass: what is behind the window changes with every picture.
      await must(`behind ${pid} video ${testVideo()}`);
      await sleep(2500);
      result.video = await cost(pid, 12);
      await stillFront(pid);
      await picture(pid, "video");
      await must(`behind ${pid} none`);
      await behind(pid);
    }
    if (parts.has("behind")) {
      const { frame } = await must(`window ${pid}`);
      await must(`cover ${frame.join(" ")}`);
      await sleep(3000);
      result.behind = await cost(pid, 12);
      await must("uncover");
    }
    if (parts.has("hidden")) {
      ofApp(pid, "set visible to false");
      await sleep(3000);
      result.hidden = await cost(pid, 12);
      ofApp(pid, "set visible to true");
    }
    if (parts.has("minutes")) {
      // (Behind the person's own windows, as an open app is most of the day.)
      frontBack();
      await sleep(180_000);
      result.memoryAfter3Minutes = await memory(pid);
    }
  } finally {
    await ask(`behind ${pid} none`);
    await quit(pid);
  }
  for (const scrolled of parts.has("scroll") ? list(options.scroll) : []) {
    const named = scrolled === "Pictures" ? "scroll" : `scroll${scrolled}`;
    pid = await launch(root, look, `${scrolled}.md`, glass);
    try {
      await sleep(5000);
      await toFront(pid);
      await behind(pid);
      const { frame: [x, y, w, h] } = await must(`window ${pid}`);
      // The one part that needs the mouse: over the page's right edge, and back where it was.
      if (!warned) await warn();
      warned = true;
      const home = await ask("pointer");
      const over = { x: Math.round(x + w * 0.85), y: Math.round(y + h * 0.6) };
      await ask(`move ${over.x} ${over.y}`);
      await sleep(300);
      const wheel = (dy, n) => must(`wheel ${dy} ${n} 16`);
      await wheel(-40, 5);
      await sleep(500);
      result[named] = await cost(pid, 0, async () => {
        for (let i = 0; i < 2; i++) {
          await wheel(-40, 240);
          await wheel(40, 80);
        }
      });
      const now = await ask("pointer");
      if (Math.hypot(now.x - over.x, now.y - over.y) > 3) {
        interrupted();
        throw new Error("the mouse moved by hand: this run says nothing, run it again");
      }
      await ask(`move ${home.x} ${home.y}`);
      await stillFront(pid);
      await sleep(1500);
      const { block } = JSON.parse(readFileSync(placeFile(root), "utf8"));
      if (!(block > 4)) wrong.push(`the page didn't scroll (its top block is ${block})`);
      result[named].block = block;
      await picture(pid, `scrolled-${scrolled}`);
      if (scrolled === "Pictures") result.memoryWithPictures = await memory(pid);
    } finally {
      await ask(`behind ${pid} none`);
      await quit(pid);
    }
  }
  return result;
}

/** Nothing of it stays: no app, no folder, no preferences. */
function tidy() {
  // (One that is still there belongs to a run that broke off.)
  spawnSync("pkill", ["-9", "-f", `^${escaped(APP)}/Contents/MacOS/relievo`]);
  frontBack();
  if (warned) done();
  weigh?.kill();
  spawnSync("defaults", ["delete", ID], { stdio: "ignore" });
  for (const left of [WORK, ...LEFT_BEHIND]) rmSync(left, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => {
    tidy();
    process.exit(130);
  });

const macOS = spawnSync("defaults", ["read", "-g", "AppleInterfaceStyle"], { encoding: "utf8" }).stdout.trim().toLowerCase() || "light";
const results = { app: given, when: new Date().toISOString(), appearance: options.appearance ?? macOS, size: { app: round(Number(execFileSync("du", ["-sk", given], { encoding: "utf8" }).split("\t")[0]) / 1024, 2) } };
try {
  execFileSync("ditto", [given, APP]);
  execFileSync("plutil", ["-replace", "CFBundleIdentifier", "-string", ID, path.join(APP, "Contents/Info.plist")]);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", APP], { stdio: "ignore" });
  startWeigh();
  const quiet = await ask("device");
  const s = await server();
  await sleep(5000);
  const t = await server();
  results.without = { device: [quiet.percent, (await ask("device")).percent], windowServer: { cpu: round((t.cpu - s.cpu) / 50, 1), gpu: round((t.gpu - s.gpu) / 50, 1) }, load: execFileSync("uptime", { encoding: "utf8" }).split("averages: ")[1].trim() };
  for (const kind of list(options.notebooks)) for (const look of list(options.looks)) for (const glass of list(options.glass)) {
    // (Without glass the names are as they always were.)
    const name = `${kind} ${look}${glass === "off" ? "" : ` ${glass === "on" ? "glass" : glass}`}`;
    results[name] = await weighOne(kind, look, glass);
    console.log(`${name}: ${JSON.stringify(results[name], null, 1)}`);
    // (Kept as it comes: a run that is stopped later has what it measured.)
    if (options.out) writeFileSync(options.out, `${JSON.stringify(results, null, 1)}\n`);
  }
} finally {
  tidy();
}
if (options.out) writeFileSync(options.out, `${JSON.stringify(results, null, 1)}\n`);
console.log(JSON.stringify({ size: results.size, without: results.without }));
for (const what of wrong) console.log(`WRONG: ${what}`);
process.exitCode = wrong.length ? 1 : 0;
