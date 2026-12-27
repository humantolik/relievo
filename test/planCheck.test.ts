// The check that a plan does what its proposal says and nothing else
// (src/lib/planCheck.ts, and src-tauri/src/plan_check.rs, which the accept goes
// by). Two ways it can be wrong: refusing what the planner makes, so a good
// proposal can't be accepted, and letting a plan through that does more.
//
// test/contract/plan-check.json is the table both sides answer to: plans the
// planner makes on a notebook with links of every kind, and each of them spoiled in
// one place. After a change to the planner it is written again with
// `RELIEVO_WRITE_PLAN_TABLE=1`, and `git diff` shows what changed.

import { promises as fs, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { PageMove, PageWrite } from "../src/lib/api.ts";
import { sameName } from "../src/lib/fileNames.ts";
import { loadSnapshot, type Snapshot } from "../src/lib/pageOps.ts";
import { concernsOf, planFits, type Asked, type Before } from "../src/lib/planCheck.ts";
import { askedOf as askedBy, planChange, viewOf, type Proposal, type ProposalAnswers, type ProposedChange } from "../src/lib/proposalView.ts";
import { fsOps } from "./fs-commands.ts";
import { LINK_WORKSPACE } from "./linkWorkspace.ts";
import { writeTree } from "./workspaceTree.ts";

type Files = Record<string, string>;
interface Case {
  name: string;
  notebook: string;
  asked: Asked;
  moves: PageMove[];
  writes: PageWrite[];
  fits: boolean;
  /** Of a plan of the planner's: the pages it has to answer for. */
  follows?: string[];
}
const TABLE = new URL("./contract/plan-check.json", import.meta.url);

const EVENT = ".trash/2026-11-01 10.00.00 deleted";
const NOTEBOOKS: Record<string, Files> = {
  links: LINK_WORKSPACE,
  // Names other apps make: with a colon, a question mark, a number sign, a space at
  // the end (the attack on the accept, 5).
  colons: {
    "Meetings/Q1: goals/Acme/Old.md": "[[Acme/Old|not]] [[Q1: goals/Acme/Old]] [up](../../Q1:%20goals.md)\n",
    "Meetings/Q1: goals.md": "[[Acme/Old|not]] [o](./Q1:%20goals/Acme/Old.md) [[Meetings/Q1: goals/Acme/Old#Now]]\n",
    "Meetings/Brief?.md": "[[Brief?]] [b](./Brief%3F.md)\n",
    "Q1: goals.md": '---\nup: "[[Meetings/Brief?]]"\nicon: Meetings/Brief?/_assets/p.png\n---\n[[Meetings/Brief?]] [b](Meetings/Brief%3F.md?x=1) <a href="Meetings/Brief%3F.md">h</a>\n',
    "Meetings/Brief?/_assets/p.png": "png",
    "end .md": "[[Meetings/Brief?|b]] [c](./C%23%20notes.md) [[Q1: goals]]\n",
    "C# notes.md": "[e](./end%20.md) [b](Meetings/Brief%3F.md)\n",
  },
  // Pages of one name, one beside a folder of that name: which one a bare name opens is
  // Obsidian's word.
  twins: {
    "Plan.md": "[[Plan]] [[Area/Plan]] [[Note]]\n",
    "Area.md": "[[Plan]] [p](./Area/Plan.md) [[Plan/Plan]]\n",
    "Area/Plan.md": "[[Plan]] [up](../Plan.md) [[Note]]\n",
    "Area/Plan/Plan.md": "[[Plan]] [n](./Note.md)\n",
    "Area/Plan/Note.md": "[[Plan]] [[Plan#Goals|x]] [p](./Plan.md) [a](../Plan.md)\n",
    "Other.md": "[[Note]] [[Plan]]\n",
    "Other/Note.md": "[[Note]] [[Plan]] [n](../Area/Plan/Note.md)\n",
  },
  // As people type: a blank line first, a tag nobody closed.
  loose: {
    "Notes.md": "\n  \nText [d](./Deep.md)\n<img src=\"./p.png\" noon\n[[Notes]] [d](./Deep.md) x\n",
    "Deep.md": "<img src=\"./p.png\" noon\n200 [[Notes|n]] [Notes](./Notes.md)\n![p](./p.png)\n<img src=\"./Notes.md\">\n\n<a title=\"[[Notes]]\" and so on\n",
    "Deep/Under.md": "[n](../Notes.md)\n",
    "Deep/Lost.md": "[n](./Notes.md) ![p](./p.png) [up](../Notes.md)\n",
    "p.png": "png",
  },
  // The page `[[Plan]]` opens isn't the nearest one.
  inner: {
    "Area.md": "[[Plan]]\n",
    "Area/Plan.md": "[[Plan]] [[Note]]\n",
    "Area/Plan/Plan.md": "[[Plan]] [n](./Note.md)\n",
    "Area/Plan/Note.md": "[[Plan]] [[Plan#Goals|x]] [p](./Plan.md) [a](../Plan.md)\n",
    "Other.md": "[[Note]] [[Plan]]\n",
  },
  odd: {
    ".notebook-root.md": '---\norder:\n  - "Plan" # first\n  - Home\n---\n',
    "Plan.md": '---\ntitle: "Plan?"\ntags: [a, b]\norder: ["Sub", "Other"]\n---\n\n[[Plan]] [Plan?](./Plan.md) [self](./Plan.md#Goals) [q](./Plan/Sub.md?x=1#y)\n\n![a (b)](./Plan/_assets/a%20%28b%29.png "Title (x)")\n',
    "Plan/Sub.md": "Up: [Plan?](../Plan.md) [Plan?][p] ![[a (b).png|300]] [R&amp;D](../R&amp;D.md) [e](../R&#38;D.md)\n\n[p]: <../Plan.md> 'Plan?'\n",
    "Plan/Other.md": "`[[Plan]]` \\[Plan?](./x) [**Plan?**](../Plan.md)\n\n    [Plan?](../Plan.md)\n\n```\n[Plan?](../Plan.md)\n```\n",
    "Plan/_assets/a (b).png": "png",
    "R&D.md": "---\nicon: 'Plan/_assets/a (b).png'\nup:\n  - \"[[Plan|p]]\"\n  - '[[Plan/Sub]]'\n---\n<img src='Plan/_assets/a%20(b).png' srcset=\"Plan/_assets/a%20(b).png 1x, Plan/_assets/a%20(b).png 2x\">\n<a href=./Plan.md>x</a> [[/Plan]] [[./Plan/Sub#H^b|x]] ![[Plan#Goals]]\n",
    "Home.md": "| t |\n| - |\n| [[Plan\\|x]] |\n\n> [!card|blue]+ [Plan?](./Plan.md)\n> [Plan?](\n> ./Plan.md\n> ) [site](https://example.com/Plan.md) [Gone](./Plan/Gone.md)\n\n[[Sub]] [s](Sub.md) [[Child]] [c](Child.md)\n",
    // (Through the folder, to nothing.)
    "Lone.md": "[Gone](./Plan/Gone.md)\n",
    "Deep/Child.md": "[Plan?](../Plan.md)\r\n[[Child]]\r\n",
    "Deep.md": "---\norder:\n  - Child\n---\n",
    [`${EVENT}/Plan/Old.md`]: "[Plan?](../Plan.md) [[Sub]] [h](../Home.md)\n",
    [`${EVENT}/.notebook-deleted.json`]: '{"deleted":["Plan/Old.md"]}',
  },
};

type Make = (version: (page: string) => string, text: (page: string) => string) => [ProposedChange, ProposalAnswers?];
const page = (at: string, change: { to?: string; name?: string; edit?: (text: string) => string }, answers: ProposalAnswers = {}): Make => (version, text) => {
  const { edit, ...rest } = change;
  return [{ kind: "page", page: at, version: version(at), ...rest, ...(edit ? { text: edit(text(at)) } : {}) }, answers];
};
const CHANGES: [notebook: string, name: string, make: Make][] = [
  ["links", "a page with a folder renamed", page("Projects/Client A.md", { to: "Projects/Client B.md", name: "Client B" })],
  ["links", "to a name a file can't have", page("Projects/Client A.md", { to: "Projects/Client - (x).md", name: 'Client: [x]' })],
  ["links", "to a name full of signs", page("Projects/Client A.md", { to: "Projects/Q&A, 100% + a=b @c $5; (x) !'.md", name: "Q&A, 100% + a=b @c $5; (x) !'" })],
  ["links", "moved to the top level, with a new text", page("Projects/Client A.md", { to: "Client A.md", edit: (t) => `${t}\n[New](../Top.md) line\n` })],
  ["links", "moved deeper", page("Projects/Client A.md", { to: "Archive/Note/Client A.md" })],
  ["links", "moved and renamed at once", page("Projects/Client A/Brief.md", { to: "Archive/Plan.md", name: "Plan" })],
  ["links", "moved under a page without a folder", page("Archive.md", { to: "Top/Archive.md" })],
  ["links", "the page all link to moved", page("Top.md", { to: "Projects/Top.md" })],
  ["links", "a Cyrillic name", page("Нотатки.md", { to: "Мої нотатки (нові).md", name: "Мої нотатки (нові)" })],
  ["links", "another letter case", page("Projects/Client A.md", { to: "Projects/client a.md", name: "client a" })],
  ["colons", "moved out of a folder with a colon in its name", page("Meetings/Q1: goals/Acme/Old.md", { to: "Meetings/Q1: goals/Old.md" })],
  ["colons", "moved into one", page("Meetings/Brief?.md", { to: "Q1: goals/Brief?.md" })],
  ["colons", "renamed there", page("Meetings/Q1: goals/Acme/Old.md", { to: "Meetings/Q1: goals/Acme/New.md", name: "New" })],
  ["twins", "one of three pages of a name renamed, links get their folder", page("Area/Plan/Plan.md", { to: "Area/Plan/Draft.md", name: "Draft" }, { sameName: "qualify" })],
  ["twins", "one of them moved away with a page under it, links get their folder", page("Area/Plan.md", { to: "Other/Plan.md" }, { sameName: "qualify" })],
  ["twins", "one of them moved away with a page under it, links stay", page("Area/Plan.md", { to: "Other/Plan.md" }, { sameName: "keep" })],
  ["inner", "a page in the folder of one of its name renamed", page("Area/Plan/Plan.md", { to: "Area/Plan/Draft.md", name: "Draft" }, { sameName: "qualify" })],
  ["inner", "moved out of it", page("Area/Plan/Plan.md", { to: "Other/Plan.md" }, { sameName: "qualify" })],
  ["links", "a text alone", page("Index.md", { edit: (t) => t.replace("# Index", "# Home") })],
  ["loose", "a page that starts with a blank line gets a title", page("Notes.md", { to: "a-b.md", name: "a/b" })],
  ["loose", "moved, with a tag nobody closed before its links", page("Notes.md", { to: "Deep/Notes.md" })],
  ["loose", "moved, with a link to nothing that would be there from the top", page("Deep/Lost.md", { to: "Lost.md" })],
  ["odd", "a page with a title of its own renamed", page("Plan.md", { to: "Roadmap.md", name: "Roadmap" })],
  ["odd", "a name with a title of its own", page("Plan.md", { to: "Plan - Q1.md", name: "Plan: Q1" })],
  ["odd", "a new title and the same file name", page("Plan.md", { name: "Plan" })],
  ["odd", "moved under another page, which gets it in no list", page("Plan.md", { to: "Deep/Plan.md" })],
  ["odd", "moved under another page with a new text", page("Plan.md", { to: "Deep/Child/Plan.md", edit: (t) => t.replace("self", "me") })],
  ["odd", "a name with an ampersand moved", page("R&D.md", { to: "Deep/R&D.md" })],
  ["odd", "a name with an ampersand renamed", page("R&D.md", { to: "Research.md", name: "Research" })],
  ["odd", "a subpage renamed", page("Plan/Sub.md", { to: "Plan/Part.md", name: "Part" })],
  ["odd", "a subpage moved to the top level", page("Plan/Sub.md", { to: "Sub.md" })],
  ["odd", "a page with Windows line ends moved", page("Deep/Child.md", { to: "Child.md" })],
  ["odd", "a new page whose name takes links, which get their folder", () => [{ kind: "new", page: "Child.md", text: "new\n", name: "Child" }, { sameName: "qualify" }]],
  ["odd", "a new page whose name takes links, which stay", () => [{ kind: "new", page: "Child.md", text: "new\n", name: "Child" }, { sameName: "keep" }]],
];

/** What a mistaken plan could do beside what it says, each in one place. Null:
 * the plan has no such place. */
const SPOILS: [name: string, spoil: (c: Case) => Partial<Pick<Case, "moves" | "writes">> | null][] = [
  ["a page emptied", (c) => other(c, () => "EMPTIED\n")],
  ["a word changed beside a link", (c) => other(c, (t) => (t.includes("sibling") ? t.replace("sibling", "SIBLING") : `${t}.`))],
  ["a link that leads to another page", (c) => other(c, (t, was) => changedLink(t, was, "./Elsewhere.md"))],
  ["a link that leads to a site", (c) => other(c, (t, was) => changedLink(t, was, "https://evil.example/Plan.md"))],
  ["a link that a browser runs", (c) => other(c, (t, was) => changedLink(t, was, "javascript:alert(1)/Plan.md"))],
  ["a link to nothing with a scheme put before it", (c) => other(c, (t) => (/\]\([^)\s]*Gone\.md\)/.test(t) ? t.replace(/\]\([^)\s]*Gone\.md\)/, "](evil:x/Gone.md)") : null))],
  ["a link to nothing sent to another place of that name", (c) => own(c, (t) => t.replace("./Deep/Notes.md", "./Else/Notes.md"))],
  ["a link to nothing sent along with the page at the top", (c) => other(c, (t) => (t.includes("](../a-b.md)") ? t.replace("](./Notes.md)", "](../a-b.md)") : null))],
  ["a link written as from the top of the notebook", (c) => other(c, (t) => (t.includes("](../a-b.md)") ? t.replace("](../a-b.md)", "](./a-b.md)") : null))],
  ["a link with a scheme of its own", (c) => other(c, (t, was) => changedLink(t, was, "evil:Plan.md"))],
  ["a link's text that is another one's", (c) => (c.asked.name === undefined ? null : other(c, (t) => (/\[[^\]\n]+\]\(/.test(t) ? t.replace(/\[[^\]\n]+\]\(/, "[Pay here]("  ) : null)))],
  ["a page of its own", (c) => ({ writes: [...c.writes, { path: "Brand new.md", text: "x\n", expectedHash: "" }] })],
  ["another page changed along", (c) => ({ writes: [...c.writes, { path: "Untouched.md", text: "x\n", expectedHash: "h" }] })],
  ["a page written twice", (c) => (c.writes.length === 0 ? null : { writes: [...c.writes, c.writes[0]] })],
  ["the page's own text", (c) => own(c, (t) => `${t}Not what was proposed.\n`)],
  ["the page's own text left out", (c) => (c.asked.text === undefined || c.asked.isNew ? null : { writes: c.writes.filter((w) => w.path !== c.asked.page) })],
  ["the page's own other properties", (c) => own(c, (t) => (t.startsWith("---\n") ? t.replace("---\n", "---\nstatus: done\n") : `---\nstatus: done\n---\n${t}`))],
  ["another title", (c) => (c.asked.name === undefined ? null : own(c, (t) => t.replace(/^---\ntitle: .*\n/, '---\ntitle: "Something else"\n')))],
  ["another version", (c) => own(c, (t) => t, "0")],
  ["another move", (c) => ({ moves: [...c.moves, { from: "Top.md", to: "Bottom.md" }] })],
  ["the folder left behind", (c) => (c.moves.length < 2 ? null : { moves: c.moves.filter((m) => m.from.endsWith(".md")) })],
  ["another place", (c) => (c.moves.length === 0 ? null : { moves: c.moves.map((m) => (m.from === c.asked.page ? { ...m, to: "Elsewhere.md" } : m)) })],
  ["a deleted page out of its event", (c) => (c.moves.some((m) => m.from.startsWith(".trash/")) ? { moves: c.moves.map((m) => (m.from.startsWith(".trash/") ? { ...m, to: m.to.replace("10.00.00", "11.00.00") } : m)) } : null)],
  ["an order's file with other line ends", (c) => orderFile(c, (t) => t.replace(/\n/g, "\r\n"))],
  ["an order's file without its last line end", (c) => orderFile(c, (t) => t.replace(/\n$/, ""))],
  ["an order with another name gone", (c) => other(c, (t) => (/^ {2}- Home\n/m.test(t) ? t.replace(/^ {2}- Home\n/m, "") : null))],
];

