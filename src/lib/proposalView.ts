// What a proposal would do to the notebook, worked out from a reading of it
// (docs/proposals.md): the plan, every line that changes, the pieces the person can
// take or refuse, and all they should know before saying yes. Pure functions: the
// window works a view out in a worker (planners.ts), and the connector (mcp/) plans
// with `planChange` before it hands a proposal over.
//
// - The planner is the one every rename in the app uses (pageOps.ts), and what it
//   makes is held against the proposal as Rust does at the accept (planCheck.ts).
// - Who made a proposal and why are the agent's own words, and so is its text:
//   shown as text, never as something the app says.
// - What can't be shown honestly can't be accepted (showable.ts).

import { newAddresses, type Address } from "./addresses";
import type { PageMove, PageWrite, WrittenPage } from "./api";
import { lookOfName, mixedWords, oddIn, runsBothWays } from "./characters";
import { isEmoji } from "./emoji";
import { isReservedPageName, nameKey } from "./fileNames";
import { readFrontmatter } from "./frontmatter";
import { lineDiff, type DiffLine } from "./lineDiff";
import { ignoredPathOf, indexOfPaths, isInIgnored, namesFile, pageFolderOf, resolveLinkPath, resolvePlainPath, resolveWikilink, type Resolution, type WorkspaceIndex } from "./linkResolver";
import { applyMoves, mapPath, referencesIn, type Reads, type Reference } from "./linkRewrite";
import { pageDir } from "./links";
import { fileOf, isListedPage, planCreateAt, planMove, planRename, ROOT_ORDER_FILE, type CreatePlan, type MovePlan, type Refusal, type SameNameAnswer, type Snapshot } from "./pageOps";
import { displayTitle, fileNameOf } from "./pageTitle";
import type { TreeEntry } from "./pageTree";
import { chosenText, linesOfPiece, piecesOf, type Piece } from "./pieces";
import { planFits, sumOf, type Asked, type Before } from "./planCheck";
import { hiddenIn, isTangled, MOST_SITES, whyNotShowable, type NotShowable } from "./showable";

/** What a proposal would do. Paths are from the notebook's folder. */
export type ProposedChange =
  | {
      kind: "page";
      page: string;
      /** The SHA-256 of the bytes the agent read. */
      version: string;
      /** The page's whole new text, when it changes; links in it as the page
       * is now, before any move. */
      text?: string;
      /** Where the page goes, when it is moved or renamed. */
      to?: string;
      /** The new name as typed, when it is renamed. */
      name?: string;
    }
  | {
      kind: "new";
      page: string;
      text: string;
      /** Its name as typed. */
      name?: string;
    };

/** A proposal: its file (`<id>.json`) with its texts in it. They go once it is
 * decided or replaced (`textsGone`): then `before` and `text` are missing. */
export type Proposal = {
  format: number;
  id: string;
  /** UTC, `2026-12-22T14:30:05.120Z`. */
  made: string;
  /** What the agent's app calls itself. Nothing proves it. */
  by: string;
  /** Which client of the connector's made it: the name the person set it up with,
   * or `start:…` when they gave none. */
  client: string;
  why: string;
  /** The proposals of the same client's that this one takes the place of. */
  replaces?: string[];
  textsGone?: true;
} & ((Extract<ProposedChange, { kind: "page" }> & { /** The text of `version`. */ before: string }) | Extract<ProposedChange, { kind: "new" }>);

/** Not decided: `waiting` for the person; `outdated`, it can't be accepted any
 * more; `replaced`, its agent has proposed another in its place. Accepted:
 * `unfinished`, it stopped half way and waits to be finished like any rename
 * that did (journalNoteText); `partly`, it stopped and was left so, or another
 * program changed pages in between (`missed`). */
export type ProposalState = "waiting" | "outdated" | "replaced" | "unfinished" | "partly" | "accepted" | "rejected";

