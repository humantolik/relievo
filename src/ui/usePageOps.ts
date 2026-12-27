// Runs the page operations (src/lib/pageOps.ts) for the sidebar's actions
// and dialogs: create, rename, move, delete, restore. Every one goes the
// same way:
//
// 1. The open page's edits are saved first, so the workspace read next
//    holds them (a page whose edits can't be saved stops the operation).
// 2. The workspace is read (loadSnapshot) and the operation planned on it, away
//    from the window (lib/planning.ts), which goes on answering. So before a plan
//    is carried out, what was typed meanwhile is saved and the workspace read
//    again: if anything in it changed, it is planned again.
// 3. A plan that writes, moves or deletes the open page has it closed first
//    (saving it); if closing saved something, it is read and planned again. A
//    reorder changes only that page's `order:`, so the page takes that where it
//    is, with its scroll, caret and undo (PageSession.takeFrontmatter).
// 4. The store's checked commands carry the plan out. A page changed
//    meanwhile (a conflict, or a name taken or gone) is planned once more
//    and tried again; then the error is shown.
// 5. The sidebar is listed again, and the page that was open is opened at
//    its new path (a deleted one isn't); a new page is opened. After a failure
//    too: one that couldn't be put back leaves some of it done, says what, and
//    keeps its record, which the app then shows (JournalBanner).
//
// What stops an operation comes back as an Outcome: a message for the
// dialog, or a question for the person, whose answer runs it again.
// Operations run one at a time, and one asked of a folder that isn't open
// any more ("Change folder…" meanwhile) stops before it changes anything
// and says nothing: it stays with the folder open when the person asked,
// however long it waits its turn, and the commands that change anything name
// that folder, so Rust refuses it even when "Change folder…" finishes at the
// last moment.

import type { PageSession } from "../editor/pageSession";
import type { WorkspaceIndex } from "../lib/linkResolver";
import { useLayoutEffect, useMemo, useRef, type MutableRefObject } from "react";
import {
  describeError,
  emptyTrash,
  isFsError,
  journalKept,
  journalStatus,
  listRecoveries,
  listTrash,
  tauriPageOpsStore,
  trashContents,
  type Emptied,
  type PageFile,
  type PageMove,
  type PageWrite,
  type TrashContents,
  type TrashEvent,
} from "../lib/api";
import type { DuplicatePlan, DuplicateRefusal } from "../lib/duplicate";
import { nameKey } from "../lib/fileNames";
import { mapPath } from "../lib/linkRewrite";
import { splitMarkdownFile } from "../lib/markdownFile";
import {
  ROOT_ORDER_FILE,
  applyPlan,
  fileOf,
  isListedPage,
  loadSnapshot,
  sameWorkspace,
  type CreatePlan,
  type DeletePlan,
  type MovePlan,
  type PageOpsStore,
  type Place,
  type Refusal,
  type RestorePlan,
  type SameNameAnswer,
  type SameNameClash,
  type Snapshot,
} from "../lib/pageOps";
import { displayTitle, fileNameOf, propertyKey, type ReplaceTitle } from "../lib/pageTitle";
import type { TreeEntry } from "../lib/pageTree";
import { isHuge, planAway, planHere, type Planning } from "../lib/planning";
import type { Planners } from "../lib/planners";
import type { ProposalStore } from "../lib/proposals";
import { proposalDecisions, type ProposalDecisions } from "./proposals/decisions";
import { pauseInTyping, typedSince } from "./typing";

/** What the person said to questions an operation asked. */
export interface Answers {
  /** Replace a `title:` that is an ordinary property (a rename). */
  replaceTitle?: ReplaceTitle;
  /** Go on although some pages can't be read (a rename or move). */
  despiteUnreadable?: boolean;
  /** Go on although some links can't follow (a rename, move or join). */
  despiteLinks?: boolean;
  /** Delete although pages link in or things go along (FORMAT "Trash"). */
  confirmed?: boolean;
  /** Restore under a free name what has a taken name (FORMAT "Trash"). */
  renameTaken?: boolean;
  /** A page would take the name of a page in another folder (BB-11): add the
   * folder to the links that would open it instead, or leave them. */
  sameName?: SameNameAnswer;
  /** A copy's files would have the names links go by: add the folder to those
   * links (lib/duplicate.ts). */
  addFolders?: boolean;
  /** The name the person chose instead, in that question: the page is made,
   * renamed or moved under it. */
  otherName?: string;
  /** Empty Trash confirmed: the entries right in `.trash/` it counted. */
  trashEntries?: string[];
  /** How many pages and files each of them held then, in the same order. */
  trashHeld?: number[];
  /** Clean Up Unused Images… confirmed: the files it listed. */
  files?: string[];
}

/** A question an operation asks before it goes on. */
export interface Question {
  title: string;
  message: string;
  details: string[];
  confirmLabel: string;
  /** Confirming deletes something. */
  danger: boolean;
  /** Added to the answers when the person confirms. */
  answer: Answers;
  /** It was worked out away from the window (lib/planning.ts), so it comes a
   * while after it was asked for: the person may be typing by now. */
  late?: boolean;
  /** A question with four answers instead (BB-11): another name, prefilled
   * with this free one; add the folder to the links (`details` lists them);
   * keep the name and leave them; cancel. No name is offered (`null`) when a
   * file that comes with the page takes the links: `note` says so. */
  sameName?: { suggestion: string | null; note?: string };
}

export type Outcome =
  /** `created`: the page a `createSubpage` made. */
  | { kind: "done"; note?: string; created?: { path: string; title: string } }
  | { kind: "failed"; message: string }
  | { kind: "ask"; question: Question }
  /** Another folder was opened meanwhile: nothing was changed or is said. */
  | { kind: "dropped" };

/** What takes a rename back: the page where it is now, what it was called, and the
 * pages the rename wrote, as they were. */
export interface RenameUndo {
  page: string;
  title: string;
  fileName: string;
  /** `at`: where the page is after the rename. */
  texts: { at: string; before: string; after: string }[];
}

export type DeleteTarget = { page: string } | { folder: string };

export interface PageOps extends ProposalDecisions {
  create(place: Place, typed: string, answers?: Answers): Promise<Outcome>;
  /** A new subpage of the open page `page`, which stays open (`/page`). */
  createSubpage(page: string, typed: string, answers?: Answers): Promise<Outcome>;
  rename(page: string, typed: string, answers?: Answers): Promise<Outcome>;
  /** Takes a rename back: the page gets the very name it had, and every page the
   * rename wrote and nobody changed since gets the bytes it had. */
  undoRename(undo: RenameUndo, answers?: Answers): Promise<Outcome>;
  move(page: string, place: Place, answers?: Answers): Promise<Outcome>;
  /** Makes a copy of `page` with its subpages and files next to it, and opens it. */
  duplicate(page: string, answers?: Answers): Promise<Outcome>;
  /** Sets the page's icon to an emoji, or takes it off (null). */
  setIcon(page: string, icon: string | null): Promise<Outcome>;
  /** `folder`, a folder without a page, takes the name of `page`, a page next
   * to it without a folder, and becomes its folder. */
  join(folder: string, page: string, answers?: Answers): Promise<Outcome>;
  /** Moves the row named `moved` right before the one named `before`, or last
   * when that is null, among the children of `parent` (`order:`; FORMAT
   * "Frontmatter keys"). */
  reorder(parent: { page: string } | "top", moved: string, before: string | null): Promise<Outcome>;
  /** Deletes a page with its folder, or a folder without a page; `title`
   * is what the row shows. */
  remove(target: DeleteTarget, title: string, answers?: Answers): Promise<Outcome>;
  /** Puts back what `event` holds (an event of unknown origin may be cut
   * down to some of its entries). Asks first when a name is taken. */
  restore(event: TrashEvent, answers?: Answers): Promise<Outcome>;
  listTrash(): Promise<TrashEvent[]>;
  /** Empty Trash (src-tauri/src/trash.rs): asks first, saying how many pages
   * and files go for good; confirmed, removes the entries it counted, and says
   * what it removed and what is left. */
  emptyTrash(answers?: Answers): Promise<Outcome>;
  /** Clean Up Unused Images… (lib/unusedFiles.ts): asks first, listing the
   * files in `_assets` folders no page uses; confirmed, moves those still
   * unused to `.trash/`, in one event (never deletes). */
  cleanUpFiles(answers?: Answers): Promise<Outcome>;
}

