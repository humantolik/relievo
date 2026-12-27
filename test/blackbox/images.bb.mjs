// Pictures added to a page three ways (HANDOFF "What the owner should test
// by hand", 7): the Image block's Upload (the macOS open panel), a drop from
// a Finder window (opened on the second display), and a paste of a PNG on
// the clipboard (the owner's clipboard comes back afterwards, every type).
// FORMAT: a page's images go into `Name/_assets/` (made on first upload; an
// existing folder differing only in letter case is used as it is), named by
// the file-name rules (a taken name gets ` (2)`, a pasted image is
// `Pasted image <yyyyMMddHHmmss>.png`), and linked with a relative path
// starting with `./`, %-encoded. Judged by the bytes (the picture arrives
// byte for byte, nothing else changes), by meaning (the page only gains the
// image), and by real Obsidian (the new embed opens that file).

import { test } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { story, assert, bbTest } from "./lib/story.mjs";
import { settle } from "./lib/check.mjs";
import { makePng, fileSha, openFinderWindow, closeFinderWindow, finderItem, appWindowIds, pictureAdded } from "./lib/media.mjs";
import { newPanel, pickInPanel } from "./lib/panel.mjs";
import { CraftApp, seedPanelFolder } from "./lib/app.mjs";
import { label } from "./lib/driver.mjs";
import { linkBelow } from "./lib/model.mjs";
import { compareMeaning } from "./lib/meaning.mjs";

const read = (s, rel) => readFileSync(join(s.ws, rel), "utf8");
const FILES = {
  "Photos.md": "Photos of the trip.\n\nThe end.\n",
  "Other.md": "Another page.\n",
  "Cased.md": "A page whose assets folder is spelled differently.\n",
};

// A folder outside the workspace for the pictures to come from, removed
// when the test process ends.
const sources = [];
process.on("exit", () => sources.forEach((d) => rmSync(d, { recursive: true, force: true })));
const source = () => {
  const d = join(realpathSync(tmpdir()), "relievo-blackbox-pictures");
  mkdirSync(d, { recursive: true });
  const src = mkdtempSync(join(d, "src-"));
  sources.push(src);
  return src;
};

// The page's assets folder as FORMAT names it, and what's in it.
const assetsOf = (s, page, spelling = "_assets") => join(s.ws, page.replace(/\.md$/, ""), spelling);
const listAssets = (s, page, spelling) => (existsSync(assetsOf(s, page, spelling)) ? readdirSync(assetsOf(s, page, spelling)).filter((n) => !n.startsWith(".")) : []);

// After the picture was added: exactly one new file in the assets folder,
// with the picture's bytes; the page links it as FORMAT says; Obsidian's
// embed opens it; nothing else changed.
async function judgeAdded(s, { page, before, sha, how, spelling = "_assets", name = null, pageBefore, source = null }) {
  await settle(s.ws);
  const now = listAssets(s, page, spelling);
  const added = now.filter((n) => !before.includes(n));
  assert(added.length === 1, `${how}: ${added.length} new files in ${page.replace(/\.md$/, "")}/${spelling}/ (${now.join(", ") || "none"}); the folder holds: ${now.join(", ")}`, "loses data");
  const file = added[0];
  if (name) assert(name.test(file), `${how}: the picture is named "${file}", FORMAT says ${name}`, "cosmetic");
  const rel = `${page.replace(/\.md$/, "")}/${spelling}/${file}`;
  if (fileSha(join(s.ws, rel)) !== sha) {
    // A pasted picture is the clipboard's image, not a file: the app may
    // store it encoded anew. Then it must still be that picture (its size).
    const dims = (f) => execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", f], { encoding: "utf8" }).replace(/^.*\n/, "");
    assert(source && dims(join(s.ws, rel)) === dims(source), `${how}: ${rel} doesn't hold the picture (other bytes${source ? ", other size" : ""})`, "loses data");
    s.log(`${how}: ${rel} holds the picture encoded anew (same size, other bytes)`);
  }
  const text = read(s, page);
  const want = linkBelow(rel.split("/").slice(page.split("/").length - 1).join("/"));
  assert(text.includes(`](${want})`) || text.includes(`](${want} `), `${how}: the page doesn't link the picture as ${want}:\n${text}`, "breaks links");
  // The page may only gain the picture: without the lines that link it, it
  // must mean what it meant (markdown-it), byte for byte elsewhere aside.
  // An empty paragraph (`<br />`) the keystrokes left between two pictures
  // ("/" → Image typed after a picture) isn't what this judges.
  const without = text.split("\n").filter((l) => !l.includes(want) && !(l.trim() === "<br />" && !pageBefore.includes("<br />"))).join("\n");
  const m = compareMeaning(pageBefore, without, { tokens: [...s.checker.tokens.keys()] });
  assert(!m, `${how}: the page changed beyond the new picture: ${JSON.stringify(m)?.slice(0, 400)}\n${text}`, "changes meaning");
  await s.checker.check({ op: how, n: ++s.step }, pictureAdded(page, rel));
  const embeds = (s.checker.links[page] || []).filter((l) => l.kind === "embed" && l.dest === rel);
  assert(embeds.length === 1, `${how}: Obsidian doesn't open ${rel} from the page's embed (its links: ${JSON.stringify(s.checker.links[page])})`, "breaks links");
  return rel;
}