export interface ProposalSummary {
  id: string;
  state: ProposalState;
  made: string;
  by: string;
  /** As `Proposal.client`: what is refused by agent goes by this, not by `by`. */
  client: string;
  why: string;
  kind: "page" | "new";
  page: string;
  /** Whether the page's text changes. */
  text: boolean;
  to?: string;
  name?: string;
  decided?: string;
  /** `partly`: the pages finishing left as they are. */
  missed?: string[];
  /** Accepted: what of it the person didn't take: how many pieces there were, those
   * they refused (from and to in the lines before, from and to in the proposed ones,
   * counted from 0), and whether the page kept its name and place. */
  refused?: { of: number; pieces: [number, number, number, number][]; place: boolean };
}

export interface ListedProposals {
  proposals: ProposalSummary[];
  /** Files in the folder that aren't proposals this app can read. */
  unreadable: string[];
}

export interface ShownProposal {
  proposal: Proposal;
  state: ProposalState;
  decided?: string;
  /** The hash of the proposal's file: accepting gives it back. */
  seen: string;
  /** The notebook before anything of it was read for the plan, as one hash;
   * accepting gives it back too. Missing once it is decided. */
  notebook?: string;
  /** The pages a plan for all of it has to answer for: they name what moves, in
   * something that reads like a link (plan_check.rs `Moving`). */
  follows?: string[];
  /** Whether the page as it is would be kept before an accept, to go back to. */
  wayBack?: boolean;
}

/** What a page holds after the accept: one of `ShownProposal.follows`, written or
 * not, by `sumOf` its text (planCheck.ts). */
export interface PageEnd {
  page: string;
  sum: string;
}

export interface AcceptedProposal {
  page: string;
  version: string;
  written: WrittenPage[];
}

/** What the person answers when the planner asks, as for a rename of their own. */
export interface ProposalAnswers {
  sameName?: SameNameAnswer;
  replaceTitle?: boolean;
  despiteUnreadable?: boolean;
}

/** Why a change can't be made as it is: the planner's refusal, or a question
 * it takes an answer to (`sameName`, `ask`, `unreadable`); `outdated`: the page
 * isn't the version the agent read; `keptOut`: `path`, where the page would go or
 * what it would move, is or holds something the app stays out of
 * (`.notebookignore`); `notAsAsked`: what was
 * worked out does more than the proposal says (a mistake of the app's); `nothing`:
 * nothing of it is chosen; `settings`: the page's settings could be read, and couldn't
 * be with this; `tooSlow`: working it out took too long; `failed`: it
 * couldn't be worked out at all (a mistake of the app's). */
export type ChangeRefusal = Refusal | { kind: "ask"; property: unknown } | { kind: "outdated" } | { kind: "keptOut"; path: string } | { kind: "notAsAsked" } | { kind: "nothing" } | { kind: "settings" } | NotShowable | { kind: "tooSlow" } | { kind: "failed" };

export interface ChangePlan {
  kind: "plan";
  /** Where the page is after it, and the text it then holds. */
  page: string;
  text: string;
  moves: PageMove[];
  writes: PageWrite[];
  notUpdated: MovePlan["notUpdated"];
  /** The files there are after it. */
  after: WorkspaceIndex;
}

const isPlan = (plan: { kind: string }): plan is MovePlan | CreatePlan => plan.kind === "move" || plan.kind === "create";

