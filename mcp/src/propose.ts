// The connector's proposing tools: what an agent asks for is worked out here as
// far as an agent can see the notebook, and handed to the engine, which puts
// it where the person finds it (proposals.rs). Nothing here changes a note.
//
// What stops a proposal that only the person's side can know (a name that
// belongs to something the agent doesn't see) isn't told: the person sees it.

import { nameKey, pageFileName } from "../../src/lib/fileNames.ts";
import { indexOfPaths, workspaceIndex } from "../../src/lib/linkResolver.ts";
import { pageDir } from "../../src/lib/links.ts";
import { lineDiff } from "../../src/lib/lineDiff.ts";
import { planCreate, planMove, planRename, type CreatePlan, type MovePlan, type Place, type Refusal, type Snapshot } from "../../src/lib/pageOps.ts";
import { newAddresses } from "../../src/lib/addresses.ts";
import { LONGEST_LINE, MOST_LINES, MOST_SITES, whyNotShowable, type NotShowable } from "../../src/lib/showable.ts";
import { displayTitle, fileNameOf, titleOnCreate } from "../../src/lib/pageTitle.ts";
import { missingLinks, type ProposalState, type ProposalSummary } from "../../src/lib/proposalView.ts";
import { isEngineError, type Draft, type NotebookStore, type Proposed } from "./engine.ts";
import { cut, loadNotebook, pageAt, part, placeAt, readListed, Refused, tree, type Tree } from "./notebook.ts";

const NEXT = "It waits for the person, who accepts or rejects it in Relievo. Until then the notebook is as it was: say that you proposed it, not that it is done.";

/** The person answers these in the window, so they don't stop a proposal. */
const LEFT_TO_THE_PERSON = { despiteUnreadable: true, replaceTitle: true } as const;

/** Where `parent` puts a page: "" is the top level. */
function placeOf(all: Tree, parent: string): Place {
  if (parent.trim() === "" || parent.trim() === "/") return "top";
  const node = placeAt(all, parent);
  return node.pagePath !== null ? { page: node.pagePath } : { folder: node.folderPath! };
}

function explain(refusal: Refusal | { kind: "ask"; property: unknown }, name: string): string {
  switch (refusal.kind) {
    case "taken":
      return `Nothing was proposed: the name ${JSON.stringify(refusal.name)} is taken there, by a page or a folder (letter case doesn't count). Read that page and propose a change to it, or pick another name.`;
    case "reserved":
    case "reservedPlace":
      return 'Nothing was proposed: "_assets" is where a page\'s pictures and files are, no pages. Pick another place or name.';
    case "intoItself":
      return "Nothing was proposed: a page can't go under itself.";
    case "sameName": {
      const { links, suggestion } = refusal.clash;
      const pages = [...new Set(links.map((l) => l.page))];
      const which = `${pages.length} ${pages.length === 1 ? "page has a link" : "pages have links"} by that name alone (${pages.slice(0, 5).join(", ")}${pages.length > 5 ? "…" : ""})`;
      return `Nothing was proposed: another page is named ${JSON.stringify(name)}, and ${which}, which would open the new one instead.${suggestion === null ? " Ask the person: they can do it in Relievo." : ` Take another name, such as ${JSON.stringify(suggestion)}.`}`;
    }
    default:
      return "Nothing was proposed: that can't be worked out for this page. Ask the person to do it in Relievo.";
  }
}

function planned<T extends { kind: string }>(plan: T | Refusal | { kind: "ask"; property: unknown }, name: string): T {
  if (plan.kind === "move" || plan.kind === "create") return plan as T;
  throw new Refused(explain(plan as Refusal, name));
}

export interface Edit {
  old: string;
  new: string;
}

/** `text` with each piece replaced, in order; each must be there once. */
export function edited(text: string, edits: readonly Edit[]): string {
  let now = text;
  edits.forEach((edit, i) => {
    const which = edits.length > 1 ? `Edit ${i + 1}: ` : "";
    let [from, to] = [edit.old, edit.new];
    if (from === "") throw new Refused(`${which}old is empty. Give a piece of the page's text, or text for the whole page. Nothing was proposed.`);
    // The page's lines end with \r\n, which an agent doesn't see.
    if (!now.includes(from) && now.includes("\r\n")) [from, to] = [from, to].map((t) => t.replace(/\r?\n/g, "\r\n"));
    const times = now.split(from).length - 1;
    if (times === 0) throw new Refused(`${which}old isn't in the page as you wrote it. Copy it from read_page exactly, with its spaces and signs. Nothing was proposed.`);
    if (times > 1) throw new Refused(`${which}old is in the page ${times} times. Give a longer piece, which is there once. Nothing was proposed.`);
    const at = now.indexOf(from);
    now = now.slice(0, at) + to + now.slice(at + from.length);
  });
  return now;
}