/** What the operations need of PageManager (src/editor/pageManager.ts). */
export interface OpenPages {
  /** Saves pending edits; false while some can't be saved. */
  flushAll(): Promise<boolean>;
  getSnapshot(): { path: string | null };
  /** Counts the edits made on any page (pageManager.ts). */
  readonly edits?: number;
  /** Closes the open page, saving first; false if it couldn't be saved. */
  closeCurrent(): Promise<boolean>;
  open(path: string): Promise<boolean>;
  /** Whether the keyboard is in the open page's text. */
  readonly hasFocus?: boolean;
  /** Opens the page closed for an operation again, unless the person opened
   * another meanwhile. */
  reopen(path: string): Promise<boolean>;
  /** `moves` are being made on the disk; `done`: whether they were. */
  moving?(moves: readonly PageMove[], done: Promise<boolean>): void;
  /** Back and Forward follow pages that moved. */
  renamed(moves: readonly PageMove[]): void;
  /** Whether the open page took `write`, a change to its frontmatter alone,
   * where it is, `run` carrying it out and resolving to the new hash. */
  takeFrontmatter(write: PageWrite, run: () => Promise<string>): Promise<boolean>;
  /** The notebook as it was listed last, and the open page: for taking an accept back
   * (proposals/decisions.ts). */
  readonly index?: WorkspaceIndex;
  readonly session?: Pick<PageSession, "compareWith" | "takeBack"> | null;
}

export interface PageOpsDeps {
  manager: OpenPages;
  /** App's counter of opened folders. */
  opening: MutableRefObject<number>;
  /** The folder the app opened, which the commands name; none while another
   * is being opened. */
  workspace?: string | null;
  /** Lists the workspace again (the sidebar, and PageManager's listing). */
  refreshTree: () => Promise<void>;
  /** Pages and folders moved (rename, move): rows that were expanded stay so. */
  onMoved?: (moves: readonly PageMove[]) => void;
  /** A page got another name, or its old one back: what would take that back. */
  onRenamed?: (undo: RenameUndo) => void;
  /** Shows the row of a page an operation put somewhere (a move, a restore). */
  reveal?: (page: string) => void;
  /** An operation was refused because the record of one that stopped half way is
   * kept (`unfinished`), or stopped half way itself: the app shows what waits
   * (JournalBanner). */
  onUnfinished?: () => void;
  /** Whether any operation is under way or waits its turn. Each reads every
   * page first, so in a big notebook it takes a while. */
  onWorking?: (working: boolean) => void;
  /** The open page is about to be closed for an operation and will be opened again
   * after it (true: the window goes on showing its title); or that has ended. */
  onAway?: (away: boolean) => void;
  store?: PageOpsStore;
  /** Where proposals are decided: the Rust commands by default. */
  proposals?: ProposalStore;
  /** Where the operations are planned: lib/planning.ts's worker by default. */
  planning?: Planning;
  /** Waits until the person hasn't typed for `ms`, and whether they have since a
   * moment: typing.ts by default. */
  typing?: { pause(ms: number): Promise<void>; since(at: number): boolean };
  /** The recovery copies kept (edits that couldn't be saved): Clean Up Unused
   * Images… waits while there are any. lib/api's listRecoveries by default. */
  recoveries?: () => Promise<readonly unknown[]>;
  /** Whether the record of a rename or move a crash stopped is kept: Clean Up
   * Unused Images… waits meanwhile, since a link it left broken would make a
   * file look unused. Asks Rust (journal_status) by default. */
  journalKept?: () => Promise<boolean>;
}

type AnyPlan = CreatePlan | DuplicatePlan | MovePlan | DeletePlan | RestorePlan;
type NotDone = Exclude<Outcome, { kind: "done" }>;
/** One of the planners, worked out away from the window. */
type Plan = <K extends keyof Planners>(name: K, ...args: Parameters<Planners[K]>) => Promise<ReturnType<Planners[K]>>;

/** One operation, as the runner needs it. */
interface Step<P extends AnyPlan> {
  /** The plan, or what stops it (a refusal, a question, or nothing to do). */
  plan(snapshot: Snapshot, plan: Plan): Promise<P | Outcome>;
  /** Whether the plan writes, moves or deletes the page at `open`. */
  touches(plan: P, open: string): boolean;
  /** The plan's one write, if all it does is change the frontmatter of the page at `open`. */
  frontmatterOf?(plan: P, open: string): PageWrite | null;
  /** Where the page that was at `open` is afterwards; null when it's gone. */
  after(plan: P, open: string): string | null;
  /** A page to open afterwards (a new one). */
  opens?(plan: P): string;
  /** A page whose row to show afterwards. */
  reveals?(plan: P): string | null;
  done(plan: P): Outcome;
}

const isPlan = (value: AnyPlan | Outcome): value is AnyPlan =>
  value.kind === "create" || value.kind === "duplicate" || value.kind === "move" || value.kind === "delete" || value.kind === "restore";

const sameKey = (a: string, b: string) => nameKey(a) === nameKey(b);
/** Paths as the listing spells them, by NFC: on a case-sensitive disk a
 * letter-case twin is another page (CLAUDE.md, Lessons). */
const isUnder = (path: string, root: string) => {
  const [p, r] = [path.normalize("NFC"), root.normalize("NFC")];
  return p === r || p.startsWith(`${r}/`);
};

/** How often an operation is planned again because pages changed while it was
 * planned away from the window: the last time in the window, where nothing can
 * change meanwhile, unless that would take more than about a second. */
const PLANNED_AGAIN = 3;
/** What is typed changes a page too: then it waits for a pause this long, and is
 * planned again on what was typed. Only somebody who never pauses for
 * `KEPT_TYPING_MS` is told that it couldn't be done. (Four tries were used up in
 * a third of a second of typing: the review of the joined app, 2026-12-23.) */
const PAUSE_MS = 700;
const KEPT_TYPING_MS = 60_000;

const NOT_SAVED = "The open page has edits that can't be saved yet, so nothing was changed.";

/** The workspace changed since it was read: planning again may work. */
const isStale = (e: unknown) => isFsError(e) && (e.kind === "conflict" || e.kind === "alreadyExists" || e.kind === "notFound");

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Up to `max` names, then how many more; `or` joins the last two with "or". */
function someOf(names: readonly string[], max = 3, joiner: "and" | "or" = "and"): string {
  const shown = names.slice(0, max).map((n) => `“${n}”`);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} ${joiner} ${rest} more`;
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} ${joiner} ${shown.at(-1)}`;
}