/** What `change` does to the notebook in `snapshot`. */
export function planChange(snapshot: Snapshot, change: ProposedChange, answers: ProposalAnswers = {}): ChangePlan | ChangeRefusal {
  const closed = keptOutOf(snapshot, change);
  if (closed !== null) return closed;
  if (change.kind === "new") {
    const place = placeOf(snapshot, change.page);
    if (place !== null) return place;
    const plan = planCreateAt(snapshot, change.page, change.text, fileNameOf(change.page), answers);
    if (!isPlan(plan)) return plan;
    const after = indexOfPaths([...snapshot.index.files, change.page], snapshot.index.folders, snapshot.index.ignored);
    return { kind: "plan", page: change.page, text: change.text, moves: [], writes: plan.writes ?? [], notUpdated: plan.notUpdated ?? [], after };
  }
  const { page, version, text, to, name } = change;
  const file = snapshot.pages.get(page);
  if (!file) return { kind: "missing", path: page };
  if (file.hash !== version) return { kind: "outdated" };
  if (to === undefined && name === undefined) {
    const next = text ?? file.text;
    return { kind: "plan", page, text: next, moves: [], writes: [{ path: page, text: next, expectedHash: version }], notUpdated: [], after: snapshot.index };
  }
  const goesTo = to ?? page;
  const options = { ...answers, ...(text === undefined ? {} : { text }) };
  let plan: ReturnType<typeof planRename>;
  if (nameKey(pageDir(goesTo)) === nameKey(pageDir(page))) {
    plan = planRename(snapshot, page, name ?? fileNameOf(goesTo), options);
  } else {
    const place = placeOf(snapshot, goesTo);
    if (place !== null) return place;
    const dir = pageDir(goesTo);
    plan = planMove(snapshot, page, dir === "" ? "top" : { folder: dir }, { ...options, ...(name === undefined ? {} : { name }) });
  }
  if (!isPlan(plan)) return plan;
  // The name rules make another file name of it than the proposal says.
  if (plan.path !== goesTo) return { kind: "taken", name: fileNameOf(goesTo) };
  const keptOut = plan.moves.find((m) => snapshot.index.ignored.some((path) => `${nameKey(path)}/`.startsWith(`${nameKey(m.from)}/`)));
  if (keptOut) return { kind: "keptOut", path: keptOut.from };
  const own = plan.writes.find((w) => w.path === page);
  const moves = [...plan.moves, ...plan.trashMoves];
  return { kind: "plan", page: plan.path, text: own?.text ?? file.text, moves, writes: plan.writes, notUpdated: plan.notUpdated, after: applyMoves(snapshot.index, plan.moves) };
}

/** The connector takes such a place in without a word, since a refusal would say
 * what the person keeps to themselves: here they are told. */
function keptOutOf(snapshot: Snapshot, change: ProposedChange): ChangeRefusal | null {
  const goesTo = change.kind === "new" ? change.page : change.to;
  return goesTo !== undefined && isInIgnored(snapshot.index, goesTo) ? { kind: "keptOut", path: goesTo } : null;
}

/** What `proposal` asks for, as a plan is held against it (planCheck.ts). */
export function askedOf(proposal: ProposedChange, before = ""): Asked {
  const { page, name } = proposal;
  const named = name === undefined ? {} : { name };
  if (proposal.kind === "new") return { page, to: page, ...named, isNew: true, version: "", before: "", text: proposal.text };
  const { to, version, text } = proposal;
  return { page, to: to ?? page, ...named, isNew: false, version, before, ...(text === undefined ? {} : { text }) };
}

/** The notebook in `snapshot`, as the check asks about it. */
function beforeOf(snapshot: Snapshot): Before {
  const paths = new Set([...snapshot.index.files, ...snapshot.index.folders].map(nameKey));
  return {
    text: (page) => (page.startsWith(".trash/") ? snapshot.trash.pages.get(page)?.file.text : textNow(snapshot, page)),
    has: (path) => paths.has(nameKey(path)),
    folderOf: (page) => pageFolderOf(snapshot.index, page),
  };
}

/** Why no page can go to `page`'s folder, or null: it is the top level, a
 * folder that is there, or the folder of a page that is. */
function placeOf(snapshot: Snapshot, page: string): Refusal | null {
  const dir = pageDir(page);
  if (dir.split("/").some(isReservedPageName) || isReservedPageName(fileNameOf(page))) return { kind: "reservedPlace" };
  return dir === "" || snapshot.index.folders.has(dir) || isListedPage(snapshot, `${dir}.md`) ? null : { kind: "missing", path: `${dir}.md` };
}

/** What the person takes of a proposal: which pieces of the new text, by their
 * places in `ProposalView.pieces`, and whether the page gets its new name and
 * place. What isn't taken is refused with the accept. */
export interface Choice {
  taken: number[];
  place: boolean;
}

