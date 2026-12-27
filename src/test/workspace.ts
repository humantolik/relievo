// Browser-test helper: a real temp workspace on disk plus a stand-in for the
// Tauri bridge that forwards page commands to it and records every call.

import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { commands } from "vitest/browser";
import type { KeepWhy, OpenPage, PageMove, PageWrite, TextAsk } from "../lib/api";
import type { Behind, StillPicture } from "../lib/glass";
import type { Proposing } from "./proposing";

export interface IpcCall {
  cmd: string;
  args: Record<string, unknown>;
}

export interface FileSnapshot {
  base64: string;
  mtimeNs: string;
  ino: string;
}

export interface TestWorkspace {
  root: string;
  /** Where the bridge keeps the workspace's recovery copies, as the app does
   * in its own data folder: outside the workspace, made with the first copy. */
  recoveryDir: string;
  calls: IpcCall[];
  writes(): IpcCall[];
  abs(rel: string): string;
  snapshot(rel: string): Promise<FileSnapshot>;
  read(rel: string): Promise<string>;
  /** Simulates another app editing the file (making its folder if needed). */
  writeOutside(rel: string, text: string): Promise<void>;
  /** Another program renames a file. */
  renameOutside(from: string, to: string): Promise<void>;
  /** Sets a file's permissions (`0o000`: a file the app can't read). */
  setMode(rel: string, mode: number): Promise<void>;
  /** Says when a file was changed last, and made (then too, by default). */
  setTimes(rel: string, changed: Date, made?: Date): Promise<void>;
  /** A folder's entry names, sorted. A missing folder fails the test
   * unless `missingOk`, so "nothing in X" can't pass because X moved. */
  list(rel: string, options?: { missingOk?: boolean }): Promise<string[]>;
  /** Every file, symlink and empty folder (with a trailing '/') in the
   * workspace, hidden ones included, sorted: for "nothing left behind". Pages'
   * earlier versions are left out (`versions`). */
  tree(): Promise<string[]>;
  /** …and what the app keeps for itself in it: `tree` leaves the earlier versions out. */
  everything(): Promise<string[]>;
  /** The earlier versions of a page that are on disk, the oldest first: what
   * came then (their file's name without its time and `.md`), and the text. */
  versions(rel: string): Promise<{ why: string; text: string }[]>;
  /** A file's bytes, base64. */
  readBase64(rel: string): Promise<string>;
  /** Recovery copies in `recoveryDir`, parsed. */
  recoveries(): Promise<{ id: string; path: string; text: string; baseHash: string }[]>;
  /** Deletes recovery copy `id` the way another program could. */
  removeRecoveryOutside(id: string): Promise<void>;
  /** Puts a file where the app's data folder goes (next to the workspace),
   * so no recovery copy can be written. `recoveries()` can't be read then. */
  blockAppData(): Promise<void>;
  /** Makes the next `n` page writes fail like a full disk would. */
  failWrites(n: number): void;
  /** Makes keeping an earlier version as a page is left take at least `ms`. */
  delayKeeping(ms: number): void;
  /** Makes the next `n` pages impossible to keep as a version (a full disk). */
  failKeeping(n: number): void;
  /** Makes every page write take at least `ms` (a slow disk). */
  delayWrites(ms: number): void;
  /** Makes every page read take at least `ms`, each of those a page operation
   * asks for at once too. */
  delayReads(ms: number): void;
  /** Makes the answer about what another program wrote into the open page
   * (look_at_page) take at least `ms`; it is what was there when it was asked. */
  delayLooks(ms: number): void;
  /** The page whose file is watched for the window now (watch_page). */
  watched(): string | null;
  /** Makes the end of a watch take `ms`, longer than the beginning of the next one: two
   * commands of Tauri's run side by side. */
  delayUnwatching(ms: number): void;
  /** Reads of these pages answer at once, from memory: the disk and the calls
   * between the two processes give the webview time to lay the page out. */
  readFromMemory(pages: Record<string, string>): void;
  /** Makes every read of the workspace's format take at least `ms`. */
  delayFormatReads(ms: number): void;
  /** Makes storing an image take at least `ms`. */
  delayUploads(ms: number): void;
  /** Makes every upload write its file at once but answer only after `ms`
   * (a slow disk after the command's checks passed). */
  delayUploadReplies(ms: number): void;
  /** Makes the next `n` image uploads fail. */
  failUploads(n: number): void;
  /** Makes every recovery-copy write take at least `ms`. */
  delayRecoveryWrites(ms: number): void;
  /** Makes every removal of a recovery copy (the edits were saved) take at
   * least `ms`. */
  delayRecoveryRemovals(ms: number): void;
  /** Makes the next `n` recovery-copy writes fail like a full disk would
   * (the copy on disk, if any, stays as it was). */
  failRecoveryWrites(n: number): void;
  /** Makes every move of a recovery copy to .trash/ take at least `ms`,
   * also one that then fails. */
  delayTrashRecoveries(ms: number): void;
  /** Makes the next `n` moves of a recovery copy to .trash/ fail the way a
   * trash copy that can't be written does: the copy stays. */
  failTrashRecoveries(n: number): void;
  /** Makes every Restore of a recovery copy take at least `ms`. */
  delayRestores(ms: number): void;
  /** Makes every listing (the pages, the recovery copies) take at least `ms`. */
  delayListings(ms: number): void;
  /** Makes every listing of the pages asked for from now on answer only after
   * `ms` with what was there when it was asked for. */
  delayListingReplies(ms: number): void;
  /** Makes the next answer about which pages may name one take `ms`; later ones
   * don't. */
  delayNextNaming(ms: number): void;
  /** Makes every search in the pages' text take at least `ms`. */
  delaySearches(ms: number): void;
  /** Makes reading the kept light or dark take `ms`; it is what was kept when asked. */
  delayAppearanceRead(ms: number): void;
  /** The settings couldn't be read, and are kept as `aside`. */
  setAsideSettings(aside: string): void;
  /** What take_journal_note answers once (a rename or move a crash stopped, finished at open). */
  setJournalNote(note: unknown): void;
  /** A journal finishing kept (pageops::finish_journal stopped, or couldn't
   * read it): while it is kept, move_pages, restore_pages and a create_page
   * with writes refuse as Rust does (`unfinished`); retry_journal answers the next of `retries` (one
   * that is `kept`, or without that has `stoppedAt` or `unreadable`, keeps
   * it; any other ends it), set_aside_journal ends it, answering `aside`
   * (pageops::LeftAside), and journal_status answers `status` while it is
   * kept (null once it isn't). `needs`: the entries its moves still need
   * where they are; move_to_trash refuses a delete that takes one of them or
   * a folder above one, as Rust does (pageops::journal_needs). */
  keepJournal(retries: unknown[], aside?: string | object, status?: unknown, needs?: string[]): void;
  /** Makes writing the format marker after a "Yes" take at least `ms`. */
  delayFormatWrites(ms: number): void;
  /** Makes remembering a "No, don't ask again" take at least `ms`. */
  delayFormatDeclines(ms: number): void;
  /** Makes the folder panel of the next "Change folder…"s stay up at least `ms`. */
  delayPicks(ms: number): void;
  /** The next "Change folder…" ends with nothing picked: the panel is cancelled,
   * or (`fails`) the panel can't be shown. */
  cancelNextPick(fails?: boolean): void;
  /** How the open panel of a file input on the page answers (`pick_files`,
   * panels.rs): `answer` gets the command's arguments and returns what it
   * gives back (the picked files, or null when the panel is cancelled), or
   * throws what it fails with. Without one, the command fails. */
  answerFilePanel(answer: (args: Record<string, unknown>) => unknown): void;
  /** An agent's proposal waits for the person (docs/proposals.md); gives its id. */
  propose(proposal: Proposing): Promise<string>;
  /** Another program has the page open for writing, until `false`. */
  holdOpen(rel: string, held?: boolean): Promise<void>;
  /** Makes every page operation's moves and writes take at least `ms`. */
  delayMoves(ms: number): void;
  /** Makes another folder holding `files` (removed with this one): the next
   * "Change folder…" picks it, and the bridge's commands act on it from
   * then on. Resolves to its path. */
  pickOther(files: Record<string, string>): Promise<string>;
  /** Whether "No, don't ask again" was answered for a folder's format
   * question (`folder`: the workspace's by default). The bridge keeps the
   * answers for the test's lifetime, as settings.rs keeps them in the app's
   * config folder, so they hold across a reopen of the app. */
  formatDeclined(folder?: string): boolean;
  /** Whether the warning about being inside a vault was dismissed for a
   * folder (`folder`: the workspace's by default); kept like `formatDeclined`. */
  vaultWarningDismissed(folder?: string): boolean;
  /** Where the person left a folder (`folder`: the workspace's by default), as
   * the app wrote it last; null when it never did. Kept across a reopen of the
   * app, as Rust keeps it in the app's data folder. */
  placeLeft(folder?: string): Record<string, unknown> | null;
  /** Another run left the folder at `place` (what isn't given: as the first time). */
  leaveAt(place: Record<string, unknown>, folder?: string): void;
  /** Makes writing it take at least `ms`. */
  delayPlaceWrites(ms: number): void;
  /** What is kept of the pages used most takes `ms` to be read. */
  delayUsedPages(ms: number): void;
  /** The app starts with no folder chosen (get_workspace answers null, as on a first launch). */
  startWithoutFolder(): void;
  /** The look kept in the app's settings (settings.rs), null when none was chosen;
   * across a reopen of the app too. */
  lookKept(): unknown;
  /** An earlier run, or a newer app, kept `look`. */
  keepLook(look: unknown): void;
  /** "Reduce transparency" in System Settings. */
  reduceTransparency(less: boolean): void;
  /** What stands behind the sidebar (glass.rs): whether this Mac has macOS's glass and
   * the still picture (`there`), what the settings have, whether the Mac lets glass show
   * now, what the page asked of the window, and the wallpaper as `still_picture` gives it. */
  glass: { there: boolean; kept: Behind; allowed: boolean; asked: { kind: Behind; sidebar: number }[]; still: Omit<StillPicture, "url"> | null };
  /** Light or dark as the settings have it. */
  appearanceKept(): unknown;
  /** The size of the text as the settings have it, across a reopen of the app too. */
  textSizeKept(): unknown;
  keepTextSize(size: unknown): void;
  /** How wide a page is, as the settings have it. */
  pageWidthKept(): unknown;
  keepPageWidth(width: unknown): void;
  /** What Copy as Markdown put on the clipboard last. */
  copiedText(): string | null;
  /** Makes the next `n` choices of light or dark impossible to keep. */
  failAppearances(n: number): void;
  /** Makes the next choice of light or dark take at least `ms`. */
  delayAppearance(ms: number): void;
  /** Makes the next `n` choices of a look impossible to keep. */
  failLooks(n: number): void;
  /** Makes reading the look at the start take at least `ms`. */
  delayLookReads(ms: number): void;
  /** Makes every look at whether to warn about a vault take at least `ms`. */
  delayVaultWarnings(ms: number): void;
  /** Makes remembering a dismissal take at least `ms`. */
  delayVaultDismissals(ms: number): void;
  dispose(): Promise<void>;
}