/** Why a page can't be read, from what reading it answered, and what to do. */
function reasonUnread(e: unknown): { why: string; help: string } {
  if (isFsError(e) && e.kind === "notUtf8") return { why: "it isn't UTF-8 text", help: "Save it as UTF-8 text, or move it out of this folder" };
  if (isFsError(e) && e.kind === "notDownloaded") return { why: "it's only in iCloud Drive and couldn't be downloaded", help: "Go online, or download it in Finder" };
  const said = describeError(e).replace(/\.$/, "");
  if (/permission denied|not permitted/i.test(said)) return { why: `the Mac doesn't let the app read it: ${said}`, help: "Allow reading it in Finder (Get Info, Sharing & Permissions)" };
  return { why: said, help: "Open it in another app to see what's wrong with it" };
}

/** `pages` that can't be read: the first few by name, each with why, and what
 * the person can do about those. */
function whyUnread(pages: readonly string[], errors: ReadonlyMap<string, unknown>): { named: string; help: string } {
  const shown = pages.slice(0, 5).map((page) => ({ page, ...reasonUnread(errors.get(page)) }));
  const rest = pages.length - shown.length;
  const named = [...shown.map(({ page, why }) => `“${page}” (${why})`), ...(rest > 0 ? [`and ${rest} more`] : [])].join(", ");
  return { named, help: `${[...new Set(shown.map((s) => s.help))].join(". ")}. Then try again.` };
}

/** A page's title as the sidebar shows it, from the text read. */
function titleIn(snapshot: Snapshot, page: string): string {
  const file = fileOf(snapshot, page);
  return displayTitle(fileNameOf(page), file ? splitMarkdownFile(file.text).frontmatter : "");
}

function failed(message: string): NotDone {
  return { kind: "failed", message };
}

/** Why a page named `_assets` can't take pages. */
export const NO_PAGES_IN_ASSETS = "A page named “_assets” can't hold pages: a folder of that name is kept for a page's images and files";

/** What a refusal (or a question) of the planner tells the person. */
function refusalOutcome(refusal: Refusal | { kind: "ask"; property: unknown }, snapshot: Snapshot, page: string | null, moving: boolean): NotDone {
  // ("order": `page` is the parent, null for the top level.)
  switch (refusal.kind) {
    case "reserved":
      return failed("“_assets” is kept for a page's images and files. Choose another name.");
    case "reservedPlace":
      return failed(`${NO_PAGES_IN_ASSETS}. Choose another place.`);
    case "filePlace":
      return failed(`A page can't hold pages when a file has its name: ${refusal.file} is where its folder would go. Rename one of the two first.`);
    case "taken":
      if (refusal.file) return failed(`“${refusal.name}” is taken: the page's folder would go where the file ${refusal.file} is.`);
      return failed(
        moving
          ? `It can't go there: something there is already named “${refusal.name}”.`
          : `“${refusal.name}” is taken: another page or folder here has that name.`,
      );
    case "intoItself":
      return failed("A page can't move into itself or into one of its subpages.");
    case "unreadable": {
      // Never offered to go on (night run 2026-11-24; gap check item 7): the
      // links in those pages would break for good, and a page iCloud Drive
      // hasn't downloaded is just what can't be read when offline.
      const pages = refusal.pages;
      const { named, help } = whyUnread(pages, snapshot.unreadable);
      return failed(`${plural(pages.length, "page")} can't be read, so ${pages.length === 1 ? "its" : "their"} links can't be updated: ${named}. Nothing was changed. ${help}`);
    }
    case "title":
      return failed(
        refusal.reason === "unsupported"
          ? "This page's properties are in a format the app doesn't edit, so it can't take the new name's title."
          : "This page's properties can't be read, so it can't take the new name's title.",
      );
    case "missing":
      return failed(`${refusal.path} isn't there any more.`);
    case "notSplit":
      return failed("They can't be joined any more: the folder has a page of its own by now, or the page has a folder.");
    case "order": {
      const where = page ? `“${titleIn(snapshot, page)}”` : ROOT_ORDER_FILE;
      const rows = page ? "its subpages" : "the top-level pages";
      switch (refusal.reason) {
        case "unusable":
          return failed(`${where} has properties that can't be read, or an order in them that isn't a list of names, so ${rows} can't be reordered here.`);
        case "shortcut":
          return failed(`${where} is a shortcut to a file the app doesn't read or change, so ${rows} can't be reordered here.`);
        case "unsupported":
          return failed(`${where} has its properties in a form the app doesn't edit, so ${rows} can't be reordered here.`);
        case "tooLong":
          return failed(`${where} would have more properties than the sidebar reads with ${rows} listed in it, so they can't be reordered here.`);
      }
    }
    case "sameName":
      return { kind: "ask", question: sameNameQuestion(snapshot, refusal.clash) };
    case "ask": {
      const value = typeof refusal.property === "string" ? ` (“${refusal.property}”)` : "";
      const title = page ? titleIn(snapshot, page) : "This page";
      return {
        kind: "ask",
        question: {
          title: "Replace its title: property?",
          message: `“${title}” has a title: property${value} that isn't its title. The new name needs a title: of its own. Replace it?`,
          details: [],
          confirmLabel: "Replace",
          danger: false,
          answer: { replaceTitle: { shown: propertyKey(refusal.property) } },
        },
      };
    }
  }
}

/** What stops a duplicate, or its question. */
function duplicateRefusal(refusal: DuplicateRefusal, snapshot: Snapshot, page: string): NotDone {
  const title = titleIn(snapshot, page);
  switch (refusal.kind) {
    case "shortcut":
      return failed(`“${shownPath(refusal.path)}” is a shortcut to another file, so “${title}” can't be duplicated: the copy would lead to that same file.`);
    case "unreadable": {
      const { named, help } = whyUnread(refusal.pages, snapshot.unreadable);
      return failed(`“${title}” can't be duplicated while ${plural(refusal.pages.length, "page")} of it can't be read: ${named}. ${help}`);
    }
    case "sharedLinks": {
      const n = refusal.links.length;
      const shown = refusal.links.slice(0, SHOWN_LINKS).map((link) => `“${titleIn(snapshot, link.page)}”: ${link.shown}`);
      return {
        kind: "ask",
        question: {
          title: `Keep ${n === 1 ? "a link" : `${n} links`} to the original?`,
          message: `${n === 1 ? "This link finds" : "These links find"} ${n === 1 ? "its page or file" : "their pages or files"} by name alone, and the copy will have the same names. Adding the folder to ${n === 1 ? "it" : "them"} keeps ${n === 1 ? "it" : "them"} on the original:`,
          details: [...shown, ...(n > shown.length ? [`and ${n - shown.length} more`] : [])],
          confirmLabel: "Add the folder and duplicate",
          danger: false,
          answer: { addFolders: true },
        },
      };
    }
    default:
      return refusalOutcome(refusal, snapshot, page, false);
  }
}

/** A path as a person reads it: without `.md`. */
const shownPath = (path: string) => path.replace(/\.md$/i, "");

/** How many links a question lists before "and n more": a page can hold thousands. */
const SHOWN_LINKS = 200;

/** BB-11: what the person is asked when a page would take the name of a page
 * in another folder (FORMAT "File names"). It names the files that would take
 * the links: the page itself, or a page under it or a file in its `_assets`
 * that comes with it (then no other name is offered). */
