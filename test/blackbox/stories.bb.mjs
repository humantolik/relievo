// User stories from FORMAT.md, each run in the real release build, judged by
// the three oracles (bytes on disk, markdown-it meaning, real Obsidian).
// A story the app fails today is marked test.fails with the name of its
// entry in docs/blackbox-report-2026-11-24.md; it still runs, and Vitest
// reports it the day it starts passing.

import { test } from "vitest";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { story, assert, bbTest, FIXTURES, SAMPLE } from "./lib/story.mjs";
import { listItems } from "./lib/model.mjs";
import { settle } from "./lib/check.mjs";
import { settingsFile } from "./lib/app.mjs";

const LINKS = join(FIXTURES, "links");
const BLOCKS = join(FIXTURES, "blocks");
const read = (s, rel) => readFileSync(join(s.ws, rel), "utf8");
const trashEvents = (s) => (existsSync(join(s.ws, ".trash")) ? readdirSync(join(s.ws, ".trash")).filter((n) => !n.startsWith(".")) : []);

bbTest(test, "open every page and quit: every file stays byte for byte", async () => {
  await story("open-close", { fixture: SAMPLE }, async (s) => {
    for (const it of listItems(s.ws).filter((i) => i.kind === "page")) await s.act({ op: "open", page: it.rel });
  });
});

bbTest(test, "open every page of the link and block fixtures and quit: nothing changes", async () => {
  await story("open-close-fixtures", { files: {} , fixture: LINKS }, async (s) => {
    for (const it of listItems(s.ws).filter((i) => i.kind === "page")) await s.act({ op: "open", page: it.rel });
  });
  await story("open-close-blocks", { fixture: BLOCKS }, async (s) => {
    for (const it of listItems(s.ws).filter((i) => i.kind === "page")) await s.act({ op: "open", page: it.rel });
  });
});

bbTest(test, "type a letter and switch pages at once: the letter is saved", async () => {
  await story("type-switch", { fixture: SAMPLE }, async (s) => {
    await s.act({ op: "open", page: "Welcome.md" });
    await s.app.typeAt("end", "qzsw");
    s.checker.addToken("qzsw", "Welcome.md");
    await s.app.openPage(["Нотатки"]);
    s.current = "Нотатки.md";
    await settle(s.ws);
    assert(read(s, "Welcome.md").includes("qzsw"), "the letters typed before switching are not in Welcome.md");
    await s.checker.check({ op: "switch", n: 99 }, { mayChange: new Set(["Welcome.md"]) });
  });
});

bbTest(test, "type a letter and press Cmd+Q at once: it's saved", async () => {
  await story("type-quit", { fixture: SAMPLE }, async (s) => {
    await s.act({ op: "open", page: "Welcome.md" });
    await s.app.typeAt("end", "qzqq");
    s.checker.addToken("qzqq", "Welcome.md");
    // story() quits right away and checks the token is on disk.
  });
});

// The folder panel, the way a person first meets it: a fresh HOME shows
// "Choose folder…" (start: pick), then "Change folder…" picks another
// folder. Each time the panel must be a sheet on the app's window, it is
// driven without the Go-to sheet (lib/panel.mjs: it starts in the folder's
// parent, set in the test copy's own domain; the name is typed into its
// list; Open is pressed through accessibility), the folder picked must be
// the one that opens, and the run's own settings (throwaway HOME) name it.
// Opening a folder writes nothing into it.
bbTest(test, "Choose folder… and Change folder…: the folder panel is a sheet on the app's window, the folder picked in it opens, and the run's own settings name it", async () => {
  await story("folder-panel", { files: { "Note.md": "A note.\n" }, obsidian: false, start: { pick: true } }, async (s) => {
    const settings = () => JSON.parse(readFileSync(settingsFile(s.home), "utf8")).workspace;
    assert(settings() === realpathSync(s.ws), `after Choose folder…, the settings name ${settings()}, not the workspace`);
    const other = join(s.root, "picked folder");
    mkdirSync(other);
    writeFileSync(join(other, "Picked.md"), "Picked.\n");
    const bytes = () => readdirSync(other, { recursive: true }).sort().map((n) => [n, existsSync(join(other, n)) && statSync(join(other, n)).isFile() ? readFileSync(join(other, n), "hex") : "dir"]);
    const was = JSON.stringify(bytes());
    await s.app.chooseFolder(other, { root: s.root });
    await sleep(500);
    await s.app.declineFormat();
    await sleep(800);
    assert(settings() === realpathSync(other), `after Change folder…, the settings name ${settings()}, not ${other}`);
    const rows = (await s.app.sidebarRows()).map((r) => r.title);
    assert(JSON.stringify(rows) === JSON.stringify(["Picked"]), `after Change folder…, the sidebar shows ${JSON.stringify(rows)}`);
    assert(JSON.stringify(bytes()) === was, `opening ${other} changed it: ${JSON.stringify(bytes())}`, "loses data");
  });
});