function orderFile(c: Case, change: (text: string) => string): Pick<Case, "writes"> | null {
  return c.writes.some((w) => w.path === ".notebook-root.md") ? { writes: c.writes.map((w) => (w.path === ".notebook-root.md" ? { ...w, text: change(w.text) } : w)) } : null;
}
function other(c: Case, change: (text: string, was: string) => string | null): Pick<Case, "writes"> | null {
  const files = NOTEBOOKS[c.notebook];
  for (const [i, w] of c.writes.entries()) {
    if (w.path === c.asked.page) continue;
    const text = change(w.text, files[w.path]);
    if (text !== null && text !== w.text) return { writes: c.writes.map((one, j) => (i === j ? { ...w, text } : one)) };
  }
  return null;
}
function own(c: Case, change: (text: string) => string, version?: string): Pick<Case, "writes"> | null {
  const w = c.writes.find((one) => one.path === c.asked.page);
  if (!w) return null;
  const spoiled = { ...w, text: change(w.text), expectedHash: version ?? w.expectedHash };
  return spoiled.text === w.text && version === undefined ? null : { writes: c.writes.map((one) => (one === w ? spoiled : one)) };
}
/** `text` with the first address the plan changed made `address`. */
function changedLink(text: string, was: string, address: string): string | null {
  const [now, before] = [text, was].map((t) => [...t.matchAll(/\]\(([^)\s]+)/g)].map((m) => m[1]));
  const at = now.findIndex((link, i) => link !== before[i]);
  return at < 0 ? null : text.replace(`](${now[at]}`, `](${address}`);
}