function sameNameQuestion(snapshot: Snapshot, clash: SameNameClash): Question {
  const page = shownPath(clash.page);
  const nfc = (path: string) => path.normalize("NFC");
  const takers = [...new Set(clash.links.map((link) => link.wouldOpen))];
  const names = [...new Set(takers.map(fileNameOf))];
  const kind = takers.every((path) => /\.md$/i.test(path)) ? "page" : "file";
  const one = takers.length === 1;
  const taking = someOf(takers.map(shownPath));
  const n = clash.links.length;
  const along = takers.filter((path) => nfc(path) !== nfc(clash.page));
  const shown = clash.links.slice(0, SHOWN_LINKS);
  const titles = new Map([...new Set(shown.map((link) => link.page))].map((path) => [path, titleIn(snapshot, path)]));
  return {
    title: names.length === 1 ? `Another ${kind} is named “${names[0]}”` : `${kind === "page" ? "Pages" : "Files"} in other folders have these names`,
    message:
      `${taking} would have the same name${one ? "" : "s"} as ${someOf(clash.others.map(shownPath))}. ` +
      `In Obsidian, ${plural(n, "link")} that ${n === 1 ? "opens" : "open"} ${clash.others.length === 1 ? "it" : "them"} now would open ${one ? taking : "those"} instead:`,
    details: shown.map((link) => {
      const where = one ? "" : ` (would open “${shownPath(link.wouldOpen)}”)`;
      // A tie: Obsidian opens one of them by an order the app can't know.
      const tie = link.opened.length > 1 ? ` (opens ${someOf(link.opened.map(shownPath), 3, "or")} now, whichever Obsidian listed first, so adding the folder can't keep it)` : "";
      return `“${titles.get(link.page)}”: ${link.shown}${where}${tie}`;
    }).concat(n > shown.length ? [`and ${n - shown.length} more`] : []),
    confirmLabel: "Use this name",
    danger: false,
    answer: {},
    sameName:
      clash.suggestion === null && along.length > 0
        ? {
            suggestion: null,
            note: `${someOf(along.map(shownPath))} ${along.length === 1 ? "comes" : "come"} with “${page}” and ${along.length === 1 ? "keeps its" : "keep their"} own name, so no other name is offered here.`,
          }
        : { suggestion: clash.suggestion },
  };
}

/** Every file in a trash event's entries. */
function filesIn(entries: readonly TreeEntry[]): string[] {
  return entries.flatMap((e) => (e.kind === "dir" ? filesIn(e.children ?? []) : [e.path]));
}

/** The pages in a trash event by their path in `.trash/`: those that are
 * shortcuts, which are never read, or the others. */
function trashPagesIn(event: TrashEvent, shortcuts: boolean): string[] {
  const inside = (entries: readonly TreeEntry[]): string[] =>
    entries.flatMap((e) => (e.kind === "dir" ? inside(e.children ?? []) : /\.md$/i.test(e.name) && (e.shortcut !== undefined) === shortcuts ? [`${event.folder}/${e.path}`] : []));
  return inside(event.entries);
}

/** The page a trash event is named by, by its path in `.trash/`: what is read to look
 * into it. Null when it holds no page of its own. */
export function trashPageOf(event: TrashEvent): string | null {
  const { main } = trashSummary(event.entries, event.deleted);
  const pages = trashPagesIn(event, false);
  return pages.find((page) => page.slice(event.folder.length + 1).replace(/\.md$/i, "") === main[0]) ?? null;
}

/** What a trash event holds, in a few words: its pages (not the subpages
 * that went with them), then how many subpages and files went along. An
 * event whose `deleted` (its .notebook-deleted.json) names only files that
 * aren't pages, as Clean Up Unused Images… makes, is named by those files. */
export function trashSummary(entries: readonly TreeEntry[], deleted?: readonly string[]): { main: string[]; along: string } {
  const files = filesIn(entries);
  const onlyFiles = deleted && deleted.length > 0 && deleted.every((d) => !/\.md$/i.test(d) && files.some((f) => f.normalize("NFC") === d.normalize("NFC")));
  if (onlyFiles) return { main: deleted.map((d) => d.slice(d.lastIndexOf("/") + 1)), along: "" };
  const pages = files.filter((f) => /\.md$/i.test(f));
  const folders = pages.map((p) => p.replace(/\.md$/i, ""));
  const inPageFolder = (file: string) => folders.some((folder) => isUnder(file, folder) && !sameKey(file, `${folder}.md`));
  const main = pages.filter((p) => !inPageFolder(p));
  const subpages = pages.length - main.length;
  const others = files.length - pages.length;
  const parts = [subpages > 0 ? plural(subpages, "subpage") : "", others > 0 ? plural(others, "file") : ""].filter(Boolean);
  const names = main.length > 0 ? main.map((p) => p.replace(/\.md$/i, "")) : entries.map((e) => e.path);
  return { main: names, along: parts.join(", ") };
}