/** One piece of the change of the page's text, as it is shown and chosen. */
export interface ViewPiece extends Piece {
  taken: boolean;
  /** Its lines, those that go and those that come. */
  lines: DiffLine[];
}

/** Another page that changes with a proposal. */
export interface ChangedPage {
  /** Its path now; `.notebook-root.md` holds the order of the top-level pages. */
  page: string;
  /** Where it is after, when it moves along. */
  to?: string;
  /** It is a deleted one, in `.trash/`: its links follow too. */
  deleted?: true;
  difference: DiffLine[];
}

/** What a person should know before saying yes, of the change as it is chosen: none
 * of it stops an accept. proposalWords.ts says it in words. Lines are numbered in the
 * text the page then has; 0 is its new name. */
export interface ProposalNotes {
  /** Characters that show nothing or turn text around, and which: `U+202E`; in the
   * new name, spaces of another kind too. */
  unseen: { line: number; characters: string[] }[];
  /** How many lines are put in with spaces that aren't the ordinary one. */
  spaces: number;
  /** Lines written both ways, which may show in another order than they are in. */
  bothWays: number[];
  /** Words of two alphabets where one passes for the other, and numbers with a
   * letter in them. */
  mixed: { line: number; words: string[] }[];
  /** Pages there are whose name or title can't be told from the page's new one. */
  looksLike: string[];
  /** Addresses out of the notebook the page didn't have before, as a browser reads
   * them, a picture's among them, which is asked for when the page is opened. */
  addresses: Address[];
  /** The sites among them that are new to the page. */
  sites: string[];
  /** Where links of the new text lead, as written, that open nothing, or one
   * of several pages. */
  broken: string[];
  /** Links on pages, as the app can't write them for the new place. */
  notFollowing: { page: string; link: string }[];
  /** Shortcuts (symbolic links) in the notebook that lead to what moves, and
   * lead nowhere after. (Shortcuts to folders aren't in the listing.) */
  shortcuts: string[];
  /** Other waiting proposals this would outdate: about pages it changes. */
  outdates: string[];
  /** Other waiting proposals this one goes after: links in its text open the
   * page they make, or put in its new place. */
  goesAfter: string[];
  /** How many pages under it go with it, and how many deleted ones that were under it
   * move along inside `.trash/`, so that a restore puts them in the right place. */
  along: { pages: number; deleted: number };
  /** How many lines of the page change so that it shows, and how many only in what
   * nobody sees. */
  lines: { shows: number; alike: number };
}

export interface ProposalView extends ShownProposal {
  /** The page's title as the app shows it after. */
  title: string;
  /** Where the page is after. */
  page: string;
  /** All the proposal's changes of the page's text, each to take or refuse; from the
   * version the agent read, so an outdated one still shows what was proposed. A new
   * page is one. */
  pieces: ViewPiece[];
  /** The new name and place, to take or refuse; null when it has none. */
  place: { from: string; to: string; name?: string; taken: boolean } | null;
  /** The page itself as it is chosen, every line, before and after: what follows a
   * new name in it too. */
  difference: DiffLine[];
  /** The page's whole text after the accept, to the byte; null when it can't be
   * accepted. */
  text: string | null;
  /** Every other page that changes, those in `.trash/` last. */
  others: ChangedPage[];
  /** The page and its folder, from where to where. */
  moves: PageMove[];
  notes: ProposalNotes;
  /** Why it can't be accepted as it is; null when it can. */
  refusal: ChangeRefusal | null;
  /** What accepting does, exactly; null when it can't be accepted. */
  plan: { moves: PageMove[]; writes: PageWrite[]; ends: PageEnd[] } | null;
  /** The answers and the choice it was made with. */
  answers: ProposalAnswers;
  choice: Choice;
}

const NOTES: ProposalNotes = { unseen: [], spaces: 0, bothWays: [], mixed: [], looksLike: [], addresses: [], sites: [], broken: [], notFollowing: [], shortcuts: [], outdates: [], goesAfter: [], along: { pages: 0, deleted: 0 }, lines: { shows: 0, alike: 0 } };

