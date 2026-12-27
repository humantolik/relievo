// "Clean Up Unused Images…" (PLAN "Empty trash and cleanup", 2026-12-01) on
// real files in a temp workspace: the planner (src/lib/unusedFiles.ts) and the
// TypeScript copy of the Rust commands (fs-commands.ts), judged by the
// independent link oracle. Only files in `_assets` folders that nothing uses
// are offered; moving them to .trash/ changes no reference; one Restore brings
// them back; they follow their page through a rename while in .trash/.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { applyPlan, loadSnapshot, planDelete, planMove, planRename, planRestore, type PageOpsStore } from "../src/lib/pageOps.ts";
import { readFrontmatter } from "../src/lib/frontmatter.ts";
import { planCleanUp, unusedFiles } from "../src/lib/unusedFiles.ts";
import { trashSummary } from "../src/ui/usePageOps.ts";
import { fsOps } from "./fs-commands.ts";
import { diffVerdicts, scanWorkspace } from "./linkOracle.ts";
import { LINK_WORKSPACE } from "./linkWorkspace.ts";
import { readTree, writeTree } from "./workspaceTree.ts";

/** Each file in `_assets` and the one rule that keeps it from being offered. */
const PROTECTED: Record<string, string> = {
  "Page/_assets/md-image.png": "a Markdown image",
  "Page/_assets/doc.pdf": "a Markdown link with ./",
  "Page/_assets/embed.png": "an embed by name, with a size",
  "Page/_assets/wiki.pdf": "a wikilink by name",
  "Page/_assets/html.png": "a quoted <img src>",
  "Page/_assets/html-unquoted.png": "an unquoted <img src=a/b.png>, which micromark reads as text",
  "Page/_assets/def.png": "a link definition",
  "Page/_assets/cover.jpg": "cover:",
  "Page/_assets/icon.png": "icon:",
  "Page/_assets/banner.png": "a quoted wikilink in a property",
  "Page/_assets/plain-prop.png": "a plain path in a property of the person's",
  "Page/_assets/list-prop.png": "a plain path in a list in a property",
  "Page/_assets/folder/in-folder.png": "a link to the folder it is in",
  "Page/_assets/name-only.png": "an embed by name alone, from a page in another folder",
  "A/_assets/dup.png": "one of the files an ambiguous embed may mean, the one real Obsidian opens (the shortest path)",
  "Bb/_assets/dup.png": "the other file an ambiguous embed may mean, which only the app's resolver names",
  "_assets/x.png": "what real Obsidian opens for a bare path: the root's (the app takes the one next to the page)",
  "Sub/_assets/x.png": "what the app opens for that bare path",
  "Page/_assets/trash-used.png": "a page in .trash/, which a restore brings back",
  "Page/_assets/outside-version.png": "a copy in .trash/ that Keep mine set aside",
  "Page/_assets/unreadable-prop.png": "a plain path in a property of a page whose frontmatter the app can't read",
  "Page/_assets/unreadable-list.png": "a plain path in a list there",
  "Page/_assets/unreadable-quoted.png": "a quoted path there",
  "Page/_assets/two-a.png": "the first of two wikilinks in one property",
  "Page/_assets/two-b.png": "the second of them",
  "Page/_assets/md-in-prop.png": "a Markdown image inside a property's text",
  "Page/_assets/html-in-prop.png": "an <img> inside a property's text",
};