/** The operations, on `deps`. React-free, so the hook only keeps one. */
export function pageOperations(deps: () => PageOpsDeps): PageOps {
  let queue: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  const count = (by: 1 | -1) => {
    waiting += by;
    deps().onWorking?.(waiting > 0);
  };
  /** Runs operations one after another. */
  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    count(1);
    void queue.then(() => count(-1));
    return run;
  };

  /** Runs an operation in its turn, for the folder open now. */
  const operation = <P extends AnyPlan>(step: (store: PageOpsStore) => Step<P>): Promise<Outcome> => {
    const { opening, workspace, store } = deps();
    const asked = opening.current;
    const planned = store ?? (workspace ? tauriPageOpsStore(workspace) : null);
    if (!planned) return Promise.resolve({ kind: "dropped" });
    return serial(() => run(step(planned), planned, asked));
  };

  /** An error as the person is told it; one because a stopped operation's record
   * is kept, or that left one, also brings up what waits. */
  const tell = (e: unknown): string => {
    if (isFsError(e) && (e.kind === "unfinished" || (e.kind === "halfDone" && e.kept))) deps().onUnfinished?.();
    return describeError(e);
  };
  const refused = (e: unknown): NotDone => failed(tell(e));

  /** Never rejects: whatever goes wrong comes back as a message. */
  async function run<P extends AnyPlan>(step: Step<P>, store: PageOpsStore, asked: number): Promise<Outcome> {
    try {
      return await runSteps(step, store, asked);
    } catch (e) {
      return refused(e);
    } finally {
      deps().onAway?.(false);
    }
  }

  async function runSteps<P extends AnyPlan>(step: Step<P>, store: PageOpsStore, asked: number): Promise<Outcome> {
    const { manager, opening, refreshTree, onMoved, reveal, planning = planAway, typing = { pause: pauseInTyping, since: typedSince } } = deps();
    const moved = () => opening.current !== asked;
    if (moved()) return { kind: "dropped" };

    /** The edits that were made when what is read next was saved: with one more, a
     * link may be in no plan, saved by now or not. */
    let edits = manager.edits;
    // Saved first, so the workspace read next holds the edits.
    if (!(await manager.flushAll())) {
      return failed(NOT_SAVED);
    }
    /** Where the person was when they asked. */
    const [from, writing] = [manager.getSnapshot().path, manager.hasFocus];
    /** The open page, once closed for the plan. */
    let closed: string | null = null;
    let retried = false;
    let again = 0;
    const begun = performance.now();
    /** A page changed since it was read for the plan: what to say when it isn't
     * planned again. When the person `typed`, it is once they pause, with that saved. */
    const planAgain = async (typed: boolean): Promise<NotDone | null> => {
      again++;
      if (typed ? performance.now() - begun > KEPT_TYPING_MS : again > PLANNED_AGAIN) return failed("Pages kept changing while this was worked out, so nothing was changed. Try again.");
      if (!typed) return null;
      await typing.pause(PAUSE_MS);
      edits = manager.edits;
      return (await manager.flushAll()) ? null : failed(NOT_SAVED);
    };
    /** The open page's text when this was asked for, and by the last reading. */
    let [asOpen, asRead]: (string | undefined)[] = [];
    /** The workspace, when it was read again and had changed. */
    let changed: Snapshot | null = null;
    let outcome: Outcome | null = null;
    let applied: P | null = null;
    /** The last plan the commands were asked to carry out. */
    let tried: P | null = null;
    try {
      while (applied === null) {
        if (moved()) return { kind: "dropped" };
        const readAt = performance.now();
        const snapshot: Snapshot = changed ?? (await loadSnapshot(store));
        changed = null;
        if (from !== null) asRead = fileOf(snapshot, from)?.hash;
        asOpen ??= asRead;
        if (moved()) return { kind: "dropped" };
        let away = false;
        const planned = await step.plan(snapshot, async (name, ...args) => {
          const answer = await (again >= PLANNED_AGAIN && !isHuge(name, snapshot) ? planHere : planning)(name, ...args);
          away ||= answer.away;
          return answer.value;
        });
        if (!isPlan(planned)) {
          // (A slow disk makes a question late too. And not under the fingers of somebody
          // who went on typing.)
          const late = away || typing.since(begun);
          outcome = late && planned.kind === "ask" ? { kind: "ask", question: { ...planned.question, late: true } } : planned;
          if (late && planned.kind === "ask") await typing.pause(PAUSE_MS);
          break;
        }
        const plan = planned as P;
        if (away) {
          // The person went on typing, and may have linked to what moves or
          // goes: a link no plan knows of would break without a word.
          if (moved()) return { kind: "dropped" };
          edits = manager.edits;
          if (!(await manager.flushAll())) {
            outcome = failed(NOT_SAVED);
            break;
          }
          const now = await loadSnapshot(store);
          if (moved()) return { kind: "dropped" };
          if (!sameWorkspace(snapshot, now)) {
            const typed = typing.since(readAt);
            outcome = await planAgain(typed);
            if (outcome) break;
            changed = typed ? null : now;
            continue;
          }
        }
        const open = manager.getSnapshot().path;
        try {
          const write = closed === null && open !== null ? step.frontmatterOf?.(plan, open) : null;
          if (moved()) return { kind: "dropped" };
          if (write) tried = plan;
          const taken = write ? await manager.takeFrontmatter(write, async () => (await applyPlan(store, plan))[0].hash) : false;
          if (!taken) {
            if (closed === null && open !== null && step.touches(plan, open)) {
              const before = fileOf(snapshot, open)?.hash;
              // (Not a page that goes to the Trash.)
              deps().onAway?.(step.after(plan, open) !== null);
              if (!(await manager.closeCurrent())) {
                outcome = failed(NOT_SAVED);
                break;
              }
              closed = open;
              edits = manager.edits;
              // Closing saved something (typed after the first save): the
              // plan was made on the text before it.
              const now = await store.readPage(open).then(
                (file) => file.hash,
                () => undefined,
              );
              if (now !== before) continue;
            }
            if (moved()) return { kind: "dropped" };
            // Typed since what the plan was made of was saved: a link to what moves may
            // be in it, which that reading didn't have. Nothing comes between this and
            // the change itself.
            if (manager.edits !== edits) {
              outcome = await planAgain(true);
              if (outcome) break;
              continue;
            }
            tried = plan;
            const applying = applyPlan(store, plan);
            if (plan.kind === "move" && plan.moves.length > 0) manager.moving?.(plan.moves, applying.then(() => true, () => false));
            await applying;
          }
          applied = plan;
        } catch (e) {
          // "Change folder…" got there first: the page closed for it was the
          // old folder's, so nothing opens either.
          if (isFsError(e) && e.kind === "workspaceChanged") return { kind: "dropped" };
          if (!retried && isStale(e)) {
            retried = true;
            continue;
          }
          outcome = refused(e);
          break;
        }
      }
    } catch (e) {
      outcome = refused(e);
    }

    if (moved()) return { kind: "dropped" };
    if (applied === null) {
      // A failure half way that couldn't be put back leaves some of it done: the
      // sidebar shows what is there now, and the page closed for it opens where it
      // is, if it is in the workspace. Before that nothing changed.
      if (tried !== null) await refreshTree();
      const isThere = (page: string) => store.readPage(page).then(() => true, () => false);
      let target: string | null = closed;
      if (closed !== null && tried !== null && !(await isThere(closed))) {
        target = step.after(tried, closed);
        if (target !== null && !(await isThere(target))) target = null;
      }
      if (moved()) return { kind: "dropped" };
      if (target !== null) await manager.reopen(target);
      return outcome ?? failed("Nothing was changed.");
    }

    if (applied.kind === "move" && applied.moves.length > 0) {
      onMoved?.(applied.moves);
      // Back and Forward follow the pages that moved (the open one is
      // closed by now when it moved, so reopening it adds no entry).
      manager.renamed(applied.moves);
    }
    await refreshTree();
    if (moved()) return { kind: "dropped" };
    const shown = step.reveals?.(applied) ?? null;
    if (shown !== null) reveal?.(shown);
    const reopen = closed === null ? null : step.after(applied, closed);
    const target = step.opens?.(applied) ?? null;
    // In a big notebook this may be seconds later: a person who opened another
    // page or began to write meanwhile stays where they are.
    const wentOn = asRead !== asOpen || (closed === null && (manager.getSnapshot().path !== from || (manager.hasFocus === true && !writing)));
    if (target !== null && !wentOn) await manager.open(target);
    else if (reopen !== null) await manager.reopen(reopen);
    const done = step.done(applied);
    return target !== null && wentOn && done.kind === "done" ? withNote(done, `“${fileNameOf(target)}” is in the sidebar now.`) : done;
  }

  const touchedBy = (plan: MovePlan, open: string) => plan.touched.some((path) => path.normalize("NFC") === open.normalize("NFC"));

  return {
    ...proposalDecisions({ deps, serial, tell }),

    create: (place, typed, answers = {}) =>
      operation<CreatePlan>(() => ({
        plan: async (snapshot, plan) => {
          const planned = await plan("create", snapshot, place, answers.otherName ?? typed, answers);
          if (planned.kind === "create") return planned;
          return refusalOutcome(planned, snapshot, null, false);
        },
        // Only its writes (links that get their folder) can touch the open page.
        touches: writesTo,
        after: (_plan, open) => open,
        opens: (plan) => plan.path,
        done: (plan) => withNote({ kind: "done" }, linksNote(plan.notUpdated ?? [])),
      })),

    createSubpage: (page, typed, answers = {}) =>
      operation<CreatePlan>(() => ({
        plan: async (snapshot, plan) => {
          const planned = await plan("create", snapshot, { page }, answers.otherName ?? typed, answers);
          if (planned.kind === "create") return planned;
          return refusalOutcome(planned, snapshot, null, false);
        },
        touches: writesTo,
        after: (_plan, open) => open,
        reveals: (plan) => plan.path,
        done: (plan) =>
          withNote(
            { kind: "done", created: { path: plan.path, title: displayTitle(fileNameOf(plan.path), plan.text) } },
            // The page was closed to write its own links, so the link where `/page`
            // was typed can't go in (pageSession.ts drops it once closed).
            writesTo(plan, page) ? `“${fileNameOf(page)}” was opened again to add the folder to its links, so the link to the new page isn't in it.` : null,
            linksNote(plan.notUpdated ?? []),
          ),
      })),

    rename: (page, typed, answers = {}) =>
      operation<MovePlan>(() => {
        let read: Snapshot;
        return {
          plan: async (snapshot, plan) => {
            read = snapshot;
            const planned = await plan("rename", snapshot, page, answers.otherName ?? typed, answers);
            if (planned.kind === "move") return askingAboutLinks(planned, answers);
            return refusalOutcome(planned, snapshot, page, false);
          },
          touches: touchedBy,
          after: (plan, open) => mapPath(open, plan.moves),
          reveals: (plan) => plan.path,
          done: (plan) => {
            deps().onRenamed?.(undoOf(read, page, plan));
            return movedNote(plan);
          },
        };
      }),

    undoRename: (undo, answers = {}) =>
      operation<MovePlan>(() => {
        let read: Snapshot;
        return {
          plan: async (snapshot, plan) => {
            read = snapshot;
            const given = answers.otherName === undefined ? { typed: undo.title, fileName: undo.fileName } : { typed: answers.otherName };
            const planned = await plan("rename", snapshot, undo.page, given.typed, { ...answers, fileName: given.fileName });
            if (planned.kind !== "move") return refusalOutcome(planned, snapshot, undo.page, false);
            // What nobody changed since is as it was, to the byte. (Under another name than
            // the one it had, its links wouldn't open it: they are the plan's then.)
            const own = (answers.otherName === undefined ? undo.texts : []).flatMap(({ at, before, after }) => {
              const file = fileIn(snapshot, at);
              return file?.text === after ? [{ path: at, text: before, expectedHash: file.hash }] : [];
            });
            const others = planned.writes.filter(({ path }) => !own.some((write) => write.path === path));
            return askingAboutLinks({ ...planned, writes: [...others, ...own], touched: [...new Set([...planned.touched, ...own.map(({ path }) => path)])] }, answers);
          },
          touches: touchedBy,
          after: (plan, open) => mapPath(open, plan.moves),
          reveals: (plan) => plan.path,
          done: (plan) => {
            deps().onRenamed?.(undoOf(read, undo.page, plan));
            return movedNote(plan);
          },
        };
      }),

    move: (page, place, answers = {}) =>
      operation<MovePlan>(() => ({
        plan: async (snapshot, plan) => {
          const planned = await plan("move", snapshot, page, place, { ...answers, name: answers.otherName });
          if (planned.kind === "move") return askingAboutLinks(planned, answers);
          return refusalOutcome(planned, snapshot, page, true);
        },
        touches: touchedBy,
        after: (plan, open) => mapPath(open, plan.moves),
        reveals: (plan) => plan.path,
        done: (plan) => movedNote(plan),
      })),

    duplicate: (page, answers = {}) =>
      operation<DuplicatePlan>(() => ({
        plan: async (snapshot, plan) => {
          const planned = await plan("duplicate", snapshot, page, answers.addFolders);
          return planned.kind === "duplicate" ? planned : duplicateRefusal(planned, snapshot, page);
        },
        touches: writesTo,
        after: (_plan, open) => open,
        opens: (plan) => plan.path,
        reveals: (plan) => plan.path,
        done: (plan) => withNote({ kind: "done" }, linksNote(plan.notUpdated)),
      })),

    setIcon: (page, icon) =>
      operation<MovePlan>(() => ({
        plan: async (snapshot, plan) => {
          const planned = await plan("icon", snapshot, page, icon);
          if (planned.kind === "move") return planned;
          if (planned.kind === "title") return failed(`This page's properties are written in a way the app ${planned.reason === "unsupported" ? "doesn't edit" : "can't read"}, so its icon can't be changed here.`);
          return refusalOutcome(planned, snapshot, page, false);
        },
        touches: touchedBy,
        // (Only its own frontmatter: the page stays open as it is.)
        frontmatterOf: (plan, open) => (touchedBy(plan, open) ? plan.writes[0] : null),
        after: (_plan, open) => open,
        done: () => ({ kind: "done" }),
      })),

    join: (folder, page, answers = {}) =>
      operation<MovePlan>(() => ({
        plan: async (snapshot, plan) => {
          const planned = await plan("join", snapshot, folder, page, answers);
          if (planned.kind === "move") return askingAboutLinks(planned, answers);
          return refusalOutcome(planned, snapshot, page, true);
        },
        touches: touchedBy,
        after: (plan, open) => mapPath(open, plan.moves),
        reveals: (plan) => firstUnder(plan),
        done: (plan) => movedNote(plan),
      })),

    reorder: (parent, moved, before) =>
      operation<MovePlan>(() => ({
        plan: async (snapshot, plan) => {
          const planned = await plan("reorder", snapshot, parent, moved, before);
          if (planned.kind === "move") return planned;
          return refusalOutcome(planned, snapshot, parent === "top" ? null : parent.page, false);
        },
        touches: touchedBy,
        // (A reorder changes nothing else, and only the page it was asked for.)
        frontmatterOf: (plan, open) => (touchedBy(plan, open) ? plan.writes[0] : null),
        after: (_plan, open) => open,
        done: () => ({ kind: "done" }),
      })),

    remove: (target, title, answers = {}) =>
      operation<DeletePlan>(() => ({
        plan: async (snapshot, plan) => {
          if ("page" in target && !isListedPage(snapshot, target.page)) {
            return failed(`${target.page} isn't there any more.`);
          }
          const planned = await plan("delete", snapshot, target);
          const unreadable = snapshot.unreadable.size;
          // Links from pages that can't be read can't be counted: ask then too.
          if ((planned.confirm || unreadable > 0) && !answers.confirmed) {
            return { kind: "ask", question: deleteQuestion(snapshot, planned, title, "folder" in target) };
          }
          return planned;
        },
        touches: (plan, open) => plan.paths.some((root) => isUnder(open, root)),
        after: (plan, open) => (plan.paths.some((root) => isUnder(open, root)) ? null : open),
        done: () => ({ kind: "done", note: `“${title}” is in the Trash now. Trash… puts it back.` }),
      })),

    restore: (event, answers = {}) =>
      operation<RestorePlan>((store) => ({
        plan: async (snapshot, plan) => {
          // The trash as it is now: the event may have changed since it was listed.
          const now = (await store.listTrash()).find((e) => e.folder === event.folder);
          const wanted = new Set(event.entries.map((e) => e.path));
          const entries = now?.entries.filter((e) => wanted.has(e.path)) ?? [];
          if (entries.length === 0) return failed("It isn't in the Trash any more.");
          // (Its `.notebook-deleted.json` as it is now too: its paths follow a rename.)
          const planned = await plan("restore", snapshot, { ...event, deleted: now?.deleted, entries });
          if (planned.renamed.length > 0 && !answers.renameTaken) return { kind: "ask", question: renameQuestion(planned) };
          return planned;
        },
        touches: () => false,
        after: (_plan, open) => open,
        reveals: (plan) => plan.moves.find((m) => /\.md$/i.test(m.to))?.to ?? null,
        done: (plan) =>
          plan.renamed.length === 0
            ? { kind: "done" }
            : { kind: "done", note: `Back as ${someOf(plan.renamed.map((r) => shownName(r.to)))}.` },
      })),

    listTrash: () => deps().store?.listTrash() ?? listTrash(),

    emptyTrash: (answers = {}) => {
      const { opening, workspace } = deps();
      const asked = opening.current;
      if (!workspace) return Promise.resolve({ kind: "dropped" });
      const moved = () => opening.current !== asked;
      return serial(async (): Promise<Outcome> => {
        if (moved()) return { kind: "dropped" };
        try {
          if (!answers.trashEntries) {
            const contents = await trashContents();
            if (moved()) return { kind: "dropped" };
            if (contents.entries.length === 0) return { kind: "done", note: "The Trash is empty: there's nothing to remove." };
            return { kind: "ask", question: emptyTrashQuestion(contents) };
          }
          // More in one of them than the question counted (another program put it there
          // meanwhile): the person hasn't said yes to that. (Each by itself: what came
          // beside them, or went, says nothing of what is in them.)
          const now = await trashContents();
          if (moved()) return { kind: "dropped" };
          const { trashEntries, trashHeld = [] } = answers;
          const counted = new Map(trashEntries.map((entry, i) => [entry, trashHeld[i] ?? 0]));
          if (now.entries.some((entry, i) => now.each[i] > (counted.get(entry) ?? Infinity))) return { kind: "ask", question: emptyTrashQuestion(now) };
          const emptied = await emptyTrash(workspace, answers.trashEntries);
          if (moved()) return { kind: "dropped" };
          // What came into .trash/ meanwhile (another program put it there)
          // stays: read again, so .trash/ isn't said to be empty when it isn't.
          const given = new Set(answers.trashEntries);
          const came = await trashContents().then(
            (now) => now.entries.filter((entry) => !given.has(entry)),
            () => null,
          );
          if (moved()) return { kind: "dropped" };
          return emptiedOutcome(emptied, came);
        } catch (e) {
          if (isFsError(e) && e.kind === "workspaceChanged") return { kind: "dropped" };
          return refused(e);
        }
      });
    },

    cleanUpFiles: (answers = {}) =>
      operation<DeletePlan>((store) => ({
        plan: async (snapshot, plan) => {
          const stop = await cleanUpStopped(snapshot, store);
          if (stop) return stop;
          if (!answers.files) {
            const unused = await plan("unused", snapshot);
            if (unused.length === 0) return { kind: "done", note: "Every image and file in the _assets folders is used by a page (or by a page in the Trash): there's nothing to clean up." };
            return { kind: "ask", question: cleanUpQuestion(unused, snapshot.index.ignored, unreadShortcuts(snapshot)) };
          }
          // Planned again: only what is still unused, of what was confirmed.
          return (await plan("cleanUp", snapshot, answers.files)) ?? { kind: "done", note: "Nothing was moved: those files are used by a page by now, or gone." };
        },
        touches: () => false,
        after: (_plan, open) => open,
        done: (plan) => ({
          kind: "done",
          note: `${plural(plan.paths.length, "unused file")} ${plan.paths.length === 1 ? "was moved to the Trash. Trash… puts it back." : "were moved to the Trash. Trash… puts them back."}`,
        }),
      })),
  };

  /** Why Clean Up Unused Images… can't tell what is unused now, or null: a
   * page it can't read (in the workspace or in `.trash/`), recovery copies
   * (edits that couldn't be saved may use a file), a rename or move a crash
   * stopped (its links may be broken now). Unknown means used, so it waits. */
  async function cleanUpStopped(snapshot: Snapshot, store: PageOpsStore): Promise<NotDone | null> {
    const unreadable = [...snapshot.unreadable.keys()];
    if (unreadable.length > 0) {
      const why = whyUnread(unreadable, snapshot.unreadable);
      return failed(
        `${plural(unreadable.length, "page")} can't be read, so whether ${unreadable.length === 1 ? "it uses" : "they use"} files in _assets folders can't be told: ${why.named}. Nothing was moved. ${why.help}`,
      );
    }
    let events: TrashEvent[];
    try {
      events = await store.listTrash();
    } catch (e) {
      return failed(`The Trash can't be read, so whether a page in it uses these files can't be told: ${describeError(e)} Nothing was moved.`);
    }
    const trashPages = events.flatMap((event) => trashPagesIn(event, false));
    const unread = trashPages.filter((page) => !snapshot.trash.pages.has(page));
    if (unread.length > 0) {
      const why = whyUnread(unread, snapshot.trash.unreadable);
      return failed(
        `${plural(unread.length, "page")} in the Trash can't be read, so whether ${unread.length === 1 ? "it uses" : "they use"} files in _assets folders can't be told: ${why.named}. Nothing was moved. ${why.help}`,
      );
    }
    const { recoveries, journalKept: kept, workspace } = deps();
    try {
      const copies = await (recoveries ?? listRecoveries)();
      if (copies.length > 0) {
        return failed(
          "Edits that couldn't be saved are kept (the note at the top offers them), and they may use some of these files. Restore them or move them to the Trash first, then try again. Nothing was moved.",
        );
      }
      const waiting = kept ? await kept() : workspace ? await journalStatus(workspace).then((note) => note !== null && journalKept(note)) : false;
      if (waiting) return refused({ kind: "unfinished" });
    } catch (e) {
      return failed(`It can't be told whether anything else uses these files: ${describeError(e)} Nothing was moved.`);
    }
    return null;
  }
}