/** One proposal, and all that accepting `choice` of it (all of it, when left out)
 * would do to the notebook in `snapshot`. `waiting`: the other proposals that wait. */
export function viewOf(snapshot: Snapshot, shown: ShownProposal, waiting: readonly ProposalSummary[], answers: ProposalAnswers = {}, choice?: Choice): ProposalView {
  const { proposal } = shown;
  // (Decided ones have no texts any more: nothing of them can be shown.)
  const before = (proposal.kind === "page" ? proposal.before : "") ?? "";
  const proposed = proposal.text ?? before;
  const whole = lineDiff(before, proposed);
  // (Before anything else is made of it: it may be made to cost much.)
  const isOpen = shown.state === "waiting" || shown.state === "outdated";
  const hidden = isOpen ? whyNotShowable(whole, [before, proposed]) : null;
  if (hidden !== null) return { ...bareView(shown, answers), title: displayTitle(fileNameOf(proposal.page), ""), difference: whole, refusal: hidden };
  const pieces = proposal.kind === "new" ? (proposed === "" ? [] : [{ before: [0, 0], after: [0, whole.length], alike: false, at: [0, whole.length] } as Piece]) : piecesOf(whole);
  const all: Choice = { taken: pieces.map((_, i) => i), place: true };
  const chosen = proposal.kind === "new" ? all : (choice ?? all);
  const text = chosenText(before, proposed, pieces, chosen.taken);
  const taken = new Set(chosen.taken);
  const place = proposal.kind === "page" && (proposal.to !== undefined || proposal.name !== undefined) ? { from: proposal.page, to: proposal.to ?? proposal.page, ...(proposal.name === undefined ? {} : { name: proposal.name }), taken: chosen.place } : null;
  const page = place?.taken ? place.to : proposal.page;
  const view: ProposalView = {
    ...bareView(shown, answers),
    page,
    title: displayTitle(fileNameOf(page), text ?? proposed),
    pieces: pieces.map((piece, i) => ({ ...piece, taken: taken.has(i), lines: linesOfPiece(whole, piece) })),
    place,
    difference: text === null || text === proposed ? whole : lineDiff(before, text),
    choice: chosen,
  };
  if (!isOpen) return view;
  const change = text === null ? null : chosenChange(proposal, text, chosen.place);
  view.notes = notesOnText(snapshot, view, before, text ?? proposed);
  // (All of them: a site is told by name, or the change isn't taken.)
  if (view.notes.sites.length > MOST_SITES) return { ...view, refusal: { kind: "tooManySites", sites: view.notes.sites.length } };
  if (change === null) return { ...view, refusal: { kind: "nothing" } };
  if (shown.state === "outdated") return { ...view, refusal: keptOutOf(snapshot, change) ?? { kind: "outdated" } };

  // (Some of the changes there, without the others, may name a key twice.)
  const cantBeRead = (page: string) => readFrontmatter(page).kind === "unreadable";
  if (change.kind === "page" && change.text !== undefined && cantBeRead(change.text) && !cantBeRead(before)) return { ...view, refusal: { kind: "settings" } };

  const plan = planChange(snapshot, change, answers);
  if (plan.kind !== "plan") return { ...view, refusal: plan };
  // As Rust holds it to at the accept: one it wouldn't make isn't offered.
  if (!planFits(beforeOf(snapshot), askedOf(change, before), plan.moves, plan.writes)) return { ...view, refusal: { kind: "notAsAsked" } };
  // Of every page that names what moves, it says how it ends, once its links are seen
  // to open what they opened: a page left out would keep links that open nothing.
  const follows = change.kind === "page" && change.to === undefined && change.name === undefined ? [] : (shown.follows ?? []);
  const writes = new Map(plan.writes.map((w) => [w.path, w.text]));
  const holds = (path: string) => writes.get(path) ?? textBefore(snapshot, path);
  const shared = follows.length > 0 ? sharedNames(snapshot.index, plan.after) : new Set<string>();
  const wasOn = (path: string) => (path === proposal.page ? (change.text ?? before) : textBefore(snapshot, path));
  if (!follows.every((path) => stillLeads(snapshot, plan, shared, path, wasOn(path), holds(path)))) return { ...view, refusal: { kind: "notAsAsked" } };
  const ends = follows.map((path) => ({ page: path, sum: sumOf(holds(path)) }));
  const inTrash = (path: string) => path.startsWith(".trash/");
  const others = plan.writes.filter((w) => w.path !== proposal.page).sort((a, b) => Number(inTrash(a.path)) - Number(inTrash(b.path)));
  const changed = [...plan.writes.map((w) => w.path), ...plan.moves.map((m) => m.from)];
  const difference = lineDiff(before, plan.text);
  const done: ProposalView = {
    ...view,
    title: displayTitle(fileNameOf(plan.page), plan.text),
    difference,
    text: plan.text,
    others: others.map((w) => {
      const to = mapPath(w.path, plan.moves);
      return { page: w.path, ...(to === w.path ? {} : { to }), ...(inTrash(w.path) ? { deleted: true as const } : {}), difference: lineDiff(textNow(snapshot, w.path), w.text) };
    }),
    moves: plan.moves.filter((m) => !inTrash(m.from)),
    plan: { moves: plan.moves, writes: plan.writes, ends },
  };
  const changes = done.others.reduce((sum, other) => sum + other.difference.filter((line) => line.kind !== "same").length, 0);
  const tooMany = changes > MOST_FOLLOWING ? ({ kind: "tooBig", lines: changes } as const) : whyNotShowable(difference, []);
  return {
    ...done,
    ...(tooMany === null ? {} : { refusal: tooMany, plan: null, text: null }),
    notes: {
      ...notesOnText(snapshot, done, before, plan.text),
      ...missingLinks(snapshot.index, proposal.page, before, plan.after, plan.page, plan.text, waiting),
      notFollowing: plan.notUpdated.map(({ page, reference }) => ({ page, link: reference.path })),
      shortcuts: leftBehind(snapshot.entries, plan.moves),
      along: {
        pages: [...snapshot.pages.keys()].filter((path) => path !== proposal.page && mapPath(path, plan.moves) !== path).length,
        deleted: [...snapshot.trash.pages.keys()].filter((path) => mapPath(path, plan.moves) !== path).length,
      },
      outdates: waiting.filter((p) => changed.some((path) => p.page === path || p.page.startsWith(`${path}/`))).map((p) => p.id),
    },
  };
}