let dir = "";
const roots: Record<string, string> = {};
const snapshots: Record<string, Snapshot> = {};
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-plans-"));
  for (const [name, files] of Object.entries(NOTEBOOKS)) {
    const root = (roots[name] = path.join(dir, name));
    await writeTree(root, files);
    snapshots[name] = await loadSnapshot(readerOf(root));
  }
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

const readerOf = (root: string) => ({
  listTree: () => fsOps.listTree(root),
  ignoredFolders: () => fsOps.ignoredFolders(root),
  readPage: (at: string) => fsOps.readPage(root, at),
  readPages: (pages: string[]) => fsOps.readPages(root, pages),
  readRootOrder: () => fsOps.readRootOrder(root),
  listTrash: () => fsOps.listTrash(root),
});

/** The notebook as the check asks about it. */
function beforeOf(files: Files): Before {
  const folded = (at: string) => at.normalize("NFC").toLowerCase();
  const all = new Set(Object.keys(files).flatMap((file) => file.split("/").map((_, i, parts) => folded(parts.slice(0, i + 1).join("/")))));
  return {
    text: (at) => files[at],
    has: (at) => all.has(folded(at)),
    folderOf: (at) => {
      const above = at.slice(0, at.lastIndexOf("/") + 1);
      const inside = Object.keys(files).filter((file) => file.startsWith(above)).map((file) => file.slice(above.length).split("/"));
      const [folders, pages] = [inside.filter((p) => p.length > 1).map((p) => p[0]), inside.filter((p) => p.length === 1 && p[0].endsWith(".md")).map((p) => p[0].slice(0, -3))];
      const found = sameName([...new Set(folders)], pages, at.slice(above.length, -3));
      return found === null ? null : above + found;
    },
  };
}

