// Typed wrappers around the Rust commands in src-tauri/src/lib.rs.

import { invoke } from "@tauri-apps/api/core";
import { markedNewerMessage } from "./formatVersion";
import type { OpenTask, Thing } from "./pageFacts";
import { fileNameOf } from "./pageTitle";
import type { TreeEntry } from "./pageTree";
import type { Span } from "./searchQuery";
import type { AcceptedProposal, AcceptRequest, ListedProposals, ShownProposal } from "./proposals";

export type FsError =
  | { kind: "noWorkspace" }
  | { kind: "invalidPath"; message: string }
  /** `path` is a file `.notebookignore` names or in a folder it names, or
   * (`folder`, asked to move or delete it) is or holds what it names: the app
   * stays out of it (src-tauri/src/ignored.rs). */
  | { kind: "ignored"; path: string; folder: boolean }
  | { kind: "notUtf8" }
  /** Longer than an agent is given (agent_view.rs), in bytes. */
  | { kind: "tooLarge"; size: number }
  /** The page is only in iCloud Drive and couldn't be downloaded. */
  | { kind: "notDownloaded" }
  | { kind: "conflict"; deleted: boolean }
  /** The workspace has a newer format than the app's: nothing in it is changed. */
  | { kind: "readOnly"; format: string }
  /** An answer about a folder (its format question, its vault warning), or a
   * page operation, for one that isn't the open one any more ("Change
   * folder…" opened another meanwhile). */
  | { kind: "workspaceChanged" }
  /** A page operation found nothing at `path`. */
  | { kind: "notFound"; path: string }
  /** A page operation would put something where `path` is, or where a name
   * taken in that folder is (FORMAT "File names": NFC, letter case ignored,
   * `.md` left out). Nothing is ever replaced. */
  | { kind: "alreadyExists"; path: string }
  /** A rename or move a crash stopped couldn't be finished, and its record is
   * kept: no page operation runs until it is finished or left unfinished
   * (pageops::finish_journal). */
  | { kind: "unfinished" }
  /** A proposal isn't accepted or rejected, or isn't made (proposals.rs `Why`). */
  | { kind: "proposal"; why: ProposalWhy }
  /** An operation failed part way (`cause`) and not all it had done could be put
   * back: `moved`, [from, where it is now]; `written`, pages that hold their new
   * text. `kept`: its record is, so it can be finished, as after a crash. */
  | { kind: "halfDone"; cause: FsError; moved: [string, string][]; written: string[]; kept: boolean }
  /** Another program has the page open for writing: saved now, what it writes
   * next would go into a file that is no longer the page. `path`: which page, of
   * the ones an operation writes. */
  | { kind: "busy"; path?: string }
  /** Another copy of the app is at a page operation in this folder right now
   * (pageops::turn). */
  | { kind: "inUse" }
  | { kind: "io"; message: string };

/** Why nothing was decided (the first seven) or proposed (the others, which only a
 * connector gets). */
export type ProposalWhy = "decided" | "replaced" | "notAsShown" | "changed" | "plan" | "busy" | "nothing" | "tooMany" | "full" | "tooLong" | "longName" | "reason" | "name";

const NOT_PROPOSED = "An agent's change couldn't be taken in.";
/** What the person is told, for each. */
export const PROPOSAL_REFUSALS: Record<ProposalWhy, string> = {
  decided: "You accepted or rejected this already. Nothing was changed now.",
  replaced: "The agent has proposed another change in place of this one. Nothing was changed: look at the new one.",
  notAsShown: "This isn't the proposal you were shown any more. Nothing was changed: look at it again.",
  changed: "The notebook changed after you were shown this. Nothing was changed: look at it again.",
  plan: "Nothing was changed: Relievo worked out more than the proposal says. That is a mistake of Relievo's; reject the proposal, or make the change yourself.",
  busy: "Another copy of Relievo, or an agent, is at the proposals right now. Nothing was changed: try again in a moment.",
  nothing: "Nothing of it was chosen, so nothing was changed. To turn all of it down, reject it.",
  tooMany: NOT_PROPOSED,
  full: NOT_PROPOSED,
  tooLong: NOT_PROPOSED,
  longName: NOT_PROPOSED,
  reason: NOT_PROPOSED,
  name: NOT_PROPOSED,
};

export interface PageFile {
  text: string;
  /** SHA-256 of the bytes on disk. */
  hash: string;
}

/** What another program did to the open page's file (src-tauri/src/look.rs). */
export type Look =
  /** It holds what the window shows. */
  | { kind: "same" }
  | { kind: "changed"; text: string; hash: string }
  /** Being written: ask again. `open`: a program has it open, and closing it is
   * told (PAGE_TOUCHED_EVENT). */
  | { kind: "notYet"; open?: boolean }
  /** Deleted, renamed, no text, or only in iCloud Drive. */
  | { kind: "away" };

/** Sent by the Rust side, with the page's path, when something happened to the
 * file of the page last given to `watchPage` (src-tauri/src/watch.rs). */
export const PAGE_TOUCHED_EVENT = "relievo://page-touched";
let watching: Promise<unknown> = Promise.resolve();
/** Watches the file of `page`, and no other; null: none. One after another: Tauri runs
 * commands side by side, and the end of the last page's watch, asked for right before the
 * next one's beginning, could come after it and leave the page unwatched. */
export function watchPage(page: string | null): Promise<void> {
  const asked = watching.then(() => invoke<void>("watch_page", { page }));
  watching = asked.catch(() => undefined);
  return asked;
}