/** Whether every link of a page that opened a file opens that same file after the plan,
 * wherever it is by then, by the app's own reading of both: `was` and `is`, what the
 * page holds before and after. But for links the person is told of (`notFollowing`),
 * and those whose name several pages have: which of them opens is Obsidian's word,
 * and the planner's to keep (sameName.ts). */
function stillLeads(snapshot: Snapshot, plan: ChangePlan, shared: ReadonlySet<string>, path: string, was: string, is: string): boolean {
  // (Deleted pages are read from where they were, and the order's file has no links.)
  if (path.startsWith(".trash/") || path === ROOT_ORDER_FILE || isTangled(was) || isTangled(is)) return true;
  const on = mapPath(path, plan.moves);
  const reads: Reads = new Map();
  const [old, now] = [referencesIn(was, namesFile(snapshot.index, path), reads), referencesIn(is, namesFile(plan.after, on), reads)];
  const told = new Set(plan.notUpdated.filter(({ page }) => page === path || page === on).map(({ reference }) => reference.path));
  return (
    old.length === now.length &&
    old.every((ref, i) => {
      const [before, after] = [resolveReference(snapshot.index, path, ref), resolveReference(plan.after, on, now[i])];
      if (before.status !== "found" || told.has(ref.path) || shared.has(nameKey(fileNameOf(before.path)))) return true;
      return after.status === "found" && nameKey(after.path) === nameKey(mapPath(before.path, plan.moves));
    })
  );
}