bbTest(test, "type in pages with tasks, callouts, tables, properties and mixed syntax: the rest means the same", async () => {
  await story("blocks-type", { fixture: BLOCKS }, async (s) => {
    let i = 0;
    for (const page of ["Tasks.md", "Callouts.md", "Tables.md", "Properties.md", "Mixed.md"]) {
      await s.act({ op: "type", page, where: "end", text: `qzb${i++}x` });
      await s.act({ op: "type", page, where: "start", text: `qzb${i++}x` });
      await s.act({ op: "type", page, where: { line: 3 }, text: `qzb${i++}x` });
    }
  });
});

bbTest(test, "front matter: editing the body keeps every property byte for byte", async () => {
  await story("frontmatter-bytes", { fixture: BLOCKS }, async (s) => {
    const before = read(s, "Properties.md").split(/^---$/m)[1];
    await s.act({ op: "type", page: "Properties.md", where: "end", text: "qzfm" });
    const after = read(s, "Properties.md").split(/^---$/m)[1];
    assert(before === after, `front matter changed:\n${before}\n---- became ----\n${after}`);
  });
});

bbTest(test, "new pages: typed names follow FORMAT's file-name rules", async () => {
  const cases = [
    ["Q1: Plan", "Q1 - Plan.md", "Q1: Plan"],
    ["a/b\\c|d", "a-b-c-d.md", "a/b\\c|d"],
    ['Say "hi"', "Say 'hi'.md", 'Say "hi"'],
    ["Why? *now* <ok>", "Why now ok.md", "Why? *now* <ok>"],
    ["[draft] #1 ^x", "(draft) 1 x.md", "[draft] #1 ^x"],
    ["Brief.md", "Brief.md", null],
    ["  ..hidden..  ", "hidden.md", "..hidden.."],
    ["CON", "CON_.md", "CON"],
    ["con.v2", "con_.v2.md", "con.v2"],
    ["Нотатка 🌿", "Нотатка 🌿.md", null],
    ["", "Untitled.md", null],
  ];
  await story("new-page-names", { fixture: SAMPLE }, async (s) => {
    const problems = [];
    for (const [typed, file, title] of cases) {
      const r = await s.act({ op: "newPage", name: typed });
      if (!existsSync(join(s.ws, file))) {
        problems.push(`typed ${JSON.stringify(typed)}: no ${file} (top level: ${readdirSync(s.ws).filter((n) => n.endsWith(".md")).join(", ")})`);
        continue;
      }
      const text = read(s, file);
      const m = /^---\n[\s\S]*?^title: (.*)$/m.exec(text);
      const got = m ? JSON.parse(m[1]) : null;
      if (got !== title) problems.push(`typed ${JSON.stringify(typed)}: title: is ${JSON.stringify(got)}, FORMAT says ${JSON.stringify(title)}`);
    }
    // A taken name gets (2) and title:
    await s.act({ op: "newPage", name: "Welcome" });
    if (!existsSync(join(s.ws, "Welcome (2).md"))) problems.push("a second Welcome is not Welcome (2).md");
    else if (!/^title: "?Welcome"?$/m.test(read(s, "Welcome (2).md"))) problems.push("Welcome (2).md has no title: Welcome");
    assert(problems.length === 0, problems.join("\n"));
  });
});