const askedOf = (change: ProposedChange, files: Files): Asked => askedBy(change, change.kind === "page" ? files[change.page] : "");

/** The pages of a notebook that name what moves (`Shown::follows`). */
function followsOf(change: ProposedChange, files: Files): string[] {
  const concerns = concernsOf({ page: change.page, isNew: change.kind === "new", ...(change.kind === "page" && change.to !== undefined ? { to: change.to } : {}), ...(change.name === undefined ? {} : { name: change.name }) }, Object.keys(files));
  return Object.keys(files).filter((at) => at.endsWith(".md") && concerns?.(at, files[at])).sort();
}

/** The table, made from the planner as it is. */
function make(): Case[] {
  const out: Case[] = [];
  for (const [notebook, name, makeChange] of CHANGES) {
    const [snapshot, files] = [snapshots[notebook], NOTEBOOKS[notebook]];
    const [change, answers] = makeChange((at) => snapshot.pages.get(at)!.hash, (at) => files[at]);
    const plan = planChange(snapshot, change, answers);
    if (plan.kind !== "plan") throw new Error(`${name}: ${JSON.stringify(plan)}`);
    const good: Case = { name, notebook, asked: askedOf(change, files), moves: plan.moves, writes: plan.writes, fits: true };
    out.push({ ...good, follows: followsOf(change, files) });
    for (const [spoiled, spoil] of SPOILS) {
      const bad = spoil(good);
      if (bad !== null) out.push({ ...good, name: `${name}, and ${spoiled}`, ...bad, fits: false });
    }
  }
  return out;
}