export interface WriteOutcome {
  hash: string;
  /** Where the outside version went, when "Keep mine" replaced it. */
  trashed?: string;
  /** Why the version it replaced couldn't be kept among the page's earlier
   * versions, when one was due (docs/history.md). */
  historyFailed?: string;
}

/** What came when an earlier version of a page was kept
 * (src-tauri/src/history.rs `Why`). */
export type KeepWhy = "first" | "writing" | "left" | "outside" | "accepted" | "mine" | "gone" | "older";

/** An earlier version of a page. */
export interface PageVersion {
  /** Its file's name. */
  id: string;
  /** In ms since 1970. */
  at: number;
  /** In words: "before editing". */
  why: string;
  /** It is what the page holds now. */
  same?: boolean;
}

/** A page's earlier versions, the newest first, and what has moved in the
 * notebook since the oldest, in order (that the page was made as a copy of
 * another is a move from there, for this page alone). */
export interface PageHistory {
  versions: PageVersion[];
  moves: { at: number; moves: [from: string, to: string][] }[];
}

/** What a workspace's .notebook-app/format.json says (see src-tauri/src/version.rs). */
export type WorkspaceFormat =
  | {
      /** "missing": nothing there, so the app may ask to write it;
       * "unreadable": something there that names no version (never
       * replaced); "found": a file that names a version. */
      marker: "missing" | "unreadable" | "found";
      /** The version in the file as written; the app's own when it is
       * missing or names none. */
      format: string;
      /** Newer than the app's version: nothing in the workspace may change. */
      readOnly: boolean;
    }
  | {
      /** Something there that can't be read (no permission, a disk or
       * network error, a file iCloud Drive can't download while offline).
       * It may name a newer version, so nothing in the workspace may change
       * until it can be read. Never replaced. */
      marker: "inaccessible";
      format: null;
      readOnly: true;
    };

/** A file or folder that moves, workspace-relative (a page and its same-name
 * folder are two moves). */
export interface PageMove {
  from: string;
  to: string;
  /** A folder that becomes the folder of the page next to it whose name it
   * takes, which has none: only then is that name not taken. */
  join?: boolean;
}

/** A page's new text in a page operation. `path`: where the page is before
 * the operation's moves (it is written where they put it); `expectedHash`:
 * the hash of the version read, or "" for a file that must not be there yet
 * (`.notebook-root.md` the first time the top level is reordered). */
export interface PageWrite {
  path: string;
  text: string;
  expectedHash: string;
}

/** A page a page operation wrote: its path after the moves, and the hash of its new bytes. */
export interface WrittenPage {
  path: string;
  hash: string;
}

/** One event in `.trash/` (FORMAT "Trash"): a folder the app made for a
 * delete or a copy, or `.trash` itself for every entry the app didn't make
 * ("unknown"). `entries` are listed relative to `folder`: an entry goes back
 * to that relative path. */
export interface TrashEvent {
  folder: string;
  kind: "deleted" | "outsideVersion" | "unsavedEdits" | "unknown";
  entries: TreeEntry[];
  /** A deleted event's own account of what was deleted, by relative path
   * (its `.notebook-deleted.json`, FORMAT v0.5); absent when it has none or
   * it can't be read. */
  deleted?: string[];
}

/** A recovery copy of edits that could not be saved (see src-tauri/src/recovery.rs). */
export interface RecoverySummary {
  id: string;
  path: string;
  savedAtMs: number;
}

export interface PageStore {
  readPage(path: string): Promise<PageFile>;
  /** What another program wrote into the page, whose version `knownHash` is
   * shown; `waitedMs`: how long this change has been asked about. The version it
   * replaced is kept (docs/history.md). */
  lookAtPage(path: string, knownHash: string, waitedMs: number): Promise<Look>;
  /** `first`: the first save since the page was opened: the version it replaces
   * is kept (docs/history.md). */
  writePage(path: string, text: string, expectedHash: string, keepMine: boolean, first: boolean): Promise<WriteOutcome>;
  /** Keeps the page as its file has it now, among its earlier versions: the
   * person leaves it, or takes an older version back. Resolves to why it
   * couldn't: "left" only once a run, "older" each time. */
  keepVersion(path: string, why: "left" | "older"): Promise<string | null>;
  /** Creates or replaces recovery copy `id` (one per editing session). */
  writeRecovery(id: string, path: string, text: string, baseHash: string): Promise<void>;
  /** The edits reached the page; drop the copy. */
  removeRecovery(id: string): Promise<void>;
  /** The edits were discarded; keep them in .trash/ and drop the copy. */
  trashRecovery(id: string): Promise<string | null>;
  /** The edits were discarded, but copy `id` doesn't hold them (it couldn't
   * be written, or not with the latest text): keep `text`, the page's text,
   * in .trash/ and drop the copy, if any. Returns the trash path. */
  trashEdits(id: string, path: string, text: string): Promise<string>;
  /** Stores a file added to `page` in the page's `_assets` folder, under
   * FORMAT's file-name rules (`name` is cleaned, a taken one numbered);
   * returns its workspace-relative path, folders spelled as on disk. */
  saveAttachment(page: string, name: string, dataBase64: string): Promise<string>;
}