// ---- the three ways in ----

// "/" → Image → the block's "Choose a picture" → the file panel → the file.
// The panel is the app's own Open panel, and must be a sheet on its window
// (checkSheet; since panel-sheets). Only a window of the app's process is
// taken for it, its keys go through the app's frontmost check like every
// other key, and it is driven without the Go-to sheet (lib/panel.mjs): it
// starts in the picture's folder (seedPanelFolder, the test copy's own
// domain), the file is selected by typing the start of its name, and Open
// is pressed through accessibility.
async function uploadThroughImageBlock(s, file) {
  const app = s.app;
  const dir = file.slice(0, file.lastIndexOf("/"));
  const name = file.slice(file.lastIndexOf("/") + 1);
  await seedPanelFolder(app.ax, dir);
  await app.caret("end");
  await app.key("return");
  await app.type("/");
  await sleep(500);
  await app.type("image");
  await sleep(500);
  await app.key("return");
  await sleep(800);
  const upload = () => app.findOne((n) => n.r === "AXStaticText" && label(n) === "Choose a picture" && n.f, "the image block's Choose a picture", 6000);
  const tries = [
    ["a click on Choose a picture", async () => {
      const [x, y, w, h] = (await upload()).f;
      await app.click(x + w / 2, y + h / 2);
    }],
    ["AXPress on Choose a picture", async () => app.press(await upload())],
    ["a click on the picture icon", async () => {
      const [x, y, , h] = (await upload()).f;
      await app.click(x - 50, y + h / 2);
    }],
  ];
  for (const [how, act] of tries) {
    const before = await appWindowIds(app);
    try {
      await act();
    } catch (e) {
      s.log(`upload: ${how} failed: ${e.message}`);
      continue;
    }
    const panel = await newPanel(app, before, 6000);
    if (panel) {
      s.log(`upload: ${how} opened the app's panel "${panel.name}" (layer ${panel.layer}) at ${panel.f}`);
      await pickInPanel(app, panel, { dir, name, what: "the file panel" });
      await sleep(1000);
      await app.ensureFront();
      return how;
    }
    const fresh = ((await app.ax.send({ op: "windows" })).windows || []).filter((w) => !before.has(w.id)).map((w) => `${w.owner} "${w.name}" layer ${w.layer} [${w.f}]`);
    s.log(`upload: ${how} opened no panel; front: ${JSON.stringify(await app.ax.send({ op: "front" }))}; new windows: ${JSON.stringify(fresh)}`);
    await app.screenshot(join(s.root, `upload-${how.replace(/\W+/g, "-")}.png`));
  }
  throw new Error("no way to open the file panel from the image block (a click on Choose a picture, AXPress, a click on its icon)");
}