/** Empty Trash's question: what goes for good. */
function emptyTrashQuestion(contents: TrashContents): Question {
  const what = [contents.pages > 0 ? plural(contents.pages, "page") : "", contents.files > 0 ? plural(contents.files, "file") : ""].filter(Boolean).join(" and ");
  return {
    title: "Empty the trash?",
    message: "",
    details: [
      what === ""
        ? "Everything in the Trash is removed for good: it holds no pages or files, only empty folders or the Mac's own hidden files."
        : `${what} in the Trash ${contents.pages + contents.files === 1 ? "is" : "are"} removed for good.`,
      "This can't be undone: Restore can't bring them back.",
    ],
    confirmLabel: "Empty Trash",
    danger: true,
    answer: { trashEntries: contents.entries, trashHeld: contents.each },
  };
}

/** What Empty Trash did. Something left is never said to be done, and
 * `.trash/` is said to be empty only when it is: `came` is what came into it
 * after the question (kept), or null when it couldn't be read again. */
export function emptiedOutcome(emptied: Emptied, came: readonly string[] | null): Outcome {
  const what = [emptied.pages > 0 ? plural(emptied.pages, "page") : "", emptied.files > 0 ? plural(emptied.files, "file") : ""].filter(Boolean).join(" and ");
  const removed = what === "" ? "" : `${what} ${emptied.pages + emptied.files === 1 ? "was" : "were"} removed for good. `;
  if (emptied.left.length === 0) {
    if (came === null) return { kind: "done", note: `${removed || "What the Trash held was removed. "}`.trim() };
    if (came.length === 0) return { kind: "done", note: `${removed}The Trash is empty now.`.trim() };
        return {
      kind: "done",
      note: `${removed}${plural(came.length, "item")} came into the Trash after the question and ${came.length === 1 ? "was" : "were"} kept: ${someOf(came, 5)}.`,
    };
  }
  const n = emptied.left.length;
  return failed(
    `${removed}${plural(n, "item")} couldn't be removed and ${n === 1 ? "is" : "are"} still in the Trash: ${someOf(emptied.left, 5)}. ` +
      "A file locked in Finder, or a folder that can't be changed, keeps them; nothing was unlocked to remove them.",
  );
}

