// Where a link leads is asked in many places, built on three branches
// (docs/joining.md): by a click and the look of a link that leads nowhere (both
// `linkTarget`), by a card, by "what links here", by the search ("links to …"), by
// the question before a delete and by a rename, by an agent that asks what links to a
// page, and by the rename it proposes. One table of links, on real files, for all of them: they may
// never answer differently.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { cardTarget, linkTarget, type ClickedLink } from "../src/editor/linkTarget.ts";
import { findBacklinks } from "../src/lib/backlinks.ts";
import { linkingPages } from "../src/lib/linkingPages.ts";
import { applyPlan, loadSnapshot, planDelete, planRename, type PageOpsStore, type Snapshot } from "../src/lib/pageOps.ts";
import { fileNameOf } from "../src/lib/pageTitle.ts";
import { linksTo } from "../mcp/src/notebook.ts";
import type { NotebookStore } from "../mcp/src/engine.ts";
import { acceptProposal, showProposal, type AcceptRequest, type ProposalStore } from "../src/lib/proposals.ts";
import { fsOps } from "./fs-commands.ts";
import { proposalOps } from "./proposal-commands.ts";
import { writeTree } from "./workspaceTree.ts";

let root: string;
beforeEach(async () => void (root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "relievo-one-")))));
afterEach(() => fs.rm(root, { recursive: true, force: true }));

const store = (): PageOpsStore =>
  ({
    listTree: () => fsOps.listTree(root),
    ignoredFolders: () => fsOps.ignoredFolders(root),
    readPage: (page: string) => fsOps.readPage(root, page),
    readPages: (pages: string[]) => fsOps.readPages(root, pages),
    readRootOrder: () => fsOps.readRootOrder(root),
    listTrash: () => fsOps.listTrash(root),
    movePages: (moves, writes) => fsOps.movePages(root, root, moves, writes),
  }) as PageOpsStore;

const PLAN = "Клієнти/План.md";
const PAGE = "Deep/Links.md";
const NFD = (text: string) => text.normalize("NFD");
const FILES = {
  [PLAN]: "# План\n\n## Кухня\n",
  "What?.md": "what\n",
  "A/Dup.md": "a\n",
  "B/Dup.md": "b\n",
  "Folder/In.md": "in\n",
  "Deep/Q1: goals.md": "q\n",
  ".notebookignore": "Code/\n",
  "Code/app.md": "secret\n",
};
const md = (href: string): ClickedLink => ({ kind: "markdown", href });
const wiki = (source: string): ClickedLink => ({ kind: "wikilink", source });

/** What stands in the page, the link as a click has it, and the page it leads to, or why it leads to none. */
const LINKS: [string, ClickedLink, string][] = [
  ["[a](../Клієнти/План.md)", md("../Клієнти/План.md"), PLAN],
  [`[a](../${encodeURI("Клієнти/План.md")}#Кухня)`, md(`../${encodeURI("Клієнти/План.md")}#Кухня`), PLAN],
  [NFD("[a](../Клієнти/План.md)"), md(NFD("../Клієнти/План.md")), PLAN],
  ["[a](Клієнти/План.md)", md("Клієнти/План.md"), PLAN],
  ["[a](План)", md("План"), PLAN],
  ["[[План]]", wiki("[[План]]"), PLAN],
  [NFD("[[план|наш]]"), wiki(NFD("[[план|наш]]")), PLAN],
  ["![[Клієнти/План#Кухня]]", wiki("![[Клієнти/План#Кухня]]"), PLAN],
  ["> [!card|blue]- Див. [[План]]\n> Далі", wiki("[[План]]"), PLAN],
  ["> [!card]- Назва\n>\n> [План](../Клієнти/План.md)", md("../Клієнти/План.md"), PLAN],
  ["[a](<../What?.md>)", md("../What?.md"), "What?.md"],
  ["[a](../What%3F.md?x=1#y)", md("../What%3F.md?x=1#y"), "What?.md"],
  ["[[What?]]", wiki("[[What?]]"), "What?.md"],
  ["[[Dup]]", wiki("[[Dup]]"), "ambiguous"],
  // A colon in a name makes no address of it, and dots mean one place, from the page's folder.
  ["[[Q1: goals]]", wiki("[[Q1: goals]]"), "Deep/Q1: goals.md"],
  ["[a](./Q1:%20goals.md)", md("./Q1:%20goals.md"), "Deep/Q1: goals.md"],
  ["[a](./План.md)", md("./План.md"), "missing"],
  ["[a](../Folder/)", md("../Folder/"), "folder"],
  ["[a](../Code/app.md)", md("../Code/app.md"), "ignored"],
  ["[[Code/app]]", wiki("[[Code/app]]"), "ignored"],
  ["[[Nope]]", wiki("[[Nope]]"), "missing"],
  ["[a](./Nope.md)", md("./Nope.md"), "missing"],
  ["[a](https://example.com/План.md)", md("https://example.com/План.md"), "web"],
];