// At the end of the page's last line (no empty line first: an empty
// paragraph is saved as `<br />`, which isn't what this story is about).
async function pasteImage(s, file) {
  const app = s.app;
  await app.caret("end");
  const saved = await app.ax.send({ op: "clipsave" });
  if (!saved.ok) throw new Error("couldn't keep the owner's clipboard");
  try {
    const r = await app.ax.send({ op: "clipimage", path: file });
    if (!r.ok) throw new Error("couldn't put the PNG on the clipboard");
    await app.key("v", ["cmd"]);
    await sleep(1500);
  } finally {
    const back = await app.ax.send({ op: "cliprestore" });
    if (!back.ok) throw new Error("the owner's clipboard couldn't be put back");
  }
}

// A Finder window on the second display, right of the app's window; the
// file dragged from it onto the page below its last line.
async function dropFromFinder(s, file) {
  const app = s.app;
  const win = (await app.ax.send({ op: "windows", pid: app.pid })).windows.filter((w) => w.layer === 0).sort((a, b) => b.f[2] * b.f[3] - a.f[2] * a.f[3])[0];
  // Below the app's window, on the second display, where the pointer can
  // reach (RELIEVO_BLACKBOX_FINDER_AT="x1,y1,x2,y2" to choose).
  const [wx, wy, , wh] = win.f;
  const at = /^(\d+),(\d+),(\d+),(\d+)$/.exec(process.env.RELIEVO_BLACKBOX_FINDER_AT ?? "");
  const left = wx + 260;
  const bounds = at ? at.slice(1).map(Number) : [left, wy + wh + 30, left + 520, wy + wh + 350];
  const dir = file.slice(0, file.lastIndexOf("/"));
  const name = file.slice(file.lastIndexOf("/") + 1);
  const id = openFinderWindow(dir, bounds);
  try {
    await sleep(800);
    const from = await finderItem(app.ax, name, bounds);
    const e = await app.editor();
    const texts = CraftApp.find(e, (n) => n.r === "AXStaticText" && n.f && n.f[3] > 0);
    const last = texts[texts.length - 1];
    const to = { x: last.f[0] + 40, y: last.f[1] + last.f[3] + 6 };
    await app.checkMouse();
    await app.ax.send({ op: "dragpath", points: [[from.x, from.y], [from.x + 30, from.y + 5], [to.x, to.y]], holdMs: 400, steps: 25, stepMs: 12, pauseMs: 600 });
    await sleep(1500);
  } finally {
    closeFinderWindow(id);
  }
  await app.ensureFront();
}

// ---- the stories ----

bbTest(test, "upload a picture through the Image block: it goes into the page's _assets, byte for byte, linked as ./Page/_assets/…, and Obsidian shows it", async () => {
  const src = source();
  const file = join(src, "trip photo.png");
  const sha = makePng(file, { token: "qzupl1x", seed: 11 });
  await story("image-upload", { files: { "Photos.md": FILES["Photos.md"], "Other.md": FILES["Other.md"] } }, async (s) => {
    await s.act({ op: "open", page: "Photos.md" });
    const pageBefore = read(s, "Photos.md");
    await uploadThroughImageBlock(s, file);
    await judgeAdded(s, { page: "Photos.md", before: [], sha, how: "upload", name: /^trip photo\.png$/, pageBefore });
  });
});

bbTest(test, "upload two pictures with the same name: the second is `name (2).png`, the first stays as it was", async () => {
  const a = source();
  const b = source();
  const sha1 = makePng(join(a, "photo.png"), { token: "qzupl2x", seed: 21 });
  const sha2 = makePng(join(b, "photo.png"), { token: "qzupl3x", seed: 22 });
  await story("image-upload-twice", { files: { "Photos.md": FILES["Photos.md"] } }, async (s) => {
    await s.act({ op: "open", page: "Photos.md" });
    let pageBefore = read(s, "Photos.md");
    await uploadThroughImageBlock(s, join(a, "photo.png"));
    await judgeAdded(s, { page: "Photos.md", before: [], sha: sha1, how: "upload 1", name: /^photo\.png$/, pageBefore });
    pageBefore = read(s, "Photos.md");
    await uploadThroughImageBlock(s, join(b, "photo.png"));
    await judgeAdded(s, { page: "Photos.md", before: ["photo.png"], sha: sha2, how: "upload 2", name: /^photo \(2\)\.png$/, pageBefore });
    assert(fileSha(join(s.ws, "Photos/_assets/photo.png")) === sha1, "the first photo.png was overwritten", "loses data");
  });
});