/** The names more than one file has, before or after. */
function sharedNames(...indexes: WorkspaceIndex[]): Set<string> {
  const shared = new Set<string>();
  for (const { files } of indexes) {
    const seen = new Set<string>();
    for (const file of files) {
      const name = nameKey(fileNameOf(file));
      if (seen.has(name)) shared.add(name);
      seen.add(name);
    }
  }
  return shared;
}

const textBefore = (snapshot: Snapshot, path: string): string => (path.startsWith(".trash/") ? (snapshot.trash.pages.get(path)?.file.text ?? "") : textNow(snapshot, path));

/** The most lines that may follow a new name on other pages: they are links the app
 * corrects, and still nobody looks through more. */
const MOST_FOLLOWING = 20_000;

/** A view with nothing worked out: who, why and which page. For one that can't be
 * looked into. */
export function bareView(shown: ShownProposal, answers: ProposalAnswers = {}): ProposalView {
  const { page } = shown.proposal;
  return { ...shown, title: fileNameOf(page), page, pieces: [], place: null, difference: [], text: null, others: [], moves: [], notes: NOTES, refusal: null, plan: null, answers, choice: { taken: [], place: false } };
}

/** The proposal with `text` as its new text, and its new name and place or without
 * them; null when nothing is left of it. */
function chosenChange(proposal: Proposal, text: string, place: boolean): ProposedChange | null {
  if (proposal.kind === "new") return proposal;
  const { kind, page, version, before, to, name } = proposal;
  const change: ProposedChange = {
    kind,
    page,
    version,
    ...(text === before ? {} : { text }),
    ...(place && to !== undefined ? { to } : {}),
    ...(place && name !== undefined ? { name } : {}),
  };
  return change.text === undefined && change.to === undefined && change.name === undefined ? null : change;
}

// --- What a person should know -------------------------------------------------

/** What a change's lines and names hold that deceives the eye, and where it leads out
 * of the notebook. */
function notesOnText(snapshot: Snapshot, view: ProposalView, before: string, after: string): ProposalNotes {
  const { proposal, page, title } = view;
  const added = view.difference.filter((line) => line.kind === "added");
  const goes = proposal.kind === "new" || view.place?.taken;
  const names = goes ? [...new Set([...(proposal.name === undefined ? [] : [proposal.name]), fileNameOf(page)])] : [];
  // What the page's name has already is no news.
  const had = proposal.kind === "page" ? codesIn(fileNameOf(proposal.page)) : [];
  const inName = [...new Set(names.flatMap(codesIn))].filter((code) => !had.includes(code));
  const wordsInName = names.flatMap(mixedWords);
  return {
    ...NOTES,
    unseen: [...(inName.length > 0 ? [{ line: 0, characters: inName }] : []), ...hiddenIn(view.difference)],
    spaces: added.filter((line) => !line.alike && oddIn(line.text).some(({ kind }) => kind === "space")).length,
    bothWays: [...(names.some(runsBothWays) ? [0] : []), ...added.filter((line) => runsBothWays(line.text)).map((line) => line.after!)],
    mixed: [...(wordsInName.length > 0 ? [{ line: 0, words: [...new Set(wordsInName)] }] : []), ...added.flatMap((line) => {
      const words = mixedWords(line.text);
      return words.length > 0 ? [{ line: line.after!, words }] : [];
    })],
    looksLike: goes ? pagesThatLook(snapshot, page, [title, ...names], proposal.kind === "page" ? proposal.page : null) : [],
    ...newAddresses(before, after),
    lines: {
      shows: view.difference.filter((line) => line.kind !== "same" && !line.alike).length,
      alike: added.filter((line) => line.alike).length,
    },
  };
}

const codesIn = (text: string): string[] => oddIn(text).map(({ code }) => code);

/** The pages whose name or title can't be told from one of `names` by looking, for a
 * page at `page` (`from`: where it is now). A page of the very same name in another
 * folder is no trick: the planner asks about that one when it matters. */