const leads = (snapshot: Snapshot, link: ClickedLink) => {
  const target = linkTarget(snapshot.index, PAGE, link);
  return target.kind === "page" ? target.path : target.kind;
};
const pagesOf = (snapshot: Snapshot) => [...snapshot.pages.keys()].sort();
/** The pages "what links here" lists for `page`. */
async function linkHere(snapshot: Snapshot, page: string): Promise<string[]> {
  const titles = new Map(pagesOf(snapshot).map((p) => [p, fileNameOf(p)]));
  const { pages = [] } = await fsOps.pagesNaming(root, fileNameOf(page));
  return findBacklinks({ target: page, index: snapshot.index, pages, titles }).map((link) => link.page);
}

/** The pages ⌘K finds for "links to" `page`. */
async function linkingTo(snapshot: Snapshot, page: string): Promise<string[]> {
  const naming = (names: string[]) => fsOps.pagesLinking(root, names, null);
  const read = (pages: string[]) => fsOps.readPages(root, pages);
  return [...(await linkingPages([page], { naming, read, index: snapshot.index, open: null })).keys()];
}

describe.each(LINKS)("%s", (text, link, expected) => {
  test("means one thing everywhere", async () => {
    await writeTree(root, { ...FILES, [PAGE]: `${text}\n` });
    const before = await loadSnapshot(store());
    expect(leads(before, link)).toBe(expected);
    // Alone in its paragraph it is a card (a link to a part of a page is none).
    const card = cardTarget(before.index, PAGE, link);
    const whole = !/[#^]/.test(link.kind === "markdown" ? link.href : link.source);
    const cards: Record<string, string | null> = { ambiguous: "ambiguous", missing: "missing", folder: null, ignored: null, web: null };
    expect(card && (card.kind === "page" ? card.path : card.kind)).toBe(whole ? (expected in cards ? cards[expected] : expected) : null);
    for (const page of pagesOf(before)) {
      const here = page === expected ? [PAGE] : [];
      expect(await linkHere(before, page), `links to ${page}`).toEqual(here);
      expect(await linkingTo(before, page), `found as linking to ${page}`).toEqual(here);
      expect(planDelete(before, { page }).incoming.map((i) => i.page), `deleting ${page}`).toEqual(here);
    }
    if (!before.pages.has(expected)) return;

    const plan = planRename(before, expected, "Нова назва", { sameName: "keep" });
    if (plan.kind !== "move") throw new Error(plan.kind);
    await applyPlan(store(), plan);
    const after = await loadSnapshot(store());
    const renamed = `${expected.slice(0, expected.lastIndexOf("/") + 1)}Нова назва.md`;
    expect(await linkHere(after, renamed)).toEqual([PAGE]);
    expect(await linkingTo(after, renamed)).toEqual([PAGE]);
    // The old link leads nowhere now, so it is the text that followed.
    expect(leads(after, link)).toBe("missing");
    expect(after.pages.get(PAGE)!.text).not.toBe(before.pages.get(PAGE)!.text);
  });
});

// The connector asks the same (docs/connector.md): an agent that looks for links, and
// a rename it proposes, which Rust's own reader checks (planCheck.ts, plan_check.rs).
describe.each(LINKS)("%s, for an agent", (text, _link, expected) => {
  test("leads to the same page, and follows a proposed rename as it follows a rename", async () => {
    await writeTree(root, { ...FILES, [PAGE]: `${text}\n` });
    const before = await loadSnapshot(store());
    const reader = { ...store(), placeholders: async () => [] } as unknown as NotebookStore;
    for (const page of pagesOf(before)) {
      const here = page === expected ? [PAGE] : [];
      expect((await linksTo(reader, { path: page })).pages.map((p) => p.path), `an agent's links to ${page}`).toEqual(here);
    }
    if (!before.pages.has(expected)) return;

    const plan = planRename(before, expected, "Нова назва", { sameName: "keep" });
    if (plan.kind !== "move") throw new Error(plan.kind);
    const to = `${expected.slice(0, expected.lastIndexOf("/") + 1)}Нова назва.md`;
    const kept = { folder: path.join(root, "..", `${path.basename(root)}-data`), journal: path.join(root, "..", `${path.basename(root)}-journal`) };
    const facts = { format: 2, id: "a-1", made: new Date().toISOString(), by: "a", client: "a", why: "w", kind: "page", page: expected, version: before.pages.get(expected)!.hash, to, name: "Нова назва" };
    await writeTree(kept.folder, { "a-1.json": JSON.stringify(facts), "a-1.before.md": before.pages.get(expected)!.text });
    try {
      const window = {
        ...store(),
        proposalsList: () => proposalOps.list(root, kept),
        proposalShow: (id: string) => proposalOps.show(root, kept, id),
        proposalAccept: ({ id, seen, notebook, moves, writes, ends, part }: AcceptRequest) => proposalOps.accept(root, root, kept, id, seen, notebook, moves, writes, ends, part, facts.made),
        proposalReject: () => Promise.reject(new Error("not asked")),
      } as ProposalStore;
      const view = await showProposal(window, "a-1", { sameName: "keep" });
      expect(view.refusal).toBeNull();
      expect(view.others.map(({ page }) => page)).toEqual([PAGE]);
      await acceptProposal(window, view);
      expect((await fsOps.readPage(root, PAGE)).text).toBe(plan.writes.find((w) => w.path === PAGE)!.text);
    } finally {
      await fs.rm(kept.folder, { recursive: true, force: true });
    }
  });
});