/** Refuses what the person couldn't be shown honestly, and so couldn't accept
 * (showable.ts): the agent can do something about it, they can't. */
function ensureShowable(before: string, after: string): void {
  const sites = () => newAddresses(before, after).sites.length;
  const why: NotShowable | null = whyNotShowable(before === after ? [] : lineDiff(before, after), [before, after]) ?? (sites() > MOST_SITES ? { kind: "tooManySites", sites: sites() } : null);
  if (why === null) return;
  const says = {
    tooBig: () => `it changes ${(why as { lines: number }).lines} lines, and a person can look through ${MOST_LINES} at most. Propose a part of it, and the rest once they have accepted that.`,
    longLine: () => `line ${(why as { line: number }).line} of the text is ${(why as { characters: number }).characters} characters long, and ${LONGEST_LINE} is the most a person can look through. Don't paste a picture's bytes into a page; break a long paragraph up.`,
    tooManySites: () => `it leads to more than ${MOST_SITES} sites the page doesn't have, more than a person can check. Propose it in parts.`,
    tooOdd: () => "too many of its lines hold characters nobody sees. Write it in plain text.",
    tangled: () => "it holds very long stretches of brackets, whose links can't be read in reasonable time. Write it without, or tell the person if the page has them already.",
  };
  throw new Refused(`Nothing was proposed: ${says[why.kind]()}`);
}

/** Hands it over. What goes wrong with the notebook or the change is told as
 * for reading; anything else is the store itself. */
async function handOver(store: NotebookStore, by: string, { why, replaces }: { why: string; replaces?: string }, change: Draft): Promise<Proposed> {
  try {
    // (A price is often written with a space that doesn't break: it is a space.)
    return await store.propose(by, why.replace(/\p{Zs}/gu, " "), change, replaces);
  } catch (e) {
    if (isEngineError(e) && e.kind === "notFound" && replaces !== undefined && e.path === replaces) {
      throw new Refused(`Nothing was proposed: no proposal ${JSON.stringify(replaces)} of yours is waiting. my_proposals shows those there are; leave replaces out if none is meant.`);
    }
    if (isEngineError(e) && e.kind === "io") throw new Refused("Nothing was proposed: Relievo couldn't keep it (is the disk full?). Tell the person.");
    throw e;
  }
}

const answer = (made: Proposed, about: Record<string, unknown>) => ({
  proposal: made.id,
  state: "waiting",
  ...about,
  ...(made.already ? { already: "You had proposed exactly this; it is the same proposal." } : {}),
  next: NEXT,
});

const linksNote = ({ broken, goesAfter }: ReturnType<typeof missingLinks>) => ({
  ...(broken.length === 0 ? {} : { linksThatOpenNothing: broken.slice(0, 10).map((l) => cut(l, 200)) }),
  ...(goesAfter.length === 0 ? {} : { goesAfter: { proposals: goesAfter, why: "a link here opens what they make. Relievo shows the person that they come first" } }),
});

/** This agent's proposals that wait for the person, less the one replaced now. */
const waitingOf = async (store: NotebookStore, replaces?: string) => (await store.myProposals()).filter((p) => p.state === "waiting" && p.id !== replaces);

/** The lines a change takes out and puts in, the first few: for the agent to
 * see what it did. (The person sees every line.) */
function changedLines(before: string, after: string, most = 12) {
  const all = lineDiff(before, after);
  const lines = all.filter((l) => l.kind !== "same" && !l.alike);
  const alike = all.filter((l) => l.alike && l.kind === "added").length;
  const shown = lines.slice(0, most).map((l) => `${l.kind === "added" ? "+" : "-"}${cut(l.text.replace(/\r$/, ""), 160)}`);
  return { lines: shown, ...(lines.length > shown.length ? { moreLines: lines.length - shown.length } : {}), ...(alike > 0 ? { onlyInWhatNobodySees: `${alike} more line${alike === 1 ? "" : "s"}: line ends, spaces at the end, hidden characters or the form of letters. The person is told so. If you didn't mean it, propose it again with those lines as the page has them` } : {}) };
}