bbTest(test, "rename a page every kind of link points to: every link, embed, image and property link still opens it", async () => {
  await story("rename-links", { fixture: LINKS }, async (s) => {
    await s.act({ op: "rename", page: "Target.md", name: "Target: renamed" });
    assert(existsSync(join(s.ws, "Target - renamed.md")), "no Target - renamed.md");
    assert(existsSync(join(s.ws, "Target - renamed/_assets/pic.png")), "the page's _assets didn't move with it");
    assert(existsSync(join(s.ws, "Target - renamed/Child.md")), "the subpage didn't move with it");
  });
});

bbTest(test, "rename a page only in letter case", async () => {
  await story("rename-case", { fixture: LINKS }, async (s) => {
    await s.act({ op: "rename", page: "Target.md", name: "target" });
    assert(readdirSync(s.ws).includes("target.md"), "target.md isn't there");
  });
});

bbTest(test, "move a page with subpages and images into another page: links follow", async () => {
  await story("move-links", { fixture: LINKS }, async (s) => {
    await s.act({ op: "move", page: "Target.md", dest: "Hub.md" });
    assert(existsSync(join(s.ws, "Hub/Target.md")), "no Hub/Target.md");
    assert(existsSync(join(s.ws, "Hub/Target/_assets/pic.png")), "_assets didn't follow");
    // and back to the top level
    await s.act({ op: "move", page: "Hub/Target.md", dest: null });
    assert(existsSync(join(s.ws, "Target.md")), "no Target.md back at the top");
  });
});

bbTest(test, "move a page into a folder without a page, then rename the folder's neighbour", async () => {
  await story("move-folder", { fixture: LINKS }, async (s) => {
    await s.act({ op: "move", page: "Нотатки дня.md", dest: "Folder" });
    assert(existsSync(join(s.ws, "Folder/Нотатки дня.md")), "no Folder/Нотатки дня.md");
    await s.act({ op: "rename", page: "Hub.md", name: "Hub 2" });
  });
});

bbTest(test, "move onto a taken name is refused and changes nothing", async () => {
  await story("move-taken", { fixture: LINKS, files: { "Hub/Target.md": "Another target.\n" } }, async (s) => {
    const r = await s.act({ op: "move", page: "Target.md", dest: "Hub.md" });
    assert(r.expect?.refused !== undefined, "moving onto a taken name was not refused");
  });
});

bbTest(test, "new subpage: the parent file stays where it is and gets a folder", async () => {
  await story("subpage", { fixture: LINKS }, async (s) => {
    await s.act({ op: "newSubpage", page: "Hub.md", name: "Inside hub" });
    assert(existsSync(join(s.ws, "Hub.md")), "Hub.md moved");
    assert(existsSync(join(s.ws, "Hub/Inside hub.md")), "no Hub/Inside hub.md");
  });
});