const USES: Record<string, string> = {
  "Page.md": [
    "---",
    'cover: "Page/_assets/cover.jpg"',
    'icon: "Page/_assets/icon.png"',
    'banner: "[[banner.png]]"',
    "image: Page/_assets/plain-prop.png",
    "gallery:",
    "  - Page/_assets/list-prop.png",
    "---",
    "![a](Page/_assets/md-image.png) [doc](./Page/_assets/doc.pdf)",
    "",
    "![[embed.png|300]] [[wiki.pdf]]",
    "",
    "<img src=Page/_assets/html-unquoted.png>",
    "",
    '<img src="Page/_assets/html.png">',
    "",
    "[ref][r] and [all](Page/_assets/folder/)",
    "",
    "[r]: Page/_assets/def.png",
    "",
  ].join("\n"),
  "Other/Deep.md": "![[name-only.png]] ![[dup.png]]\n",
  // Links inside a property's text, not the whole value.
  "Props.md": [
    "---",
    'pair: "[[two-a.png]], [[two-b.png]]"',
    'pic: "See ![pic](Page/_assets/md-in-prop.png) here"',
    "html: <img src=\"Page/_assets/html-in-prop.png\">",
    "---",
    "Body.",
    "",
  ].join("\n"),
  // YAML the app can't read (an unclosed list): read line by line.
  "Bad.md": [
    "---",
    "image: Page/_assets/unreadable-prop.png",
    "bad: [unclosed",
    "gallery:",
    "  - Page/_assets/unreadable-list.png",
    'quoted: "Page/_assets/unreadable-quoted.png"',
    "---",
    "Body.",
    "",
  ].join("\n"),
  "A.md": "a\n",
  "Bb.md": "b\n",
  "Sub/P.md": "![](_assets/x.png)\n",
  "Page/_assets/Unused page.md": "a page kept in _assets is never offered\n",
  "Page/_assets/unused.png": "u",
  "Page/_assets/Unused two.jpg": "u2",
  "attachments/old.png": "not in an _assets folder: never offered\n",
  ".trash/2026-11-03 09.00.00 deleted/Gone.md": "![g](Page/_assets/trash-used.png)\n",
  ".trash/2026-11-03 09.00.00 deleted/.notebook-deleted.json": '{"deleted":["Gone.md"]}',
  ".trash/2026-11-03 09.00.01 outside version/Page.md": "![o](Page/_assets/outside-version.png)\n",
  ...Object.fromEntries(Object.keys(PROTECTED).map((file) => [file, `bytes of ${file}`])),
};
const UNUSED = ["Page/_assets/Unused two.jpg", "Page/_assets/unused.png"];

let root = "";
let stamp = 0;

const store = (): PageOpsStore => ({
  listTree: () => fsOps.listTree(root),
  ignoredFolders: () => fsOps.ignoredFolders(root),
  readPage: (page) => fsOps.readPage(root, page),
  readPages: (pages) => fsOps.readPages(root, pages),
  readRootOrder: () => fsOps.readRootOrder(root),
  createPage: (page, text, writes) => fsOps.createPage(root, root, page, text, writes),
  duplicatePage: (from, to, pages, writes) => fsOps.duplicatePage(root, root, from, to, pages, writes),
  movePages: (moves, writes) => fsOps.movePages(root, root, moves, writes),
  restorePages: (moves, writes) => fsOps.restorePages(root, root, moves, writes),
  moveToTrash: (paths) => fsOps.moveToTrash(root, root, paths, `2026-12-01 10.00.0${stamp++}`),
  listTrash: () => fsOps.listTrash(root),
});

async function workspace(files: Record<string, string>) {
  // The one beforeEach made, when a test makes its own.
  if (root !== "") await fs.rm(path.dirname(root), { recursive: true, force: true });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-unused-"));
  root = path.join(tmp, "ws");
  stamp = 0;
  await writeTree(root, files);
}

beforeEach(() => workspace(USES));
afterEach(async () => {
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});

const scan = async () => scanWorkspace(await readTree(root));
/** Every file in the workspace by its bytes, `.trash/` left out. */
async function files(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [rel, node] of await readTree(root)) {
    if (rel.startsWith(".trash") || node.kind !== "file") continue;
    out[rel] = node.bytes.toString("utf8");
  }
  return out;
}
const trashOnDisk = async () => [...(await readTree(root)).keys()].filter((rel) => rel.startsWith(".trash/"));