/** Proposes a change of one page: its text, its name, its place, or several of them. */
export async function proposeChange(
  store: NotebookStore,
  args: { path: string; version: string; why: string; edits?: Edit[]; text?: string; new_name?: string; new_parent?: string; replaces?: string },
  by: string,
) {
  if (args.edits !== undefined && args.text !== undefined) throw new Refused("Give edits (pieces of the text) or text (all of it), not both. Nothing was proposed.");
  const all = await tree(store);
  const page = await pageAt(store, all, args.path);
  const file = await readListed(store, page);
  if (file.hash !== args.version) throw new Refused("version isn't what the page is now: it changed since you read it, or the version is of another page. Nothing was proposed. Read it with read_page and propose on what it says now.");
  const text = args.text ?? (args.edits ? edited(file.text, args.edits) : undefined);
  const next = text ?? file.text;
  ensureShowable(file.text, next);

  let to: string | undefined;
  let name: string | undefined;
  let plan: MovePlan | null = null;
  let snapshot: Snapshot | null = null;
  if (args.new_name !== undefined || args.new_parent !== undefined) {
    snapshot = await loadNotebook(store);
    ({ plan, name } = relocate(snapshot, all, page, args, text));
    to = plan.path === page ? undefined : plan.path;
  }
  const change: Draft = { kind: "page", page, version: file.hash, ...(text === undefined ? {} : { text }), ...(to === undefined ? {} : { to }), ...(name === undefined ? {} : { name }) };
  const others = (plan?.writes ?? []).map((w) => w.path).filter((p) => p !== page && !p.startsWith("."));
  const index = workspaceIndex(all.entries);
  // Links are judged where the page is now: they follow it when it moves.
  const links = text === undefined ? { broken: [], goesAfter: [] } : missingLinks(index, page, file.text, index, page, next, await waitingOf(store, args.replaces));
  const made = await handOver(store, by, args, change);
  return answer(made, {
    page,
    ...(to === undefined ? {} : { goesTo: to }),
    // (The page's title: line says it, when a file can't have that name.)
    ...(name === undefined || name === fileNameOf(plan?.path ?? page) ? {} : { title: name }),
    ...(next === file.text ? {} : changedLines(file.text, next)),
    ...(others.length > 0 ? { linksFollowOn: { pages: others.length, first: others.slice(0, 5) } } : {}),
    ...linksNote(links),
  });
}

/** The plan of a new name or place, and the name when it is a new one. */
function relocate(snapshot: Snapshot, all: Tree, page: string, args: { new_name?: string; new_parent?: string }, text: string | undefined): { plan: MovePlan; name: string | undefined } {
  const options = { ...LEFT_TO_THE_PERSON, ...(text === undefined ? {} : { text }) };
  const typed = args.new_name?.trim();
  if (typed === "") throw new Refused("new_name is empty. Nothing was proposed.");
  const current = displayTitle(fileNameOf(page), snapshot.pages.get(page)?.text ?? "");
  const name = typed === undefined || typed === current ? undefined : typed;
  const place = args.new_parent === undefined ? null : placeOf(all, args.new_parent);
  const stays = place === null || nameKey(folderOfPlace(snapshot, place)) === nameKey(pageDir(page));
  if (stays) {
    if (name === undefined) return { plan: { kind: "move", path: page, moves: [], trashMoves: [], writes: [], notUpdated: [], touched: [] }, name };
    return { plan: planned<MovePlan>(planRename(snapshot, page, name, options), name), name };
  }
  return { plan: planned<MovePlan>(planMove(snapshot, page, place, { ...options, ...(name === undefined ? {} : { name }) }), name ?? fileNameOf(page)), name };
}

const folderOfPlace = (snapshot: Snapshot, place: Place) => pageDir(newPathIn(snapshot, place));
/** Any path in the folder a place puts pages in. */
function newPathIn(snapshot: Snapshot, place: Place): string {
  if (place === "top") return "x.md";
  if ("folder" in place) return `${place.folder}/x.md`;
  const folder = [...snapshot.index.folders].find((f) => nameKey(`${f}.md`) === nameKey(place.page));
  return `${folder ?? place.page.replace(/\.md$/i, "")}/x.md`;
}

