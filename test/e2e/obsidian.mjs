// What real Obsidian does with the links the app writes. Starts the installed
// Obsidian with a temp profile and a temp vault (the person's own vaults and
// settings aren't touched) and drives it through its debug port, so no mouse is
// involved; its window shows for about a minute. Quit Obsidian first if a check
// should use the installed version: a temp profile may download a newer one for
// its next start, inside the temp folder.
//
//   pnpm e2e:obsidian
//
// Each row states what the app relies on, or a fact it has to work around.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deflateSync } from "node:zlib";

const BINARY = "/Applications/Obsidian.app/Contents/MacOS/Obsidian";
const PORT = 9333;
const WORK = mkdtempSync(path.join(tmpdir(), "relievo-obsidian-"));
const VAULT = path.join(WORK, "vault");
const PROFILE = path.join(WORK, "profile");

function crc32(data) {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}

/** A red square `size` pixels wide: the width tells which file was shown. */
function png(size) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([head, Buffer.from(type), data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([255, 0, 0]))]);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array(size).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

function write(rel, content) {
  const file = path.join(VAULT, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** Link text → [destination, the page it should open, or null when it can't]. */
const LINKS = {
  "bare amp": ["Q&A.md", "Q&A.md"],
  "bare comma": ["Q,%20part%202.md", "Q, part 2.md"],
  "bare plus": ["C++%20notes.md", "C++ notes.md"],
  "bare equals": ["a=b.md", "a=b.md"],
  "bare at": ["me@home.md", "me@home.md"],
  "bare dollar": ["$5%20plan.md", "$5 plan.md"],
  "bare semicolon": ["a;b.md", "a;b.md"],
  "colon after ./": ["./x:y.md", "x:y.md"],
  "encoded space": ["My%20Page.md", "My Page.md"],
  "encoded parens": ["P%281%29.md", "P(1).md"],
  "encoded percent": ["50%25%20off.md", "50% off.md"],
  "encoded brackets": ["B%5B1%5D.md", "B[1].md"],
  "encoded Cyrillic": ["%D0%9A%D0%B8%D1%97%D0%B2.md", "Київ.md"],
  "encoded amp": ["Q%26A.md", null],
  "encoded comma": ["Q%2C%20part%202.md", null],
  "encoded question": ["What%3F.md", null],
  "encoded hash": ["W%231.md", null],
  "bare question": ["What?.md", "What?.md"],
};

function makeVault() {
  for (const name of ["Q&A", "Q, part 2", "C++ notes", "a=b", "me@home", "$5 plan", "a;b", "x:y", "My Page", "P(1)", "50% off", "B[1]", "Київ", "What?", "W#1"]) {
    write(`${name}.md`, `page ${name}\n`);
  }
  write("Links.md", `${Object.entries(LINKS).map(([text, [href]]) => `[${text}](${href})`).join("\n\n")}\n`);
  write("Brief.md", "at the root\n");
  write("Sub/Brief.md", "next to the page\n");
  write("Sub/Page.md", "[bare](Brief.md)\n\n[[Brief]]\n\n[relative](./Brief.md)\n\n![](pic.png)\n\n![](./pic.png)\n");
  write("pic.png", png(1));
  write("Sub/pic.png", png(2));
  write("Sub/only.png", png(3));
  write("Sub/Html.md", '<img src="only.png">\n\n<img src="Sub/only.png">\n');
  write("Q1:Q2/_assets/photo.png", png(4));
  write("Colon.md", "![](./Q1:Q2/_assets/photo.png)\n\n![](Q1:Q2/_assets/photo.png)\n");
  write("Long.md", `intro\n\n${"para\n\n".repeat(400)}## My Goals\n\ngoal\n`);
  write("Heading.md", "[x](Long.md#My%20Goals)\n");
  write("Highlight.md", "x ==a\\===&#x62; c\n\nx ==a&#61;==b c\n\nx ==a&#61;==&#x62; c\n");
  write(".notebook-root.md", '---\norder:\n  - "Brief"\n---\n');
  write("Aux_.md", '---\ntitle: "Aux"\n---\nbody\n');
  // ./ on links into a page's own folder or below (FORMAT "Links").
  write("Deep/Inner.md", "at the root\n");
  write("Sub/Deep/Inner.md", "under the page\n");
  write("Sub/Dots.md", "[bare](Deep/Inner.md)\n\n[dot](./Deep/Inner.md)\n\n[[./Deep/Inner]]\n\n![](./only.png)\n");
  // A name with `?`: a Markdown image bare, and raw HTML both ways.
  write("Pics/Why?.png", png(5));
  write("Pics/Marks.md", "![](./Why?.png)\n\n<img src=\"./Why%3F.png\">\n\n<img src=\"./Why?.png\">\n");
  // What the rewriter writes when a bare name would be captured or can't resolve.
  write("Sub/Up.md", "[[../Brief]]\n\n[[../Long#My Goals]]\n\n[[./Brief]]\n");
  write("Sub/HtmlBoth.md", '<img src="pic.png">\n\n<img src="./pic.png">\n');
  // What Obsidian does to such a link when it renames or moves the file itself.
  write("Keep/Linker.md", "[dot](./Old.md) and [bare](Old.md) and [deep dot](./In/Old2.md) and [deep bare](In/Old2.md)\n");
  write("Keep/Old.md", "old\n");
  write("Keep/In/Old2.md", "old two\n");
  write("Keep/Mover.md", "[dot](./Stay.md) and [bare](Stay.md)\n");
  write("Keep/Stay.md", "stay\n");
  // Which file of several with one name a wikilink opens (BB-11; the app's
  // obsidianOpens in src/lib/linkResolver.ts, read from Obsidian's own code).
  write("Pick/Sub/Page.md", "[[Kid]]\n\n[[Nib]]\n");
  write("Pick/Sub/Deep/Er/Kid.md", "under the page's folder\n");
  write("K/Kid.md", "shorter, elsewhere\n");
  write("Pick/Subway/Nib.md", "a folder whose name starts like the page's\n");
  write("N/Nib.md", "shorter, elsewhere\n");
  write("Pick Root.md", "[[Bud]]\n\n[[Target/Zed]]\n\n[[Twin]]\n");
  write("Pick/Long/Er/Bud.md", "longer\n");
  write("Pick/Bud.md", "shorter\n");
  write("XTarget/Zed.md", "a name that ends like it\n");
  write("Deep/Target/Zed.md", "whole segments\n");
  write("Twin.md", "at the root\n");
  write("Pick/Twin.md", "in a folder\n");
  mkdirSync(PROFILE, { recursive: true });
  writeFileSync(path.join(PROFILE, "obsidian.json"), JSON.stringify({ vaults: { relievocheck0001: { path: VAULT, ts: Date.now(), open: true } } }));
  // RELIEVO_OBSIDIAN_WINDOW_AT="x,y": Obsidian opens its window there (e.g. on
  // a second display), from the window state it keeps per vault.
  const at = /^(-?\d+),(-?\d+)$/.exec(process.env.RELIEVO_OBSIDIAN_WINDOW_AT ?? "");
  if (process.env.RELIEVO_OBSIDIAN_WINDOW_AT && !at) throw new Error(`RELIEVO_OBSIDIAN_WINDOW_AT must be "x,y": ${process.env.RELIEVO_OBSIDIAN_WINDOW_AT}`);
  if (at)
    writeFileSync(
      path.join(PROFILE, "relievocheck0001.json"),
      JSON.stringify({ x: Number(at[1]), y: Number(at[2]), width: 1200, height: 800, isMaximized: false, devTools: false, zoom: 0 }),
    );
}

async function connect() {
  let pages;
  for (let i = 0; i < 80; i++) {
    try {
      pages = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      if (pages.some((p) => p.type === "page")) break;
    } catch {
      // Not up yet.
    }
    await sleep(500);
  }
  const page = pages?.find((p) => p.type === "page");
  if (!page) throw new Error("Obsidian's debug port didn't answer");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));
  let id = 0;
  const pending = new Map();
  socket.onmessage = (e) => {
    const message = JSON.parse(e.data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const evaluate = (fn) =>
    new Promise((resolve, reject) => {
      const at = ++id;
      pending.set(at, (m) => {
        const failure = m.result?.exceptionDetails;
        if (failure) reject(new Error(failure.exception?.description ?? failure.text));
        else resolve(m.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: at, method: "Runtime.evaluate", params: { expression: `(${fn})()`, awaitPromise: true, returnByValue: true } }));
    });
  return { evaluate, close: () => socket.close() };
}

/** The links each page's check clicks, by the text Obsidian shows for them
 * (`[[Long#My Goals]]` shows as "Long > My Goals"). */
const CLICKED = {
  links: Object.keys(LINKS),
  bare: ["bare", "Brief", "relative"],
  dots: ["bare", "dot", "./Deep/Inner"],
  up: ["../Brief", "../Long > My Goals", "./Brief"],
  pick: ["Kid", "Nib"],
  pickRoot: ["Bud", "Target/Zed", "Twin"],
};

/** Runs inside Obsidian, with CLICKED. */
async function inObsidian(clicked) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const app = window.app;
  for (let i = 0; i < 80 && !(app.workspace.layoutReady && app.metadataCache.getCache("Links.md")); i++) await sleep(250);
  await sleep(1500);
  const known = new Set(app.vault.getFiles().map((f) => f.path));
  /** Opens `file` in reading view and waits until it shows there. */
  const open = async (file) => {
    const leaf = app.workspace.getLeaf(false);
    await leaf.openFile(app.vault.getAbstractFileByPath(file), { state: { mode: "preview" } });
    app.workspace.setActiveLeaf(leaf, { focus: true });
    for (let i = 0; i < 30 && !(leaf.view?.file?.path === file && leaf.view.getMode?.() === "preview"); i++) await sleep(100);
    await sleep(500);
    return leaf;
  };
  const clicks = async (file, texts) => {
    const out = {};
    for (const text of texts) {
      // Obsidian renders a page in stages: wait for this link to be there,
      // found by its text (an index changes while it renders).
      let leaf;
      let link;
      let shown = [];
      for (let attempt = 0; attempt < 3 && !link; attempt++) {
        leaf = await open(file);
        for (let tries = 0; tries < 24 && !link; tries++) {
          const all = Array.from(leaf.view.containerEl.querySelectorAll(".markdown-preview-view a.internal-link"));
          shown = all.map((a) => a.textContent);
          link = all.find((a) => a.textContent === text);
          if (!link) await sleep(250);
        }
      }
      if (!link) {
        out[text] = { missing: true, file: leaf.view?.file?.path, mode: leaf.view?.getMode?.(), shown };
        continue;
      }
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, button: 0 }));
      await sleep(450);
      const opened = app.workspace.getActiveFile()?.path;
      const made = [];
      for (const f of app.vault.getFiles()) {
        if (!known.has(f.path)) {
          made.push(f.path);
          await app.vault.delete(f);
        }
      }
      out[text] = { opened: made.length ? null : opened, made };
    }
    return out;
  };
  const images = async (file) => {
    const leaf = await open(file);
    await sleep(800);
    return Array.from(leaf.view.containerEl.querySelectorAll(".markdown-preview-view img")).map((img) => (img.complete ? img.naturalWidth : 0));
  };
  const out = {};
  out.links = await clicks("Links.md", clicked.links);
  out.bare = await clicks("Sub/Page.md", clicked.bare);
  out.bareImages = await images("Sub/Page.md");
  out.html = await images("Sub/Html.md");
  out.colon = await images("Colon.md");
  {
    const leaf = await open("Heading.md");
    leaf.view.containerEl.querySelector(".markdown-preview-view a.internal-link").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, button: 0 }));
    await sleep(1200);
    out.heading = { opened: app.workspace.getActiveFile()?.path, scrolled: app.workspace.activeLeaf.view.currentMode?.getScroll?.() > 100 };
  }
  {
    const leaf = await open("Highlight.md");
    out.highlight = Array.from(leaf.view.containerEl.querySelectorAll(".markdown-preview-sizer p")).map((p) => p.querySelector("mark")?.textContent ?? null);
  }
  out.dots = await clicks("Sub/Dots.md", clicked.dots);
  out.questionImages = await images("Pics/Marks.md");
  out.up = await clicks("Sub/Up.md", clicked.up);
  out.htmlBoth = await images("Sub/HtmlBoth.md");
  out.pick = await clicks("Pick/Sub/Page.md", clicked.pick);
  out.pickRoot = await clicks("Pick Root.md", clicked.pickRoot);
  out.dotImages = await images("Sub/Dots.md");
  {
    // Obsidian's own rename and move, with its link updating on.
    const file = (p) => app.vault.getAbstractFileByPath(p);
    const text = async (p) => (await app.vault.adapter.read(p)).trim();
    const hadSetting = app.vault.getConfig("alwaysUpdateLinks");
    app.vault.setConfig("alwaysUpdateLinks", true);
    await app.fileManager.renameFile(file("Keep/Old.md"), "Keep/New.md");
    await sleep(1200);
    await app.fileManager.renameFile(file("Keep/In/Old2.md"), "Keep/In/New2.md");
    await sleep(1200);
    out.afterRename = await text("Keep/Linker.md");
    await app.fileManager.renameFile(file("Keep/Mover.md"), "Keep/In/Mover.md");
    await sleep(1200);
    out.afterMoveOfLinker = await text("Keep/In/Mover.md");
    out.afterMoveResolved = app.metadataCache.resolvedLinks["Keep/In/Mover.md"];
    out.afterMoveUnresolved = app.metadataCache.unresolvedLinks["Keep/In/Mover.md"];
    app.vault.setConfig("alwaysUpdateLinks", hadSetting);
  }
  out.rootInVault = app.vault.getFiles().some((f) => f.path === ".notebook-root.md");
  out.auxTitle = app.metadataCache.getCache("Aux_.md")?.frontmatter?.title;
  out.version = window.electron?.ipcRenderer?.sendSync?.("version") ?? null;
  return out;
}