export const tauriPageStore: PageStore = {
  readPage: (path) => invoke<PageFile>("read_page", { path }),
  lookAtPage: (path, knownHash, waitedMs) => invoke<Look>("look_at_page", { path, knownHash, waitedMs }),
  writePage: (path, text, expectedHash, keepMine, first) =>
    invoke<WriteOutcome>("write_page", { path, text, expectedHash, keepMine, first }),
  keepVersion: (path, why) => invoke<string | null>("keep_version", { path, why }),
  writeRecovery: (id, path, text, baseHash) => invoke<void>("write_recovery", { id, path, text, baseHash }),
  removeRecovery: (id) => invoke<void>("remove_recovery", { id }),
  trashRecovery: (id) => invoke<string | null>("trash_recovery", { id }),
  trashEdits: (id, path, text) => invoke<string>("trash_edits", { id, path, text }),
  saveAttachment: (page, name, dataBase64) => invoke<string>("save_attachment", { page, name, dataBase64 }),
};

/**
 * Runs reads and writes of the same page one after another, so reopening a
 * page waits for its last save instead of reading the old version.
 */
export function serializedPageStore(store: PageStore): PageStore {
  const tails = new Map<string, Promise<unknown>>();
  const run = <T>(path: string, op: () => Promise<T>): Promise<T> => {
    const prev = tails.get(path) ?? Promise.resolve();
    const next = prev.then(op, op);
    const tail = next.catch(() => undefined);
    tails.set(path, tail);
    void tail.then(() => {
      if (tails.get(path) === tail) tails.delete(path);
    });
    return next;
  };
  return {
    readPage: (path) => run(path, () => store.readPage(path)),
    lookAtPage: (path, knownHash, waitedMs) => run(path, () => store.lookAtPage(path, knownHash, waitedMs)),
    writePage: (path, text, expectedHash, keepMine, first) =>
      run(path, () => store.writePage(path, text, expectedHash, keepMine, first)),
    keepVersion: (path, why) => run(path, () => store.keepVersion(path, why)),
    // Recovery copies live in their own files; each session orders its own.
    writeRecovery: (id, path, text, baseHash) => store.writeRecovery(id, path, text, baseHash),
    removeRecovery: (id) => store.removeRecovery(id),
    trashRecovery: (id) => store.trashRecovery(id),
    trashEdits: (id, path, text) => store.trashEdits(id, path, text),
    saveAttachment: (page, name, dataBase64) => store.saveAttachment(page, name, dataBase64),
  };
}

/** Opens the system's print panel for the page in the window, as paper.css has it.
 * `title`: the name of a PDF made there. */
export async function printPage(title: string): Promise<void> {
  if (!(await invoke<boolean>("print_page", { title }))) window.print();
}

/** The earlier versions of a page; changes nothing. */
export const pageHistory = (path: string) => invoke<PageHistory>("page_history", { path });
/** The text of one of them (PageVersion.id); changes nothing. */
export const readVersion = (path: string, id: string) => invoke<PageFile>("read_version", { path, id });

export const getWorkspace = () => invoke<string | null>("get_workspace");
/** "Choose folder…" and "Change folder…": the folder panel, a sheet on the
 * app's window (panels.rs). Null when it is cancelled. */
export const chooseWorkspace = () => invoke<string | null>("choose_workspace");

/** Which files an open panel lets the person pick: those with one of these
 * extensions (lower case, no dot). */
export interface PanelFilter {
  name: string;
  extensions: string[];
}

/** A file picked in the open panel of a file input on the page. */
export interface PickedFile {
  /** Its file name, as on disk. */
  name: string;
  dataBase64: string;
  /** When it was last changed, in ms since 1970, when the disk says. */
  lastModified: number | null;
}

export type PickFiles = (request: { multiple: boolean; filter: PanelFilter | null }) => Promise<PickedFile[] | null>;

/** The open panel for a file input on the page, a sheet on the app's window
 * (pick_files, panels.rs): the files picked, read, or null when it is
 * cancelled. Writes nothing. */
export const pickFiles: PickFiles = (request) => invoke<PickedFile[] | null>("pick_files", request);
export const listTree = () => invoke<TreeEntry[]>("list_tree");
/** The folders and files the app stays out of, as `.notebookignore` spells them
 * (src-tauri/src/ignored.rs); fails as listTree does while it can't be read. */
export const ignoredFolders = () => invoke<string[]>("ignored_folders");

export interface NamingPages {
  /** To be given back as `since`; null while a page changed too short a time ago. */
  version: string | null;
  /** What couldn't be looked in. */
  unread: number;
  unreadFolders: number;
  inCloud: number;
  /** Left out: no page has changed, come or gone since `since`. */
  pages?: { path: string; text: string }[];
}
/** The pages that may link to one named `name` (its file's name without `.md`), with
 * their text (src-tauri/src/search.rs): most of a notebook can't, and isn't sent. */
export const pagesNaming = (name: string, since: string | null) => invoke<NamingPages>("pages_naming", { name, since });

/** A page whose text answers a search (src-tauri/src/search.rs). */
export interface TextHit {
  path: string;
  /** The line that answers best, as the file has it but for where links inside
   * the notebook lead; "" when nothing was asked. */
  line: string;
  /** The line has more before, or after, what is given of it. */
  cutStart?: boolean;
  cutEnd?: boolean;
  /** The line is one of the page's settings (its frontmatter). */
  settings?: boolean;
  /** The heading, or the title of a block, the line stands under, as written. */
  heading?: string;
  /** The words on the line to mark, when they were found loosely. */
  found?: string;
  /** When the page was changed or made (ms), when that was asked for. */
  changed?: number;
  created?: number;
}