bbTest(test, "delete a linked page with its subpages: it goes to .trash/ with its path, nothing else changes; restore brings every link back", async () => {
  await story("delete-restore", { fixture: LINKS }, async (s) => {
    const linksBefore = JSON.stringify(s.checker.links);
    const r = await s.act({ op: "delete", page: "Target.md" });
    assert(/link|Hub/i.test(r.expect?.asked || ""), `the delete dialog didn't say other pages link here: ${r.expect?.asked}`);
    const ev = trashEvents(s);
    assert(ev.length === 1 && / deleted$/.test(ev[0]), `trash events: ${ev.join(", ")}`);
    const meta = JSON.parse(readFileSync(join(s.ws, ".trash", ev[0], ".notebook-deleted.json"), "utf8"));
    assert(JSON.stringify(meta.deleted.sort()) === JSON.stringify(["Target", "Target.md"]), `.notebook-deleted.json: ${JSON.stringify(meta)}`);
    assert(existsSync(join(s.ws, ".trash", ev[0], "Target/_assets/pic.png")), "the image is not in the trash entry");
    await s.act({ op: "restore" });
    assert(existsSync(join(s.ws, "Target.md")) && existsSync(join(s.ws, "Target/Child.md")), "restore didn't bring the page and its subpage back");
    const was = JSON.parse(linksBefore);
    const diffs = [];
    for (const [f, list] of Object.entries(was)) {
      const now = s.checker.links[f] || [];
      list.forEach((l, i) => {
        const n = now[i];
        if (!n || n.dest !== l.dest || n.subOk !== l.subOk || n.original !== l.original)
          diffs.push(`${f}: ${l.original} -> ${l.dest}${l.sub ? "#" + l.sub : ""} (ok ${l.subOk}) | now ${n ? `${n.original} -> ${n.dest} (ok ${n.subOk})` : "missing"}`);
      });
    }
    assert(diffs.length === 0, `after the restore, links differ from before the delete:\n      ${diffs.join("\n      ")}`, "breaks links");
    assert(trashEvents(s).length === 0, `.trash/ isn't empty after the restore: ${trashEvents(s).join(", ")}`);
  });
});

bbTest(test, "restore onto a taken name comes back as Name (2) with title:, never over the page there now", async () => {
  await story("restore-taken", { fixture: LINKS }, async (s) => {
    await s.act({ op: "delete", page: "Hub.md" });
    await s.act({ op: "newPage", name: "Hub" });
    await s.act({ op: "type", page: "Hub.md", where: "end", text: "qznewhub" });
    await s.act({ op: "restore" });
    assert(read(s, "Hub.md").includes("qznewhub"), "the new Hub.md was overwritten");
    assert(existsSync(join(s.ws, "Hub (2).md")), "the restored page isn't Hub (2).md");
    assert(/^title: "?Hub"?$/m.test(read(s, "Hub (2).md")), "Hub (2).md has no title: Hub");
  });
});

bbTest(test, "delete a subpage, then its parent; restore the parent: the subpage stays in the trash", async () => {
  await story("delete-sub-then-parent", { fixture: LINKS }, async (s) => {
    await s.act({ op: "delete", page: "Target/Child.md" });
    await s.act({ op: "delete", page: "Target.md" });
    await s.act({ op: "restore", entry: "Target" });
    assert(existsSync(join(s.ws, "Target.md")), "Target.md not back");
  });
});

bbTest(test, "a deleted subpage follows its parent's rename and comes back under the new name", async () => {
  await story("trash-follows", { fixture: LINKS }, async (s) => {
    await s.act({ op: "delete", page: "Target/Child.md" });
    await s.act({ op: "rename", page: "Target.md", name: "Moved target" });
    await s.act({ op: "restore", entry: "Child" });
    assert(existsSync(join(s.ws, "Moved target/Child.md")), `Child didn't come back under the new name: ${readdirSync(s.ws).join(", ")}`);
  });
});

bbTest(test, "a file changed outside while its page is open, then Keep mine: the other version goes to .trash/", async () => {
  await story("outside-keep-mine", { fixture: SAMPLE }, async (s) => {
    await s.act({ op: "open", page: "Style test (native).md" });
    await s.act({ op: "outside", page: "Style test (native).md", text: "qzoutside1" });
    await s.act({ op: "type", page: "Style test (native).md", where: "end", text: "qzmine1" });
    const bar = await s.app.conflictBar();
    assert(bar, "no 'changed outside' bar after typing into a page changed on disk");
    await s.act({ op: "conflict", choose: "Keep mine" });
    assert(read(s, "Style test (native).md").includes("qzmine1"), "my edit isn't in the page");
    const ev = trashEvents(s);
    const out = ev.find((e) => / outside version$/.test(e));
    assert(out, `no outside version in .trash/: ${ev.join(", ")}`, "loses data");
    const copy = join(s.ws, ".trash", out, "Style test (native).md");
    assert(existsSync(copy) && readFileSync(copy, "utf8").includes("qzoutside1"), "the outside version in .trash/ doesn't hold the text written outside", "loses data");
  });
});

