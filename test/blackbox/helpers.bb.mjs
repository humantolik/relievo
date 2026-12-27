// The new stories' own judges, checked without the app (no window, no
// mouse): FORMAT's sidebar order, the drag oracle, the link encoding, and
// the test pictures. If one of these is wrong, the drag and image stories
// prove nothing.

import { test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatOrder, linkBelow, reorderExpect } from "./lib/model.mjs";
import { lineBag, bagDiff, judgeBlockDrag, DRAG_PAGE, DRAGGED } from "./lib/blocks.mjs";
import { makePng, fileSha, pictureAdded } from "./lib/media.mjs";
import { newPanel, pickInPanel, typeToSelectPrefix } from "./lib/panel.mjs";
import { Checker } from "./lib/check.mjs";
import { compareMeaning } from "./lib/meaning.mjs";
import { NotFrontmost, presetWorkspace, panelSeedCommands, topLevelTitles, openedProblem } from "./lib/app.mjs";
import { forgetTestCaches } from "./lib/cleanup.mjs";

const ws = (files) => {
  const root = mkdtempSync(join(tmpdir(), "relievo-helpers-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
};

test("FORMAT order: order: entries first (NFC, then letter case), unknown names skipped, the rest alphabetically", () => {
  const root = ws({
    "P.md": "---\norder:\n  - gamma   # by hand\n  - Gone\n  - 2024\n---\n",
    "P/Alpha.md": "",
    "P/Gamma.md": "",
    "P/2024.md": "",
    "P/Beta.md": "",
    "P/Folder only/x.md": "",
    "P/_assets/a.png": "",
    "P/.hidden.md": "",
    "Top.md": "",
    "Another.md": "",
  });
  try {
    expect(formatOrder(root, "P")).toEqual(["Gamma", "2024", "Alpha", "Beta", "Folder only"]);
    expect(formatOrder(root, "")).toEqual(["Another", "P", "Top"]);
    writeFileSync(join(root, ".notebook-root.md"), "---\norder:\n  - Top\n---\n");
    expect(formatOrder(root, "")).toEqual(["Top", "Another", "P"]);
    // A non-list order: is ignored.
    writeFileSync(join(root, "P.md"), "---\norder: Beta, Alpha\n---\n");
    expect(formatOrder(root, "P")[0]).toBe("2024");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the drag oracle: a reorder keeps the bag of lines; a lost or changed line is seen", () => {
  const before = "A.\n\nB.\n\n- one\n- two\n";
  const moved = "B.\n\nA.\n\n- two\n- one\n";
  expect(bagDiff(lineBag(before), lineBag(moved))).toEqual({ lost: [], gained: [] });
  expect(bagDiff(lineBag(before), lineBag("B.\n\n- two\n- one\n")).lost).toEqual(["A."]);
  expect(bagDiff(lineBag(before), lineBag("B.\n\nA.\n\n* two\n- one\n")).gained).toEqual(["* two"]);
});

test("the drag oracle: the page must mean what the drop asked for: joined paragraphs, a loosened list or a glued image are seen", () => {
  // What the app wrote in the night-2 runs (RESULTS.md): the same lines, in
  // the new order, with the blank lines where they were.
  for (const want of Object.values(DRAGGED)) expect(judgeBlockDrag(DRAG_PAGE, want, want)).toEqual([]);
  const what = (f) => f.map((x) => `${x.harm}: ${x.what}`).join("\n");
  // The review's probes (2026-12-01): each kept every line and the order.
  const merged = DRAGGED.paragraph.replace("Second paragraph beta.\n\n", "Second paragraph beta.\n");
  expect(what(judgeBlockDrag(DRAG_PAGE, merged, DRAGGED.paragraph))).toMatch(/changes meaning: .*isn't the page the drop asked for/);
  const loose = DRAGGED.listItem.replace("- item three\n", "- item three\n\n");
  expect(what(judgeBlockDrag(DRAG_PAGE, loose, DRAGGED.listItem))).toMatch(/changes meaning/);
  const glued = DRAGGED.image.replace("![pic](./pic.png)\n\n", "![pic](./pic.png)\n");
  expect(what(judgeBlockDrag(DRAG_PAGE, glued, DRAGGED.image))).toMatch(/changes meaning/);
  // A lost line, and a line in other bytes, still count first.
  expect(what(judgeBlockDrag(DRAG_PAGE, DRAGGED.paragraph.replace("Last paragraph gamma.\n", ""), DRAGGED.paragraph))).toMatch(/loses data/);
  expect(what(judgeBlockDrag(DRAG_PAGE, DRAGGED.listItem.replace("- item one", "* item one"), DRAGGED.listItem))).toMatch(/lines changed/);
  // The right lines dropped in the wrong place.
  expect(what(judgeBlockDrag(DRAG_PAGE, DRAG_PAGE, DRAGGED.paragraph))).toMatch(/changes meaning/);
});

test("FORMAT link encoding: space and ( ) %-encoded, letters in any script bare", () => {
  expect(linkBelow("Photos/_assets/trip photo (2).png")).toBe("./Photos/_assets/trip%20photo%20%282%29.png");
  expect(linkBelow("Нотатки/_assets/знімок.png")).toBe("./Нотатки/_assets/знімок.png");
  expect(linkBelow("A/_assets/Pasted image 20261201030000.png")).toBe("./A/_assets/Pasted%20image%2020261201030000.png");
});

test("the test pictures are valid PNGs, and no two share their bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "relievo-helpers-"));
  try {
    const a = makePng(join(root, "a.png"), { token: "qza", seed: 1 });
    const b = makePng(join(root, "b.png"), { token: "qzb", seed: 1 });
    expect(a).not.toBe(b);
    expect(fileSha(join(root, "a.png"))).toBe(a);
    const info = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", join(root, "a.png")], { encoding: "utf8" });
    expect(info).toMatch(/pixelWidth: 96/);
    expect(info).toMatch(/pixelHeight: 64/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the meaning oracle: a link rewritten inside a highlight or a callout title follows a rename; other changes there still count", () => {
  const before = "Some ==merged through [[Old#Part|its part]]== text.\n\n> [!tip] See [[Old]] and [x](./Old.md)\n> body\n";
  const after = "Some ==merged through [[New#Part|its part]]== text.\n\n> [!tip] See [[New]] and [x](./New.md)\n> body\n";
  expect(compareMeaning(before, after, { maskLinks: true })).toBe(null);
  expect(compareMeaning(before, after, {})).not.toBe(null);
  expect(compareMeaning(before, after.replace("merged", "lost"), { maskLinks: true })).not.toBe(null);
  expect(compareMeaning(before, after.replace("[!tip]", "[!note]"), { maskLinks: true })).not.toBe(null);
});

// A stand-in for CraftApp around the open panel, shaped as the real one
// was seen (2026-12-01): a sheet with a "Where:" pop-up naming the folder
// it shows and an Open button; the list with the keyboard focus (the
// column view's column, entries AXGroup → AXTextField) is the parent's,
// with the folder selected, until a typed prefix selects an entry of the
// folder (type-to-select: the first name, in order, the text starts).
// Every key and typed text is recorded, and nothing reaches a real
// keyboard. `keyError` makes the app's own frontmost check fail (what
// CraftApp.key and .type throw when another app is in front).
function fakePanelApp({ windows = () => [win(1, 42, 0), win(8, 42)], where = "src", parent = ["src"], shown = [], keyError = null, onOpen = () => {} } = {}) {
  const sent = [];
  const keys = [];
  const pressed = [];
  let selected = null;
  let open = true;
  const entry = (n) => ({ r: "AXGroup", c: [{ r: "AXImage" }, { r: "AXTextField", v: n, ...(n === selected ? { sel: true } : {}) }] });
  const tree = () => ({
    r: "AXApplication",
    c: [{ r: "AXWindow", c: [{ r: "AXSheet", c: [{ r: "AXPopUpButton", t: "Where:", v: where }, { r: "AXButton", t: "Cancel" }, { r: "AXButton", t: "Open" }] }] }],
  });
  const focused = () => {
    const list = selected === null ? parent : shown;
    const sel = selected === null ? where : selected;
    return { ok: true, el: { r: "AXList", c: [{ r: "AXGroup", c: [{ r: "AXStaticText", v: "Today" }] }, ...list.map(entry)] }, selected: list.includes(sel) ? [entry(sel)] : [] };
  };
  const app = {
    pid: 42,
    ax: {
      send: async (cmd) => {
        sent.push(cmd);
        if (cmd.op === "windows") return { ok: true, windows: windows().filter((w) => (cmd.pid === undefined || w.pid === cmd.pid) && (w.id !== 8 || open)) };
        if (cmd.op === "focused") return focused();
        return { ok: true };
      },
    },
    async panelUp(panel) {
      return open && windows().some((w) => w.id === panel.id);
    },
    async tree() {
      return open ? tree() : { r: "AXApplication" };
    },
    async key(k, flags = []) {
      keys.push([k, flags]);
      if (keyError) throw keyError(k);
      if (k === "escape") open = false;
    },
    async type(text) {
      keys.push(["type", text]);
      if (keyError) throw keyError("type");
      selected = [...shown].sort().find((n) => n.toLowerCase().startsWith(text.toLowerCase())) ?? selected;
    },
    async press(node) {
      pressed.push(node.t);
      if (node.t === "Open") {
        onOpen(selected);
        open = false;
      }
    },
    async checkSheet() {},
  };
  return { app, sent, keys, pressed };
}
const win = (id, pid, layer = 8) => ({ id, pid, owner: pid === 42 ? "Relievo" : "Other", name: "", layer, f: [0, 0, 880, 450] });
const noWait = { wait: async () => {} };
const REPO = fileURLToPath(new URL("../..", import.meta.url));
const scratch = (names) => {
  const dir = join(mkdtempSync(join(tmpdir(), "relievo-helpers-panel-")), "src");
  mkdirSync(dir);
  for (const n of names) writeFileSync(join(dir, n), "x");
  return dir;
};
const scrap = (dir) => rmSync(join(dir, ".."), { recursive: true, force: true });

test("the open panel: a window of another process is never taken for it", async () => {
  let ws = [win(1, 42, 0), win(7, 99, 0)];
  const { app } = fakePanelApp({ windows: () => ws });
  expect(await newPanel(app, new Set([1]), 300)).toBe(null);
  ws = [...ws, win(8, 42)];
  expect((await newPanel(app, new Set([1]), 300))?.id).toBe(8);
});

test("the open panel: only letters and digits are typed, never / ~ or a space (the Go-to sheet, Quick Look), and only a prefix no other shown name has", () => {
  expect(typeToSelectPrefix("trip photo.png", ["trip photo.png", "other.png"])).toBe("trip");
  expect(typeToSelectPrefix("a?b*c.png", ["a?b*c.png", "nul.png"])).toBe("a");
  expect(typeToSelectPrefix("picked folder", ["home", "picked folder", "workspace"])).toBe("picked");
  expect(typeToSelectPrefix("photo.png", ["photo.png", "photos.png"])).toBe(null);
  expect(typeToSelectPrefix("~notes", ["~notes"])).toBe(null);
  expect(typeToSelectPrefix("/x", ["/x"])).toBe(null);
  expect(typeToSelectPrefix(" x", [" x"])).toBe(null);
  for (const name of ["trip photo.png", "a?b*c.png", "nul.png", "Ünïcödé.png", "picked folder", "2026 plan"]) {
    const p = typeToSelectPrefix(name, [name]);
    if (p !== null) expect(p).toMatch(/^[A-Za-z0-9]+$/);
  }
});

test("the open panel: the name's start is typed through the app's own checks, the one entry selected, Open pressed through accessibility; no Go-to sheet", async () => {
  const dir = scratch(["trip photo.png", "other.png"]);
  try {
    let opened = null;
    const { app, sent, keys, pressed } = fakePanelApp({ shown: ["other.png", "trip photo.png"], onOpen: (n) => (opened = n) });
    await pickInPanel(app, win(8, 42), { dir, name: "trip photo.png", ...noWait });
    expect(keys).toEqual([["type", "trip"]]);
    expect(pressed).toEqual(["Open"]);
    expect(opened).toBe("trip photo.png");
    // Nothing went to the keyboard around the app's checks.
    expect(sent.filter((c) => c.op === "key" || c.op === "type")).toEqual([]);
  } finally {
    scrap(dir);
  }
});

test("the open panel: a panel showing another folder gets no typing, only Escape, and fails", async () => {
  const dir = scratch(["trip photo.png"]);
  try {
    const { app, keys, pressed } = fakePanelApp({ where: "Documents", shown: ["trip photo.png"] });
    await expect(pickInPanel(app, win(8, 42), { dir, name: "trip photo.png", ...noWait })).rejects.toThrow(/doesn't show .* it shows "Documents"/);
    expect(keys).toEqual([["escape", []]]);
    expect(pressed).toEqual([]);
  } finally {
    scrap(dir);
  }
});

test("the open panel: a list that isn't the folder's (a name it doesn't hold), or without the wanted entry, is never opened", async () => {
  const dir = scratch(["trip photo.png"]);
  try {
    // Another folder of the same name: it shows a name this one doesn't hold.
    const other = fakePanelApp({ shown: ["Notes", "trip photo.png"] });
    await expect(pickInPanel(other.app, win(8, 42), { dir, name: "trip photo.png", ...noWait })).rejects.toThrow(/after typing "trip" the list shows/);
    expect(other.keys).toEqual([["type", "trip"], ["escape", []]]);
    expect(other.pressed).toEqual([]);
    const missing = fakePanelApp({ shown: ["other.png"] });
    await expect(pickInPanel(missing.app, win(8, 42), { dir, name: "trip photo.png", ...noWait })).rejects.toThrow(/after typing/);
    expect(missing.pressed).toEqual([]);
    expect(missing.keys.at(-1)).toEqual(["escape", []]);
  } finally {
    scrap(dir);
  }
});

test("the open panel: typing that selects another entry, or none, is never opened", async () => {
  const dir = scratch(["trip photo.png", "other.png"]);
  try {
    // Typing that changes nothing: the parent's list, the folder selected.
    const { app, keys, pressed } = fakePanelApp({ shown: ["other.png", "trip photo.png"] });
    app.type = async (text) => keys.push(["type", text]);
    await expect(pickInPanel(app, win(8, 42), { dir, name: "trip photo.png", ...noWait })).rejects.toThrow(/with \["src"\] selected, not "trip photo.png"/);
    expect(pressed).toEqual([]);
    expect(keys.at(-1)).toEqual(["escape", []]);
    // Typing that selects another entry of the folder.
    const wrong = fakePanelApp({ shown: ["other.png", "trip photo.png"] });
    const typeOther = wrong.app.type;
    wrong.app.type = async () => typeOther("other");
    await expect(pickInPanel(wrong.app, win(8, 42), { dir, name: "trip photo.png", ...noWait })).rejects.toThrow(/with \["other.png"\] selected/);
    expect(wrong.pressed).toEqual([]);
  } finally {
    scrap(dir);
  }
});

test("the open panel: once the app isn't frontmost, nothing more is sent, not even Escape; a panel gone gets nothing", async () => {
  const dir = scratch(["a.png"]);
  try {
    const { app, keys, pressed } = fakePanelApp({ shown: ["a.png"], keyError: () => new NotFrontmost("another app is in front") });
    await expect(pickInPanel(app, win(8, 42), { dir, name: "a.png", ...noWait })).rejects.toThrow(NotFrontmost);
    expect(keys).toEqual([["type", "a"]]);
    expect(pressed).toEqual([]);
    const gone = fakePanelApp({ windows: () => [win(1, 42, 0)], shown: ["a.png"] });
    await expect(pickInPanel(gone.app, win(8, 42), { dir, name: "a.png", ...noWait })).rejects.toThrow(/isn't open/);
    expect(gone.keys).toEqual([]);
  } finally {
    scrap(dir);
  }
});

test("the harnesses never use the Go-to sheet or write com.apple.finder: no Cmd+Shift+G, no such domain in their code", () => {
  const files = [];
  const walkDir = (d) => {
    for (const n of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, n.name);
      if (n.isDirectory()) walkDir(p);
      else if (/\.(mjs|js|ts|swift|sh)$/.test(n.name)) files.push(p);
    }
  };
  for (const d of ["test/blackbox", "test/e2e"]) walkDir(join(REPO, d));
  expect(files.length).toBeGreaterThan(20);
  const offenders = [];
  for (const f of files) {
    if (f.endsWith("helpers.bb.mjs")) continue; // this test names what it looks for
    // Code only: comments say why these are never used.
    const code = readFileSync(f, "utf8")
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*|#)/.test(l))
      .join("\n");
    if (/["']g["']\s*,\s*\[\s*["']cmd["']\s*,\s*["']shift["']\s*\]|["']g["']\s*,\s*\[\s*["']shift["']\s*,\s*["']cmd["']\s*\]|KEY\.g\b|com\.apple\.finder/.test(code)) offenders.push(f);
  }
  expect(offenders).toEqual([]);
});

test("the session's start: the settings go under the session's own HOME only, naming its workspace", () => {
  const root = mkdtempSync(join(tmpdir(), "relievo-helpers-preset-"));
  try {
    for (const d of ["home", "workspace"]) mkdirSync(join(root, d));
    const file = presetWorkspace({ root, home: join(root, "home"), workspace: join(root, "workspace") });
    expect(file).toBe(join(realpathSync(root), "home/Library/Application Support/io.github.humantolik.relievo/settings.json"));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ workspace: join(realpathSync(root), "workspace") });
    const elsewhere = mkdtempSync(join(tmpdir(), "relievo-helpers-elsewhere-"));
    try {
      expect(() => presetWorkspace({ root, home: elsewhere, workspace: join(root, "workspace") })).toThrow(/isn't inside/);
      expect(() => presetWorkspace({ root, home: join(root, "home"), workspace: elsewhere })).toThrow(/isn't inside/);
      expect(() => presetWorkspace({ root, home: root, workspace: join(root, "workspace") })).toThrow(/isn't inside/);
      expect(existsSync(join(elsewhere, "Library"))).toBe(false);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the session's start: a sidebar showing another workspace, or nothing, stops it; the workspace's own rows pass", () => {
  const root = mkdtempSync(join(tmpdir(), "relievo-helpers-opened-"));
  try {
    mkdirSync(join(root, "Projects"));
    writeFileSync(join(root, "Note.md"), "A note.\n");
    writeFileSync(join(root, "Titled.md"), "---\ntitle: Titled\n---\nText.\n");
    // A name stored decomposed (NFD), shown composed.
    writeFileSync(join(root, "Нотатки й.md".normalize("NFD")), "Text.\n");
    writeFileSync(join(root, ".notebook-root.md"), "---\norder:\n  - Note\n---\n");
    const want = topLevelTitles(root);
    expect(openedProblem(want, ["Note", "Projects", "Titled", "Нотатки й"])).toBe(null);
    expect(openedProblem(want, ["Note"])).toBe(null);
    // The owner's own notes (another workspace): stopped.
    expect(openedProblem(want, ["Note", "Journal", "Inbox"])).toMatch(/shows \["Journal","Inbox"\]/);
    // Nothing listed although the folder holds pages.
    expect(openedProblem(want, [])).toMatch(/lists nothing/);
    // An empty folder: nothing to list is right.
    expect(openedProblem(new Set(), [])).toBe(null);
    expect(openedProblem(new Set(), ["Journal"])).toMatch(/Journal/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("where the panel starts is written only into the test copy's own domain", () => {
  const cmds = panelSeedCommands("/private/tmp/x", "626f6f6b");
  expect(cmds.length).toBeGreaterThan(0);
  for (const c of cmds) {
    expect(c[0]).toBe("write");
    expect(c[1]).toBe("io.github.humantolik.relievo.blackbox");
  }
  expect(() => panelSeedCommands("relative/x", "00")).toThrow();
});

const harms = (found) => found.map((f) => `${f.harm}: ${f.what}`).join("\n");

test("the picture judge: the one picture is the only new file allowed; a stray copy or a new page is reported", async () => {
  const root = ws({ "Photos.md": "Photos of the trip.\n", "Other.md": "Another page.\n" });
  try {
    const c = new Checker(root);
    c.start();
    mkdirSync(join(root, "Photos/_assets"), { recursive: true });
    writeFileSync(join(root, "Photos/_assets/clip.png"), "png 1");
    writeFileSync(join(root, "Photos.md"), "Photos of the trip.\n![](./Photos/_assets/clip.png)\n");
    expect(harms(await c.check({ op: "paste", n: 1 }, pictureAdded("Photos.md", "Photos/_assets/clip.png")))).toBe("");
    // The review's probe: the right picture, plus a second copy in a root
    // _assets/ and an empty page.
    writeFileSync(join(root, "Photos/_assets/clip (2).png"), "png 2");
    mkdirSync(join(root, "_assets"));
    writeFileSync(join(root, "_assets/clip.png"), "png 2");
    writeFileSync(join(root, "Untitled.md"), "");
    const f = harms(await c.check({ op: "paste", n: 2 }, pictureAdded("Photos.md", "Photos/_assets/clip (2).png")));
    expect(f).toMatch(/new file "_assets\/clip.png"/);
    expect(f).toMatch(/new file "Untitled.md"/);
    expect(f).not.toMatch(/clip \(2\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A move done by hand: each [old, new] pair whose old path is still there
// is renamed, in order (a folder takes its files along); the moves map has
// every pair, as the stories make it (every file and folder of the subtree).
function moveByHand(root, pairs) {
  for (const [a, b] of pairs) {
    if (!existsSync(join(root, a))) continue;
    mkdirSync(join(root, b, ".."), { recursive: true });
    renameSync(join(root, a), join(root, b));
  }
  return new Map(pairs);
}
const MOVE = { rewriteLinks: true, ownedKeys: ["title", "order"], order: true, trashFollows: true };

test("HTML links during a move: a rewritten href or src must point where it pointed; one sent elsewhere is reported", async () => {
  // The review's probe: Target.md moved into Hub; Linker.md links it in HTML.
  const files = { "Target.md": "The target.\n", "Target/pic.png": "png", "Hub.md": "Hub.\n", "Linker.md": 'See <a href="Target.md">the target</a> and <img src="Target/pic.png">.\n' };
  const pairs = [["Target.md", "Hub/Target.md"], ["Target", "Hub/Target"], ["Target/pic.png", "Hub/Target/pic.png"]];
  for (const [linker, bad] of [
    ['See <a href="./Hub/Target.md">the target</a> and <img src="./Hub/Target/pic.png">.\n', null],
    ['See <a href="Nowhere/Gone.md">the target</a> and <img src="./Hub/Target/pic.png">.\n', /breaks links: an HTML link in "Linker.md" pointed at "Hub\/Target.md", now at "Nowhere\/Gone.md"/],
    ['See <a href="./Hub/Target.md">the target</a> and <img src="../elsewhere.png">.\n', /breaks links: an HTML link in "Linker.md" pointed at "Hub\/Target\/pic.png"/],
  ]) {
    const root = ws(files);
    try {
      const c = new Checker(root);
      c.start();
      const moves = moveByHand(root, pairs);
      writeFileSync(join(root, "Linker.md"), linker);
      const f = harms(await c.check({ op: "move", n: 1 }, { ...MOVE, moves }));
      if (bad) expect(f).toMatch(bad);
      else expect(f).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // Campaign 3001 step 134: the moved page's own `href="**"` (a target that
  // never existed) rebased so it points where it pointed: no finding; one
  // level off: reported.
  const page = "Spec/CM/Emphasis and strong emphasis/Example 1.md";
  for (const [href, bad] of [["../../Emphasis%20and%20strong%20emphasis/**", false], ["../Emphasis%20and%20strong%20emphasis/**", true], ["**", false]]) {
    const root = ws({ [page]: '**<a href="**">\n', "Spec/CM/Tabs/Q3.md": "Q3.\n" });
    try {
      const c = new Checker(root);
      c.start();
      const moves = moveByHand(root, [[page, "Spec/CM/Tabs/Q3/Example 1.md"]]);
      writeFileSync(join(root, "Spec/CM/Tabs/Q3/Example 1.md"), `**<a href="${href}">\n`);
      const f = harms(await c.check({ op: "move", n: 1 }, { ...MOVE, moves }));
      if (bad) expect(f).toMatch(/breaks links: an HTML link in "Spec\/CM\/Tabs\/Q3\/Example 1.md"/);
      else expect(f).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("sidebar reorders: only the parent's order: may change; order: written into another page is reported", async () => {
  const files = {
    "Apple.md": "Apple.\n",
    "Banana.md": "Banana page.\n",
    "Cherry.md": "Cherry.\n",
    "Parent.md": "---\nstatus: keep me\norder:\n  - Gamma   # first, by hand\n  - Alpha\n---\nParent page.\n",
    "Parent/Alpha.md": "Alpha.\n",
    "Parent/Beta.md": "Beta.\n",
    "Parent/Gamma.md": "Gamma.\n",
  };
  const stray = '---\norder:\n  - "Cherry"\n  - "Apple"\n---\nBanana page.\n';
  let root = ws(files);
  try {
    // The top level: .notebook-root.md is where the order goes.
    const c = new Checker(root);
    c.start();
    writeFileSync(join(root, ".notebook-root.md"), '---\norder:\n  - "Cherry"\n  - "Apple"\n---\n');
    expect(harms(await c.check({ op: "drag", n: 1 }, reorderExpect(null)))).toBe("");
    // The review's probe: Banana.md gains an order: too.
    writeFileSync(join(root, "Banana.md"), stray);
    expect(harms(await c.check({ op: "drag", n: 2 }, reorderExpect(null)))).toMatch(/changes meaning: the meaning of "Banana.md" changed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  root = ws(files);
  try {
    // A parent's children: only Parent.md's order: changes.
    const c = new Checker(root);
    c.start();
    writeFileSync(join(root, "Parent.md"), files["Parent.md"].replace("order:\n", 'order:\n  - "Beta"\n'));
    expect(harms(await c.check({ op: "drag", n: 1 }, reorderExpect("Parent.md")))).toBe("");
    writeFileSync(join(root, "Banana.md"), stray);
    writeFileSync(join(root, ".notebook-root.md"), '---\norder:\n  - "Cherry"\n---\n');
    const f = harms(await c.check({ op: "drag", n: 2 }, reorderExpect("Parent.md")));
    expect(f).toMatch(/the meaning of "Banana.md" changed/);
    expect(f).toMatch(/.notebook-root.md written by drag/);
    // Parent.md's body changing is still a change of meaning.
    writeFileSync(join(root, "Parent.md"), files["Parent.md"].replace("Parent page.", "Parent page!"));
    expect(harms(await c.check({ op: "drag", n: 3 }, reorderExpect("Parent.md")))).toMatch(/the meaning of "Parent.md" changed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The test copy's own data in Library, by exact path (lib/cleanup.mjs).
test("the test copy's own folders in Library (WebKit, Caches, …) are removed; the installed app's stay", () => {
  const home = mkdtempSync(join(tmpdir(), "relievo-helpers-home-"));
  const mk = (rel) => {
    mkdirSync(join(home, rel), { recursive: true });
    writeFileSync(join(home, rel, "x"), "x");
  };
  const ours = ["Library/WebKit/io.github.humantolik.relievo.blackbox", "Library/Caches/io.github.humantolik.relievo.blackbox", "Library/HTTPStorages/io.github.humantolik.relievo.blackbox", "Library/Saved Application State/io.github.humantolik.relievo.blackbox.savedState"];
  const theirs = ["Library/WebKit/io.github.humantolik.relievo", "Library/Caches/io.github.humantolik.relievo", "Library/Caches/io.github.humantolik.relievo.blackbox-other", "Library/Application Support/io.github.humantolik.relievo"];
  try {
    for (const rel of [...ours, ...theirs]) mk(rel);
    forgetTestCaches({ home });
    for (const rel of ours) expect(existsSync(join(home, rel)), rel).toBe(false);
    for (const rel of theirs) expect(existsSync(join(home, rel, "x")), rel).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
