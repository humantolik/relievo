// What a tester can do with a headless app (README.md has the list for them).
// Each command gets { args, stdin, cwd } and answers with a text, or with
// `raw` bytes; what goes wrong for the tester is thrown as `expected`.
//
// Clicks, drags, keys and typing are the real mouse and keyboard of headless
// WebKit, never the app's own functions. The exceptions, sent by script:
// shortcuts with Cmd (Playwright's own window would take some of them for its
// menu), and copy, cut and paste, which would use the Mac's real clipboard.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { contents, copyFolder, expected, inside, newFolder } from "./folders.mjs";

const MIN = { width: 640, height: 400 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** After Enter, Tab, a space or a shortcut a person's next key comes later
 * than the page's next drawing: what types faster sees faults nobody can
 * cause (the caret in a list item just made; .claude/rules/editor.md). */
const KEY_PAUSE = 80;

/** Splits arguments into plain ones and options: `spec` names the options
 * and how many values each takes. `--` ends the options. */
function parse(args, spec = {}) {
  const plain = [];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") return { plain: [...plain, ...args.slice(i + 1)], options };
    const [, key, inline] = /^--([a-z]+)(?:=(.*))?$/s.exec(args[i]) ?? [];
    if (!key) plain.push(args[i]);
    else if (!Object.hasOwn(spec, key)) throw expected(`No option --${key} here${Object.keys(spec).length ? ` (there is ${Object.keys(spec).map((k) => `--${k}`).join(", ")})` : ""}. For a text that starts with --, put -- before it.`);
    else if (spec[key] === 0) options[key] = true;
    else {
      const values = inline !== undefined ? [inline] : args.slice(i + 1, i + 1 + spec[key]);
      if (values.length < spec[key]) throw expected(`--${key} needs ${spec[key]} value${spec[key] > 1 ? "s" : ""}.`);
      if (inline === undefined) i += spec[key];
      options[key] = spec[key] === 1 ? values[0] : values;
    }
  }
  return { plain, options };
}

function number(value, what, least = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < least) throw expected(`${what} is a number${least ? ` from ${least}` : ""}, not “${value}”.`);
  return n;
}

const WINDOW = { width: 1, height: 1, light: 0, dark: 0 };

function windowOptions(options) {
  const out = {};
  for (const side of ["width", "height"]) if (options[side] !== undefined) out[side] = Math.round(number(options[side], `--${side} (the app's window goes no smaller)`, MIN[side]));
  if (options.light || options.dark) out.dark = options.dark === true;
  return out;
}

/** `open`'s arguments (server.mjs). */
/** Light or dark: what the person chose in the app, or what macOS has. */
export const appearanceOf = ({ dark, appearance }) => appearance ?? (dark ? "dark" : "light");

export function openOptions(args) {
  const { plain, options } = parse(args, { ...WINDOW, idle: 1 });
  if (plain.length > 1) throw expected(`One folder, not ${plain.length}: put a path with spaces in quotes.`);
  return { folder: plain[0], window: windowOptions(options), idle: options.idle === undefined ? 30 : number(options.idle, "--idle (minutes)", 0.01) };
}

const KEYS = {
  esc: "Escape", return: "Enter", space: " ", del: "Delete", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
  ...Object.fromEntries(["Enter", "Escape", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].map((k) => [k.toLowerCase(), k])),
};
const MODIFIERS = { cmd: "Meta", command: "Meta", meta: "Meta", shift: "Shift", alt: "Alt", opt: "Alt", option: "Alt", ctrl: "Control", control: "Control" };
const PUNCTUATION = { "[": ["BracketLeft", 219], "]": ["BracketRight", 221], "/": ["Slash", 191], "\\": ["Backslash", 220], ".": ["Period", 190], ",": ["Comma", 188], ";": ["Semicolon", 186], "'": ["Quote", 222], "`": ["Backquote", 192], "-": ["Minus", 189], "=": ["Equal", 187] };
/** Keys Playwright's window passes on with Cmd held. */
const PASSED_ON = /^(Arrow(Up|Down|Left|Right)|Backspace|Delete|Enter|a|z)$/;