bbTest(test, "upload pictures whose names FORMAT changes: `nul.png` → `nul_.png`, `a?b*c.png` → `abc.png`", async () => {
  const a = source();
  const sha1 = makePng(join(a, "nul.png"), { token: "qzupl4x", seed: 31 });
  const sha2 = makePng(join(a, "a?b*c.png"), { token: "qzupl5x", seed: 32 });
  await story("image-upload-names", { files: { "Photos.md": FILES["Photos.md"] } }, async (s) => {
    await s.act({ op: "open", page: "Photos.md" });
    let pageBefore = read(s, "Photos.md");
    await uploadThroughImageBlock(s, join(a, "nul.png"));
    await judgeAdded(s, { page: "Photos.md", before: [], sha: sha1, how: "upload nul.png", name: /^nul_\.png$/, pageBefore });
    const was = listAssets(s, "Photos.md");
    pageBefore = read(s, "Photos.md");
    await uploadThroughImageBlock(s, join(a, "a?b*c.png"));
    await judgeAdded(s, { page: "Photos.md", before: was, sha: sha2, how: "upload a?b*c.png", name: /^abc\.png$/, pageBefore });
  });
});

bbTest(test, "upload into a page whose assets folder is spelled `_Assets`: that folder is used as it is", async () => {
  const a = source();
  const sha = makePng(join(a, "new.png"), { token: "qzupl6x", seed: 41 });
  makePng(join(a, "old.png"), { token: "qzold1x", seed: 42 });
  const files = { "Cased.md": FILES["Cased.md"], "Cased/_Assets/old.png": readFileSync(join(a, "old.png")) };
  await story("image-upload-cased", { files }, async (s) => {
    await s.act({ op: "open", page: "Cased.md" });
    const pageBefore = read(s, "Cased.md");
    await uploadThroughImageBlock(s, join(a, "new.png"));
    // On this Mac's case-insensitive volume a second `_assets` can't sit
    // next to `_Assets`; what can go wrong is the folder respelled, or the
    // link spelled `_assets` (judged below), which a case-sensitive disk
    // or another program would read as another folder.
    const folders = readdirSync(join(s.ws, "Cased")).filter((n) => n.toLowerCase() === "_assets");
    assert(JSON.stringify(folders) === JSON.stringify(["_Assets"]), `the assets folder is now ${JSON.stringify(folders)}, it was _Assets`, "breaks links");
    await judgeAdded(s, { page: "Cased.md", before: ["old.png"], sha, how: "upload", spelling: "_Assets", name: /^new\.png$/, pageBefore });
  });
});

bbTest(test, "drop a picture from a Finder window onto the page: it goes into the page's _assets, byte for byte, linked, and Obsidian shows it", async () => {
  const src = source();
  const file = join(src, "dropped picture.png");
  const sha = makePng(file, { token: "qzdrp1x", seed: 51 });
  await story("image-drop", { files: { "Photos.md": FILES["Photos.md"], "Other.md": FILES["Other.md"] } }, async (s) => {
    await s.act({ op: "open", page: "Photos.md" });
    const pageBefore = read(s, "Photos.md");
    await dropFromFinder(s, file);
    await judgeAdded(s, { page: "Photos.md", before: [], sha, how: "drop from Finder", name: /^dropped picture\.png$/, pageBefore });
    assert(fileSha(file) === sha && existsSync(file), "the dropped file in Finder's folder changed or moved", "loses data");
  });
});

bbTest(test, "paste a PNG from the clipboard: it's saved as `Pasted image <time>.png` in the page's _assets, linked, and Obsidian shows it", async () => {
  const src = source();
  const file = join(src, "clip.png");
  const sha = makePng(file, { token: "qzpst1x", seed: 61 });
  await story("image-paste", { files: { "Photos.md": FILES["Photos.md"], "Other.md": FILES["Other.md"] } }, async (s) => {
    await s.act({ op: "open", page: "Photos.md" });
    const pageBefore = read(s, "Photos.md");
    await pasteImage(s, file);
    await judgeAdded(s, { page: "Photos.md", before: [], sha, how: "paste", name: /^Pasted image \d{14}\.png$/, pageBefore, source: file });
  });
});