const results = [];
const check = (what, actual, expected) => {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  results.push(pass);
  console.log(`  ${pass ? "ok  " : "FAIL"} ${what}${pass ? "" : `: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
};

makeVault();
const obsidian = spawn(BINARY, [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`], { stdio: "ignore" });
let code = 2;
try {
  const { evaluate, close } = await connect();
  for (let i = 0; i < 80 && !(await evaluate("() => !!(window.app && app.workspace && app.workspace.layoutReady)")); i++) await sleep(500);
  const seen = await evaluate(`() => (${String(inObsidian)})(${JSON.stringify(CLICKED)})`);
  close();
  console.log(`Obsidian ${seen.version}:`);
  for (const [text, [, page]] of Object.entries(LINKS)) {
    // A link that was never found must not pass as one that opens nothing.
    const got = seen.links[text];
    check(page ? `[${text}] opens ${page}` : `[${text}] can't open its page: Obsidian makes a new one`, got && !got.missing ? (got.opened ?? null) : "(not found on the page)", page);
  }
  check("a bare path that matches next to the page and at the root opens the root's (Markdown)", seen.bare.bare?.opened, "Brief.md");
  check("the same, as a wikilink", seen.bare.Brief?.opened, "Brief.md");
  check("./ opens the one next to the page", seen.bare.relative?.opened, "Sub/Brief.md");
  check("the same for images: bare shows the root's, ./ the one next to the page", seen.bareImages, [1, 2]);
  check("<img src> shows relative to the page and from the root", seen.html, [3, 3]);
  check("an image in a folder with ':' shows after ./ and not without it", seen.colon, [4, 0]);
  check("#My%20Goals jumps to the heading", seen.heading, { opened: "Long.md", scrolled: true });
  check("a highlight ending in '=': &#61; works, \\= doesn't; the app writes &#61; since 2026-11-24 (gap 58)", seen.highlight, ["a\\", "a=", "a="]);
  check("a bare path below the page opens the root's, if the same path is there", seen.dots.bare?.opened, "Deep/Inner.md");
  check("./ on a path below the page opens the one under the page", seen.dots.dot?.opened, "Sub/Deep/Inner.md");
  check("the same as a wikilink", seen.dots["./Deep/Inner"]?.opened, "Sub/Deep/Inner.md");
  check("an image with ./ shows", seen.dotImages, [3]);
  check("a name with ?: an image shows bare, in Markdown and in HTML; %3F in HTML doesn't", seen.questionImages, [5, 0, 5]);
  check("../ in a wikilink opens the page above", seen.up["../Brief"]?.opened, "Brief.md");
  check("../ with a heading in a wikilink opens that page", seen.up["../Long > My Goals"]?.opened, "Long.md");
  check("./ in a wikilink opens the one next to the page", seen.up["./Brief"]?.opened, "Sub/Brief.md");
  // BB-11: which of several files with the name a wikilink opens.
  check("of several by name: one under the linking page's folder first, though its path is longer", seen.pick.Kid?.opened, "Pick/Sub/Deep/Er/Kid.md");
  check("the folder is matched as text: Pick/Sub takes Pick/Subway", seen.pick.Nib?.opened, "Pick/Subway/Nib.md");
  check("else the shortest path", seen.pickRoot.Bud?.opened, "Pick/Bud.md");
  check("a path's end is matched as text: Target/Zed finds XTarget/Zed", seen.pickRoot["Target/Zed"]?.opened, "XTarget/Zed.md");
  check("a file of the name at the root takes it from one in a folder (BB-11)", seen.pickRoot.Twin?.opened, "Twin.md");
  console.log(`  ---- raw HTML, width 1 is the root's, 2 next to the page: bare ${seen.htmlBoth?.[0]}, ./ ${seen.htmlBoth?.[1]}`);
  console.log(`  ---- Obsidian's own rename: ${seen.afterRename}`);
  console.log(`  ---- Obsidian's own move of the linking page: ${seen.afterMoveOfLinker}  resolved ${JSON.stringify(seen.afterMoveResolved)} unresolved ${JSON.stringify(seen.afterMoveUnresolved)}`);
  check(".notebook-root.md isn't part of the vault", seen.rootInVault, false);
  check("Aux_.md keeps its title:", seen.auxTitle, "Aux");
  code = results.every(Boolean) ? 0 : 1;
  // What each click did, to read a failure by.
  if (code) console.log(`  ---- the clicks: ${JSON.stringify({ links: seen.links, up: seen.up, pick: seen.pick, pickRoot: seen.pickRoot })}`);
  console.log(`\n${results.filter(Boolean).length} of ${results.length} as expected.`);
} catch (e) {
  console.error(e.message);
} finally {
  obsidian.kill();
  await sleep(800);
  obsidian.kill("SIGKILL");
  rmSync(WORK, { recursive: true, force: true });
}
process.exit(code);