function readKey(combo) {
  const parts = combo.split(/\+(?=.)/);
  const key = parts.pop();
  const held = parts.map((m) => MODIFIERS[m.toLowerCase()] ?? null);
  if (held.includes(null)) throw expected(`“${combo}”: the keys to hold are Cmd, Shift, Alt and Ctrl.`);
  const named = KEYS[key.toLowerCase()] ?? (/^F\d{1,2}$/i.test(key) ? key.toUpperCase() : key);
  if (!KEYS[key.toLowerCase()] && !/^F\d{1,2}$/.test(named) && [...named].length !== 1) throw expected(`No key “${key}”. Letters, digits, Enter, Escape, Tab, Backspace, Delete, Space, Home, End, PageUp, PageDown, Up, Down, Left, Right, F1–F12.`);
  return { key: held.length && /^[A-Z]$/.test(named) ? named.toLowerCase() : named, held: new Set(held) };
}

/** What a keydown of `key` says of itself. */
function keyInit({ key, held }) {
  const [code, keyCode] = /^[a-z]$/i.test(key) ? [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)] : /^\d$/.test(key) ? [`Digit${key}`, key.charCodeAt(0)] : (PUNCTUATION[key] ?? [key, 0]);
  return { key, code, keyCode, which: keyCode, metaKey: held.has("Meta"), shiftKey: held.has("Shift"), altKey: held.has("Alt"), ctrlKey: held.has("Control") };
}

const at = (p) => `${Math.round(p.x)},${Math.round(p.y)}`;