describe("which files are offered", () => {
  test("only files in _assets folders that no page uses, every way a page can use one", async () => {
    const snapshot = await loadSnapshot(store());
    expect(readFrontmatter(snapshot.pages.get("Bad.md")!.text).kind).toBe("unreadable");
    const unused = unusedFiles(snapshot);
    for (const [file, rule] of Object.entries(PROTECTED)) expect(unused, `${file}: ${rule}`).not.toContain(file);
    expect(unused).toEqual(UNUSED);
  });

  test("the link fixture, with every reference syntax, has nothing unused", async () => {
    await workspace(LINK_WORKSPACE);
    expect(unusedFiles(await loadSnapshot(store()))).toEqual([]);
  });

  test("planned again after the confirmation: a file a page started using meanwhile stays, and one never confirmed is left alone", async () => {
    await fs.writeFile(path.join(root, "A.md"), "now ![](Page/_assets/unused.png)\n");
    const plan = planCleanUp(await loadSnapshot(store()), ["Page/_assets/unused.png"]);
    expect(plan).toBeNull();
    const all = planCleanUp(await loadSnapshot(store()));
    expect(all?.paths).toEqual(["Page/_assets/Unused two.jpg"]);
  });
});

// Unknown means used (DECISIONS "Clean Up Unused Images…"): a file whose name
// appears anywhere in any page's text is never offered, in whatever form (the
// owner's rule).
describe("a file a page names in a way the app itself doesn't follow isn't offered (gate review, 2026-12-22)", () => {
  const offered = async (text: string, files: string[]) => {
    await workspace({ "Page.md": text, ...Object.fromEntries(files.map((file) => [file, "x"])) });
    return unusedFiles(await loadSnapshot(store()));
  };

  test("in an obsidian://open link, which Obsidian opens (its Copy Obsidian URL writes it)", async () => {
    expect(await offered("[scan](obsidian://open?vault=ws&file=Page%2F_assets%2Fscan.pdf)\n", ["Page/_assets/scan.pdf"])).toEqual([]);
  });

  test("in a fenced block a plugin draws (Admonition's ad-note)", async () => {
    expect(await offered("```ad-note\n![[drawn.png]]\n```\n", ["Page/_assets/drawn.png"])).toEqual([]);
  });

  test("in a file:// link to it", async () => {
    await workspace({ "Page/_assets/linked.pdf": "x" });
    await writeTree(root, { "Page.md": `[scan](file://${encodeURI(path.join(root, "Page/_assets/linked.pdf"))})\n` });
    expect(unusedFiles(await loadSnapshot(store()))).toEqual([]);
  });

  const NAME = "Мій план (1) & co.png";
  const url = encodeURIComponent(NAME);
  test.each([
    ["an HTML comment", `<!-- ${NAME} -->`],
    ["an Obsidian comment", `%%${NAME}%%`],
    ["inline code", `\`${NAME}\``],
    ["a code block", `\`\`\`js\nshow("${NAME}")\n\`\`\``],
    ["math", `$\\text{${NAME}}$`],
    ["plain text, in another letter case", `see ${NAME.toUpperCase()} there`],
    ["plain text in the other Unicode form", `see ${NAME.normalize("NFD")}`],
    ["plain text wrapped over a line, in a quote", "> see Мій план\n> (1) & co.png"],
    ["a Dataview field", `banner:: ${NAME}`],
    ["an <object>", `<object data="Page/_assets/${NAME.replace("&", "&amp;")}"></object>`],
    ["an inline style", `<div style="background: url(Page/_assets/${url})"></div>`],
    ["%-encoding in code", `\`${url}\``],
    ["%-encoding inside another link's address", `[x](https://x.y/open?path=${encodeURIComponent(`Page/_assets/${url}`)})`],
    ["%-encoding next to bytes that aren't UTF-8", `\`%FF${url}\``],
    ["a space written + in an address", `[x](obsidian://open?file=${url.replaceAll("%20", "+")})`],
    ["a space written as in a shell", `\`open Мій\\ план\\ \\(1\\)\\ \\&\\ co.png\``],
    ["Markdown escapes", "see Мій план \\(1\\) \\& co\\.png"],
    ["JSON escapes in code", `\`${JSON.stringify(NAME).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}\``],
    ["a property's key", `---\n"${NAME}": yes\n---`],
  ])("in %s", async (_, text) => {
    expect(await offered(`${text}\n`, [`Page/_assets/${NAME}`, "Page/_assets/other.png"])).toEqual(["Page/_assets/other.png"]);
  });

  test("on a page in .trash/, and in every _assets folder that has a file of that name", async () => {
    const files = ["A/_assets/x.png", "B/_assets/x.png", "B/_assets/y.png", "B/_assets/z.png"];
    await workspace({
      "A.md": "`x.png`\n",
      ".trash/2026-11-03 09.00.00 deleted/Gone.md": "`y.png`\n",
      ...Object.fromEntries(files.map((file) => [file, "x"])),
    });
    expect(unusedFiles(await loadSnapshot(store()))).toEqual(["B/_assets/z.png"]);
  });
});