function pagesThatLook(snapshot: Snapshot, page: string, names: readonly string[], from: string | null): string[] {
  const looks = new Set(names.map(lookOfName));
  const same = new Set(names.map((name) => name.normalize("NFC")));
  const dir = nameKey(pageDir(page));
  return [...snapshot.pages.keys(), ...snapshot.unreadable.keys(), ...snapshot.shortcuts.keys()].filter((other) => {
    if (other === from) return false;
    const theirs = [fileNameOf(other), displayTitle(fileNameOf(other), fileOf(snapshot, other)?.text ?? "")];
    if (!theirs.some((name) => looks.has(lookOfName(name)))) return false;
    return nameKey(pageDir(other)) === dir || !theirs.some((name) => same.has(name.normalize("NFC")));
  });
}

const isUnder = (path: string, folder: string) => `${path.normalize("NFC")}/`.startsWith(`${folder.normalize("NFC")}/`);

/** The shortcuts that lead to something in `moves` and don't move with it. */
function leftBehind(entries: readonly TreeEntry[], moves: readonly PageMove[]): string[] {
  return entries.flatMap((e) => {
    if (e.kind === "dir") return leftBehind(e.children ?? [], moves);
    const end = e.shortcut;
    return typeof end === "string" && moves.some((m) => isUnder(end, m.from) && !isUnder(e.path, m.from)) ? [e.path] : [];
  });
}

function textNow(snapshot: Snapshot, path: string): string {
  if (path.startsWith(".trash/")) return snapshot.trash.pages.get(path)?.file.text ?? "";
  if (path === ROOT_ORDER_FILE) return snapshot.rootOrder === null || snapshot.rootOrder === "unreadable" ? "" : snapshot.rootOrder.text;
  return fileOf(snapshot, path)?.text ?? "";
}

/** What a reference finds, as the app's resolver reads it. */
export function resolveReference(index: WorkspaceIndex, on: string, ref: Reference): Resolution {
  if (ref.syntax === "wikilink") return resolveWikilink(index, on, ref.path);
  if (ref.syntax === "plain") return resolvePlainPath(index, on, ref.path);
  return resolveLinkPath(index, on, ref.path);
}

const brokenOn = (index: WorkspaceIndex, on: string, text: string, reads: Reads) =>
  referencesIn(text, namesFile(index, on), reads)
    .filter((ref) => ["missing", "ambiguous"].includes(resolveReference(index, on, ref).status))
    .filter((ref) => ref.kind !== "icon" || !isEmoji(ref.path))
    // (What is in a folder the app stays out of can't be told.)
    .filter((ref) => ignoredPathOf(index, on, ref.path) === null)
    .map((ref) => ref.raw);

const MOST_BROKEN = 1000;

/** Of the links on the page after a change, those it didn't have before that
 * open nothing or one of several pages, by where they lead, as written
 * (`broken`); and the proposals in `waiting` that would make some of them open
 * something (`goesAfter`), whose links aren't in `broken`. */
export function missingLinks(
  indexBefore: WorkspaceIndex,
  pageBefore: string,
  before: string,
  indexAfter: WorkspaceIndex,
  pageAfter: string,
  after: string,
  waiting: readonly ProposalSummary[] = [],
): { broken: string[]; goesAfter: string[] } {
  // (Each text is read for its links once, however many proposals wait.)
  const reads: Reads = new Map();
  const had = new Set(before === "" ? [] : brokenOn(indexBefore, pageBefore, before, reads));
  let broken = [...new Set(brokenOn(indexAfter, pageAfter, after, reads))].filter((link) => !had.has(link));
  const goesAfter: string[] = [];
  // (Each proposal that waits means looking at all of them once more: past so many it
  // isn't told that one of those would help.)
  for (const { id, kind, page, to } of broken.length > MOST_BROKEN ? [] : waiting) {
    const target = kind === "new" ? page : to;
    if (broken.length === 0 || target === undefined || indexAfter.files.has(target)) continue;
    const still = new Set(brokenOn(indexOfPaths([...indexAfter.files, target], indexAfter.folders, indexAfter.ignored), pageAfter, after, reads));
    if (broken.every((link) => still.has(link))) continue;
    goesAfter.push(id);
    broken = broken.filter((link) => still.has(link));
  }
  return { broken, goesAfter };
}