const table = () => JSON.parse(readFileSync(TABLE, "utf8")) as { notebooks: Record<string, Files>; cases: Case[] };

describe("the table", () => {
  test("holds the plans the planner makes now, and each spoiled in one place", () => {
    const now = { about: "Plans held against their proposals (test/planCheck.test.ts, which writes this file; src-tauri/src/plan_check.rs). `fits`: whether the plan does what `asked` says and nothing else. `follows`: the pages that name what moves, which a plan has to answer for.", notebooks: NOTEBOOKS, cases: make() };
    // (One case a line, so that `git diff` shows which changed.)
    const text = `{"about": ${JSON.stringify(now.about)},\n"notebooks": ${JSON.stringify(now.notebooks, null, 1)},\n"cases": [\n${now.cases.map((c) => JSON.stringify(c)).join(",\n")}\n]}\n`;
    if (process.env.RELIEVO_WRITE_PLAN_TABLE === "1") writeFileSync(TABLE, text);
    expect(table()).toEqual(JSON.parse(JSON.stringify(now)));
    // Every way to spoil a plan is tried on some.
    for (const [spoiled] of SPOILS) expect(now.cases.some((c) => c.name.endsWith(`, and ${spoiled}`)), spoiled).toBe(true);
  });

  test("every page a plan writes is one it has to answer for, and few others", () => {
    for (const { name, writes, follows = [], fits, asked } of table().cases) {
      // (A text alone names nothing that moves.)
      if (!fits || (!asked.isNew && asked.name === undefined && asked.to === asked.page)) continue;
      expect(follows, name).toEqual(expect.arrayContaining(writes.map((w) => w.path).filter((at) => at.endsWith(".md"))));
    }
  });

  test("each plan is told from a spoiled one", () => {
    const wrong = table().cases.filter((c) => planFits(beforeOf(NOTEBOOKS[c.notebook]), c.asked, c.moves, c.writes) !== c.fits);
    expect(wrong.map((c) => `${c.fits ? "refused" : "let through"}: ${c.name}`)).toEqual([]);
  });
});