// A picture left behind by an undo wasn't offered, as another page's has its name.
describe("a file with the name of one that is used", () => {
  const [ORPHAN, USED] = ["Головна/_assets/лого чернетка.png", "Клієнти/Пекарня/_assets/лого чернетка.png"];
  const LINK = "![](./%D0%9F%D0%B5%D0%BA%D0%B0%D1%80%D0%BD%D1%8F/_assets/%D0%BB%D0%BE%D0%B3%D0%BE%20%D1%87%D0%B5%D1%80%D0%BD%D0%B5%D1%82%D0%BA%D0%B0.png)";
  const offered = async (more: Record<string, string>, page = LINK) => {
    await workspace({ "Головна.md": "Без картинок.\n", "Клієнти.md": `${page}\n`, [ORPHAN]: "x", [USED]: "x", ...more });
    return unusedFiles(await loadSnapshot(store()));
  };

  test("is offered when every place that says the name is a link to the other one", async () => {
    expect(await offered({})).toEqual([ORPHAN]);
    expect(await offered({ "Ще.md": `<img src="${USED}">\n\n![лого](<${USED}>)\n` })).toEqual([ORPHAN]);
    expect(await offered({ ".trash/2026-11-03 09.00.00 deleted/Стара.md": `![](<${USED}>)\n` })).toEqual([ORPHAN]);
  });

  test.each<[string, Record<string, string>, string?]>([
    ["a link that finds it by its name alone", {}, "![[лого чернетка.png]]"],
    ["words beside the link", {}, `${LINK} лого чернетка.png`],
    ["another page's code", { "Ще.md": "`лого чернетка.png`\n" }],
    ["another page's cover", { "Ще.md": `---\ncover: "${USED}"\n---\n` }],
    ["a link that leads nowhere", { "Ще.md": "![](Нема/_assets/лого%20чернетка.png)\n" }],
    ["a deleted page", { ".trash/2026-11-03 09.00.00 deleted/Стара.md": "лого чернетка.png\n" }],
    ["a deleted page whose own it was", { ".trash/2026-11-03 09.00.00 deleted/Головна/Стара.md": "![](../Головна/_assets/лого%20чернетка.png)\n" }],
  ])("stays with %s", async (_, more, page) => {
    expect(await offered(more, page)).toEqual([]);
  });
});