/** What is asked for: the pages that answer all of it (search.rs `Query`). */
export interface TextQuery {
  /** Words in the text; blank: any page. */
  text?: string;
  /** They are words without their endings: any form of each will do. */
  forms?: boolean;
  /** Changed last, or made, in one of these. */
  changed?: readonly Span[];
  created?: readonly Span[];
  has?: readonly Thing[];
  /** In one of each list's places: `Projects/` (all in the folder) or a page. */
  inside?: readonly (readonly string[])[];
  among?: readonly string[];
}

/** One search (search.rs `Ask`). */
export interface TextAsk {
  /** The first that any page answers is the one used. */
  queries: readonly (string | TextQuery)[];
  limit: number;
  /** Answered too, by the pages the queries don't find. */
  also?: TextQuery;
  /** Asked when no page answers any of the queries: the first with words that is
   * answered (then loosely), else the first without words. */
  instead?: readonly TextQuery[];
  /** Pages found by name: those that answer the first query's conditions come
   * back. */
  named?: readonly string[];
  /** A word that is in no page is looked for with a slip of a letter too. */
  near?: boolean;
}

export interface TextResults {
  /** Which of the queries found these: the first that finds anything. */
  used: number;
  /** How many pages answer it; `hits` are the best of them. */
  total: number;
  hits: TextHit[];
  /** How the words were found, when no page has one of them at a word's
   * beginning. */
  loose?: "middle" | "slip";
  also?: { total: number; hits: TextHit[] };
  /** What answers `TextAsk.instead`, and which of them. */
  instead?: { used: number; total: number; hits: TextHit[]; loose?: "middle" | "slip" };
  named?: string[];
  /** How many pages were looked in. */
  searched: number;
  /** What the search couldn't look in: pages that can't be read, folders that
   * can't be listed, pages only in iCloud (never downloaded for a search). */
  unread: number;
  unreadFolders: number;
  inCloud: number;
}

/** The open page while it has edits that aren't saved: they are searched. */
export interface OpenPage {
  path: string;
  text: string;
}

/** Searches the pages' text. A blank query finds the pages changed last; no
 * query only reads what changed, so the next search is quick. */
export const searchText = (ask: TextAsk, open: OpenPage | null) => invoke<TextResults>("search_text", { ...ask, open });

/** A page's tasks that are still to be done, in the order of its file. */
export interface PageTasks {
  path: string;
  /** Of the text they were read from (`PageContent.hash`). */
  hash: string;
  tasks: OpenTask[];
}

/** The open tasks of the notebook, and how many pages couldn't be looked in. */
export interface AllTasks {
  pages: PageTasks[];
  unread: number;
}

/** Every open task of the notebook by its page: those of the page `first` before
 * the others, then of the pages changed last. */
export const openTasks = (first: string | null, open: OpenPage | null) => invoke<AllTasks>("open_tasks", { first, open });

/** Which pages the person opens (lib/usedPages.ts), as it was kept; null: not yet. */
export const usedPages = () => invoke<string | null>("used_pages");
/** Keeps it for `workspace`, the folder whose pages they are: in the app's own
 * data, never in the folder. */
export const keepUsedPages = (workspace: string, text: string) => invoke<void>("keep_used_pages", { workspace, text });

/** Which toggles and cards the person left open or closed (lib/keptFolds.ts), as it was kept; null: none yet. */
export const keptFolds = () => invoke<string | null>("kept_folds");
/** Keeps it for `workspace`, in the app's own data, never in the folder. */
export const keepFolds = (workspace: string, text: string) => invoke<void>("keep_folds", { workspace, text });

/** Light or dark whatever macOS says; null: as macOS says. */
export type Appearance = "light" | "dark" | null;
export const chosenAppearance = () => invoke<Appearance>("chosen_appearance");
export const chooseAppearance = (appearance: Appearance) => invoke<void>("choose_appearance", { appearance });

/** The pages that may link to a page whose file is named one of `names`
 * (without `.md`): which do is for linkResolver.ts to say, from their text. */
export const pagesLinking = (names: readonly string[], open: OpenPage | null) => invoke<string[]>("pages_linking", { names, open });

/** A line of `.notebookignore` that keeps the app out of nothing, and why
 * (src-tauri/src/ignored.rs `Why`); worded by lib/ignoreNote.ts. */
export interface UnusedIgnoreLine {
  /** Its number in the file, from 1. */
  line: number;
  text: string;
  why: "missing" | "pattern" | "note" | "comment" | "parent" | "own" | "whole" | "shortcut";
  /** "shortcut": what it leads to, which the app opens under its own path. */
  to?: string;
}
export const unusedIgnoreLines = () => invoke<UnusedIgnoreLine[]>("unused_ignore_lines");
export const exitApp = () => invoke<void>("exit_app");
export const listRecoveries = () => invoke<RecoverySummary[]>("list_recoveries");

/** What finishing a rename or move a crash stopped did (pageops::finish_journal):
 * when the workspace was opened (asked for once), or on "Try again". */