/** How many of a list a question shows, before "and n more". */
const SHOWN_FILES = 20;

/** The pages the app never reads because they are shortcuts, here and in `.trash/`. */
function unreadShortcuts(snapshot: Snapshot): string[] {
  const here = [...snapshot.shortcuts].filter(([, page]) => page === null).map(([path]) => path);
  return [...here, ...snapshot.trash.events.flatMap((event) => trashPagesIn(event, true))];
}

/** Clean Up Unused Images…'s question: the files it would move. */
function cleanUpQuestion(unused: readonly string[], ignored: readonly string[], shortcuts: readonly string[]): Question {
  const shown = unused.slice(0, SHOWN_FILES);
  const more = unused.length - shown.length;
  return {
    title: unused.length === 1 ? "Move 1 unused file to the Trash?" : `Move ${unused.length} unused files to the Trash?`,
    message:
      unused.length === 1
        ? "No page uses this file in an _assets folder, and no page in the Trash either:"
        : "No page uses these files in _assets folders, and no page in the Trash either:",
    details: [
      ...shown,
      ...(more > 0 ? [`and ${more} more`] : []),
      // Unknown means used, but these are never looked at: the person decides.
      ...(ignored.length > 0 ? [`What the app stays out of (.notebookignore) wasn't looked at, so a page there may use a file listed here: ${someOf(ignored)}.`] : []),
      ...(shortcuts.length > 0 ? [`${shortcuts.length === 1 ? "A shortcut leads to a file" : "These shortcuts lead to files"} the app doesn't read, so ${shortcuts.length === 1 ? "that file" : "one of those"} may use a file listed here too: ${someOf(shortcuts)}.`] : []),
      // (Earlier versions aren't read for it: thousands of files, for a move that is undone.)
      unused.length === 1
        ? "It goes to the Trash, and Trash… puts it back. An earlier version of a page may still show it."
        : "They go to the Trash together, and Trash… puts them back. An earlier version of a page may still show one of them.",
    ],
    confirmLabel: "Move to Trash",
    danger: false,
    answer: { files: [...unused] },
  };
}