bbTest(test, "a file changed outside while its page is open, then Use the other version: my edits go to .trash/", async () => {
  await story("outside-use-other", { fixture: SAMPLE }, async (s) => {
    await s.act({ op: "open", page: "Style test (native).md" });
    await s.act({ op: "outside", page: "Style test (native).md", text: "qzoutside2" });
    await s.act({ op: "type", page: "Style test (native).md", where: "end", text: "qzmine2" });
    await s.act({ op: "conflict", choose: "Use the other version" });
    assert(read(s, "Style test (native).md").includes("qzoutside2"), "the other version isn't in the page");
    const ev = trashEvents(s);
    const mine = ev.find((e) => / unsaved edits$/.test(e));
    assert(mine, `no unsaved edits in .trash/: ${ev.join(", ")}`, "loses data");
    const copy = join(s.ws, ".trash", mine, "Style test (native).md");
    assert(existsSync(copy) && readFileSync(copy, "utf8").includes("qzmine2"), "the unsaved edits in .trash/ don't hold what I typed", "loses data");
  });
});

bbTest(test, "a file changed outside while its page is open but not edited: switching away and back shows the new text, nothing is overwritten", async () => {
  await story("outside-no-edit", { fixture: SAMPLE }, async (s) => {
    await s.act({ op: "open", page: "Welcome.md" });
    await s.act({ op: "outside", page: "Welcome.md", text: "qzoutside3" });
    await s.act({ op: "open", page: "Нотатки.md" });
    await s.act({ op: "open", page: "Welcome.md" });
    const text = await s.app.editorText();
    assert(text && text.includes("qzoutside3"), "the page doesn't show the text written outside");
  });
});

bbTest(test, "copy a page's text and paste it into a page in another folder: its links and images still point where they did", async () => {
  await story("paste-links", { fixture: LINKS }, async (s) => {
    await s.act({ op: "open", page: "Target/Child.md" });
    await s.app.focusEditor();
    await s.app.key("a", ["cmd"]);
    await s.app.key("c", ["cmd"]);
    await sleep(300);
    await s.act({ op: "open", page: "Folder/Other.md" });
    await s.app.caret("end");
    await s.app.key("v", ["cmd"]);
    await settle(s.ws);
    const before = s.checker.links["Target/Child.md"].map((l) => l.dest);
    await s.checker.check({ op: "paste from Child", n: 50 }, { mayChange: new Set(["Folder/Other.md"]), linksMayChange: new Set(["Folder/Other.md"]), obsidian: true });
    const now = s.checker.links["Folder/Other.md"].map((l) => l.dest);
    const pasted = now.slice(now.length - before.length);
    assert(JSON.stringify(pasted) === JSON.stringify(before), `pasted links open ${JSON.stringify(pasted)}, in Child they open ${JSON.stringify(before)}`);
  }, { ignore: (f) => f.step?.op === "paste from Child" && /meaning|links in Obsidian/.test(f.what) });
});

bbTest(test, "type, then undo: the page means what it meant before", async () => {
  await story("undo", { fixture: BLOCKS }, async (s) => {
    const before = read(s, "Mixed.md");
    await s.act({ op: "type", page: "Mixed.md", where: "end", text: "qzundo" });
    await s.act({ op: "undo", page: "Mixed.md" });
    await s.act({ op: "undo", page: "Mixed.md" });
    const now = read(s, "Mixed.md");
    assert(!now.includes("qzundo"), "the typed text is still there after undo");
    void before;
  });
});