export interface JournalNote {
  /** Moves it made and kept, pages it wrote. */
  moved: number;
  written: number;
  /** Pages changed since, left as they are. */
  skipped: string[];
  /** Pages it couldn't read or write (the disk refused), as [path, why]: the
   * record holding their new text is kept. Only looked at: pages it can't
   * read. */
  notWritten?: [string, string][];
  /** Only looked at (journal_status), every move made: pages that don't
   * hold their new text yet and that finishing would write. */
  toWrite?: string[];
  /** A move it couldn't make: it changed nothing (but what `putBack`,
   * `notPutBack` and `backUnderOldName` say) and kept the record. */
  stoppedAt: string | null;
  /** Its record couldn't be read: nothing was done and it was kept. */
  unreadable: string | null;
  /** The operation's moves and page writes in all, and how many of each the
   * crash had made. */
  moves?: number;
  writes?: number;
  movedBefore?: number;
  writtenBefore?: number;
  /** No step was done when it looked, and every page it would change was read
   * and is as it was: a move that can't be made isn't counted as made, but may
   * be the crash's, and a page edited since may hold its new links. */
  noneDone?: boolean;
  /** When it stopped: moves it made, then put back after one failed. */
  putBack?: string[];
  /** When it stopped: moves it made and couldn't put back. */
  notPutBack?: string[];
  /** When it stopped: pages or folders the crash had left under a temp name,
   * back under their old name. */
  backUnderOldName?: string[];
  /** Pages or folders still under the hidden temp name a crash left them at,
   * as [old name, temp name] (relative to the folder): their old name is
   * taken, or the disk refused. */
  stillHidden?: [string, string][];
  /** The notebook can't be changed now (a newer format: it's open
   * read-only): nothing was done. */
  notWritable?: FsError | null;
  /** It was finished, but its record couldn't be removed (why). */
  notRemoved?: string | null;
  /** Only looked at (journal_status): nothing was changed. */
  onlyLooked?: boolean;
  /** Another copy of the app is at a page operation right now: nothing was looked
   * at or done. */
  inUse?: boolean;
  /** Its record is still there: page operations wait for it. */
  kept?: boolean;
}
/** What "Leave it unfinished" did (pageops::LeftAside). */
export interface LeftAside {
  /** Where its record is kept, in the app's data folder. */
  keptAt: string;
  /** Pages or folders a crash had left under a hidden temp name, back under
   * their old name. */
  backUnderOldName: string[];
  /** Those whose old name is taken: [old name, the free `Name (2)` they are
   * under now]. */
  backUnderNewName: [string, string][];
  /** Those still there: [old name, temp name]. */
  stillHidden: [string, string][];
}
/** The name under which a settings file the app couldn't read is kept beside the new
 * one, once (settings.rs). */
export const takeSettingsNote = () => invoke<string | null>("take_settings_note");
export const settingsNoteText = (aside: string) =>
  `Relievo couldn't read its settings, so it starts with new ones: which notebook was open and what you chose before isn't known. Your notes aren't touched. The old settings are kept as “${aside}”, in the same folder.`;

export const takeJournalNote = () => invoke<JournalNote | null>("take_journal_note");
/** "Try again" on a kept one: what finishing did now, or null when there is
 * none any more. */
export const retryJournal = (workspace: string) => invoke<JournalNote | null>("retry_journal", { workspace });
/** "Leave it unfinished": its record is kept under another name in the
 * app's data folder, and page operations run again. */
export const setAsideJournal = (workspace: string) => invoke<LeftAside | null>("set_aside_journal", { workspace });
/** A kept one and what is in its way, changing nothing; null when there is
 * none. For when no note about it is up (the window reloaded, say). */
export const journalStatus = (workspace: string) => invoke<JournalNote | null>("journal_status", { workspace });

/** Whether its record is still there: page operations wait for it. */
export const journalKept = (note: JournalNote) => note.kept ?? (note.stoppedAt != null || note.unreadable != null);

const quoted = (names: readonly string[]) => names.map((p) => `“${p}”`).join(", ");

/** What stopped an operation whose record is kept. */
const STOPPED = "stopped half way (the app quit or crashed, or the disk failed)";

/** Where the pages or folders a crash left under a hidden temp name are. */
function hiddenText(hidden: readonly [string, string][]): string {
  if (hidden.length === 0) return "";
  const each = hidden.map(([name, at]) => `“${name}” is still there, under the hidden name “${at}”`).join("; ");
  const it = hidden.length === 1 ? "it" : "them";
  return `${each}: don't delete ${it} (in Finder, Cmd+Shift+. shows hidden files).`;
}

/** Why a notebook can't be changed now. */
function notWritableText(e: FsError): string {
  return e.kind === "readOnly"
    ? `this notebook has a newer format (${e.format}) than this app knows, so it's open read-only and nothing in it was changed.`
    : `${describeError(e)} Nothing in the notebook was changed.`;
}

/** "1 of its 2 moves", "none of its 3 page writes". */
function ofIts(n: number, total: number, what: string): string {
  return `${n === 0 ? "none" : n} of its ${total} ${total === 1 ? what : `${what}s`}`;
}

/** A record with no moves: a reorder, or a rename that changes only a
 * page's `title:` (planReorder, planRelocate in pageOps.ts). Nothing moved,
 * so no link is broken. A record that can't be read says nothing of its
 * moves (Rust answers 0). */
const writesOnly = (note: JournalNote | null | undefined) => !!note && !note.unreadable && note.moves === 0;

/** What the app says about a JournalNote: in the sidebar once finished, in
 * the banner while kept. */