/** Whether a new page's plan writes the page at `open` (links that get their folder). */
const writesTo = (plan: CreatePlan | DuplicatePlan, open: string) => (plan.writes ?? []).some((w) => w.path.normalize("NFC") === open.normalize("NFC"));

/** `outcome` with the notes that aren't null. */
function withNote(outcome: Extract<Outcome, { kind: "done" }>, ...notes: (string | null)[]): Outcome {
  const note = notes.filter((n) => n !== null).join(" ");
  return note === "" ? outcome : { ...outcome, note };
}

/** What says that links couldn't be updated, or null. */
function linksNote(notUpdated: MovePlan["notUpdated"]): string | null {
  if (notUpdated.length === 0) return null;
  const pages = [...new Set(notUpdated.map((n) => fileNameOf(n.page)))];
  return `${plural(notUpdated.length, "link")} couldn't be updated and may not work now, in ${someOf(pages)}.`;
}

/** A page a join brought under its page, so that its row shows; else the page. */
function firstUnder(plan: MovePlan): string {
  const moved = plan.touched.find((path) => plan.moves.some((m) => isUnder(path, m.from)));
  return moved ? mapPath(moved, plan.moves) : plan.path;
}

/** The plan, unless links would stop working and the person hasn't been asked:
 * a wikilink's path can't hold what a page made outside the app may be named
 * with (FORMAT "File names"), so it may have nowhere to follow it to. */
function askingAboutLinks(plan: MovePlan, answers: Answers): MovePlan | NotDone {
  // A tie that "add the folder" can't keep (BB-11) was told in that question.
  const notUpdated = plan.notUpdated.filter((n) => n.reference.reason !== "obsidian-tie");
  if (notUpdated.length === 0 || answers.despiteLinks) return plan;
  const pages = [...new Set(notUpdated.map((n) => fileNameOf(n.page)))];
  const inWikilinks = notUpdated.some((n) => n.reference.reason === "wikilink-cant-hold-path");
  const details = inWikilinks ? ["A wikilink's path can't hold # ^ [ ] |, so one that would have to go there stays as it is."] : [];
  return {
    kind: "ask",
    question: {
      title: "Some links wouldn't follow",
      message: `${plural(notUpdated.length, "link")} in ${someOf(pages)} couldn't be updated, and would stop working. Go on?`,
      details,
      confirmLabel: "Go on",
      danger: false,
      answer: { despiteLinks: true },
    },
  };
}

/** Links a rename or move had to leave as they were, and an `order:` it had to. */
function movedNote(plan: MovePlan): Outcome {
  const notes: string[] = [];
  const links = linksNote(plan.notUpdated);
  if (links) notes.push(links);
  if (plan.orderKept) {
    const holder = plan.orderKept === ROOT_ORDER_FILE ? ROOT_ORDER_FILE : `“${fileNameOf(plan.orderKept)}”`;
    notes.push(`The order of pages kept in ${holder} can't be changed without losing a comment or its layout, so it still has the old name.`);
  }
  return notes.length === 0 ? { kind: "done" } : { kind: "done", note: notes.join(" ") };
}

/** A page of the notebook, or the list of its top level's order. (Not one in the Trash.) */
const fileIn = (snapshot: Snapshot, path: string): PageFile | null =>
  path === ROOT_ORDER_FILE ? (snapshot.rootOrder === "unreadable" ? null : snapshot.rootOrder) : (fileOf(snapshot, path) ?? null);

/** What takes back the rename of `page` that `plan` made from what was `read`. */
function undoOf(read: Snapshot, page: string, plan: MovePlan): RenameUndo {
  const texts = plan.writes.flatMap(({ path, text }) => {
    const file = fileIn(read, path);
    return file ? [{ at: mapPath(path, plan.moves), before: file.text, after: text }] : [];
  });
  return { page: plan.path, title: titleIn(read, page), fileName: fileNameOf(page), texts };
}

/** `folder`: a folder without a page, whose pages aren't anyone's subpages. */
function deleteQuestion(snapshot: Snapshot, plan: DeletePlan, title: string, folder: boolean): Question {
  const details: string[] = [];
  if (plan.incoming.length > 0) {
    const linking = plan.incoming.map((i) => titleIn(snapshot, i.page));
    details.push(
      `${plural(plan.incoming.length, "page links", "pages link")} to it: ${someOf(linking)}. ` +
        "Those links aren't changed; they show as missing until it's put back.",
    );
  }
  const along = [
    plan.subpages.length > 0 ? plural(plan.subpages.length, folder ? "page" : "subpage") : "",
    plan.files.length > 0 ? plural(plan.files.length, "file") : "",
  ].filter(Boolean);
  const going = plan.subpages.length + plan.files.length;
  if (along.length > 0) details.push(`${along.join(" and ")} ${going === 1 ? "goes" : "go"} with it.`);
  if (snapshot.unreadable.size > 0) {
    const pages = [...snapshot.unreadable.keys()];
    details.push(`${plural(pages.length, "page")} can't be read, so links from ${pages.length === 1 ? "it" : "them"} aren't counted: ${whyUnread(pages, snapshot.unreadable).named}.`);
  }
  details.push("Trash… puts it all back.");
  return {
    title: `Move “${title}” to the Trash?`,
    message: "",
    details,
    confirmLabel: "Move to Trash",
    danger: true,
    answer: { confirmed: true },
  };
}

/** A path's last segment as a row shows it: a page without `.md`. */
const shownName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** FORMAT "Trash": what has a taken name comes back under a free one, once
 * the person says so. */
function renameQuestion(plan: RestorePlan): Question {
  const [first] = plan.renamed;
  const one = plan.renamed.length === 1;
  return {
    title: one ? `Restore as “${shownName(first.to)}”?` : "Restore under new names?",
    message: "",
    details: [
      ...plan.renamed.map((r) => `“${shownName(r.from)}” is taken there now, so it comes back as “${shownName(r.to)}”.`),
      ...plan.untitled.map((p) => `“${shownName(p)}” keeps its own “title:” property, so it shows as “${shownName(p)}”.`),
      "Nothing that is there now is changed.",
    ],
    confirmLabel: one ? `Restore as “${shownName(first.to)}”` : "Restore",
    danger: false,
    answer: { renameTaken: true },
  };
}

/** The page operations for App, on the latest `deps`. */
export function usePageOps(deps: PageOpsDeps): PageOps {
  const latest = useRef(deps);
  // Operations start from event handlers, after this has run.
  useLayoutEffect(() => {
    latest.current = deps;
  });
  return useMemo(() => pageOperations(() => latest.current), []);
}