/** Proposes a page that isn't there yet. */
export async function proposePage(store: NotebookStore, args: { name: string; parent: string; text: string; why: string; replaces?: string }, by: string) {
  const typed = args.name.trim();
  if (typed === "") throw new Refused("name is empty. Nothing was proposed.");
  const all = await tree(store);
  const place = placeOf(all, args.parent);
  const snapshot = await loadNotebook(store);
  const plan = planned<CreatePlan>(planCreate(snapshot, place, typed), typed);
  const wanted = pageFileName(typed);
  // The app would number the name; an agent is told, and can look at the page.
  if (fileNameOf(plan.path) !== wanted) throw new Refused(explain({ kind: "taken", name: wanted }, typed));
  if ((await store.placeholders()).some((p) => nameKey(p) === nameKey(plan.path))) throw new Refused(`Nothing was proposed: there is a page ${plan.path} already, only in iCloud Drive. Ask the person to download it, or pick another name.`);
  const text = titleOnCreate(args.text, typed, wanted);
  if (text.kind !== "text") throw new Refused("Nothing was proposed: the text's frontmatter (between the --- lines) can't be read as YAML. Correct it, or leave it out.");
  ensureShowable("", text.text);
  const after = indexOfPaths([...snapshot.index.files, plan.path], snapshot.index.folders);
  const links = missingLinks(snapshot.index, plan.path, "", after, plan.path, text.text, await waitingOf(store, args.replaces));
  const made = await handOver(store, by, args, { kind: "new", page: plan.path, text: text.text, name: typed });
  return answer(made, { page: plan.path, ...(typed === wanted ? {} : { title: typed }), ...linksNote(links) });
}

const SAID: Record<ProposalState, string> = {
  waiting: "the person hasn't decided",
  outdated: "the page changed since, so it can't be accepted any more: read the page again and propose anew if it is still wanted",
  replaced: "you proposed another in its place",
  unfinished: "the person accepted it, and it stopped half way: Relievo finishes it with them. The notebook doesn't have all of it yet",
  partly: "the person accepted it, and not all of it could be made: read the page again to see what is there",
  accepted: "done: the notebook has it, but for what turnedDown names, which the person doesn't want",
  rejected: "the person doesn't want it: don't propose it again unless they ask",
};

/** What of an accepted one the person didn't take. */
function notTaken({ refused }: ProposalSummary) {
  if (refused === undefined || (refused.pieces.length === 0 && !refused.place)) return {};
  const lines = refused.pieces.slice(0, 20).map(([from, to, start, end]) => (end > start ? (end - start === 1 ? `line ${end} of your text` : `lines ${start + 1} to ${end} of your text`) : `taking out ${to - from === 1 ? `line ${to}` : `lines ${from + 1} to ${to}`} of the page as it was`));
  return {
    turnedDown: {
      ...(refused.pieces.length > 0 ? { changes: `${refused.pieces.length} of ${refused.of}`, which: lines } : {}),
      ...(refused.place ? { place: "the new name or place: the page stays where it was" } : {}),
    },
  };
}

/** What became of this agent's proposals, the newest first; or one of them,
 * with the lines it changes. */
export async function myProposals(store: NotebookStore, args: { proposal?: string; from?: number }) {
  const mine = (await store.myProposals()).reverse();
  const row = (p: ProposalSummary) => ({ proposal: p.id, state: p.state, ...notTaken(p), page: p.page, ...(p.to === undefined ? {} : { goesTo: p.to }), why: p.why, made: `${p.made.slice(0, 16)}Z` });
  if (args.proposal !== undefined) {
    const one = mine.find((p) => p.id === args.proposal);
    if (!one) throw new Refused(`There is no proposal ${JSON.stringify(args.proposal)} of yours, or you replaced it, or its page isn't there any more. my_proposals without it shows those there are.`);
    const whole = await store.myProposal(one.id);
    if (whole.textsGone) return { ...row(one), means: SAID[one.state], text: "Not kept once the person has decided. Read the page to see what is there." };
    const before = whole.kind === "page" ? whole.before : "";
    return { ...row(one), means: SAID[one.state], ...changedLines(before, whole.text ?? before, 60) };
  }
  const { some, more } = part(mine, args.from, 20);
  return { count: mine.length, proposals: some.map(row), ...more, ...(some.length > 0 ? { means: Object.fromEntries([...new Set(some.map((p) => p.state))].map((s) => [s, SAID[s]])) } : {}) };
}