export function journalNoteText(note: JournalNote): string {
  if (note.inUse) {
    return "Another copy of Relievo is changing pages in this notebook right now. You can read everything here; renames, moves, reorders and restores wait until it is done.";
  }
  const noMoves = writesOnly(note);
  const what = noMoves ? "reorder or rename" : "rename or move";
  const stopped = `A ${what} that ${STOPPED}`;
  const wait = "Renames, moves, reorders and restores wait until it's finished: Try again once what's in its way is gone, or leave it unfinished (its record is kept).";
  const hidden = note.stillHidden?.length ? ` ${hiddenText(note.stillHidden)}` : "";
  if (note.unreadable) {
    const verb = note.onlyLooked ? "isn't finished" : "couldn't be finished";
    return `${stopped} ${verb}: its record can't be read (${note.unreadable}). Nothing was changed, so some links may be broken. ${wait}`;
  }
  // No step was done when finishing looked (Rust's noneDone: every move
  // still to do, every page as it was planned on), finishing left none
  // made, and nothing is left hidden: nothing changed. (The steps done are
  // read from the disk on each try, so they may be an earlier try's as well
  // as the crash's.)
  const asBefore = note.noneDone === true && !note.notPutBack?.length && !note.stillHidden?.length;
  const broken = asBefore ? `the notebook is as it was before the ${what}, and no link is broken` : "some links may be broken";
  const unmoved = "no page was moved, so no link is broken";
  if (note.notWritable) {
    const links = noMoves ? "No page was moved, so no link is broken." : asBefore ? "Nothing of it was done yet, so no link is broken." : "Some links may be broken.";
    // An "io" one is a file that can't be read now (.notebookignore, the version file).
    const then = note.notWritable.kind === "io" ? "Try again once it can be read, or leave it unfinished (its record is kept)." : "It's finished when this folder opens in a Relievo that can change it.";
    return `${stopped} isn't finished: ${notWritableText(note.notWritable)} ${links}${hidden} ${then}`;
  }
  const reached = noMoves ? [] : [ofIts(note.movedBefore ?? 0, note.moves ?? 0, "move")];
  if (note.writes) reached.push(ofIts(note.writtenBefore ?? 0, note.writes, "page write"));
  const done = reached.length ? reached.join(" and ") : "nothing";
  if (note.stoppedAt && note.onlyLooked) {
    // A move that can't be made: Rust never says none was done then, since
    // it may be one the crash made (`none_done_only_when_every_move_is_still_to_do`).
    return `${stopped} isn't finished: ${note.stoppedAt}. Done so far: ${done}, so some links may be broken.${hidden} ${wait}`;
  }
  if (note.stoppedAt) {
    const changes: string[] = [];
    const back = note.putBack ?? [];
    const notBack = note.notPutBack ?? [];
    const unhidden = note.backUnderOldName ?? [];
    if (back.length) changes.push(`made ${quoted(back)} and put ${back.length === 1 ? "it" : "them"} back`);
    if (notBack.length) changes.push(`made ${quoted(notBack)} and couldn't put ${notBack.length === 1 ? "it" : "them"} back`);
    if (unhidden.length) {
      const its = unhidden.length === 1 ? "its" : "their";
      changes.push(`put ${quoted(unhidden)}, which the crash had left under a hidden temp name, back under ${its} old name`);
    }
    const now = changes.length ? `finishing ${changes.join("; ")}, and changed nothing else` : "finishing changed nothing";
    return `${stopped} couldn't be finished: ${note.stoppedAt}. Before this try, ${done} were done; ${now}, so ${broken}.${hidden} ${wait}`;
  }
  /** "this page isn't written yet, so its links may be broken" and the like. */
  const notYet = (count: number, written: "isn't written yet" | "couldn't be written") => {
    const one = count === 1;
    const pages = one ? "this page" : "these pages";
    const verb = written === "couldn't be written" ? written : one ? written : "aren't written yet";
    if (noMoves) return `${pages} ${verb}, so ${one ? "it doesn't" : "they don't"} hold the change yet (${unmoved})`;
    return `${pages} ${verb}, so ${one ? "its" : "their"} links may be broken`;
  };
  if (note.onlyLooked) {
    // After a reload, a record kept because a page couldn't be written: a
    // look names the pages still to write (why the disk refused them isn't
    // on disk) and those it can't read (the review of night2-nits).
    const waiting = [...(note.toWrite ?? []).map((path) => `“${path}”`), ...(note.notWritten ?? []).map(([path, why]) => `“${path}” (it can't be read: ${why})`)];
    if (waiting.length) {
      const moved = noMoves ? "" : "its moves are made, but ";
      return `${stopped} isn't finished: ${moved}${notYet(waiting.length, "isn't written yet")}: ${waiting.join(", ")}.${hidden} ${wait}`;
    }
    // Said unless every step is done, or none moves a page (review of 2026-12-22).
    const allDone = note.movedBefore === note.moves && note.writtenBefore === note.writes;
    const so = asBefore || !(allDone || noMoves) ? `, so ${broken}` : "";
    return `${stopped} isn't finished yet, and the app sees nothing in its way now. Done so far: ${done}${so}.${hidden} Renames, moves, reorders and restores wait until it's finished: Try again to finish it, or leave it unfinished (its record is kept).`;
  }
  const skipped = note.skipped.length
    ? ` These pages changed since and were left as they are, so ${noMoves ? "they don't hold the change" : "their links may need fixing"}: ${quoted(note.skipped)}.`
    : "";
  const notWritten = note.notWritten ?? [];
  if (notWritten.length) {
    const pages = notWritten.map(([path, why]) => `“${path}” (${why})`).join(", ");
    const moved = noMoves ? "" : "its moves are made, but ";
    return `${stopped} couldn't be finished: ${moved}${notYet(notWritten.length, "couldn't be written")}: ${pages}.${skipped}${hidden} ${wait}`;
  }
  const finished = noMoves ? `${stopped} was finished.` : `${stopped} was finished, so its links work.`;
  if (note.notRemoved) {
    return `${finished}${skipped} But its record couldn't be removed (${note.notRemoved}), so renames, moves, reorders and restores wait: Try again, or leave it unfinished to keep the record under another name.`;
  }
  return `${finished}${skipped}`;
}