describe("moving them to .trash/ and back", () => {
  test("they go into one deleted event, no reference changes, and one Restore brings them back byte for byte", async () => {
    const before = await scan();
    const filesBefore = await files();
    const plan = planCleanUp(await loadSnapshot(store()));
    expect(plan?.paths).toEqual(UNUSED);
    await applyPlan(store(), plan!);

    expect(diffVerdicts(before, await scan())).toEqual([]);
    const left = await files();
    for (const file of UNUSED) expect(left[file], file).toBeUndefined();
    const events = (await fsOps.listTrash(root)).filter((e) => e.folder.startsWith(".trash/2026-12-01"));
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({ kind: "deleted", deleted: UNUSED });
    expect(trashSummary(event.entries, event.deleted)).toEqual({ main: ["Unused two.jpg", "unused.png"], along: "" });

    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore.renamed).toEqual([]);
    await applyPlan(store(), restore);
    expect(await files()).toEqual(filesBefore);
    expect(diffVerdicts(before, await scan())).toEqual([]);
    // Only the events the fixture had are left on disk.
    expect((await trashOnDisk()).filter((rel) => rel.startsWith(".trash/2026-12-01"))).toEqual([]);
  });

  test("while in .trash/ they follow their page through a rename, and come back into its new folder", async () => {
    await applyPlan(store(), planCleanUp(await loadSnapshot(store()))!);
    const rename = planRename(await loadSnapshot(store()), "Page.md", "Renamed");
    expect(rename).toMatchObject({ kind: "move" });
    await applyPlan(store(), rename as never);
    const event = (await fsOps.listTrash(root)).find((e) => e.folder.startsWith(".trash/2026-12-01"))!;
    expect(event.deleted).toEqual(["Renamed/_assets/Unused two.jpg", "Renamed/_assets/unused.png"]);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), event));
    const after = await files();
    expect(after["Renamed/_assets/unused.png"]).toBe("u");
    expect(after["Renamed/_assets/Unused two.jpg"]).toBe("u2");
  });

  // Gate review, 2026-12-22 (gate1-format.md M1): with files of more than one
  // folder in the event, a restore took the top folders for what was deleted.
  const PICTURES: Record<string, Record<string, string>> = {
    "two pages": { "A.md": "a\n", "A/_assets/x.png": "X", "B.md": "b\n", "B/_assets/y.png": "Y" },
    "a page and its subpage": { "A.md": "a\n", "A/_assets/x.png": "X", "A/Sub.md": "s\n", "A/Sub/_assets/y.png": "Y" },
    "one page, one of them in a folder inside _assets": { "A.md": "a\n", "A/_assets/x.png": "X", "A/_assets/2024/y.png": "Y" },
  };
  test.each(Object.entries(PICTURES))("files of %s come back where they were, with no question", async (_, tree) => {
    await workspace(tree);
    const filesBefore = await files();
    await applyPlan(store(), planCleanUp(await loadSnapshot(store()))!);
    const [event] = await fsOps.listTrash(root);
    expect(event.deleted).toEqual(Object.keys(tree).filter((file) => file.endsWith(".png")).sort());

    const restore = planRestore(await loadSnapshot(store()), event);
    await applyPlan(store(), restore);
    expect(await files()).toEqual(filesBefore);
    expect(restore.renamed).toEqual([]);
    expect(await trashOnDisk()).toEqual([]);
  });

  test("files of two pages: those of a page renamed meanwhile follow it, and come back into its new folder", async () => {
    await workspace(PICTURES["two pages"]);
    await applyPlan(store(), planCleanUp(await loadSnapshot(store()))!);
    await applyPlan(store(), planRename(await loadSnapshot(store()), "A.md", "Renamed") as never);
    const [event] = await fsOps.listTrash(root);
    const restore = planRestore(await loadSnapshot(store()), event);
    await applyPlan(store(), restore);
    expect(await files()).toEqual({ "Renamed.md": "a\n", "Renamed/_assets/x.png": "X", "B.md": "b\n", "B/_assets/y.png": "Y" });
  });

  test("files of three pages: one's subpage moved away and one page deleted meanwhile, and a name taken: each goes to its own place", async () => {
    await workspace({
      "A.md": "a\n",
      "A/Sub.md": "s\n",
      "A/Sub/_assets/s.png": "S",
      "A/_assets/x.png": "X",
      "B.md": "b\n",
      "B/_assets/y.png": "Y",
      "Deep/C.md": "c\n",
      "Deep/C/_assets/z.png": "Z",
    });
    await applyPlan(store(), planCleanUp(await loadSnapshot(store()))!);
    await applyPlan(store(), planMove(await loadSnapshot(store()), "A/Sub.md", { page: "B.md" }) as never);
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Deep/C.md" }));
    await writeTree(root, { "A/_assets/x.png": "another\n" });

    const event = (await fsOps.listTrash(root)).find((e) => e.deleted?.includes("A/_assets/x.png"))!;
    expect(event.deleted).toEqual(["B/Sub/_assets/s.png", "A/_assets/x.png", "B/_assets/y.png", "Deep/C/_assets/z.png"]);
    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore.renamed).toEqual([{ from: "A/_assets/x.png", to: "A/_assets/x (2).png" }]);
    await applyPlan(store(), restore);
    expect(await files()).toEqual({
      "A.md": "a\n",
      "A/_assets/x.png": "another\n",
      "A/_assets/x (2).png": "X",
      "B.md": "b\n",
      "B/Sub.md": "s\n",
      "B/Sub/_assets/s.png": "S",
      "B/_assets/y.png": "Y",
      "Deep/C/_assets/z.png": "Z",
    });
  });
});