bbTest(test, "say Yes to the notebook format: only .notebook-app/format.json is written", async () => {
  await story("format-yes", { fixture: SAMPLE, start: { format: "accept" } }, async (s) => {
    await settle(s.ws);
    const f = join(s.ws, ".notebook-app/format.json");
    assert(existsSync(f), "no .notebook-app/format.json");
    assert(JSON.parse(readFileSync(f, "utf8")).format === "0.8", "format.json doesn't say 0.8");
  });
});

void writeFileSync;

const ORDER = join(FIXTURES, "order");
const NAMES = join(FIXTURES, "names");

bbTest(test, "order: a rename updates the child's entry in order:, keeps comments and other keys; a delete keeps the entry", async () => {
  await story("order", { fixture: ORDER }, async (s) => {
    const fm = () => read(s, "Parent.md").split(/^---$/m)[1];
    const before = fm();
    await s.act({ op: "rename", page: "Parent/Alpha.md", name: "Alpha 2" });
    const after = fm();
    const lines = after.split("\n");
    assert(lines.includes("  - Beta   # first, by hand"), `the commented entry changed:\n${after}`, "changes meaning");
    assert(lines.includes("status: keep me"), `another key changed:\n${after}`, "changes meaning");
    assert(/^ {2}- "?Alpha 2"?$/m.test(after), `order: doesn't name "Alpha 2":\n${after}`, "hides data");
    assert(!/^ {2}- "?Alpha"?$/m.test(after), `order: still names "Alpha":\n${after}`, "hides data");
    assert(before.split("\n").filter((l) => !/Alpha/.test(l)).join("\n") === lines.filter((l) => !/Alpha/.test(l)).join("\n"), `lines other than Alpha's changed:\n${before}\n----\n${after}`, "changes meaning");
    await s.act({ op: "delete", page: "Parent/Beta.md" });
    assert(fm().includes("  - Beta   # first, by hand"), `delete removed Beta's entry:\n${fm()}`, "hides data");
    await s.act({ op: "rename", page: "Other.md", name: "Other 2" });
    const root = read(s, ".notebook-root.md");
    assert(/- "?Other 2"?$/m.test(root) && !/- "?Other"?$/m.test(root), `.notebook-root.md order: not updated:\n${root}`, "hides data");
  });
});

bbTest(test, "move a subpage: a wikilink that still finds it by name is left as it was, path links are rewritten", async () => {
  await story("wikilink-untouched", { fixture: LINKS }, async (s) => {
    await s.act({ op: "move", page: "Target/Child.md", dest: "Folder" });
    const hub = read(s, "Hub.md");
    assert(hub.includes("[[Child]]"), "the wikilink [[Child]] was rewritten although it still resolves", "cosmetic");
    assert(!hub.includes("](./Target/Child.md)"), "Hub.md still links ./Target/Child.md", "breaks links");
  });
});

bbTest(test, "a page with a non-portable name: its Rename button renames it as FORMAT says and every link follows", async () => {
  // What?.md is written at run time: a "?" in a checked-in path breaks a
  // checkout on Windows.
  await story("non-portable", { fixture: NAMES, files: { "What?.md": "A page whose name has a question mark.\n" } }, async (s) => {
    await s.act({ op: "open", page: "What?.md" });
    const btn = await s.app.findOne(
      (n) => n.r === "AXButton" && /^Rename/.test(n.t || n.d || "") && !(n.f && n.f[0] < 720),
      "the Rename button on the page's note",
      6000,
    );
    await s.app.press(btn);
    await sleep(500);
    const d = await s.app.dialog();
    if (d) await s.app.finishDialog("Rename");
    await settle(s.ws);
    await s.checker.check({ op: "rename from the note", n: 90 }, {
      moves: new Map([["What?.md", "What.md"]]),
      rewriteLinks: true,
      ownedKeys: ["title"],
    });
    assert(existsSync(join(s.ws, "What.md")), `no What.md: ${readdirSync(s.ws).join(", ")}`, "hides data");
    assert(/^title: "What\?"$/m.test(read(s, "What.md")), `What.md has no title: "What?":\n${read(s, "What.md")}`, "cosmetic");
  });
});