/** What the sidebar says once the person left one unfinished; `note`: the
 * banner's, when there was one. */
export function journalLeftText(left: LeftAside | null, note?: JournalNote | null): string {
  const said = [
    writesOnly(note)
      ? "The reorder or rename that stopped half way was left unfinished: nothing more is done for it (no page was moved, so no link is broken, but a page may not hold the change yet), and renames, moves, reorders and restores work again."
      : "The rename or move that stopped half way was left unfinished: nothing more is done for it, so some links may be broken, and renames, moves, reorders and restores work again.",
  ];
  const hid = "which the crash had left under a hidden temp name";
  const back = left?.backUnderOldName ?? [];
  if (back.length) {
    const one = back.length === 1;
    said.push(`${quoted(back)}, ${hid}, ${one ? "is" : "are"} back under ${one ? "its" : "their"} old name.`);
  }
  for (const [name, now] of left?.backUnderNewName ?? []) said.push(`“${name}”, ${hid}, is now “${now}”, since its name is taken.`);
  if (left?.stillHidden.length) said.push(hiddenText(left.stillHidden));
  if (left) said.push(`Its record is kept in ${left.keptAt}.`);
  return said.join(" ");
}
export const restoreRecovery = (id: string) =>
  invoke<{ path: string; write: WriteOutcome }>("restore_recovery", { id });
export const trashRecovery = (id: string) => invoke<string | null>("trash_recovery", { id });
/** Reads the open workspace's .notebook-app/format.json; writes nothing. */
export const readFormat = () => invoke<WorkspaceFormat>("read_format");
/** Writes .notebook-app/format.json after the person's "Yes" to the question
 * asked about `workspace` (never over a file that is there; refused when
 * another folder is open by now); resolves to its format afterwards. */
export const writeFormat = (workspace: string) => invoke<WorkspaceFormat>("write_format", { workspace });
/** Whether the person answered "No, don't ask again" for the open workspace. */
export const formatDeclined = () => invoke<boolean>("format_declined");
/** Remembers "No, don't ask again" for `workspace`, the folder the question
 * was asked about, in the app's own settings (refused when another folder
 * is open by now). */
export const declineFormat = (workspace: string) => invoke<void>("decline_format", { workspace });

/** The Obsidian vault the open workspace is inside, unless that warning was
 * dismissed for it (FORMAT "Workspace"); reads only. */
export const vaultWarning = () => invoke<string | null>("vault_warning");
/** Remembers in the app's own settings that the warning about `workspace`, the
 * folder it was shown for, was dismissed (refused when another folder is open
 * by now). */
export const dismissVaultWarning = (workspace: string) => invoke<void>("dismiss_vault_warning", { workspace });

// Page operations (src-tauri/src/pageops.rs). The planning is pageOps.ts's.
// Those that change the workspace name `workspace`, the folder they were
// planned on: what the app opened (getWorkspace, chooseWorkspace). They are
// refused (`workspaceChanged`) when another is open by now.

/** Makes a new page with `text` (never over one that is there); resolves to its
 * hash. `writes`: pages whose links get their folder with it (BB-11), checked
 * and written in the same operation. */
export const createPage = (workspace: string, path: string, text: string, writes: PageWrite[] = []) =>
  invoke<string>("create_page", { workspace, path, text, writes });
/** Makes a copy of the page `from`, with its folder, as `to` next to it (pageops/duplicate.rs). `pages`: every page
 * of the copy by the original's path, with the copy's text and the version it was
 * made from; `writes` as in createPage. Resolves to the hash of the copy. */
export const duplicatePage = (workspace: string, from: string, to: string, pages: PageWrite[], writes: PageWrite[]) =>
  invoke<string>("duplicate_page", { workspace, from, to, pages, writes });
/** Moves pages and their folders and writes the pages whose links change, as
 * one checked operation: nothing changes when a check fails, and what had
 * changed is put back when a step fails. A move may also move an entry
 * inside its own `deleted` folder in `.trash/` (it follows the page it was
 * under), and a write may rewrite a page in one. */
export const movePages = (workspace: string, moves: PageMove[], writes: PageWrite[]) =>
  invoke<WrittenPage[]>("move_pages", { workspace, moves, writes });
/** `movePages` for entries in `.trash/` going back into the workspace. */
export const restorePages = (workspace: string, moves: PageMove[], writes: PageWrite[]) =>
  invoke<WrittenPage[]>("restore_pages", { workspace, moves, writes });
/** Deletes: moves the entries (a page and its folder) into one new event in
 * `.trash/`, at their relative paths; resolves to that event's folder. */
export const moveToTrash = (workspace: string, paths: string[]) => invoke<string>("move_to_trash", { workspace, paths });
export const listTrash = () => invoke<TrashEvent[]>("list_trash");

/** What `.trash/` holds, for Empty Trash's confirmation (src-tauri/src/trash.rs):
 * every entry right in it by name (hidden ones too), how many pages and files
 * each of them holds (`each`, in the same order), and all of them together. */
export interface TrashContents {
  entries: string[];
  each: number[];
  pages: number;
  files: number;
}

/** What Empty Trash removed for good, and what is left of the entries it was
 * given, read from the disk afterwards (`.trash/...` paths; empty only when
 * all of them are gone). */
export interface Emptied {
  pages: number;
  files: number;
  left: string[];
}

export const trashContents = () => invoke<TrashContents>("trash_contents");
/** Removes `entries` (names right in `.trash/`, as trashContents listed them)
 * for good. The one command that deletes anything; asked for in the window only. */