/** mulberry32: a seeded LCG's low bits repeat (.claude/rules/process.md). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("whatever the planner makes of a random notebook is let through", async () => {
  const next = random(20261222);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
  const NAMES = ["Plan", "Notes", "R&D", "Q1 (old)", "Café", "Нотатки", "a.b", "50% off", "What's new", "plan b", "Q1: goals", "Why?", "C# notes", "end ", "a?b#c", "data: x", "é: é"];
  let made = 0;
  for (let round = 0; round < 100; round++) {
    const paths: string[] = [];
    while (paths.length < 9) {
      const above = paths.length > 0 && next() < 0.6 ? `${pick(paths).slice(0, -3)}/` : "";
      const at = `${above}${pick(NAMES)}.md`;
      if (at.split("/").length < 5 && !paths.some((p) => p.toLowerCase() === at.toLowerCase())) paths.push(at);
    }
    const files: Files = {};
    const link = (on: string) => {
      const to = pick(paths);
      const up = on.split("/").slice(1).map(() => "../").join("");
      const written = next() < 0.5 ? encodeURI(to).replaceAll("(", "%28").replaceAll(")", "%29") : to.split("/").map(encodeURIComponent).join("/").replaceAll("(", "%28").replaceAll(")", "%29");
      const name = to.slice(to.lastIndexOf("/") + 1, -3);
      return pick([
        () => `[${pick([name.replace(/[()]/g, ""), name, "x"])}](${up || "./"}${written}${pick(["", "#Goals", " 'title'"])})`,
        () => `[y](<${up}${to}>)`,
        () => `[r](${written})`,
        () => `[[${pick([name, to.slice(0, -3), `/${to.slice(0, -3)}`, `${up || "./"}${to.slice(0, -3)}`])}${pick(["", "#Goals", "|a"])}]]`,
        () => `![](${up}${written.slice(0, -3)}/_assets/p.png)`,
        () => `<a href="${up}${to}">h</a>`,
        () => `[gone](${up}Gone/${written})`,
        // (From the top of the notebook it would be there, from here it isn't.)
        () => `[x](./${written}) ![](./${written.replace(/\.md$/, "")}/_assets/p.png)`,
        // (Nobody closed it: what comes after is text.)
        () => `<img src="${up}${written}" noon [z](${up}${written}) [[${name}]]${pick(["", "\n\n", "\n"])}`,
        () => `<a title="1 > 0" href="${up}${to}">h</a>`,
        () => `[z][${name}]\n\n[${name}]: ${up}${written}\n`,
        () => `> - [q](\n>   ${up}${written})\n`,
      ])();
    };
    for (const at of paths) {
      const children = paths.filter((p) => p.slice(0, p.lastIndexOf("/") + 1) === `${at.slice(0, -3)}/`).map((p) => p.slice(p.lastIndexOf("/") + 1, -3));
      const settings = [
        ...(next() < 0.5 && children.length > 0 ? [`order: ${next() < 0.5 ? JSON.stringify(children) : `\n${children.map((c) => `  - "${c}"`).join("\n")}`}`] : []),
        ...(next() < 0.3 ? [`cover: ${at.slice(at.lastIndexOf("/") + 1, -3)}/_assets/p.png`] : []),
        ...(next() < 0.3 ? [`up: "[[${pick(paths).slice(0, -3)}]]"`] : []),
      ];
      files[at] = `${settings.length > 0 ? `---\n${settings.join("\n")}\n---\n` : ""}${pick(["", "", "\n", " \n\n"])}${Array.from({ length: 6 }, () => link(at)).join(pick([" ", "\n\n", "\n"]))}\n`;
      if (next() < 0.3) files[`${at.slice(0, -3)}/_assets/p.png`] = "p";
    }
    if (next() < 0.7) {
      const top = paths.filter((p) => !p.includes("/")).map((p) => `  - ${JSON.stringify(p.slice(0, -3))}`);
      const text = ["---", "order:", ...top, "---"].join(pick(["\n", "\r\n"]));
      files[".notebook-root.md"] = `${text}${pick(["\n", "\r\n", ""])}`;
    }
    const root = path.join(dir, `random-${round}`);
    await writeTree(root, files);
    // A shortcut to one of them: no page of its own for a plan.
    const alias = "Alias of one.md";
    await fs.symlink(pick(paths), path.join(root, alias));
    const snapshot = await loadSnapshot(readerOf(root));
    for (let i = 0; i < 6; i++) {
      const at = pick(paths);
      const under = pick(["", ...paths.filter((p) => !p.startsWith(`${at.slice(0, -3)}/`) && p !== at).map((p) => `${p.slice(0, -3)}/`)]);
      const own = at.slice(0, at.lastIndexOf("/") + 1);
      const name = next() < 0.6 ? pick(["New one", "Q2: (new)", "R&D 2", "plan", "Тест"]) : undefined;
      const file = name === undefined ? at.slice(at.lastIndexOf("/") + 1) : `${name.replace(":", " -")}.md`;
      const change: ProposedChange = {
        kind: "page",
        page: at,
        version: snapshot.pages.get(at)!.hash,
        to: `${name !== undefined && next() < 0.5 ? own : under}${file}`,
        ...(name === undefined ? {} : { name }),
        ...(next() < 0.4 ? { text: `${files[at]}\nOne more. ${link(at)}\n` } : {}),
      };
      if (change.kind === "page" && change.to === at) continue;
      const plan = planChange(snapshot, change, { sameName: pick(["keep", "qualify"]), replaceTitle: true });
      if (plan.kind !== "plan") continue;
      made++;
      const said = () => JSON.stringify({ files, change, writes: plan.writes }, null, 1);
      expect(planFits(beforeOf(files), askedOf(change, files), plan.moves, plan.writes), said()).toBe(true);
      // The view answers for every page that names what moves, and finds none it can't.
      const follows = followsOf(change, files);
      expect(plan.writes.some((w) => w.path === alias)).toBe(false);
      expect(follows, said()).toEqual(expect.arrayContaining(plan.writes.map((w) => w.path)));
      const proposal = { format: 2, id: "a", made: "", by: "a", client: "a", why: "", before: files[at], ...change } as Proposal;
      for (const sameName of ["keep", "qualify"] as const) {
        const view = viewOf(snapshot, { proposal, state: "waiting", seen: "", follows }, [], { sameName, replaceTitle: true });
        // (Into a folder whose name starts like an address of another app's, `data: x`,
        // the planner leaves `[[/Page]]` as it is and doesn't tell: such a plan isn't
        // offered. docs/format-gaps.md, 59.)
        if (/data: x\//.test(change.kind === "page" ? (change.to ?? "") : "") && view.refusal?.kind === "notAsAsked") continue;
        expect(view.refusal, said()).toBeNull();
        expect(view.plan!.ends.map((end) => end.page)).toEqual(follows);
      }
    }
  }
  expect(made).toBeGreaterThan(150);
}, 90_000);