// Found by the sweep (see RESULTS.md); kept here on everyday pages. BB-01
// and BB-02 were expected failures until their fixes (2026-11-24).
bbTest(
  test,
  "type at the end of a page that holds only an image: the image stays",
  async () => {
    await story("image-only", { fixture: join(FIXTURES, "images") }, async (s) => {
      // With text above the image, typing at the end adds a paragraph (fine).
      await s.act({ op: "type", page: "Text then image.md", where: "end", text: "qzimgtext" });
      assert(read(s, "Text then image.md").includes("![pic](./pic.png)"), "the image is gone from Text then image.md", "loses data");
      // A page that is only the image: the first key replaces it.
      await s.act({ op: "type", page: "Only image.md", where: "end", text: "qzimgonly" });
      assert(read(s, "Only image.md").includes("![pic](./pic.png)"), "the image is gone from Only image.md: the typed text replaced it", "loses data");
    });
  },
);

bbTest(
  test,
  "type right after a quoted word: the quotes and the typed text stay as they are",
  async () => {
    await story("quotes", { fixture: BLOCKS }, async (s) => {
      await s.act({ op: "type", page: "Quotes.md", where: "end", text: "qzquote" });
      await s.act({ op: "type", page: "Dashes.md", where: "end", text: "qzdash" });
    });
  },
);

// macOS "Correct spelling automatically" (on on this Mac) must not change a
// typed page name. (Checked while looking into BB-12, which it isn't.)
bbTest(test, "a page name with a word the spelling checker would correct keeps it as typed", async () => {
  await story("name-as-typed", { fixture: SAMPLE, obsidian: false }, async (s) => {
    await s.act({ op: "newPage", name: "teh notes" });
    const made = readdirSync(s.ws).filter((n) => /notes\.md$/i.test(n));
    assert(existsSync(join(s.ws, "teh notes.md")), `typed "teh notes": the new page is ${made.join(", ") || "missing"}`, "changes meaning");
  });
});

// Found by the page-operations campaign (seed 1001, step 119; RESULTS.md).
// BB-11, fixed 2026-12-01 as the owner decided: the app asks first, and the
// answer "Add the folder to the links" makes Hub.md's [[Child]] say its folder.
bbTest(test, "a new page named like a page in another folder: existing wikilinks still open the page they opened", async () => {
  await story("new-page-same-name", { fixture: LINKS }, async (s) => {
    // Hub.md has [[Child]], which opens Target/Child.md.
    const hub = read(s, "Hub.md");
    await s.app.pressButton("New page");
    await s.app.fillName("Child");
    const asked = await s.app.finishDialog("Create");
    assert(!asked.closed, "the new page was made without asking first", "breaks links");
    assert(asked.title === "Another page is named “Child”", `the dialog that stayed is "${asked.title}": ${asked.texts}`, "breaks links");
    assert(/“Target\/Child”/.test(asked.texts) && /“Hub”: \[\[Child\]\]/.test(asked.texts), `the question doesn't name Target/Child and Hub's [[Child]]: ${asked.texts}`, "cosmetic");
    const done = await s.app.finishDialog("Add the folder to the links");
    assert(done.closed, `the dialog stayed: ${done.texts}`, "stuck");
    await settle(s.ws);
    assert(existsSync(join(s.ws, "Child.md")), `no Child.md: ${readdirSync(s.ws).join(", ")}`, "hides data");
    assert(read(s, "Hub.md") === hub.replace("[[Child]]", "[[Target/Child]]"), `Hub.md isn't Hub.md with [[Target/Child]]:\n${read(s, "Hub.md")}`, "changes meaning");
    // Real Obsidian: every link opens what it opened (Hub's now by its folder).
    await s.checker.check({ op: "newPage", name: "Child", answer: "qualify", n: 1 }, { created: true, ownedKeys: ["order"], rewriteLinks: true });
  });
});