export const emptyTrash = (workspace: string, entries: string[]) => invoke<Emptied>("empty_trash", { workspace, entries });
/** A page as `readPages` answers it: read, or why it couldn't be. */
export type PageRead = PageFile | { error: FsError };

/** The pages at `paths` (one starting with `.trash/` is a page in there), in that
 * order, each read from the disk now: one round trip, whatever their number. */
export const readPages = (paths: string[]) => invoke<PageRead[]>("read_pages", { paths });
/** `.notebook-root.md`, the order of the top-level pages, or null without one. */
export const readRootOrder = () => invoke<PageFile | null>("read_root_order");

/** The page operations' store (pageOps.ts) on the Rust commands, for
 * operations planned on `workspace`. */
export const tauriPageOpsStore = (workspace: string) => ({
  listTree,
  ignoredFolders,
  readPage: (path: string) => invoke<PageFile>("read_page", { path }),
  readPages,
  readRootOrder,
  createPage: (path: string, text: string, writes: PageWrite[]) => createPage(workspace, path, text, writes),
  duplicatePage: (from: string, to: string, pages: PageWrite[], writes: PageWrite[]) => duplicatePage(workspace, from, to, pages, writes),
  movePages: (moves: PageMove[], writes: PageWrite[]) => movePages(workspace, moves, writes),
  restorePages: (moves: PageMove[], writes: PageWrite[]) => restorePages(workspace, moves, writes),
  moveToTrash: (paths: string[]) => moveToTrash(workspace, paths),
  listTrash,
});

/** What the window does with proposals (proposals.ts), on the Rust commands. */
export const tauriProposalStore = (workspace: string) => ({
  ...tauriPageOpsStore(workspace),
  proposalsList: () => invoke<ListedProposals>("proposals_list"),
  proposalShow: (id: string) => invoke<ShownProposal>("proposal_show", { id }),
  proposalAccept: (accept: AcceptRequest) => invoke<AcceptedProposal>("proposal_accept", { workspace, ...accept }),
  proposalReject: (id: string) => invoke<null>("proposal_reject", { workspace, id }),
});

export function isFsError(e: unknown): e is FsError {
  return typeof e === "object" && e !== null && typeof (e as { kind?: unknown }).kind === "string";
}

/** What stands of an operation that failed and couldn't be put back. */
function halfDoneText(e: Extract<FsError, { kind: "halfDone" }>): string {
  // (What went wrong at one page says so of itself, and here some of it was changed.)
  const cause = describeError(e.cause).replace(" Nothing was changed.", "");
  const said = [`It stopped half way, and what was done couldn't be put back: ${cause}${/[.!?]$/.test(cause) ? "" : "."}`];
  const few = (items: readonly string[]) => (items.length > 5 ? [...items.slice(0, 5), `${items.length - 5} more`] : items).join(", ");
  if (e.moved.length > 0) said.push(`Moved already: ${few(e.moved.map(([from, now]) => `“${from}” (now “${now}”)`))}.`);
  if (e.written.length > 0) said.push(`Changed already: ${few(e.written.map((page) => `“${page}”`))}.`);
  if (e.kept) said.push("The rest is recorded: once the disk works, Try again in the note at the top finishes it.");
  else if (e.moved.some(([, now]) => now.startsWith(".trash/"))) said.push("Trash… puts back what is in the Trash.");
  return said.join(" ");
}

export function describeError(e: unknown): string {
  if (!isFsError(e)) return e instanceof Error ? e.message : String(e);
  switch (e.kind) {
    case "noWorkspace":
      return "The notebook's folder can't be found.";
    case "invalidPath":
      return `Invalid page path: ${e.message}`;
    case "ignored":
      return e.folder
        ? `The app stays out of “${e.path}”, or of something in it (.notebookignore), so nothing was changed: it isn't moved, renamed, copied or deleted, and nothing else takes its name.`
        : `The app stays out of “${e.path}” (.notebookignore), so it isn't opened or changed here.`;
    case "notUtf8":
      return "This file is not UTF-8 text, so it is not opened (to avoid damaging it).";
    case "tooLarge":
      return `This page is too long (${Math.round(e.size / 1024 / 1024)} MB).`;
    case "notDownloaded":
      return "This page is only in iCloud Drive and couldn't be downloaded. Go online, or download it in Finder, then try again.";
    case "inUse":
      return "Another copy of Relievo is changing pages in this notebook right now. Try again in a moment.";
    case "busy":
      return e.path === undefined ? "Another program is writing this page." : `Another program is writing “${fileNameOf(e.path)}” right now. Nothing was changed. Try again when it is done.`;
    case "conflict":
      return e.deleted ? "The file was deleted outside the app." : "The file was changed outside the app.";
    case "readOnly":
      // A workspace opened read-only changes nothing, so a refusal means
      // another device marked it with a newer format since it was opened.
      return markedNewerMessage(e.format);
    case "workspaceChanged":
      return "Another folder was opened meanwhile, so nothing was changed.";
    case "notFound":
      return `${e.path} isn't there any more.`;
    case "alreadyExists":
      return `${e.path} is taken: something there has that name.`;
    case "unfinished":
      return `A rename or move that ${STOPPED} isn't finished, so nothing was changed. The note at the top says what's in its way: Try again there, or leave it unfinished.`;
    case "proposal":
      return PROPOSAL_REFUSALS[e.why];
    case "halfDone":
      return halfDoneText(e);
    case "io":
      return e.message;
  }
}