/** makeWorkspace puts `recoveryDir` at <app data>/recovery/workspace. */
const appDataOf = (recoveryDir: string) => recoveryDir.replace(/\/recovery\/workspace$/, "");

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (result.ok) return result.value;
  throw result.error;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function createTestWorkspace(files: Record<string, string>): Promise<TestWorkspace> {
  const { root, recoveryDir } = await commands.makeWorkspace(files);
  const calls: IpcCall[] = [];
  const abs = (rel: string) => `${root}/${rel}`;
  /** The folder lib.rs has open: the workspace until "Change folder…"
   * picks another. */
  let open = { root, recoveryDir };
  /** What the next "Change folder…" picks instead of the open folder. */
  let toPick: typeof open | null = null;
  const others: string[] = [];
  const declined = new Set<string>();
  const vaultDismissed = new Set<string>();
  const places = new Map<string, Record<string, unknown>>();
  let placeDelay = 0;
  let usedDelay = 0;
  const used = new Map<string, string>();
  /** Which toggles and cards were left open or closed, by folder. */
  const folds = new Map<string, string>();
  let appearance: unknown = null;
  let textSize: unknown = null;
  let pageWidth: unknown = null;
  let copied: string | null = null;
  let failingAppearances = 0;
  let appearanceDelay = 0;
  let vaultWarningDelay = 0;
  let vaultDismissalDelay = 0;
  let failingWrites = 0;
  let writeDelay = 0;
  let keepingDelay = 0;
  let failingKeeps = 0;
  let readDelay = 0;
  let lookDelay = 0;
  let watched: string | null = null;
  let unwatchDelay = 0;
  let inMemory: Record<string, string> = {};
  let formatReadDelay = 0;
  let formatWriteDelay = 0;
  let formatDeclineDelay = 0;
  let listingDelay = 0;
  let listingReplyDelay = 0;
  let searchDelay = 0;
  let namingDelay = 0;
  let journalNote: unknown = null;
  let settingsNote: string | null = null;
  let appearanceReadDelay = 0;
  let keptJournal: { retries: unknown[]; aside: object; status: unknown; needs: string[] } | null = null;
  /** A path as pageops::path_key compares it: each part NFC, lowercase. */
  const pathKey = (rel: string) => rel.replace(/\/+$/, "").split("/").map((part) => part.normalize("NFC").toLowerCase());
  /** Whether deleting `rels` takes an entry the kept journal needs, or a folder above one. */
  const journalNeeds = (rels: string[]) =>
    rels.map(pathKey).some((gone) => keptJournal!.needs.map(pathKey).some((entry) => gone.every((part, i) => entry[i] === part)));
  const stillKept = (note: unknown) => {
    if (typeof note !== "object" || note === null) return false;
    const { kept, stoppedAt, unreadable } = note as { kept?: boolean; stoppedAt?: unknown; unreadable?: unknown };
    return kept ?? (stoppedAt != null || unreadable != null);
  };
  let withoutFolder = false;
  /** settings.rs's look. */
  let look: unknown = null;
  let failingLooks = 0;
  let lessTransparency = false;
  const glass: TestWorkspace["glass"] = { there: false, kept: "painted", allowed: true, asked: [], still: { key: "a", width: 2000, height: 1300, x: 100, y: 60 } };
  let lookReadDelay = 0;
  let pickDelay = 0;
  let nextPickEnds: "cancelled" | "failed" | null = null;
  let filePanelAnswer: ((args: Record<string, unknown>) => unknown) | null = null;
  let moveDelay = 0;
  let uploadDelay = 0;
  let uploadReplyDelay = 0;
  let failingUploads = 0;
  let recoveryDelay = 0;
  let removalDelay = 0;
  let failingRecoveryWrites = 0;
  let trashRecoveryDelay = 0;
  let restoreDelay = 0;
  let failingTrashRecoveries = 0;

  /** A page operation while a journal is kept, refused as Rust refuses it:
   * for another folder first, then for a workspace open read-only, then for
   * the journal. */
  const refuseForJournal = async (root: string, workspace: string): Promise<never> => {
    unwrap(await commands.ipcEnsureAskedFor(root, workspace));
    unwrap(await commands.ipcEnsureWritable(root));
    throw { kind: "unfinished" };
  };

  mockWindows("main");
  mockIPC(async (cmd, payload) => {
    const args = (payload ?? {}) as Record<string, unknown>;
    calls.push({ cmd, args });
    // Like a Rust command, each acts on the folder open when it starts.
    const { root, recoveryDir } = open;
    switch (cmd) {
      case "get_workspace":
        return withoutFolder ? null : root;
      case "choose_workspace":
        if (pickDelay > 0) await sleep(pickDelay);
        if (nextPickEnds) {
          const ends = nextPickEnds;
          nextPickEnds = null;
          if (ends === "failed") throw new Error("The folder panel can't be shown.");
          return null;
        }
        if (toPick) [open, toPick] = [toPick, null];
        return open.root;
      case "pick_files":
        if (!filePanelAnswer) throw new Error("The test set no answer for the file panel.");
        return await filePanelAnswer(args);
      case "list_tree":
        if (listingDelay > 0) await sleep(listingDelay);
        {
          const late = listingReplyDelay;
          const listed = unwrap(await commands.ipcListTree(root));
          if (late > 0) await sleep(late);
          return listed;
        }
      case "ignored_folders":
        return unwrap(await commands.ipcIgnoredFolders(root));
      case "unused_ignore_lines":
        return unwrap(await commands.ipcUnusedIgnoreLines(root));
      case "search_text":
        if (searchDelay > 0) await sleep(searchDelay);
        return unwrap(await commands.ipcSearchText(root, args as unknown as TextAsk));
      case "used_pages":
        if (usedDelay > 0) await sleep(usedDelay);
        return used.get(root) ?? null;
      case "keep_used_pages":
        unwrap(await commands.ipcEnsureAskedFor(root, args.workspace as string));
        used.set(root, args.text as string);
        return null;
      case "kept_folds":
        return folds.get(root) ?? null;
      case "keep_folds":
        unwrap(await commands.ipcEnsureAskedFor(root, args.workspace as string));
        folds.set(root, args.text as string);
        return null;
      case "chosen_appearance":
        {
          const kept = appearance;
          if (appearanceReadDelay > 0) await sleep(appearanceReadDelay);
          return kept;
        }
      case "choose_appearance":
        if (appearanceDelay > 0) {
          const delay = appearanceDelay;
          appearanceDelay = 0;
          await sleep(delay);
        }
        if (failingAppearances > 0) {
          failingAppearances--;
          throw { kind: "io", message: "the settings can't be written" };
        }
        appearance = args.appearance;
        return null;
      case "open_tasks":
        return unwrap(await commands.ipcOpenTasks(root, args.first as string | null, args.open as OpenPage | null));
      case "pages_linking":
        return unwrap(await commands.ipcPagesLinking(root, args.names as string[], args.open as OpenPage | null));
      case "read_page":
        if (Object.hasOwn(inMemory, args.path as string)) return { text: inMemory[args.path as string], hash: args.path };
        if (readDelay > 0) await sleep(readDelay);
        return unwrap(await commands.ipcReadPage(root, args.path as string));
      case "look_at_page": {
        const look = unwrap(await commands.ipcLookAtPage(root, args.path as string, args.knownHash as string, args.waitedMs as number));
        if (lookDelay > 0) await sleep(lookDelay);
        return look;
      }
      case "watch_page":
        if (args.page === null && unwatchDelay > 0) await sleep(unwatchDelay);
        watched = args.page as string | null;
        return null;
      case "read_format":
        if (formatReadDelay > 0) await sleep(formatReadDelay);
        return unwrap(await commands.ipcReadFormat(root));
      case "write_format":
        if (formatWriteDelay > 0) await sleep(formatWriteDelay);
        {
          const written = unwrap(await commands.ipcWriteFormat(root, args.workspace as string));
          declined.delete(root);
          unwrap(await commands.ipcKeepNone(root, false));
          return written;
        }
      case "format_declined":
        return declined.has(root);
      case "decline_format":
        if (formatDeclineDelay > 0) await sleep(formatDeclineDelay);
        unwrap(await commands.ipcEnsureAskedFor(root, args.workspace as string));
        declined.add(root);
        unwrap(await commands.ipcKeepNone(root, true));
        return null;
      case "vault_warning":
        if (vaultWarningDelay > 0) await sleep(vaultWarningDelay);
        return vaultDismissed.has(root) ? null : unwrap(await commands.ipcEnclosingVault(root));
      case "dismiss_vault_warning": {
        // Like a Rust command, it acts on the folder open when it runs.
        if (vaultDismissalDelay > 0) await sleep(vaultDismissalDelay);
        const openNow = open.root;
        unwrap(await commands.ipcEnsureAskedFor(openNow, args.workspace as string));
        vaultDismissed.add(openNow);
        return null;
      }
      case "reduces_transparency":
        return lessTransparency;
      case "glass_there":
        return glass.there ? ["painted", "still", "glass"] : ["painted"];
      case "read_glass":
        return glass.kept;
      case "write_glass":
        if (failingLooks > 0) {
          failingLooks--;
          throw { kind: "io", message: "No space left on device" };
        }
        glass.kept = args.kind as Behind;
        return null;
      case "show_glass":
        glass.asked.push({ kind: args.kind as Behind, sidebar: args.sidebar as number });
        if (args.kind === "glass") return glass.allowed && (args.sidebar as number) >= 1 ? "glass" : "painted";
        return args.kind;
      case "still_picture":
        // (One grey pixel.)
        return glass.still && { ...glass.still, url: args.known === glass.still.key ? null : "data:image/gif;base64,R0lGODlhAQABAIAAAJmZmQAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==" };
      case "window_colour":
        return null;
      case "read_text_size":
        return textSize;
      case "write_text_size":
        if (failingLooks > 0) {
          failingLooks--;
          throw { kind: "io", message: "No space left on device" };
        }
        textSize = args.size;
        return null;
      case "read_page_width":
        return pageWidth;
      case "write_page_width":
        if (failingLooks > 0) {
          failingLooks--;
          throw { kind: "io", message: "No space left on device" };
        }
        pageWidth = args.width;
        return null;
      case "print_page":
        return true;
      case "copy_text":
        copied = args.text as string;
        return true;
      case "read_look":
        if (lookReadDelay > 0) await sleep(lookReadDelay);
        return look;
      case "write_look":
        if (failingLooks > 0) {
          failingLooks--;
          throw { kind: "io", message: "No space left on device" };
        }
        look = args.look;
        return null;
      case "read_place":
        return places.get(root) ?? null;
      case "write_place":
        if (placeDelay > 0) await sleep(placeDelay);
        unwrap(await commands.ipcEnsureAskedFor(root, args.workspace as string));
        places.set(root, args.place as Record<string, unknown>);
        return null;
      case "write_page":
        if (writeDelay > 0) await sleep(writeDelay);
        if (failingWrites > 0) {
          failingWrites--;
          throw { kind: "io", message: "No space left on device" };
        }
        return unwrap(
          await commands.ipcWritePage(
            root,
            args.path as string,
            args.text as string,
            args.expectedHash as string,
            args.keepMine as boolean,
            args.first as boolean,
          ),
        );
      case "page_history":
        return unwrap(await commands.ipcPageHistory(root, args.path as string));
      case "read_version":
        return unwrap(await commands.ipcReadVersion(root, args.path as string, args.id as string));
      case "keep_version":
        if (keepingDelay > 0) await sleep(keepingDelay);
        if (failingKeeps > 0) {
          failingKeeps--;
          return "No space left on device";
        }
        return unwrap(await commands.ipcKeepVersion(root, args.path as string, args.why as KeepWhy));
      case "write_recovery":
        if (recoveryDelay > 0) await sleep(recoveryDelay);
        if (failingRecoveryWrites > 0) {
          failingRecoveryWrites--;
          throw { kind: "io", message: "No space left on device" };
        }
        return unwrap(
          await commands.ipcWriteRecovery(
            recoveryDir,
            args.id as string,
            args.path as string,
            args.text as string,
            args.baseHash as string,
          ),
        );
      case "take_settings_note": {
        const aside = settingsNote;
        settingsNote = null;
        return aside;
      }
      case "take_journal_note": {
        const note = journalNote;
        journalNote = null;
        return note;
      }
      case "retry_journal": {
        unwrap(await commands.ipcEnsureAskedFor(open.root, args.workspace as string));
        if (!keptJournal) return null;
        const note = keptJournal.retries.shift() ?? null;
        if (!stillKept(note)) keptJournal = null;
        return note;
      }
      case "set_aside_journal": {
        unwrap(await commands.ipcEnsureAskedFor(open.root, args.workspace as string));
        const aside = keptJournal?.aside ?? null;
        keptJournal = null;
        return aside;
      }
      case "journal_status":
        unwrap(await commands.ipcEnsureAskedFor(open.root, args.workspace as string));
        return keptJournal?.status ?? null;
      case "list_recoveries":
        if (listingDelay > 0) await sleep(listingDelay);
        return unwrap(await commands.ipcListRecoveries(root, recoveryDir));
      case "remove_recovery":
        if (removalDelay > 0) await sleep(removalDelay);
        return unwrap(await commands.ipcRemoveRecovery(recoveryDir, args.id as string));
      case "trash_recovery":
        if (trashRecoveryDelay > 0) await sleep(trashRecoveryDelay);
        if (failingTrashRecoveries > 0) {
          failingTrashRecoveries--;
          throw { kind: "io", message: "Operation not supported (os error 45)" };
        }
        return unwrap(await commands.ipcTrashRecovery(root, recoveryDir, args.id as string));
      case "trash_edits":
        return unwrap(
          await commands.ipcTrashEdits(root, recoveryDir, args.id as string, args.path as string, args.text as string),
        );
      case "save_attachment":
        if (uploadDelay > 0) await sleep(uploadDelay);
        if (failingUploads > 0) {
          failingUploads--;
          throw { kind: "io", message: "No space left on device" };
        }
        {
          const saved = unwrap(
            await commands.ipcSaveAttachment(root, args.page as string, args.name as string, args.dataBase64 as string),
          );
          if (uploadReplyDelay > 0) await sleep(uploadReplyDelay);
          return saved;
        }
      case "restore_recovery":
        if (restoreDelay > 0) await sleep(restoreDelay);
        return unwrap(await commands.ipcRestoreRecovery(root, recoveryDir, args.id as string));
      // Page operations (pageops.rs). The kept journal is faked here (the TS
      // copy has none): as in Rust, an operation planned on another folder,
      // then one in a workspace open read-only, is refused for that first
      // (`*_journaled` run ensure_asked_for and ensure_writable before they
      // look for the journal).
      case "create_page": {
        const writes = (args.writes as PageWrite[] | undefined) ?? [];
        // A new page that rewrites links waits for a kept journal, as in Rust.
        if (keptJournal && writes.length > 0) await refuseForJournal(root, args.workspace as string);
        return unwrap(await commands.ipcCreatePage(root, args.workspace as string, args.path as string, args.text as string, writes));
      }
      case "pages_naming": {
        const late = namingDelay;
        namingDelay = 0;
        const naming = unwrap(await commands.ipcPagesNaming(root, args.name as string, (args.since as string | null | undefined) ?? null));
        if (late > 0) await sleep(late);
        return naming;
      }
      case "duplicate_page":
        if (keptJournal) await refuseForJournal(root, args.workspace as string);
        return unwrap(await commands.ipcDuplicatePage(root, args.workspace as string, args.from as string, args.to as string, args.pages as PageWrite[], args.writes as PageWrite[]));
      case "move_pages":
        if (moveDelay > 0) await sleep(moveDelay);
        if (keptJournal) await refuseForJournal(root, args.workspace as string);
        return unwrap(await commands.ipcMovePages(root, args.workspace as string, args.moves as PageMove[], args.writes as PageWrite[]));
      case "restore_pages":
        if (keptJournal) await refuseForJournal(root, args.workspace as string);
        return unwrap(await commands.ipcRestorePages(root, args.workspace as string, args.moves as PageMove[], args.writes as PageWrite[]));
      case "move_to_trash":
        if (keptJournal && journalNeeds(args.paths as string[])) await refuseForJournal(root, args.workspace as string);
        return unwrap(await commands.ipcMoveToTrash(root, args.workspace as string, args.paths as string[]));
      case "list_trash":
        return unwrap(await commands.ipcListTrash(root));
      case "trash_contents":
        return unwrap(await commands.ipcTrashContents(root));
      case "empty_trash":
        // Refused while a journal is kept, as in Rust (trash.rs).
        if (keptJournal) throw { kind: "unfinished" };
        return unwrap(await commands.ipcEmptyTrash(root, args.workspace as string, args.entries as string[], null));
      case "read_root_order":
        return unwrap(await commands.ipcReadRootOrder(root));
      case "read_pages":
        for (let n = (args.paths as string[]).length; n > 0 && readDelay > 0; n--) await sleep(readDelay);
        return unwrap(await commands.ipcReadPages(root, args.paths as string[]));
      case "proposals_list":
      case "proposal_show":
      case "proposal_reject":
      case "proposal_accept":
        if (keptJournal && cmd === "proposal_accept") await refuseForJournal(root, args.workspace as string);
        return unwrap(await commands.ipcProposal(root, appDataOf(recoveryDir), cmd, args));
      case "exit_app":
        return null;
      default:
        // Window commands such as plugin:window|destroy are only recorded.
        return null;
    }
  }, { shouldMockEvents: true });

  return {
    root,
    recoveryDir,
    calls,
    writes: () => calls.filter((c) => c.cmd === "write_page"),
    abs,
    snapshot: (rel) => commands.fileSnapshot(abs(rel)),
    read: (rel) => commands.readText(abs(rel)),
    writeOutside: (rel, text) => commands.writeText(abs(rel), text),
    renameOutside: (from, to) => commands.renameFile(abs(from), abs(to)),
    setMode: (rel, mode) => commands.setMode(abs(rel), mode),
    setTimes: (rel, changed, made = changed) => commands.setTimes(abs(rel), changed.getTime(), made.getTime()),
    list: (rel, options) => commands.listDir(abs(rel), options),
    everything: () => commands.workspaceTree(root),
    tree: async () => (await commands.workspaceTree(root)).filter((entry) => !entry.startsWith(".notebook-app/history/")),
    versions: async (rel) => {
      const dir = abs(`.notebook-app/history/${rel}`);
      const names = (await commands.listDir(dir, { missingOk: true })).filter((name) => /^\d/.test(name));
      return Promise.all(names.map(async (name) => ({ why: name.slice(26, -3), text: await commands.readText(`${dir}/${name}`) })));
    },
    readBase64: (rel) => commands.readBase64(abs(rel)),
    recoveries: async () => {
      // The folder is made with the first copy.
      const names = (await commands.listDir(recoveryDir, { missingOk: true })).filter((n) => n.endsWith(".json"));
      return Promise.all(names.map(async (n) => JSON.parse(await commands.readText(`${recoveryDir}/${n}`))));
    },
    removeRecoveryOutside: async (id) => {
      unwrap(await commands.ipcRemoveRecovery(recoveryDir, id));
    },
    blockAppData: () => commands.writeText(appDataOf(recoveryDir), "not a folder\n"),
    propose: (proposal) => commands.putProposal(root, appDataOf(recoveryDir), proposal),
    holdOpen: (rel, held = true) => commands.holdOpen(abs(rel), held),
    failWrites: (n) => {
      failingWrites = n;
    },
    delayKeeping: (ms) => {
      keepingDelay = ms;
    },
    failKeeping: (n) => {
      failingKeeps = n;
    },
    delayWrites: (ms) => {
      writeDelay = ms;
    },
    delayReads: (ms) => {
      readDelay = ms;
    },
    delayLooks: (ms) => {
      lookDelay = ms;
    },
    watched: () => watched,
    delayUnwatching: (ms) => {
      unwatchDelay = ms;
    },
    readFromMemory: (pages) => {
      inMemory = pages;
    },
    delayFormatReads: (ms) => {
      formatReadDelay = ms;
    },
    delayUploadReplies: (ms) => {
      uploadReplyDelay = ms;
    },
    delayUploads: (ms) => {
      uploadDelay = ms;
    },
    failUploads: (n) => {
      failingUploads = n;
    },
    delayRecoveryWrites: (ms) => {
      recoveryDelay = ms;
    },
    delayRecoveryRemovals: (ms) => {
      removalDelay = ms;
    },
    failRecoveryWrites: (n) => {
      failingRecoveryWrites = n;
    },
    delayTrashRecoveries: (ms) => {
      trashRecoveryDelay = ms;
    },
    delayRestores: (ms) => {
      restoreDelay = ms;
    },
    failTrashRecoveries: (n) => {
      failingTrashRecoveries = n;
    },
    delayListings: (ms) => {
      listingDelay = ms;
    },
    delayListingReplies: (ms) => {
      listingReplyDelay = ms;
    },
    delayNextNaming: (ms) => {
      namingDelay = ms;
    },
    delaySearches: (ms) => {
      searchDelay = ms;
    },
    delayAppearanceRead: (ms) => void (appearanceReadDelay = ms),
    setAsideSettings: (aside) => void (settingsNote = aside),
    setJournalNote: (note) => {
      journalNote = note;
    },
    keepJournal: (retries, aside = "/app-data/journal/ws.left-1764547200.json", status, needs = []) => {
      keptJournal = {
        needs,
        retries: [...retries],
        aside: typeof aside === "string" ? { keptAt: aside, backUnderOldName: [], backUnderNewName: [], stillHidden: [] } : aside,
        status: status ?? { moved: 0, written: 0, skipped: [], stoppedAt: null, unreadable: null, kept: true, onlyLooked: true, moves: 1, movedBefore: 0 },
      };
    },
    delayFormatWrites: (ms) => {
      formatWriteDelay = ms;
    },
    delayFormatDeclines: (ms) => {
      formatDeclineDelay = ms;
    },
    cancelNextPick: (fails = false) => {
      nextPickEnds = fails ? "failed" : "cancelled";
    },
    delayPicks: (ms) => {
      pickDelay = ms;
    },
    answerFilePanel: (answer) => {
      filePanelAnswer = answer;
    },
    delayMoves: (ms) => {
      moveDelay = ms;
    },
    pickOther: async (otherFiles) => {
      toPick = await commands.makeWorkspace(otherFiles);
      others.push(toPick.root);
      return toPick.root;
    },
    formatDeclined: (folder = root) => declined.has(folder),
    vaultWarningDismissed: (folder = root) => vaultDismissed.has(folder),
    placeLeft: (folder = root) => places.get(folder) ?? null,
    leaveAt: (place, folder = root) => {
      places.set(folder, { page: null, block: null, offset: 0, open: [], sidebarWidth: null, sidebarHidden: false, ...place });
    },
    delayUsedPages: (ms) => {
      usedDelay = ms;
    },
    delayPlaceWrites: (ms) => {
      placeDelay = ms;
    },
    lookKept: () => look,
    keepLook: (kept) => {
      look = kept;
    },
    reduceTransparency: (less) => {
      lessTransparency = less;
    },
    glass,
    appearanceKept: () => appearance,
    textSizeKept: () => textSize,
    pageWidthKept: () => pageWidth,
    keepPageWidth: (width) => {
      pageWidth = width;
    },
    keepTextSize: (size) => {
      textSize = size;
    },
    copiedText: () => copied,
    delayAppearance: (ms) => {
      appearanceDelay = ms;
    },
    failAppearances: (n) => {
      failingAppearances = n;
    },
    failLooks: (n) => {
      failingLooks = n;
    },
    delayLookReads: (ms) => {
      lookReadDelay = ms;
    },
    startWithoutFolder: () => {
      withoutFolder = true;
    },
    delayVaultWarnings: (ms) => {
      vaultWarningDelay = ms;
    },
    delayVaultDismissals: (ms) => {
      vaultDismissalDelay = ms;
    },
    dispose: async () => {
      clearMocks();
      for (const folder of [root, ...others]) await commands.removeWorkspace(folder);
    },
  };
}