export function createCommands(session) {
  const pageNow = () => {
    if (!session.page) throw expected("The app isn't running (it quit or crashed). `launch` starts it again on the same folder.");
    return session.page;
  };
  /** The page, when a person could use it: a native panel takes the window. */
  const usable = () => {
    const page = pageNow();
    if (session.panel) throw expected(`${panelText()} Until then the window takes nothing.`);
    return page;
  };
  const root = () => {
    const folder = session.bridge.root();
    if (!folder) throw expected("No folder is open in the app.");
    return folder;
  };
  const inPage = (what, ...args) => pageNow().evaluate(([name, a]) => window.__headless[name](...a), [what, args]);

  function panelText() {
    const { kind, multiple, filter } = session.panel;
    if (kind === "folder") return "A macOS panel is open (the picture can't show it): it asks for a folder. Answer: `pick <folder>`, `pick --new <name>` or `pick --cancel`.";
    return `A macOS panel is open (the picture can't show it): it asks for ${multiple ? "files" : "a file"}${filter ? ` (${filter.name}: ${filter.extensions.join(", ")})` : ""}. Answer: \`pick <file>\` or \`pick --cancel\`.`;
  }

  /** A point in the window: "x,y" (of a full picture), "x,y@zoom" (of the
   * last zoomed one), or the place of a text a person can see. */
  async function point(target, { nth, end } = {}) {
    if (target === undefined) throw expected("Say where: a text on screen, or x,y.");
    const [, x, y, zoomed] = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(@zoom)?$/.exec(target) ?? [];
    if (x !== undefined) {
      let p = { x: Number(x), y: Number(y) };
      if (zoomed) {
        if (!session.zoom) throw expected("There is no zoomed picture yet: `shot <file.png> --region x,y,w,h` takes one.");
        p = { x: session.zoom.x + p.x / session.zoom.scale, y: session.zoom.y + p.y / session.zoom.scale };
      }
      const { width, height } = session.window;
      if (p.x < 0 || p.y < 0 || p.x >= width || p.y >= height) throw expected(`${at(p)} is outside the window (${width}x${height}).`);
      return { ...p, how: "" };
    }
    const found = await inPage("findText", target.replace(/^text=/, ""), end);
    const seen = found.filter((f) => f.x !== undefined && !f.covered);
    if (seen.length === 0) {
      const elsewhere = found.find((f) => f.where);
      if (elsewhere) throw expected(`“${target}” isn't in sight: it is ${elsewhere.where} (“${elsewhere.context}”). Scroll to it first: scroll --to ${JSON.stringify(target)}`);
      if (found.length) throw expected(`“${target}” is there at ${at(found[0])}, but something lies over it.`);
      throw expected(`“${target}” isn't on the page. \`text\` shows what can be read, \`tree\` the names of things without text.`);
    }
    const best = seen.filter((f) => f.rank === seen[0].rank);
    if (nth === undefined && best.length > 1) {
      throw expected(`“${target}” is on screen ${best.length} times. Say which with --nth, or click by x,y:\n${best.map((f, i) => `  ${i + 1}. ${at(f)}  “${f.context}”`).join("\n")}`);
    }
    const chosen = nth === undefined ? best[0] : seen[number(nth, "--nth", 1) - 1];
    if (!chosen) throw expected(`“${target}” is on screen only ${seen.length} times.`);
    return { ...chosen, how: chosen.how === "name" ? " (found by its name: no text says it)" : "" };
  }

  /** Until the page has drawn what a key did, and a person's next one would come. */
  async function keyDone() {
    await inPage("drawn").catch(() => undefined);
    await sleep(KEY_PAUSE);
  }

  async function holding(keys, run) {
    const { keyboard } = pageNow();
    const held = (keys ?? "").split("+").filter(Boolean).map((k) => MODIFIERS[k.toLowerCase()] ?? k);
    if (held.some((k) => !Object.values(MODIFIERS).includes(k))) throw expected("--with takes Cmd, Shift, Alt, Ctrl (Cmd+Shift).");
    for (const k of held) await keyboard.down(k);
    try {
      return await run();
    } finally {
      for (const k of held.reverse()) await session.page?.keyboard.up(k).catch(() => undefined);
    }
  }

  const POINTING = { nth: 1, at: 1, with: 1 };
  const endOf = (options) => {
    if (options.at !== undefined && options.at !== "start" && options.at !== "end") throw expected("--at is start or end (of the text).");
    return options.at;
  };

  function clicking(clicks, says) {
    return async ({ args }) => {
      const { plain, options } = parse(args, { ...POINTING, right: 0 });
      const page = usable();
      const p = await point(plain.join(" ") || undefined, { nth: options.nth, end: endOf(options) });
      const { what } = await inPage("describeAt", p.x, p.y);
      await holding(options.with, async () => {
        await page.mouse.move(p.x, p.y, { steps: 3 });
        await page.mouse.click(p.x, p.y, { clickCount: clicks, button: options.right ? "right" : "left" });
      });
      await session.settle();
      return `${says} ${at(p)}: ${what}${p.how}`;
    };
  }

  async function windowIs(change) {
    Object.assign(session.window, change);
    const { width, height } = session.window;
    await pageNow().setViewportSize({ width, height });
    await pageNow().emulateMedia({ colorScheme: appearanceOf(session.window) });
    await session.settle();
  }

  async function clipboardKey(kind) {
    const page = pageNow();
    if (kind === "paste") {
      if (!session.clipboard) return "the clipboard is empty (`clipboard --text …` puts something there)";
      const typed = await inPage("paste", session.clipboard);
      return typed === null ? null : () => page.keyboard.insertText(typed.replace(/\r?\n/g, " "));
    }
    const { clip, remove } = await inPage("copy", kind);
    if (clip) session.clipboard = clip;
    if (!clip) return "nothing was selected";
    return remove ? () => page.keyboard.press("Backspace") : null;
  }

  async function press(combo) {
    const page = pageNow();
    const key = readKey(combo);
    if (!key.held.has("Meta")) {
      await page.keyboard.press([...key.held, key.key].join("+")).catch((e) => {
        throw expected(`“${combo}” can't be pressed: ${e.message.split("\n")[0]}`);
      });
      return null;
    }
    // The menu bar's own shortcuts.
    if (key.key === "q" && key.held.size === 1) return void (await commands.menu({ args: ["quit"] }));
    if (key.key === "w" && key.held.size === 1) return void (await commands.menu({ args: ["close"] }));
    if (key.key === "h" || key.key === "m") return "macOS hides or minimizes the window; nothing to see here";
    if (PASSED_ON.test(key.key)) {
      await page.keyboard.press([...key.held, key.key].join("+"));
      return null;
    }
    // Cmd itself is a real key press, so the app sees a person at the keyboard.
    let then = null;
    const kind = { c: "copy", x: "cut", v: "paste" }[key.key];
    await page.keyboard.down("Meta");
    try {
      const init = keyInit(key);
      const free = await inPage("shortcut", "keydown", init);
      if (free && kind && !key.held.has("Alt") && !key.held.has("Control")) then = await clipboardKey(kind);
      await inPage("shortcut", "keyup", init);
    } finally {
      await session.page?.keyboard.up("Meta").catch(() => undefined);
    }
    if (typeof then === "function") await then();
    return typeof then === "string" ? then : null;
  }

  const fileFor = (file) => {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw expected(`${file} isn't a file.`);
    const ext = path.extname(file).slice(1).toLowerCase();
    const type = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", heic: "image/heic", pdf: "application/pdf", txt: "text/plain", md: "text/markdown" }[ext] ?? "";
    return { name: path.basename(file), type, dataBase64: fs.readFileSync(file).toString("base64") };
  };

  const commands = {
    async shot({ args, cwd }) {
      const { plain, options } = parse(args, { ...WINDOW, region: 1, zoom: 1, paper: 0 });
      if (plain.length !== 1 || !/\.png$/i.test(plain[0])) throw expected("shot <file.png> [--width N --height N] [--light|--dark] [--region x,y,w,h [--zoom N]] [--paper]");
      const change = windowOptions(options);
      const page = pageNow();
      if (Object.keys(change).length) await windowIs(change);
      const file = path.resolve(cwd, plain[0]);
      const { width, height } = session.window;
      if (options.paper) {
        await page.emulateMedia({ media: "print" });
        await page.screenshot({ path: file, scale: "css", fullPage: true }).finally(() => page.emulateMedia({ media: null }));
        return `${file}: the page as it goes on paper, in one piece`;
      }
      // The caret as it is: Playwright hides it unless told otherwise.
      if (options.region === undefined) {
        await page.screenshot({ path: file, scale: "css", caret: "initial" });
        return `${file}  ${width}x${height}: a point in it is a point to click. Window title: “${session.title}”`;
      }
      const [x, y, w, h] = options.region.split(",").map((n) => number(n, "--region x,y,width,height"));
      const clip = { x, y, width: Math.min(w, width - x), height: Math.min(h, height - y) };
      if (!(clip.width >= 1 && clip.height >= 1)) throw expected(`--region ${options.region} is outside the window (${width}x${height}).`);
      const zoom = options.zoom === undefined ? 2 : number(options.zoom, "--zoom", 1);
      await page.screenshot({ path: file, scale: "device", caret: "initial", clip });
      // The window is drawn at 2x, as on a Retina screen; more than that is stretched.
      const size = [Math.round(clip.width * zoom), Math.round(clip.height * zoom)];
      if (zoom !== 2) execFileSync("sips", ["-z", String(size[1]), String(size[0]), file], { stdio: "ignore" });
      session.zoom = { x, y, scale: zoom };
      return `${file}  ${size[0]}x${size[1]}, ${zoom} times bigger. To click a point of this picture, add @zoom: click 10,20@zoom`;
    },

    async text({ args }) {
      const { options } = parse(args, { all: 0, places: 0 });
      const lines = await inPage("readScreen", options.all === true, options.places === true);
      let region;
      const out = [`Window “${session.title}” ${session.window.width}x${session.window.height}`];
      for (const line of lines) {
        if (line.region !== region) out.push(`--- ${line.region ?? "outside any part"}`);
        region = line.region;
        out.push(options.places ? `${`${line.x},${line.y}`.padEnd(9)} ${line.text}` : line.text);
      }
      return out.join("\n");
    },

    async tree({ args }) {
      const { options } = parse(args, { places: 0 });
      return pageNow().locator("body").ariaSnapshot({ boxes: options.places === true });
    },

    click: clicking(1, "clicked"),
    dblclick: clicking(2, "double-clicked"),
    triple: clicking(3, "triple-clicked"),

    async hover({ args }) {
      const { plain, options } = parse(args, POINTING);
      const page = usable();
      const p = await point(plain.join(" ") || undefined, { nth: options.nth, end: endOf(options) });
      await page.mouse.move(p.x, p.y, { steps: 5 });
      // What follows the mouse may take its time.
      await sleep(250);
      await session.settle();
      const { what, cursor, tooltip } = await inPage("describeAt", p.x, p.y);
      return `the mouse is at ${at(p)} over ${what}, cursor: ${cursor}${tooltip ? `; its tooltip would say “${tooltip}”` : ""}`;
    },

    async drag({ args }) {
      const { plain, options } = parse(args, { hold: 0, with: 1 });
      if (plain.length !== 2) throw expected("drag <from> <to> [--hold]: each a text in quotes or x,y.");
      const page = usable();
      const [from, to] = [await point(plain[0]), await point(plain[1])];
      const { what } = await inPage("describeAt", from.x, from.y);
      await holding(options.with, async () => {
        await page.mouse.move(from.x, from.y, { steps: 5 });
        await sleep(80);
        await page.mouse.down();
        try {
          await sleep(80);
          for (let i = 1; i <= 15; i++) {
            await page.mouse.move(from.x + ((to.x - from.x) * i) / 15, from.y + ((to.y - from.y) * i) / 15);
            await sleep(15);
          }
          // (This WebKit tells the page of a drag's move with the next one: without one more
          // the page never hears where it ended. A real one goes on telling.)
          await page.mouse.move(to.x, to.y);
          await sleep(120);
        } finally {
          if (!options.hold) await session.page?.mouse.up();
        }
      });
      await session.settle();
      return `dragged ${what} from ${at(from)} to ${at(to)}${options.hold ? "; the button is still down: `mouse move x,y`, then `mouse up`" : ""}`;
    },

    async mouse({ args }) {
      const [action, target] = args;
      const page = usable();
      if (action === "move") {
        const p = await point(target);
        await page.mouse.move(p.x, p.y, { steps: 10 });
      } else if (action === "down" || action === "up") await page.mouse[action]();
      else throw expected("mouse move x,y | mouse down | mouse up");
      await session.settle();
      return `mouse ${args.join(" ")}`;
    },

    async drop({ args, cwd }) {
      const { plain } = parse(args);
      const page = usable();
      if (plain.length !== 2) throw expected("drop <file> <where>: a file from Finder let go over a text or x,y.");
      const file = fileFor(path.resolve(cwd, plain[0]));
      const p = await point(plain[1]);
      await page.mouse.move(p.x, p.y);
      const taken = await inPage("dropFiles", [file], p.x, p.y);
      await session.settle();
      return `let go of ${file.name} at ${at(p)}${taken ? "" : "; nothing there took it"}`;
    },

    async type({ args, stdin }) {
      const { plain, options } = parse(args, { stdin: 0 });
      const page = usable();
      const text = options.stdin ? stdin : plain.join(" ");
      if (!text) throw expected("type <text>, or type --stdin < file.txt");
      const into = await inPage("focusedOn");
      for (const [i, line] of text.split(/\r?\n/).entries()) {
        if (i > 0) {
          await page.keyboard.press("Enter");
          await keyDone();
        }
        for (const [j, piece] of line.split("\t").entries()) {
          if (j > 0) {
            await page.keyboard.press("Tab");
            await keyDone();
          }
          // Word by word: a space can turn what stands before it into something else.
          for (const word of piece.match(/[^ ]* |[^ ]+$/g) ?? []) {
            await page.keyboard.type(word, { delay: 25 });
            if (word.endsWith(" ")) await keyDone();
          }
        }
      }
      await session.settle();
      return into === "nothing" ? "typed, but nothing on the page had the keyboard" : `typed into ${into}`;
    },

    async key({ args }) {
      const { plain, options } = parse(args, { times: 1 });
      if (plain.length === 0) throw expected("key <key> … (Enter, Cmd+B, Shift+Tab) [--times N]");
      usable();
      const said = [];
      for (let i = 0; i < number(options.times ?? 1, "--times", 1); i++) {
        for (const combo of plain) {
          const note = await press(combo);
          if (note) said.push(`${combo}: ${note}`);
          if (!session.page) return said.join("\n");
          await keyDone();
        }
      }
      await session.settle();
      return [`pressed ${plain.join(" ")}${options.times ? ` ${options.times} times` : ""}`, ...new Set(said)].join("\n");
    },

    async scroll({ args }) {
      const { plain, options } = parse(args, { to: 1, at: 1 });
      const page = usable();
      if (options.to !== undefined) {
        if (!(await inPage("scrollToText", options.to))) throw expected(`“${options.to}” isn't on the page.`);
        await session.settle();
        return `scrolled to “${options.to}”`;
      }
      const [way = "down", count = "3"] = plain;
      const [dx, dy] = { down: [0, 1], up: [0, -1], right: [1, 0], left: [-1, 0] }[way] ?? [];
      if (dx === undefined) throw expected("scroll down|up|left|right [steps of 100 px, 3 if not said] [--at <text or x,y>], or scroll --to <text>");
      const p = options.at === undefined ? { x: session.window.width / 2, y: session.window.height / 2 } : await point(options.at);
      const before = await inPage("scrollersAt", p.x, p.y);
      await page.mouse.move(p.x, p.y);
      for (let i = 0; i < number(count, "how far", 1); i++) {
        await page.mouse.wheel(dx * 100, dy * 100);
        await sleep(30);
      }
      await sleep(150);
      await session.settle();
      const after = await inPage("scrollersAt", p.x, p.y);
      const moved = after.findIndex((s, i) => s.top !== before[i]?.top || s.left !== before[i]?.left);
      if (moved < 0) return "nothing moved";
      const s = after[moved];
      return dy ? `scrolled to ${s.top} of ${s.down}` : `scrolled to ${s.left} of ${s.right}`;
    },

    async wait({ args }) {
      const { plain, options } = parse(args, { gone: 0 });
      const what = plain.join(" ");
      if (/^\d+$/.test(what)) {
        await sleep(Math.min(Number(what), 30_000));
        await session.settle();
        return `waited ${what} ms`;
      }
      if (!what) throw expected("wait <milliseconds>, wait <text> or wait <text> --gone");
      const until = Date.now() + 10_000;
      while (Date.now() < until) {
        const there = (await inPage("findText", what)).some((f) => f.x !== undefined);
        if (there !== (options.gone === true)) return `“${what}” is ${there ? "on screen" : "gone"}`;
        await sleep(100);
      }
      throw expected(`“${what}” ${options.gone ? "is still on screen" : "didn't come on screen"} after 10 s.`);
    },

    async clipboard({ args, cwd }) {
      const { options } = parse(args, { text: 1, html: 1, file: 1 });
      if (options.file) session.clipboard = { texts: {}, files: [fileFor(path.resolve(cwd, options.file))] };
      else if (options.text !== undefined || options.html !== undefined) {
        session.clipboard = { texts: { ...(options.text !== undefined && { "text/plain": options.text }), ...(options.html !== undefined && { "text/html": options.html }) }, files: [] };
      }
      if (!session.clipboard) return "The clipboard is empty.";
      const { texts, files } = session.clipboard;
      return ["On the clipboard (this app's own, not the Mac's):", ...Object.entries(texts).map(([type, text]) => `[${type}]\n${text}`), ...files.map((f) => `[file] ${f.name} ${f.type}`)].join("\n");
    },

    async pick({ args, cwd }) {
      const { plain, options } = parse(args, { cancel: 0, new: 1 });
      if (!session.panel) throw expected("No macOS panel is open.");
      const { kind, multiple, filter, answer } = session.panel;
      let picked = null;
      if (options.new !== undefined) {
        if (kind !== "folder") throw expected("This panel asks for a file.");
        picked = [newFolder(session, options.new)];
      } else if (!options.cancel) {
        if (plain.length === 0) throw expected(panelText());
        if (plain.length > 1 && !multiple) throw expected("Only one can be picked here: put a path with spaces in quotes.");
        const paths = plain.map((p) => path.resolve(cwd, p));
        if (kind === "folder") picked = [await copyFolder(session, paths[0])];
        else {
          for (const p of paths) {
            fileFor(p);
            if (filter && !filter.extensions.includes(path.extname(p).slice(1).toLowerCase())) throw expected(`${path.basename(p)} is grey in the panel: it takes ${filter.name} only (${filter.extensions.join(", ")}).`);
          }
          picked = paths;
        }
      }
      session.panel = null;
      answer(picked);
      await sleep(100);
      await session.settle();
      if (!picked) return "cancelled the panel";
      return kind === "folder" ? `picked a copy of it: ${picked[0]}` : `picked ${picked.map((p) => path.basename(p)).join(", ")}`;
    },

    async files({ args }) {
      const { options } = parse(args, { changed: 0 });
      const folder = root();
      const before = session.folders.get(folder) ?? new Map();
      const now = contents(folder);
      const lines = [];
      for (const [name, { size, hash }] of now) {
        const mark = !before.has(name) ? "new    " : before.get(name).hash !== hash ? "changed" : "       ";
        if (!options.changed || mark.trim()) lines.push(`${mark} ${String(size).padStart(8)}  ${name}`);
      }
      const gone = [...before.keys()].filter((name) => !now.has(name));
      return [folder, ...lines, ...gone.map((name) => `gone              ${name}`), ...(options.changed && !lines.length && !gone.length ? ["nothing changed since the folder was opened"] : [])].join("\n");
    },

    async cat({ args }) {
      const { plain } = parse(args);
      const file = inside(root(), plain.join(" "));
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw expected(`${plain.join(" ")} isn't a file there now. \`files\` lists them.`);
      return { raw: fs.readFileSync(file).toString("base64") };
    },

    async "outside-edit"({ args, cwd }) {
      const { plain, options } = parse(args, { write: 1, append: 1, replace: 2, from: 1, rename: 1, delete: 0, front: 0 });
      const rel = plain.join(" ");
      const ways = ["write", "append", "replace", "from", "rename", "delete"].filter((k) => options[k] !== undefined);
      if (!rel || ways.length !== 1) throw expected("outside-edit <file> with one of --write <text>, --append <text>, --replace <old> <new>, --from <file>, --rename <new path>, --delete [--front]");
      const file = inside(root(), rel);
      const there = () => {
        if (!fs.existsSync(file)) throw expected(`${rel} isn't there. \`files\` lists what is.`);
      };
      const run = {
        write: () => fs.writeFileSync(file, options.write),
        append: () => (there(), fs.appendFileSync(file, options.append)),
        replace: () => {
          there();
          const text = fs.readFileSync(file, "utf8");
          if (!text.includes(options.replace[0])) throw expected(`${rel} doesn't say “${options.replace[0]}”.`);
          fs.writeFileSync(file, text.split(options.replace[0]).join(options.replace[1]));
        },
        from: () => fs.copyFileSync(path.resolve(cwd, options.from), file),
        rename: () => {
          there();
          const to = inside(root(), options.rename);
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.renameSync(file, to);
        },
        delete: () => (there(), fs.rmSync(file, { recursive: true })),
      }[ways[0]];
      if (ways[0] === "write" || ways[0] === "from") fs.mkdirSync(path.dirname(file), { recursive: true });
      const away = session.page && !session.panel && !options.front;
      if (away) await commands.leave();
      run();
      if (away) await commands.return();
      return `${rel}: ${ways[0]} done by another program${away ? ", in front meanwhile; the app's window is in front again" : ", behind the app's window"}`;
    },

    async leave() {
      usable();
      await inPage("windowFocus", false);
      await session.settle();
      return "another program is in front now";
    },

    async return() {
      usable();
      await inPage("windowFocus", true);
      await session.settle();
      return "the app's window is in front again";
    },

    async menu({ args }) {
      const choice = args.join(" ").toLowerCase().replace(/[.…]+$/, "").trim();
      const page = usable();
      const item = { search: "search", "find on page": "find-on-page", "find and replace": "find-and-replace", "new page": "new-page", "show or hide sidebar": "sidebar", settings: "settings", "earlier versions": "page-versions", print: "print", "copy as markdown": "copy-markdown", "larger text": "text-larger", "smaller text": "text-smaller", "normal text size": "text-normal", "keyboard shortcuts": "shortcuts", "empty trash": "empty-trash", "clean up unused images": "unused-files" }[choice];
      if (item) {
        await page.evaluate((id) => window.__headless.emit("relievo://menu", id), item);
        await session.settle();
        return `chose ${args.join(" ")}`;
      }
      if (choice === "back" || choice === "forward") {
        await press(choice === "back" ? "Meta+[" : "Meta+]");
        await session.settle();
        return `pressed ${choice === "back" ? "Cmd+[" : "Cmd+]"}`;
      }
      const ask = {
        quit: ["relievo://quit-requested", { system: false }, true],
        "dock quit": ["relievo://quit-requested", { system: true }, true],
        close: ["tauri://close-requested", null, false],
      }[choice];
      if (!ask) throw expected("menu quit | dock quit (the Dock's Quit, a logout) | close (the window) | back | forward | new page | search | find on page | show or hide sidebar | earlier versions | print | copy as markdown | larger text | smaller text | normal text size | keyboard shortcuts | empty trash | clean up unused images");
      return (await session.ask(...ask)) ? "" : "The app is still open.";
    },

    async launch() {
      if (session.page) throw expected("The app is running. `menu quit` or `crash` ends it.");
      await session.launch();
      return "The app is open again.";
    },

    async crash() {
      pageNow();
      await session.crash();
      return "The app was killed: what it hadn't written is lost to it. `launch` starts it again.";
    },

    async reload() {
      session.panel?.answer(null);
      session.panel = null;
      await pageNow().reload();
      await session.ready();
      return "the page is loaded again";
    },

    async console({ args }) {
      const { options } = parse(args, { all: 0 });
      const lines = (options.all ? session.log : session.log.slice(session.told).filter((l) => l.kind !== "info")).map((l) => `${l.at} ${l.kind}: ${l.text}`);
      session.told = session.log.length;
      if (options.all) lines.push(...session.bridge.failures.map((f) => `refused  ${f}`));
      return lines.length ? lines.join("\n") : "nothing new";
    },
  };
  // For the server, not a command: `panelText` isn't listed.
  Object.defineProperty(commands, "panelText", { value: panelText, enumerable: false });
  return commands;
}
