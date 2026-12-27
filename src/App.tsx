import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { trashEventFor } from "./editor/linkTarget";
import { PageManager } from "./editor/pageManager";
import {
  printPage,
  chooseWorkspace,
  declineFormat,
  describeError,
  dismissVaultWarning,
  formatDeclined,
  getWorkspace,
  listRecoveries,
  journalKept,
  journalLeftText,
  journalNoteText,
  journalStatus,
  retryJournal,
  setAsideJournal,
  settingsNoteText,
  takeJournalNote,
  takeSettingsNote,
  listTree,
  pagesLinking,
  readPages,
  ignoredFolders,
  unusedIgnoreLines,
  readFormat,
  readRootOrder,
  restoreRecovery,
  searchText,
  serializedPageStore,
  tauriPageStore,
  trashRecovery,
  vaultWarning,
  writeFormat,
  type JournalNote,
  type PageMove,
  type RecoverySummary,
  type WorkspaceFormat,
  keepFolds,
  keptFolds,
} from "./lib/api";
import { writeClipboard } from "./lib/clipboard";
import type { Command, CommandId } from "./lib/commands";
import { ignoreNotes } from "./lib/ignoreNote";
import { LinksKept, searchWithLinks } from "./lib/linkingPages";
import { isInIgnored } from "./lib/linkResolver";
import { mapPath } from "./lib/linkRewrite";
import { pageDir } from "./lib/links";
import { portableRename, type Place } from "./lib/pageOps";
import { readOrder } from "./lib/pageOrder";
import { ancestorIds, buildPageTree, inboxOf, joinablePages, pageLevel, pageNode, rowName, type PageNode, type TreeEntry } from "./lib/pageTree";
import { pageCovers, pageIcons } from "./lib/pageIcons";
import type { PageCover, PageIcon } from "./lib/pagePreview";
import { readFrontmatter } from "./lib/frontmatter";
import { displayTitle, fileNameOf } from "./lib/pageTitle";
import { FoldKeeper } from "./lib/keptFolds";
import { readPlace, type NotebookPlace } from "./lib/place";
import type { PanelAsk } from "./lib/searchPlan";
import { pressed } from "./lib/shortcuts";
import { nextSize, NORMAL_SIZE } from "./lib/textSize";
import { toldApart, twinPlaces } from "./lib/twins";
import { NavSign, PageSign } from "./ui/proposals/ProposalsSign";
import { ProposalsPane } from "./ui/proposals/ProposalsPane";
import { useProposals } from "./ui/proposals/useProposals";
import { JoinDialog, MessageDialog, MoveDialog, NameDialog, QuestionDialog, TrashDialog } from "./ui/Dialogs";
import { EditorPane } from "./ui/EditorPane";
import { IconDialog } from "./ui/IconDialog";
import { FindBar, type FindBarHandle } from "./ui/FindBar";
import { FormatBanner } from "./ui/FormatBanner";
import { JournalBanner } from "./ui/JournalBanner";
import { PortableNameNote } from "./ui/PortableNameNote";
import { UNTITLED } from "./lib/fileNames";
import type { PageTitleHandle } from "./ui/PageTitle";
import { RecoveryBanner } from "./ui/RecoveryBanner";
import { dialogIsUp, searchKey, type SearchKey } from "./ui/searchKeys";
import { SearchPanel, type FoundPage, type SearchPanelHandle } from "./ui/SearchPanel";
import { SettingsDialog } from "./ui/SettingsDialog";
import { NotesWithoutSidebar, Sidebar, type RowAction, type SidebarHandle, type SidebarViewName } from "./ui/Sidebar";
import { usePageOps, type Answers, type Outcome, type Question, type RenameUndo } from "./ui/usePageOps";
import { VaultBanner } from "./ui/VaultBanner";
import { VersionsDialog } from "./ui/VersionsDialog";
import { inTauri, useAppLifecycle } from "./ui/useAppLifecycle";
import { useOutsideChanges } from "./ui/useOutsideChanges";
import { usePlace } from "./ui/usePlace";
import { listen } from "@tauri-apps/api/event";
import { useFocusRing } from "./ui/useFocusRing";
import { usePlainCopy } from "./ui/usePlainCopy";
import { Backlinks } from "./ui/Backlinks";
import { SidebarContents } from "./ui/SidebarContents";
import { SidebarTasks } from "./ui/SidebarTasks";
import { useBacklinks } from "./ui/useBacklinks";
import { ShortcutsDialog } from "./ui/ShortcutsDialog";
import { notKept, useAppearance } from "./ui/useAppearance";
import { usePageWidth } from "./ui/usePageWidth";
import { useTextSize } from "./ui/useTextSize";
import { useGlass } from "./ui/useGlass";
import { Wordmark } from "./ui/Wordmark";
import { LOOKS } from "./lib/looks";
import { useLessTransparency, useLook, useSectionHue } from "./ui/useLook";
import { usePageHead, useSectionHues } from "./ui/usePageHead";
import { useSidebar } from "./ui/useSidebar";
import { useUsedPages } from "./ui/useUsedPages";
import { useStayInApp } from "./ui/useStayInApp";
import { useWindowColour } from "./ui/useWindowColour";
import { useWindowTitle } from "./ui/useWindowTitle";
import { rememberWhere } from "./ui/whereYouAre";
import { isWindowCommand, oncePerPress, windowKey, WITHOUT_FOLDER, type WindowCommand } from "./ui/windowKeys";
import { catchTyping, isAtPage, type TypeAhead } from "./ui/typeAhead";
import { typedSince } from "./ui/typing";
import { startE2e } from "./e2e";

/** After this long a rename from the title is slow (a big notebook, planned in a
 * worker): what is typed is seen on the page meanwhile. */
const SLOW_RENAME_MS = 300;
/** Quitting waits no longer than this for a rename; then the app stays open. */
const LONGEST_SETTLE_MS = 20_000;
/** What kept the app open has been on the screen long enough to be read: asked to quit
 * again, it does. */
const READ_MS = 1000;
/** After this long it isn't the same wish any more. */
const FORGOTTEN_MS = 60_000;

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Sent by the File menu (src-tauri/src/lib.rs) with the item's id. */
export const MENU_EVENT = "relievo://menu";
/** The File menu's commands the page carries out. */
export type MenuCommand = "empty-trash" | "unused-files";
/** The one that shows the open page's earlier versions. */
const VERSIONS_COMMAND = "page-versions";
/** Those of the menus that search (src-tauri/src/lib.rs), and their shortcut. */
const MENU_SEARCH: Partial<Record<string, SearchKey>> = { search: "search", "find-on-page": "find", "find-and-replace": "replace" };
/** How long after the first listing of a folder its pages are read for the
 * search: by then the sidebar and the page are drawn. */
const PREPARE_MS = 1000;
const MENU_TITLES: Record<MenuCommand, string> = { "empty-trash": "Empty Trash", "unused-files": "Clean up unused images" };

/** The open workspace's format (FORMAT "Version"), and whether to ask
 * before marking the folder with .notebook-app/format.json. */
interface FormatState {
  info: WorkspaceFormat;
  ask: boolean;
}

/** The page operation dialog on screen, if any. */
type DialogState =
  | {
      kind: "name";
      title: string;
      confirmLabel: string;
      initial: string;
      run: (name: string, answers: Answers) => Promise<Outcome>;
      /** Told how the dialog ended: what its operation said, or nothing when cancelled. */
      onClosed?: (outcome?: Outcome) => void;
    }
  | { kind: "icon"; page: string; title: string; has: boolean; section: boolean }
  | { kind: "move"; node: PageNode }
  | { kind: "join"; folder: PageNode; pages: readonly PageNode[] }
  | {
      kind: "question";
      question: Question;
      run: (answers: Answers) => Promise<Outcome>;
      onClosed?: (outcome?: Outcome) => void;
    }
  | { kind: "message"; title: string; message: string }
  | { kind: "trash" }
  /** The open page's earlier versions. */
  | { kind: "versions" }
  | { kind: "settings" }
  | { kind: "shortcuts" };

/** What was kept of toggles and cards; whatever goes wrong, they are as their files say. */
const readFolds = () => keptFolds().catch(() => null);

export default function App() {
  const [manager] = useState(() => new PageManager(serializedPageStore(tauriPageStore)));
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  /** undefined while loading, null when no folder is chosen. */
  const [workspace, setWorkspace] = useState<string | null | undefined>(undefined);
  const [tree, setTree] = useState<PageNode[]>([]);
  const [icons, setIcons] = useState<ReadonlyMap<string, PageIcon>>(new Map());
  const [covers, setCovers] = useState<ReadonlyMap<string, PageCover>>(new Map());
  /** How many listings have come: another page may have changed at each. */
  const [listings, setListings] = useState(0);
  /** The open folder's first listing has answered (or failed). */
  const [listed, setListed] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  /** Lines of .notebookignore that keep the app out of nothing, as the sidebar says it. */
  const [ignoreNote, setIgnoreNote] = useState<readonly string[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  /** Edits left unsaved by an earlier run (found when the folder opens). */
  const [recoveries, setRecoveries] = useState<RecoverySummary[]>([]);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  /** One of their buttons is at work: a second click would find the copy gone. */
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  /** null while not known (or when it couldn't be read). */
  const [format, setFormat] = useState<FormatState | null>(null);
  const [formatBusy, setFormatBusy] = useState(false);
  const [formatError, setFormatError] = useState<string | null>(null);
  /** The Obsidian vault the workspace is inside, while to be warned about it. */
  const [vault, setVault] = useState<string | null>(null);
  /** Counts the folders "Change folder…" opened (the same one again too),
   * so what was asked of one folder never lands on the next: a listing, an
   * answer to its format question, a Restore or Move to .trash of one of
   * its recovery copies. */
  const opening = useRef(0);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  /** Each dialog starts afresh, even when it asks the same again. */
  const [dialogId, setDialogId] = useState(0);
  /** What the last page operation had to say (in the sidebar). */
  const [opsNote, setOpsNote] = useState<string | null>(null);
  /** A page operation is under way. */
  const [working, setWorking] = useState(false);
  /** The open page is closed for one, and opens again after it. */
  const [away, setAway] = useState(false);
  /** A rename or move a crash stopped that finishing couldn't complete: its
   * record is kept and page operations wait (JournalBanner). */
  const [keptJournal, setKeptJournal] = useState<{ note: JournalNote; busy: boolean; error: string | null } | null>(null);
  /** A page whose row an operation wants shown (its parents expanded). */
  const [revealing, setReveal] = useState<string | null>(null);
  /** Where the last operation put its page. */
  const putAt = useRef<string | null>(null);
  const reveal = useCallback((page: string) => {
    putAt.current = page;
    setReveal(page);
  }, []);
  /** The last rename asked of a page's note: kept here, since the page closes
   * for it, and it opens again if something stops it. `unsaved`: the page had
   * edits that couldn't be saved when it stopped. */
  const [portableTry, setPortableTry] = useState<{ page: string; busy: boolean; problem: string | null; unsaved?: boolean } | null>(null);

  const backlinks = useBacklinks(manager, snapshot.path, tree, listings);
  /** What tells pages of one name apart where no folder is shown. */
  const apart = useMemo(() => {
    const pages = manager.pages;
    const places = twinPlaces(pages);
    return new Map(pages.filter(({ path, mark }) => mark !== undefined || places.has(path)).map(({ path, mark }) => [path, { mark, folder: places.get(path) }]));
    // (`manager.pages` is the tree's listing.)
  }, [manager, tree]);
  /** For every page, as the person left it. */
  const [backlinksOpen, setBacklinksOpen] = useState(false);

  /** The search panel (⌘K) and the find bar (⌘F) are open. */
  const [searching, setSearching] = useState(false);
  const [finding, setFinding] = useState<false | "find" | "replace">(false);
  const panel = useRef<SearchPanelHandle>(null);
  const findBar = useRef<FindBarHandle>(null);
  /** Light or dark over what macOS says (the search panel's commands). */
  const { appearance, choose: chooseLightOrDark, problem: appearanceProblem } = useAppearance();
  /** What ⌘F looked for last. */
  const lastFind = useRef("");
  const lastPut = useRef("");
  /** Back to where the person was before the search panel (Escape). */
  const goBack = useRef<(() => void) | null>(null);

  /** What agents propose (docs/proposals.md): asked for again when the notebook is
   * listed, a page opens or was saved. */
  const { path: atPage, status: savedState } = snapshot;
  const proposals = useProposals(workspace, opening, [listings, atPage, savedState?.state === "saved"]);
  /** They are looked at, over the page: those of one page, or all. */
  const [reviewing, setReviewing] = useState<{ page: string | null } | null>(null);

  /** The open page last shown in the tree. */
  const shownPage = useRef<string | null>(null);
  /** A row to bring into view, once it is drawn. */
  const [showRow, setShowRow] = useState<string | null>(null);
  const rowShown = useCallback(() => setShowRow(null), []);
  const sidebar = useSidebar();
  const { restore: restoreSidebar, putAway: putSidebarAway } = sidebar;
  const kept = usePlace({ manager, path: snapshot.path, tree, listed, expanded, sidebar: sidebar.kept });
  const { start: startPlace, flush: flushPlace, stop: stopPlace } = kept;
  /** The folder goes on screen as the person left it. */
  /** Which toggles and cards the person left open or closed (lib/keptFolds.ts). */
  const [folds] = useState(() => new FoldKeeper(keepFolds));
  useEffect(() => manager.setFolds(folds), [manager, folds]);

  const goBackTo = useCallback((folder: string, left: NotebookPlace, keptFolds: string | null) => {
    folds.start(folder, keptFolds);
    setExpanded(new Set(left.open));
    // Its branch is as the person left it, open or not.
    shownPage.current = left.page;
    setShowRow(left.page);
    restoreSidebar(left);
    startPlace(folder, left);
  }, [startPlace, restoreSidebar, folds]);

  const { look, choose: chooseLook, problem: lookProblem, load: loadLook } = useLook();
  const { width: pageWidth, choose: choosePageWidth, problem: pageWidthProblem, load: loadPageWidth } = usePageWidth();
  const { size: textSize, choose: chooseTextSize, problem: textSizeProblem, load: loadTextSize } = useTextSize();

  useStayInApp();
  usePlainCopy();
  useFocusRing();
  useLessTransparency();
  // (Once the sidebar is there: its width is asked of it.)
  const glass = useGlass(Boolean(workspace) && look !== null && sidebar.shown && !sidebar.over);
  const loadGlass = glass.load;

  // The open page's title as its file holds it now, not as the last listing
  // saw it; while the page loads, its row's.
  const { path: openPath, frontmatter: openFrontmatter } = snapshot;
  const loading = snapshot.status?.state === "loading";
  const pageTitle = useMemo(() => {
    if (!openPath) return null;
    const row = loading ? pageNode(tree, openPath) : null;
    return row?.title ?? displayTitle(fileNameOf(openPath), openFrontmatter);
  }, [openPath, openFrontmatter, loading, tree]);
  useWindowTitle(pageTitle);
  /** What `/page`'s dialog names the open page by. */
  const openTitle = useRef<string | null>(null);
  useEffect(() => {
    openTitle.current = pageTitle;
  }, [pageTitle]);

  // A save the workspace refused for its newer format (another device
  // marked it while it was open here): the workspace is read-only from now
  // on, as if it had been opened so. The refused page keeps its edits.
  const refusedFormat = snapshot.status?.state === "refused" ? (snapshot.status.format ?? null) : null;
  useEffect(() => {
    if (refusedFormat === null) return;
    manager.setReadOnly(true);
    setFormat({ info: { marker: "found", format: refusedFormat, readOnly: true }, ask: false });
  }, [manager, refusedFormat]);

  /** Reads the open workspace's format, writing nothing, and has its pages
   * open read-only when it is newer than the app's. Runs before the
   * workspace is shown, so no page opens before that is known. */
  const loadFormat = useCallback(async (): Promise<FormatState | null> => {
    let state: FormatState | null = null;
    try {
      const info = await readFormat();
      // Asked once per workspace: never again after "No, don't ask again",
      // nor once the file is there.
      state = { info, ask: info.marker === "missing" && !(await formatDeclined()) };
    } catch {
      // The folder is gone, say: the sidebar says so. Rust still refuses to
      // write into a workspace with a newer format.
    }
    manager.setReadOnly(state?.info.readOnly ?? false);
    return state;
  }, [manager]);

  useEffect(() => {
    // (StrictMode starts it twice: the first one's answers would come over what
    // the second has shown.)
    let again = false;
    void (async () => {
      let path: string | null;
      try {
        [path] = await Promise.all([getWorkspace(), loadLook(), loadTextSize(), loadPageWidth(), loadGlass()]);
      } catch {
        if (!again) setWorkspace(null);
        return;
      }
      if (path) {
        const [state, left, folded] = await Promise.all([loadFormat(), readPlace(), readFolds()]);
        if (again) return;
        setFormat(state);
        goBackTo(path, left, folded);
      }
      if (!again) setWorkspace(path);
    })();
    return () => {
      again = true;
    };
  }, [loadFormat, goBackTo, loadLook, loadTextSize, loadPageWidth, loadGlass]);

  // "Yes": .notebook-app/format.json is written into `folder`, the one the
  // question was asked about (never over a file that is there). If another
  // folder was opened meanwhile, its own format stands.
  const markWorkspace = useCallback(async (folder: string) => {
    const asked = opening.current;
    setFormatBusy(true);
    setFormatError(null);
    try {
      const info = await writeFormat(folder);
      if (opening.current !== asked) return;
      manager.setReadOnly(info.readOnly);
      setFormat({ info, ask: false });
      if (info.readOnly) {
        // Another device marked it with a newer format meanwhile: the open
        // page is opened again, read-only (unless its edits can't be saved,
        // which Rust refuses now; their recovery copy keeps them).
        const open = manager.getSnapshot().path;
        if (open && (await manager.closeCurrent())) await manager.open(open);
      }
    } catch (e) {
      if (opening.current === asked) setFormatError(describeError(e));
    } finally {
      if (opening.current === asked) setFormatBusy(false);
    }
  }, [manager]);

  // "No, don't ask again": remembered for `folder` in the app's settings,
  // outside the workspace. If another folder was opened meanwhile, its
  // question stays.
  const answerNo = useCallback(async (folder: string) => {
    const asked = opening.current;
    setFormatBusy(true);
    setFormatError(null);
    try {
      await declineFormat(folder);
      if (opening.current === asked) setFormat((state) => state && { ...state, ask: false });
    } catch (e) {
      if (opening.current === asked) setFormatError(describeError(e));
    } finally {
      if (opening.current === asked) setFormatBusy(false);
    }
  }, []);

  /** The listing the rows show, as text, with the folder it is of (`opening`). */
  const lastListing = useRef<string | null>(null);
  /** The listings asked for, counted, and which of them came last: ⌘K, a focus
   * and a page operation each ask for one, and they may overtake each other. */
  const listingsAsked = useRef(0);
  const newestListing = useRef(0);
  // A listing of a folder opened before (a slow one, say) is dropped, and so is
  // one older than what the rows show.
  const refreshTree = useCallback(async () => {
    const asked = opening.current;
    const nth = ++listingsAsked.current;
    const isLate = () => {
      if (opening.current !== asked || nth < newestListing.current) return true;
      newestListing.current = nth;
      return false;
    };
    try {
      // The top level's order lives in .notebook-root.md (FORMAT v0.4). One
      // that can't be read leaves the rows alphabetical; it's no error.
      // Nor is one line or another of .notebookignore that can't be checked.
      const [entries, ignored, rootOrder, unused] = await Promise.all([
        listTree(),
        ignoredFolders(),
        readRootOrder().catch(() => null),
        unusedIgnoreLines().catch(() => []),
      ]);
      if (isLate()) return;
      // Nothing changed since the last one (it comes on every focus, and with
      // ⌘K): a big notebook's rows and names needn't be worked out again.
      const listing = JSON.stringify([asked, entries, ignored, rootOrder?.text]);
      if (listing === lastListing.current) {
        manager.sameListing();
      } else {
        // Typed links to pages named with "#" or "?" need to know them, and
        // clicked links are resolved in the listing.
        manager.setListing(entries, ignored);
        setTree(buildPageTree(entries, readOrder(rootOrder?.text)));
        setIcons(pageIcons(entries, manager.index));
        setCovers(pageCovers(entries, manager.index));
        lastListing.current = listing;
      }
      // A line can start or stop doing something with the listing the same.
      const notes = ignoreNotes(unused);
      setIgnoreNote((said) => (said.join("\n") === notes.join("\n") ? said : notes));
      setTreeError(null);
      setListed(true);
      setListings((n) => n + 1);
    } catch (e) {
      if (isLate()) return;
      setTreeError(describeError(e));
      setListed(true);
    }
  }, [manager]);

  // The pages' text is read once in the background, and their names are made
  // ready, so the first search needn't.
  const hasPages = tree.length > 0;
  useEffect(() => {
    if (!workspace || !hasPages) return;
    const timer = setTimeout(() => {
      void searchText({ queries: [], limit: 0 }, null).catch(() => undefined);
      void manager.pages;
    }, PREPARE_MS);
    return () => clearTimeout(timer);
  }, [manager, workspace, hasPages]);

  useEffect(() => {
    if (workspace) manager.setWorkspace(workspace);
    if (workspace && import.meta.env.DEV) void startE2e(manager);
  }, [manager, workspace]);

  // FORMAT "Workspace": a workspace inside an Obsidian vault gets a warning,
  // once. Not knowing just means no warning: it blocks nothing.
  useEffect(() => {
    if (!workspace) return;
    const asked = opening.current;
    void vaultWarning().then(
      (found) => {
        if (opening.current === asked) setVault(found);
      },
      () => undefined,
    );
  }, [workspace]);

  // Gone at once. If the app's settings can't take it, it comes again next time.
  const dismissVault = useCallback((folder: string) => {
    setVault(null);
    void dismissVaultWarning(folder).catch(() => undefined);
  }, []);

  const refreshRecoveries = useCallback(async () => {
    const asked = opening.current;
    try {
      const items = await listRecoveries();
      if (opening.current === asked) setRecoveries(items);
    } catch (e) {
      if (opening.current === asked) setRecoveryError(describeError(e));
    }
  }, []);

  useEffect(() => {
    if (workspace) void refreshRecoveries();
  }, [workspace, refreshRecoveries]);

  // The app's settings couldn't be read: said once, under Choose folder… (which
  // folder was open isn't known then) or beside the pages.
  useEffect(() => {
    if (workspace === undefined) return;
    void takeSettingsNote().then(
      (aside) => {
        if (aside !== null) (workspace === null ? setTreeError : setOpsNote)(settingsNoteText(aside));
      },
      () => undefined,
    );
  }, [workspace]);

  // A rename or move a crash stopped was finished when the folder opened, or
  // couldn't be, and waits for the person (the banner). The note is handed
  // over once: with none (the window reloaded, say), Rust is asked whether
  // one is still kept.
  useEffect(() => {
    if (!workspace) return;
    const asked = opening.current;
    void takeJournalNote()
      .then((note) => note ?? (opening.current === asked ? journalStatus(workspace) : null))
      .then((note) => {
        if (!note || opening.current !== asked) return;
        if (journalKept(note)) setKeptJournal({ note, busy: false, error: null });
        else setOpsNote(journalNoteText(note));
      })
      .catch(() => undefined);
  }, [workspace]);

  // A page operation was refused because a record is kept: the banner shows
  // what waits, if it isn't up already.
  const showKeptJournal = useCallback(() => {
    if (!workspace) return;
    const asked = opening.current;
    void journalStatus(workspace)
      .then((note) => {
        if (!note || !journalKept(note) || opening.current !== asked) return;
        setKeptJournal((kept) => kept ?? { note, busy: false, error: null });
      })
      .catch(() => undefined);
  }, [workspace]);

  // "Try again": the open page is saved and closed first, as for a page
  // operation, since finishing may move or rewrite it; it opens again where
  // it is afterwards.
  const retryKeptJournal = useCallback(
    async (folder: string) => {
      const asked = opening.current;
      setKeptJournal((kept) => kept && { ...kept, busy: true, error: null });
      const open = manager.getSnapshot().path;
      try {
        if (open !== null && !(await manager.closeCurrent())) {
          if (opening.current === asked) {
            setKeptJournal((kept) => kept && { ...kept, busy: false, error: "The open page has edits that can't be saved yet, so it wasn't tried again." });
          }
          return;
        }
        const note = await retryJournal(folder);
        if (opening.current !== asked) return;
        if (note && journalKept(note)) {
          setKeptJournal({ note, busy: false, error: null });
        } else {
          setKeptJournal(null);
          setOpsNote(note ? journalNoteText(note) : null);
        }
        await refreshTree();
      } catch (e) {
        if (opening.current === asked) setKeptJournal((kept) => kept && { ...kept, busy: false, error: describeError(e) });
      }
      if (open === null || opening.current !== asked) return;
      const entries = await listTree().catch(() => null);
      const wanted = open.normalize("NFC");
      const has = (list: readonly TreeEntry[]): boolean =>
        list.some((e) => (e.kind === "dir" ? has(e.children ?? []) : e.path.normalize("NFC") === wanted));
      if (opening.current === asked && entries && has(entries)) await manager.open(open);
    },
    [manager, refreshTree],
  );

  // "Leave it unfinished": its record is kept under another name. Nothing in
  // the folder changes, but for a page the crash left under a hidden temp
  // name: it comes out where the person sees it, so the sidebar is listed again.
  const leaveKeptJournal = useCallback(
    async (folder: string, note: JournalNote) => {
      const asked = opening.current;
      setKeptJournal((kept) => kept && { ...kept, busy: true, error: null });
      try {
        const left = await setAsideJournal(folder);
        if (opening.current !== asked) return;
        setKeptJournal(null);
        setOpsNote(journalLeftText(left, note));
        await refreshTree();
      } catch (e) {
        if (opening.current === asked) setKeptJournal((kept) => kept && { ...kept, busy: false, error: describeError(e) });
      }
    },
    [refreshTree],
  );

  // The open page's edits stay only in their recovery copy, which is then
  // offered right away, like one an earlier run left.
  const closeKeepingCopy = useCallback(async () => {
    if (await manager.closeKeepingCopy()) await refreshRecoveries();
  }, [manager, refreshRecoveries]);

  const trashRecovered = useCallback(async (item: RecoverySummary) => {
    const asked = opening.current;
    setRecoveryError(null);
    try {
      await trashRecovery(item.id);
      if (opening.current === asked) setRecoveries((list) => list.filter((r) => r.id !== item.id));
    } catch (e) {
      if (opening.current === asked) setRecoveryError(describeError(e));
    }
  }, []);

  useEffect(() => {
    if (!workspace) return;
    void refreshTree();
    const onFocus = () => void refreshTree();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [workspace, refreshTree]);

  // What another program writes into the open page is shown there.
  const relist = useCallback(() => void refreshTree(), [refreshTree]);
  useOutsideChanges(manager, snapshot.path, relist);
  useEffect(() => {
    manager.setRecovering(recoveries.map(({ path }) => path));
    void manager.lookOutside();
  }, [manager, recoveries]);

  /** The row of the page an operation put somewhere last, until a dialog closes. */
  const revealed = useRef<string | null>(null);

  // Reveal a page an operation put somewhere (once, so it can be collapsed again).
  useEffect(() => {
    if (!revealing) return;
    revealed.current = revealing;
    const ids = ancestorIds(tree, revealing);
    setReveal(null);
    setShowRow(revealing);
    if (ids.length > 0) setExpanded((prev) => (ids.every((id) => prev.has(id)) ? prev : new Set([...prev, ...ids])));
  }, [revealing, tree]);

  // Reveal the open page in the tree, once, when it opens (or when a listing
  // first has it): a branch collapsed since stays so at every later listing.
  useEffect(() => {
    const path = snapshot.path;
    if (!path || path === shownPage.current || !pageNode(tree, path)) return;
    shownPage.current = path;
    setShowRow(path);
    const ids = ancestorIds(tree, path);
    setExpanded((prev) => (ids.every((id) => prev.has(id)) ? prev : new Set([...prev, ...ids])));
  }, [snapshot.path, tree]);

  const toggle = useCallback((id: string) => {
    // The person moves the rows now: none jumps into view later.
    setShowRow(null);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const open = useCallback(
    async (pagePath: string, toText: boolean) => {
      setReviewing(null);
      const opened = await manager.open(pagePath);
      if (opened && toText) manager.focus();
      return opened;
    },
    [manager],
  );

  const readOnly = format?.info.readOnly ?? false;
  /** The person said no to what the app keeps in the folder: no earlier versions. */
  const keepsNone = format !== null && format.info.marker === "missing" && !format.ask;
  const used = useUsedPages(workspace ?? null, openPath);
  /** The page the person is at, for the search panel: the open one, also while an
   * operation on it has it closed. */
  const here = useRef<string | null>(null);
  if (openPath !== null) here.current = openPath;

  // Rows that were expanded stay expanded where a rename or move put them, and
  // the open page's branch stays as it is.
  const onMoved = useCallback((moves: readonly PageMove[]) => {
    if (shownPage.current !== null) shownPage.current = mapPath(shownPage.current, moves);
    if (awayKeys.current) awayKeys.current.page = mapPath(awayKeys.current.page, moves);
    if (typedFor.current !== null) typedFor.current = mapPath(typedFor.current, moves);
    setExpanded((prev) => new Set([...prev].map((id) => mapPath(id, moves))));
    used.moved((page) => mapPath(page, moves));
    folds.moved((page) => mapPath(page, moves));
  }, [used, folds]);
  /** The open page's last rename, for ⌘Z (`back`), and one taken back, for ⇧⌘Z. */
  const renames = useRef<{ back: RenameUndo | null; again: RenameUndo | null }>({ back: null, again: null });
  const undoing = useRef(false);
  const onRenamed = useCallback((undo: RenameUndo) => {
    // (Another page's, renamed from the sidebar, isn't undone from here.)
    if (manager.getSnapshot().path !== undo.page) return;
    renames.current = undoing.current ? { back: null, again: undo } : { back: undo, again: null };
  }, [manager]);
  /** One is being taken back, or made again: the same key pressed meanwhile is for nothing. */
  const takingBack = useRef(false);
  /** Words typed for a page that isn't the open one any more: never in another, and
   * never gone without a word. */
  const sayNotIn = useCallback((typed: string, page: string) => {
    if (typed.trim() !== "") setOpsNote(`“${typed.trim()}” isn't in “${fileNameOf(page)}”: another page was opened while it was changing. Copy it from here.`);
  }, []);
  /** What is typed in the page's text while the page is closed for a change of its own
   * name or place, for the text it comes back with. (After Enter in the title `typingAhead`
   * has the keys already.) */
  const awayKeys = useRef<{ keys: TypeAhead; page: string } | null>(null);
  /** The page `typingAhead` has the keys for, by the name it has by now. */
  const typedFor = useRef<string | null>(null);
  const onAway = useCallback(
    (isAway: boolean) => {
      setAway(isAway);
      if (isAway) {
        const page = manager.getSnapshot().path;
        if (page !== null && awayKeys.current === null && ahead.current === null && manager.hasFocus) awayKeys.current = { keys: catchTyping(), page };
        return;
      }
      const held = awayKeys.current;
      awayKeys.current = null;
      const typed = held?.keys.end() ?? "";
      if (!held || typed === "") return;
      if (manager.getSnapshot().path === held.page) {
        if (isAtPage()) manager.focus();
        manager.type(typed);
      } else sayNotIn(typed, held.page);
    },
    [manager, sayNotIn],
  );
  const ops = usePageOps({ manager, opening, workspace, refreshTree, onMoved, onRenamed, reveal, onUnfinished: showKeptJournal, onWorking: setWorking, onAway });
  // A rename or move replaces the row whose "⋯" had focus, and focus would fall
  // out of the sidebar when its dialog closes: it goes to the new row's.
  const focusRevealedRow = useCallback(() => {
    // (Someone who types on will be in the page once it is back.)
    if (revealed.current === null || ahead.current) return;
    const button = document.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(revealed.current)}"] .row-menu`);
    // (Not drawn yet: its parents are being expanded.)
    if (!button) return;
    revealed.current = null;
    if (document.activeElement === document.body) button.focus();
  }, []);
  /** Once the dialog on screen closes, the keyboard goes to the open page: the
   * person was writing in it when the dialog opened (it may have been closed
   * and opened again since), or its operation made it. */
  const pageNext = useRef(false);
  /** What is typed while the page it is meant for is still being made. */
  const ahead = useRef<TypeAhead | null>(null);
  const titleField = useRef<PageTitleHandle>(null);
  /** …on a line above it: the person pressed Enter in the title. */
  const aboveNext = useRef(false);
  /** The keyboard goes to the page just made or renamed, with what was typed
   * meanwhile: to its text, or to the title of one that has no name yet. */
  const goToPage = useCallback((made: boolean) => {
    revealed.current = null;
    // (After a new title: on a line above the text, unless what was typed meanwhile is there.)
    if (aboveNext.current && !made) manager.focusAbove();
    else manager.focus();
    aboveNext.current = false;
    const typed = ahead.current?.end() ?? "";
    ahead.current = null;
    if (made && openTitle.current === UNTITLED && titleField.current) titleField.current.edit(typed);
    else manager.type(typed);
  }, [manager]);
  /** The same after an operation without a dialog, which may have taken a while:
   * someone who went on elsewhere stays there. `there`: its page is the open one. */
  const goOnInPage = useCallback((made: boolean, there: boolean) => {
    if (there && isAtPage()) return goToPage(made);
    revealed.current = null;
    const typed = ahead.current?.end() ?? "";
    ahead.current = null;
    if (there) manager.type(typed);
    else if (putAt.current !== null) sayNotIn(typed, putAt.current);
  }, [goToPage, manager, sayNotIn]);
  const madePage = useRef(false);
  /** …or to the title, for a copy that gets its own name. */
  const editNext = useRef(false);
  useEffect(() => {
    if (dialog) return;
    if (editNext.current) {
      editNext.current = false;
      revealed.current = null;
      titleField.current?.edit();
      return;
    }
    const made = madePage.current;
    madePage.current = false;
    if (pageNext.current) {
      pageNext.current = false;
      goToPage(made);
    } else focusRevealedRow();
  }, [dialog, expanded, focusRevealedRow, goToPage]);
  /** Runs an operation the person goes on typing after: what is typed until its
   * page is there is kept for it. `page`: the open page, for one that only renames
   * it. When that takes long, what is typed goes into its text at once, to be seen,
   * and is kept only while the page is closed for the change. */
  useEffect(() => () => void (ahead.current?.end(), awayKeys.current?.keys.end()), []);
  /** How many of them are under way. */
  const operating = useRef(0);
  const typingAhead = useCallback(async (run: () => Promise<Outcome>, page: string | null = null, answers = false): Promise<Outcome> => {
    // (Kept while a question about a page still to be made was up: it is for that page.)
    const before = ahead.current?.end() ?? "";
    const keys = catchTyping();
    const caught: TypeAhead = answers && before !== "" ? { end: () => before + keys.end() } : keys;
    ahead.current = caught;
    typedFor.current = page;
    const isOpen = () => page !== null && manager.getSnapshot().path === page;
    let stopWatching = () => {};
    const slow = setTimeout(() => {
      if (ahead.current !== caught || !isOpen()) return;
      const typed = caught.end();
      ahead.current = null;
      if (isAtPage()) {
        if (aboveNext.current) manager.focusAbove();
        else manager.focus();
      }
      aboveNext.current = false;
      manager.type(typed);
      stopWatching = manager.subscribe(() => {
        if (isOpen()) return;
        stopWatching();
        if (manager.getSnapshot().path === null && isAtPage() && awayKeys.current === null) ahead.current = catchTyping();
      });
    }, SLOW_RENAME_MS);
    operating.current++;
    const outcome = await run().finally(() => operating.current--);
    clearTimeout(slow);
    stopWatching();
    if (outcome.kind !== "done") {
      const typed = ahead.current?.end() ?? "";
      // The page is there as it was: what was meant for its text goes in. For a
      // page that is still to be made it waits for the answer to the question.
      ahead.current = page === null && outcome.kind === "ask" ? { end: () => typed, waiting: typed } : null;
      // (After Enter in the title it is for a line above the text: what is selected in the
      // text since before isn't what it replaces.)
      if (typed.trim() !== "" && isOpen()) manager.type(typed, aboveNext.current);
      else if (page !== null) sayNotIn(typed, typedFor.current ?? page);
    }
    typedFor.current = null;
    return outcome;
  }, [manager, sayNotIn]);
  // A workspace that turns read-only (another device marked it newer)
  // takes the page operations' dialogs away.
  useEffect(() => {
    if (readOnly) setDialog(null);
  }, [readOnly]);

  /** The name typed in the title that a question on screen is about, and who waits for
   * one. */
  const nameAsked = useRef<string | null>(null);
  const onNameAsked = useRef<((typed: string) => void) | null>(null);
  /** Lets go of the title when its question goes without an answer. */
  const nameUnanswered = useRef<(() => void) | null>(null);
  /** The name that couldn't be given last. */
  const nameFailed = useRef<string | null>(null);
  /** What kept the app from ending, and since when it is on the screen. */
  const keptOpen = useRef<{ what: string; since: number } | null>(null);
  const settling = useRef<Promise<boolean> | null>(null);
  /** Before the app ends: a name typed in the title is the page's, and what was typed
   * while the page was being made or renamed is in it. False when that needs the person:
   * the title says why, or the question is on screen. Asked to end again with the same
   * name or words, once that could be read, the app does. Two that ask at a time get
   * one answer. */
  const settleTyping = useCallback(() => {
    const soon = () => new Promise((resolve) => setTimeout(resolve, 10));
    let late = false;
    /** What can't go where it belongs without the person; null when nothing is left. */
    const settled = async (): Promise<string | null> => {
      await manager.ticksWritten();
      while (!late) {
        if (nameAsked.current !== null) return nameAsked.current;
        nameFailed.current = null;
        const asked = new Promise<string>((resolve) => (onNameAsked.current = resolve));
        const name = await Promise.race([titleField.current?.settle() ?? null, asked]);
        if (name !== null) return name;
        if (nameFailed.current !== null) return nameFailed.current;
        while (!late && operating.current > 0) await soon();
        // (What was caught goes into the page, or its title, once React has drawn it.)
        for (let i = 0; i < 100 && ahead.current !== null && ahead.current.waiting === undefined; i++) await soon();
        await soon();
        const waiting = ahead.current?.waiting ?? "";
        if (dialogOpen.current !== null && waiting.trim() !== "") return waiting;
        if (operating.current === 0 && nameAsked.current === null && !titleField.current?.isTyped()) return null;
      }
      return null;
    };
    const settle = async () => {
      // (⌘Q twice in a row is one wish: nobody has read yet why it stays.)
      const asked = performance.now();
      const before = keptOpen.current;
      if (before !== null && asked - before.since < READ_MS) return false;
      let limit: ReturnType<typeof setTimeout> | undefined;
      const tooLong = new Promise<string>((resolve) => (limit = setTimeout(() => resolve(""), before?.what === "" ? READ_MS : LONGEST_SETTLE_MS)));
      const left = await Promise.race([settled(), tooLong]).catch(() => null);
      late = true;
      clearTimeout(limit);
      if (left === "") setOpsNote("Relievo is still open: a page is still being renamed.");
      const isAgain = left !== null && before?.what === left && asked - before.since < FORGOTTEN_MS;
      keptOpen.current = left === null || isAgain ? null : { what: left, since: performance.now() };
      return left === null || isAgain;
    };
    return (settling.current ??= settle().finally(() => (settling.current = null)));
  }, [manager]);
  /** Counts the dialogs shown, so an answer that comes late can tell. */
  const dialogsShown = useRef(0);
  const dialogOpen = useRef<DialogState["kind"] | null>(null);
  useEffect(() => {
    dialogOpen.current = dialog?.kind ?? null;
    // (It may close without an answer: the notebook turned read-only, another folder.)
    if (dialog) return;
    nameAsked.current = null;
    nameUnanswered.current?.();
    nameUnanswered.current = null;
  }, [dialog]);
  useAppLifecycle(manager, settleTyping, flushPlace);
  const closeSearch = useCallback(() => {
    flushSync(() => setSearching(false));
    goBack.current?.();
  }, []);
  const showDialog = useCallback((next: DialogState) => {
    dialogsShown.current++;
    // (A menu's command can come while the search panel is open.) First, so the
    // keyboard is back where it was, and goes there again after the dialog.
    if (panel.current) closeSearch();
    if (dialogOpen.current === null) pageNext.current = manager.hasFocus;
    setOpsNote(null);
    setDialogId((id) => id + 1);
    setDialog(next);
  }, [manager, closeSearch]);
  /** What came of something asked for at `askedAt`. A dialog takes the keyboard, and
   * the next Space or Enter closes it unread: somebody who has gone on typing since
   * has it in the note beside the pages instead, which stays until it is closed. */
  const sayMessage = useCallback(
    (title: string, message: string, askedAt: number) => {
      if (typedSince(askedAt)) setOpsNote(`${title}. ${message}`);
      else showDialog({ kind: "message", title, message });
    },
    [showDialog],
  );

  // A copy belongs to the folder it was listed for: once another is open,
  // its page path names a page there, so nothing is opened or reported. A
  // copy whose page isn't at its path any more (renamed, moved or deleted
  // since) is restored there only once the person says so.
  const restore = useCallback(
    async (item: RecoverySummary, recreate = false): Promise<void> => {
      const asked = opening.current;
      setRecoveryError(null);
      if (!recreate) {
        const entries = await listTree().catch(() => null);
        if (opening.current !== asked) return;
        const wanted = item.path.normalize("NFC");
        const has = (list: readonly TreeEntry[]): boolean =>
          list.some((e) => (e.kind === "dir" ? has(e.children ?? []) : e.path.normalize("NFC") === wanted));
        // One in a folder the app stays out of isn't gone: the restore itself
        // says why it can't go there.
        if (entries && !has(entries) && !isInIgnored(manager.index, item.path)) {
          const name = fileNameOf(item.path);
          showDialog({
            kind: "question",
            question: {
              title: `“${name}” isn't there any more`,
              message: "",
              details: [
                `Its page was renamed, moved or deleted since these edits were kept. Restore makes ${item.path} again with them.`,
                "To keep them without making it again, choose Move to Trash instead.",
              ],
              confirmLabel: "Restore at the old place",
              danger: false,
              answer: {},
            },
            run: async () => {
              await restore(item, true);
              return { kind: "done" };
            },
          });
          return;
        }
      }
      // Save and close the page first if it's open, so nothing races the restore.
      if (manager.getSnapshot().path === item.path && !(await manager.closeCurrent())) return;
      try {
        await restoreRecovery(item.id);
        if (opening.current !== asked) return;
        setRecoveries((list) => list.filter((r) => r.id !== item.id));
        void refreshTree();
        await manager.open(item.path);
      } catch (e) {
        if (opening.current === asked) setRecoveryError(describeError(e));
      }
    },
    [manager, refreshTree, showDialog],
  );

  const usingCopy = useRef(false);
  const withCopy = useCallback(async (job: () => Promise<void>) => {
    if (usingCopy.current) return;
    usingCopy.current = true;
    setRecoveryBusy(true);
    try {
      await job();
    } finally {
      usingCopy.current = false;
      setRecoveryBusy(false);
    }
  }, []);

  /** A dialog closed: by its operation (with what it had to say), or cancelled. */
  const dialogClosed = useCallback((outcome?: Outcome) => {
    // Nowhere for what was typed meanwhile to go.
    if (!pageNext.current) ahead.current?.end();
    setDialog(null);
    if (outcome?.kind === "done" && outcome.note) setOpsNote(outcome.note);
  }, []);

  // The File menu's Empty Trash… and Clean Up Unused Images…, and the Trash
  // dialog's Empty Trash…: each asks first (its question says what goes), and
  // what stops it is said, never dropped in silence. The open Trash dialog
  // gives way to the question; any other dialog stays, and the sidebar says why
  // nothing happened.
  const runCommand = useCallback(
    async (command: MenuCommand) => {
      const title = MENU_TITLES[command];
      if (!workspace) {
        // The welcome screen shows it under Choose folder….
        setTreeError(`${title}: choose a folder first.`);
        return;
      }
      if (dialogOpen.current !== null && dialogOpen.current !== "trash") {
        setOpsNote(`${title} wasn't started: a dialog is open. Close it, then choose ${title}… again.`);
        return;
      }
      if (readOnly) {
        showDialog({ kind: "message", title: `${title} isn't available`, message: "This notebook is open read-only (it has a newer format than this app), so nothing in it is changed." });
        return;
      }
      setOpsNote(null);
      const asked = opening.current;
      const shown = dialogsShown.current;
      const askedAt = performance.now();
      const run = (answers: Answers) => (command === "empty-trash" ? ops.emptyTrash(answers) : ops.cleanUpFiles(answers));
      const outcome = await run({});
      if (opening.current !== asked || outcome.kind === "dropped") return;
      // A dialog opened while it was looked at stays: this isn't put over it.
      if (dialogsShown.current !== shown) {
        setOpsNote(`${title} wasn't started: another dialog was opened meanwhile. Choose ${title}… again.`);
        return;
      }
      if (outcome.kind === "ask") showDialog({ kind: "question", question: outcome.question, run });
      else if (outcome.kind === "failed") sayMessage(`${title}: nothing was changed`, outcome.message, askedAt);
      else if (outcome.note) sayMessage(title, outcome.note, askedAt);
    },
    [ops, readOnly, workspace, showDialog, sayMessage],
  );
  const runCommandRef = useRef(runCommand);
  useEffect(() => {
    runCommandRef.current = runCommand;
  }, [runCommand]);

  /** The earlier versions of a page, which opens first: the difference is to
   * what the window shows. */
  const showVersions = useCallback(
    async (page: string | null) => {
      if (dialogOpen.current !== null) return;
      if (page === null) {
        if (workspace) showDialog({ kind: "message", title: "Earlier versions", message: "Open a page first: this shows the versions of the page that is open." });
        return;
      }
      const [asked, shown] = [opening.current, dialogsShown.current];
      setReviewing(null);
      if (manager.getSnapshot().path !== page && !(await manager.open(page))) return;
      if (opening.current !== asked || dialogsShown.current !== shown || manager.getSnapshot().path !== page) return;
      if (manager.session?.loadFailed === false) showDialog({ kind: "versions" });
    },
    [manager, showDialog, workspace],
  );
  const showVersionsRef = useRef(showVersions);
  useEffect(() => {
    showVersionsRef.current = showVersions;
  }, [showVersions]);
  const closeVersions = useCallback(() => setDialog(null), []);
  useEffect(() => {
    if (!inTauri()) return;
    const unlisten = listen<string>(MENU_EVENT, (event) => {
      if (event.payload === "empty-trash" || event.payload === "unused-files") void runCommandRef.current(event.payload);
      else if (event.payload === VERSIONS_COMMAND) void showVersionsRef.current(manager.getSnapshot().path);
    });
    return () => void unlisten.then((stop) => stop());
  }, [manager]);

  // ⌘K: the panel comes over whatever the person was doing, and Escape leaves
  // them there. The names it offers are listed again, as other programs may have
  // changed them.
  const openSearch = useCallback(() => {
    if (panel.current) return panel.current.focus();
    if (dialogIsUp()) return;
    goBack.current = rememberWhere(manager.session?.view ?? null);
    setSearching(true);
    void refreshTree();
  }, [manager, refreshTree]);
  // Edits of the open page that aren't saved yet are searched too.
  const [linksKept] = useState(() => new LinksKept());
  const searchPages = useCallback(
    (ask: PanelAsk, wanted: () => boolean) => {
      const open = manager.unsavedPage();
      const source = { naming: (names: string[]) => pagesLinking(names, open), read: readPages, index: manager.index, open, wanted };
      return searchWithLinks(ask, source, linksKept, (plain) => searchText(plain, open));
    },
    [manager, linksKept],
  );
  const openFound = useCallback(
    async ({ path, hit, query }: FoundPage) => {
      flushSync(() => {
        setSearching(false);
        setFinding(false);
        setReviewing(null);
      });
      // The page's settings aren't in the editor: they are shown above it.
      if (!(await manager.openFound(path, hit && !hit.settings ? hit.line : null, query))) goBack.current?.();
      else if (hit?.settings) document.querySelector(".editor-pane .properties")?.setAttribute("open", "");
    },
    [manager],
  );

  const runSearchKey = useCallback(
    (key: SearchKey) => {
      // (Over the page, what agents propose is no page to find in.)
      if (key !== "search" && isReviewing.current) return;
      if (key === "search" || !manager.getSnapshot().path) openSearch();
      else if (findBar.current && key === "replace") findBar.current.replace();
      else if (findBar.current && key !== "find") findBar.current.step(key === "next" ? 1 : -1);
      else if (findBar.current) findBar.current.focus();
      else setFinding(key === "replace" ? "replace" : "find");
    },
    [manager, openSearch],
  );
  useEffect(() => {
    if (!workspace) return;
    // Before the editor and a code block's own keys (CodeMirror has a ⌘F).
    const onKeyDown = (e: KeyboardEvent) => {
      const key = searchKey(e);
      if (!key || (dialogIsUp() && !panel.current)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!panel.current || key === "search") runSearchKey(key);
    };
    window.addEventListener("keydown", onKeyDown, true);
    const unlisten = inTauri()
      ? listen<string>(MENU_EVENT, (event) => {
          const key = MENU_SEARCH[event.payload];
          if (key && !dialogIsUp()) runSearchKey(key);
        })
      : null;
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      void unlisten?.then((stop) => stop());
    };
  }, [workspace, runSearchKey]);
  // What is found is on one page: the bar goes with it.
  useEffect(() => setFinding(false), [openPath]);

  // What agents propose stands over the page until the person goes back to it or on to
  // another one. The page keeps its caret and its place.
  const isReviewing = useRef(false);
  isReviewing.current = reviewing !== null;
  const beforeReview = useRef<{ goBack: () => void; wrote: boolean }>(null);
  const openReview = useCallback((page: string | null) => {
    if (dialogIsUp()) return;
    beforeReview.current = { goBack: rememberWhere(manager.session?.view ?? null), wrote: manager.hasFocus };
    setFinding(false);
    setReviewing({ page });
  }, [manager]);
  const closeReview = useCallback(() => {
    flushSync(() => setReviewing(null));
    beforeReview.current?.goBack();
    // (An accept may have opened the page anew.)
    if (beforeReview.current?.wrote && document.activeElement === document.body) manager.focus();
  }, [manager]);
  /** The page it stands over; an accept may close it and open it elsewhere. */
  const underReview = useRef<string | null>(null);
  const deciding = useRef(false);
  const decisions = useMemo(
    () => ({
      acceptProposal: async (view: Parameters<typeof ops.acceptProposal>[0]) => {
        deciding.current = true;
        const answer = await ops.acceptProposal(view);
        underReview.current = manager.getSnapshot().path;
        deciding.current = false;
        return answer;
      },
      rejectProposals: ops.rejectProposals,
      takeBack: ops.takeBack,
    }),
    [manager, ops],
  );
  useEffect(() => {
    if (reviewing === null) underReview.current = openPath;
    else if (!deciding.current && openPath !== null && openPath !== underReview.current) setReviewing(null);
  }, [openPath, reviewing]);
  const saveAll = useCallback(() => manager.flushAll(), [manager]);
  const confirmRejects = useCallback(
    (title: string, details: string[], confirmLabel: string) =>
      new Promise<boolean>((resolve) => {
        const message = "Nothing in your notes changes. The agent can see that you said no, and what it proposed can't be brought back.";
        showDialog({ kind: "question", question: { title, message, details, confirmLabel, danger: false, answer: {} }, run: async () => ({ kind: "done" }), onClosed: (outcome) => resolve(outcome?.kind === "done") });
      }),
    [showDialog],
  );

  const createAt = useCallback(
    (place: Place, title: string, initial = "") => {
      const open = manager.getSnapshot().path;
      showDialog({
        kind: "name",
        title,
        confirmLabel: "Create",
        initial,
        run: (name, answers) => typingAhead(() => ops.create(place, name, answers), null, Object.keys(answers).length > 0),
        onClosed: (outcome) => {
          // The new page is open, for what is typed next.
          const now = manager.getSnapshot().path;
          // (No page came of it: what was typed for it is for none.)
          if (outcome?.kind !== "done" && ahead.current?.waiting !== undefined) ahead.current = null;
          if (outcome?.kind !== "done" || now === open) return;
          pageNext.current = madePage.current = true;
          if (now !== null) used.made(now);
        },
      });
    },
    [manager, ops, showDialog, typingAhead, used],
  );

  /** The page being renamed from its title: it is closed for a moment, and its
   * title stays on screen as typed. */
  const [renaming, setRenaming] = useState<string | null>(null);
  // The same rename as Rename…, with the same questions.
  const renameTitle = useCallback(
    async (page: string, typed: string, toText: boolean): Promise<{ problem: string | null; page: string }> => {
      // (Another operation, waiting before this one, may have put its page somewhere.)
      const ended = (problem: string | null, renamed = false) => ({ problem, page: renamed ? (putAt.current ?? page) : page });
      putAt.current = null;
      if (readOnly) return ended(null);
      setOpsNote(null);
      const asked = opening.current;
      const shown = dialogsShown.current;
      setRenaming(typed);
      const rename = (answers: Answers) => ops.rename(page, typed, answers);
      aboveNext.current = toText;
      const outcome = await (toText ? typingAhead(() => rename({}), page) : rename({}));
      setRenaming(null);
      if (outcome.kind === "failed" || outcome.kind === "dropped") aboveNext.current = false;
      if (opening.current !== asked) return ended(null);
      switch (outcome.kind) {
        case "failed":
          nameFailed.current = typed;
          // (Not under the title of a page opened meanwhile.)
          if (manager.getSnapshot().path !== page) {
            setOpsNote(`“${fileNameOf(page)}” wasn't renamed. ${outcome.message}`);
            return ended(null);
          }
          return ended(outcome.message);
        case "ask":
          // A dialog opened meanwhile stays: its question isn't put over it.
          if (dialogsShown.current !== shown) return ended("It wasn't renamed: another dialog was opened meanwhile.");
          const asks = () => {
            nameAsked.current = typed;
            onNameAsked.current?.(typed);
          };
          asks();
          return new Promise((resolve) => {
            nameUnanswered.current = () => resolve(ended(null));
            showDialog({
              kind: "question",
              question: outcome.question,
              run: async (answers) => {
                // (Answered: until it is renamed there is nothing to ask.)
                nameAsked.current = keptOpen.current = null;
                const answer = await rename(answers);
                if (answer.kind !== "done") asks();
                return answer;
              },
              onClosed: (answered) => {
                nameAsked.current = null;
                if (answered?.kind === "done" && toText) pageNext.current = true;
                else aboveNext.current = false;
                resolve(ended(null, answered?.kind === "done"));
              },
            });
          });
        case "done":
          if (outcome.note) setOpsNote(outcome.note);
          if (toText) goOnInPage(false, manager.getSnapshot().path === putAt.current);
          else revealed.current = null;
          return ended(null, true);
        case "dropped":
          return ended(null);
      }
    },
    [ops, readOnly, showDialog, typingAhead, goOnInPage, manager],
  );

  // One ⌘Z in the text takes back a rename once nothing newer is left to undo, and
  // ⇧⌘Z makes it again: a title changed by a slip is as easy to get back as a word.
  // (The page was opened anew with its new name, so what is undone first was typed
  // after it.) Only while the renamed page stays open.
  useEffect(() => {
    const { back, again } = renames.current;
    if (openPath !== null && back?.page !== openPath && again?.page !== openPath) renames.current = { back: null, again: null };
  }, [openPath]);
  const takeRenameBack = useCallback(
    async (undo: RenameUndo, way: "undo" | "redo") => {
      if (takingBack.current) return;
      takingBack.current = true;
      setOpsNote(null);
      const asked = opening.current;
      const shown = dialogsShown.current;
      const run = async (answers: Answers) => {
        undoing.current = way === "undo";
        try {
          return await ops.undoRename(undo, answers);
        } finally {
          undoing.current = false;
        }
      };
      const outcome = await typingAhead(() => run({}), undo.page).finally(() => {
        takingBack.current = false;
      });
      if (opening.current !== asked || outcome.kind === "dropped") return;
      if (outcome.kind === "failed") setOpsNote(`The page isn't called “${undo.title}” again. ${outcome.message}`);
      else if (outcome.kind === "done") {
        goOnInPage(false, true);
        // (The title says it, where it can be seen.)
        const title = document.querySelector(".page-title")?.getBoundingClientRect();
        const pane = document.querySelector(".editor-pane")?.getBoundingClientRect();
        const isSeen = title !== undefined && pane !== undefined && title.bottom > pane.top;
        setOpsNote(outcome.note ?? (isSeen ? null : `The page is called “${undo.title}” again.`));
      } else if (dialogsShown.current === shown) {
        showDialog({ kind: "question", question: outcome.question, run, onClosed: (ended) => ended?.kind === "done" && (pageNext.current = true) });
      }
    },
    [ops, typingAhead, goOnInPage, showDialog],
  );
  useEffect(() => {
    if (!workspace || readOnly) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const way = pressed(e, "undo") ? "undo" : pressed(e, "redo") ? "redo" : null;
      const undo = way && (way === "undo" ? renames.current.back : renames.current.again);
      if (!undo || e.repeat || dialogIsUp() || isReviewing.current || (undo.page !== manager.getSnapshot().path && !takingBack.current) || manager.session?.has(way)) return;
      // (Something typed since: there is nothing to make again, as with any redo.)
      if (way === "redo" && manager.session?.has("undo")) return;
      const at = e.target instanceof Element ? e.target : null;
      if (at !== document.body && !(at?.closest(".ProseMirror") && !at.closest("input, textarea, .cm-editor"))) return;
      e.preventDefault();
      e.stopPropagation();
      void takeRenameBack(undo, way!);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [workspace, readOnly, manager, takeRenameBack]);

  // F2 renames the page the person is at, where its name stands: the title takes the
  // keyboard, all of it selected. (The row of another page in the sidebar has its own
  // F2, with the same Rename… as in its menu: that page's title isn't on the screen.)
  useEffect(() => {
    if (!workspace || readOnly) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!pressed(e, "rename") || dialogIsUp() || isReviewing.current || panel.current) return;
      const open = manager.getSnapshot().path;
      const row = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-row-id]")?.dataset.rowId : undefined;
      if (open === null || (row !== undefined && row !== open)) return;
      e.preventDefault();
      e.stopPropagation();
      putSidebarAway();
      titleField.current?.edit();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [workspace, readOnly, manager, putSidebarAway]);

  // The window's shortcuts and the menus' items for them.
  const [once] = useState(oncePerPress);
  const sidebarRef = useRef<SidebarHandle>(null);
  /** The tree, until the person asks for another; never changed by the app. */
  const [sidebarView, setSidebarView] = useState<SidebarViewName>("pages");
  // (In Settings the dialog says it.)
  const sayNotKept = (choice: Promise<string | null>) => void choice.then((why) => why !== null && setOpsNote(notKept(why)));
  const sizeText = (command: "text-larger" | "text-smaller" | "text-normal") =>
    sayNotKept(chooseTextSize(command === "text-normal" ? NORMAL_SIZE : nextSize(textSize, command === "text-larger" ? 1 : -1)));
  /** Copy as Markdown: what is selected on the page, else all of it. */
  const copyMarkdown = async () => {
    // (A field, a caption or the title, has the keyboard: what is selected in it, or nothing.)
    const at = document.activeElement;
    const field = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement ? at.value.slice(at.selectionStart ?? 0, at.selectionEnd ?? 0) : at?.matches('[role="textbox"]:not(.ProseMirror)') ? (document.getSelection()?.toString() ?? "") : null;
    if (field === "") return;
    const copied = field === null ? manager.session?.markdownToCopy() : { text: field, whole: false };
    if (!copied) return;
    try {
      await writeClipboard(copied.text);
      if (copied.whole) setOpsNote("The whole page is copied as Markdown.");
    } catch (e) {
      setOpsNote(`Nothing was copied. ${describeError(e)}`);
    }
  };
  /** Print…: the open page, through the system's own panel. */
  const printOpenPage = () => {
    if (openPath === null) return showDialog({ kind: "message", title: "Print", message: "Open a page first: this prints the page that is open." });
    // (What is seen isn't what would be printed.)
    if (isReviewing.current) return setOpsNote("Go back to the page to print it: what agents propose isn't printed.");
    if (loading) return;
    const asked = opening.current;
    void printPage(pageTitle ?? "").catch((e) => opening.current === asked && setOpsNote(`Nothing was printed. ${describeError(e)}`));
  };
  const showView = (view: SidebarViewName) => {
    flushSync(() => {
      sidebar.show();
      setSidebarView(view);
    });
    sidebarRef.current?.focus();
  };
  const runWindowCommand = (command: WindowCommand, route: "key" | "menu") => {
    if (!once(command, route) || dialogIsUp()) return;
    if (command === "settings" || command === "shortcuts") return showDialog({ kind: command });
    if (command === "text-larger" || command === "text-smaller" || command === "text-normal") return sizeText(command);
    // (The welcome screen has nothing else.)
    if (!workspace) return;
    if (command === "sidebar") sidebar.toggle();
    else if (command === "print") printOpenPage();
    // (Over the page, what agents propose is no page to copy.)
    else if (command === "copy-markdown") void (isReviewing.current || copyMarkdown());
    else if (command === "pages" || command === "contents" || command === "tasks") showView(command);
    else if (!readOnly) {
      // In the notebook's own «Вхідні» or Inbox, when it has one; else next to the page
      // the person is at: the row that has the keyboard, or the open page. (The
      // sidebar's + is the top level's, and a row's menu makes one there.)
      const inbox = inboxOf(tree);
      if (inbox?.pagePath) return createAt({ page: inbox.pagePath }, `New page in “${inbox.title}”`);
      const at = document.activeElement?.closest<HTMLElement>("[data-row-id]")?.dataset.rowId ?? openPath;
      const parent = at === null ? null : (pageLevel(tree, at)?.parent ?? null);
      if (parent?.folderPath) createAt({ folder: parent.folderPath }, `New page in “${parent.title}”`);
      else createAt("top", "New page");
    }
  };
  const windowCommand = useRef(runWindowCommand);
  useEffect(() => {
    windowCommand.current = runWindowCommand;
  });
  useEffect(() => {
    if (workspace === undefined) return;
    // Before the editor, as for the search's.
    const onKeyDown = (e: KeyboardEvent) => {
      const command = windowKey(e);
      if (!command || (workspace === null && !WITHOUT_FOLDER.has(command))) return;
      e.preventDefault();
      e.stopPropagation();
      // (Held down, the text goes on growing.)
      if (!e.repeat || command === "text-larger" || command === "text-smaller") windowCommand.current(command, "key");
    };
    window.addEventListener("keydown", onKeyDown, true);
    const unlisten = inTauri()
      ? listen<string>(MENU_EVENT, (event) => {
          if (isWindowCommand(event.payload)) windowCommand.current(event.payload, "menu");
        })
      : null;
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      void unlisten?.then((stop) => stop());
    };
  }, [workspace]);

  // Over the page, the sidebar is there to choose from: it goes once a page is
  // chosen, with Escape, or with a click beside it.
  useEffect(() => putSidebarAway(), [openPath, putSidebarAway]);
  const { over: sidebarOver, shown: sidebarShown } = sidebar;
  // Rows don't scroll while it is hidden: the open page's comes into view with it.
  useEffect(() => {
    if (sidebarShown) setShowRow(manager.getSnapshot().path);
  }, [manager, sidebarShown]);
  useEffect(() => {
    if (!sidebarOver) return;
    const onPointer = (e: PointerEvent) => {
      // (Its own button toggles it.)
      if (e.target instanceof Element && !e.target.closest(".sidebar, .sidebar-button, .dialog-backdrop")) putSidebarAway();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || dialogIsUp() || document.querySelector(".row-menu-popup, .row-dragging")) return;
      e.preventDefault();
      e.stopPropagation();
      putSidebarAway();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [sidebarOver, putSidebarAway]);

  const rowAction = useCallback(
    async (action: RowAction, node: PageNode, siblings: readonly PageNode[]) => {
      if (readOnly) return;
      const page = node.pagePath;
      switch (action) {
        case "newSubpage":
          if (page) createAt({ page }, `New subpage in “${toldApart(node)}”`);
          else if (node.folderPath) createAt({ folder: node.folderPath }, `New page in “${toldApart(node)}”`);
          return;
        case "rename":
          if (!page) return;
          showDialog({
            kind: "name",
            title: `Rename “${toldApart(node)}”`,
            confirmLabel: "Rename",
            initial: node.title,
            // A name left as it was asks for nothing, whatever the rules would
            // make of it (FORMAT "File names"); the note's button does that.
            run: (name, answers) => (name.trim().normalize("NFC") === node.title.normalize("NFC") ? Promise.resolve({ kind: "done" }) : ops.rename(page, name, answers)),
          });
          return;
        case "versions":
          if (page) void showVersions(page);
          return;
        case "icon":
          if (page) showDialog({ kind: "icon", page, title: toldApart(node), has: icons.has(page), section: tree.includes(node) });
          return;
        case "duplicate": {
          if (!page) return;
          setOpsNote(null);
          putAt.current = null;
          const asked = opening.current;
          const shown = dialogsShown.current;
          const askedAt = performance.now();
          const run = (answers: Answers) => ops.duplicate(page, answers);
          const outcome = await run({});
          if (opening.current !== asked) return;
          if (outcome.kind === "ask" && dialogsShown.current === shown) {
            showDialog({ kind: "question", question: outcome.question, run, onClosed: (ended) => ended?.kind === "done" && (editNext.current = true) });
          } else if (outcome.kind === "ask") {
            setOpsNote(`“${toldApart(node)}” wasn't duplicated: another dialog was opened meanwhile. Choose Duplicate again.`);
          } else if (outcome.kind === "failed") {
            sayMessage(`“${toldApart(node)}” wasn't duplicated`, outcome.message, askedAt);
          } else if (outcome.kind === "done") {
            if (outcome.note) setOpsNote(outcome.note);
            // The copy is open, its name ready to be typed over. (Not when the
            // person went on elsewhere: usePageOps left them there.)
            revealed.current = null;
            if (manager.getSnapshot().path === putAt.current && !dialogIsUp()) titleField.current?.edit();
          }
          return;
        }
        case "move":
          if (page) showDialog({ kind: "move", node });
          return;
        case "join":
          showDialog({ kind: "join", folder: node, pages: joinablePages(siblings) });
          return;
        case "delete": {
          const target = page ? { page } : node.folderPath ? { folder: node.folderPath } : null;
          if (!target) return;
          // FORMAT "Trash": asked first only when pages link in or
          // something goes along; otherwise it just goes.
          setOpsNote(null);
          const asked = opening.current;
          const shown = dialogsShown.current;
          const askedAt = performance.now();
          const outcome = await ops.remove(target, toldApart(node));
          if (opening.current !== asked) return;
          // A dialog opened while the delete was looked at stays: its
          // question isn't put over it.
          if (outcome.kind === "ask" && dialogsShown.current !== shown) {
            setOpsNote(`“${toldApart(node)}” wasn't deleted: another dialog was opened meanwhile. Choose Move to Trash again.`);
            return;
          }
          if (outcome.kind === "ask") {
            showDialog({ kind: "question", question: outcome.question, run: (answers) => ops.remove(target, toldApart(node), answers) });
          } else if (outcome.kind === "failed") {
            sayMessage(`“${toldApart(node)}” wasn't deleted`, outcome.message, askedAt);
          } else if (outcome.kind === "done" && outcome.note) {
            setOpsNote(outcome.note);
          }
          return;
        }
      }
    },
    [manager, ops, readOnly, createAt, showDialog, showVersions, sayMessage, icons, tree],
  );

  // A row dragged among its siblings. What stops it is said: FORMAT, reordering
  // isn't available where `order:` can't be used, and nothing else shows why.
  const reorderRow = useCallback(
    async (parent: PageNode | null, moved: PageNode, before: PageNode | null) => {
      if (readOnly) return;
      setOpsNote(null);
      const asked = opening.current;
      const shown = dialogsShown.current;
      const askedAt = performance.now();
      const outcome = await ops.reorder(parent?.pagePath ? { page: parent.pagePath } : "top", rowName(moved), before && rowName(before));
      if (opening.current !== asked || outcome.kind !== "failed") return;
      // A dialog opened meanwhile stays: this isn't put over it.
      if (dialogsShown.current !== shown) setOpsNote(`The order wasn't changed. ${outcome.message}`);
      else sayMessage("The order wasn't changed", outcome.message, askedAt);
    },
    [ops, readOnly, sayMessage],
  );

  // A page dragged onto another one: the same move as Move to…, with the same
  // questions.
  /** Moves a page, and remembers where to: Move to… offers those places first. */
  const movePage = useCallback(
    async (page: string, place: Place, answers: Answers) => {
      const outcome = await ops.move(page, place, answers);
      if (outcome.kind === "done") used.into(place === "top" ? "" : "page" in place ? place.page : place.folder);
      return outcome;
    },
    [ops, used],
  );
  const moveInto = useCallback(
    async (moved: PageNode, target: PageNode | null) => {
      const page = moved.pagePath;
      if (readOnly || page === null) return;
      setOpsNote(null);
      const place: Place = target === null ? "top" : target.pagePath !== null ? { page: target.pagePath } : { folder: target.folderPath ?? target.id };
      const asked = opening.current;
      const shown = dialogsShown.current;
      const askedAt = performance.now();
      const run = (answers: Answers) => movePage(page, place, answers);
      const outcome = await run({});
      if (opening.current !== asked || outcome.kind === "dropped") return;
      if (outcome.kind === "done") {
        // (Nothing in the sidebar had the keyboard.)
        revealed.current = null;
        if (outcome.note) setOpsNote(outcome.note);
      } else if (dialogsShown.current !== shown) {
        // A dialog opened meanwhile stays: this isn't put over it.
        setOpsNote(`“${moved.title}” wasn't moved${outcome.kind === "failed" ? `. ${outcome.message}` : ": another dialog was opened meanwhile."}`);
      } else if (outcome.kind === "ask") showDialog({ kind: "question", question: outcome.question, run });
      else sayMessage(`“${moved.title}” wasn't moved`, outcome.message, askedAt);
    },
    [movePage, readOnly, showDialog, sayMessage],
  );

  // What stands over the page's text, and the window's colour. (`manager.index` is
  // a new one with every listing.)
  const head = usePageHead({
    path: openPath,
    title: pageTitle,
    frontmatter: openFrontmatter,
    loading,
    tree,
    icons,
    covers,
    index: manager.index,
    held: renaming !== null || away,
  });
  useSectionHue(head.hue);
  useWindowColour(look, head.hue);
  const hues = useSectionHues(tree, icons);
  /** Whether the app may write the open page's properties at all, and whether
   * they have an `icon:`, also one that shows as nothing. */
  const [settable, hasIcon] = useMemo(() => {
    const read = readFrontmatter(openFrontmatter);
    return [read.kind === "none" || read.kind === "settings", read.kind === "settings" && read.settings.has("icon")];
  }, [openFrontmatter]);

  // FORMAT "Names that aren't portable": the open page's note. By the sidebar's
  // listing (`tree` follows it), and not in a read-only workspace.
  const portable = useMemo(
    () => (openPath && !readOnly ? portableRename(manager.index, openPath) : null),
    [manager, openPath, readOnly, tree],
  );

  // What stopped the last try is said only while it holds: not once the person
  // has left the page, a new listing has changed what the note says of the name
  // (a name freed again gets its button, with no old error), or the edits that
  // couldn't be saved are saved or dropped.
  const tryRunning = portableTry?.busy ?? false;
  useEffect(() => {
    setPortableTry((last) => (last && !last.busy && last.page !== openPath ? null : last));
  }, [openPath, tryRunning]);
  const blocked = portable?.blocked ?? null;
  useEffect(() => {
    setPortableTry((last) => (last?.busy ? last : null));
  }, [blocked]);
  const unsaved = snapshot.unsaved;
  useEffect(() => {
    if (!unsaved) setPortableTry((last) => (last?.unsaved ? null : last));
  }, [unsaved]);

  // Its button: the rename the sidebar offers, with the page's own file name as
  // what is typed, so `title:` keeps it. What stops it stays with the note.
  const renamePortably = useCallback(
    async (page: string) => {
      if (readOnly) return;
      setOpsNote(null);
      setPortableTry({ page, busy: true, problem: null });
      const asked = opening.current;
      const shown = dialogsShown.current;
      const typed = fileNameOf(page);
      const outcome = await ops.rename(page, typed);
      if (opening.current !== asked) return;
      setPortableTry(outcome.kind === "failed" ? { page, busy: false, problem: outcome.message, unsaved: manager.getSnapshot().unsaved } : null);
      switch (outcome.kind) {
        case "failed":
          // A name taken since the last listing: the note says so from now on.
          void refreshTree();
          return;
        case "ask":
          // A dialog opened meanwhile stays: its question isn't put over it.
          if (dialogsShown.current === shown) showDialog({ kind: "question", question: outcome.question, run: (answers) => ops.rename(page, typed, answers) });
          else setPortableTry({ page, busy: false, problem: "It wasn't renamed: another dialog was opened meanwhile. Choose Rename again." });
          return;
        case "done":
          if (outcome.note) setOpsNote(outcome.note);
          focusRevealedRow();
          return;
      }
    },
    [manager, ops, readOnly, refreshTree, showDialog, focusRevealedRow],
  );

  // What a page's cards ask of the app: FORMAT "Trash", a missing card offers
  // Restore when `.trash/` has its page.
  useEffect(() => {
    manager.setActions({
      canRestore: async (page, link) => trashEventFor(await ops.listTrash(), page, link) !== null,
      restore: async (page, link) => {
        const asked = opening.current;
        const shown = dialogsShown.current;
        const askedAt = performance.now();
        // A dialog opened while the trash was looked at stays: what comes of
        // this isn't put over it (a rename half typed, say).
        const say = (next: DialogState, note: string) => {
          if (dialogsShown.current === shown && !(next.kind === "message" && typedSince(askedAt))) showDialog(next);
          else setOpsNote(note);
        };
        const event = trashEventFor(await ops.listTrash(), page, link);
        if (opening.current !== asked) return;
        if (!event) {
          say({ kind: "message", title: "It can't be restored", message: "It isn't in the Trash any more." }, "It can't be restored: it isn't in the Trash any more.");
          return;
        }
        const outcome = await ops.restore(event);
        if (opening.current !== asked) return;
        if (outcome.kind === "ask") {
          say(
            { kind: "question", question: outcome.question, run: (answers) => ops.restore(event, answers) },
            "It wasn't restored: another dialog was opened meanwhile. Choose Restore again.",
          );
        } else if (outcome.kind === "failed") {
          say({ kind: "message", title: "It wasn't restored", message: outcome.message }, `It wasn't restored. ${outcome.message}`);
        } else if (outcome.kind === "done") {
          // (“… is in the Trash now” isn't true any more.)
          setOpsNote(outcome.note ?? null);
        }
      },
      createPage: async (path) => {
        const asked = opening.current;
        const shown = dialogsShown.current;
        const askedAt = performance.now();
        const dir = pageDir(path);
        const from = manager.getSnapshot().path;
        const run = (answers: Answers) => ops.create(dir === "" ? "top" : { folder: dir }, fileNameOf(path), answers);
        const outcome = await typingAhead(() => run({}));
        if (opening.current !== asked) return;
        // A dialog opened meanwhile stays: what comes of this isn't put over it.
        if (outcome.kind === "done") {
          if (outcome.note) setOpsNote(outcome.note);
          goOnInPage(true, manager.getSnapshot().path !== from);
        } else if (dialogsShown.current !== shown) setOpsNote("The page wasn't made: another dialog was opened meanwhile.");
        else if (outcome.kind === "ask") {
          showDialog({ kind: "question", question: outcome.question, run, onClosed: (ended) => ended?.kind === "done" && (pageNext.current = true) });
        } else if (outcome.kind === "failed") sayMessage("The page wasn't made", outcome.message, askedAt);
      },
      createSubpage: (page) =>
        new Promise((resolve) => {
          showDialog({
            kind: "name",
            title: `New subpage in “${openTitle.current ?? fileNameOf(page)}”`,
            confirmLabel: "Create",
            initial: "",
            run: (name, answers) => ops.createSubpage(page, name, answers),
            onClosed: (outcome) => resolve(outcome?.kind === "done" ? (outcome.created ?? null) : null),
          });
        }),
    });
  }, [manager, ops, showDialog, sayMessage, typingAhead, goOnInPage]);

  /** The folder panel is up, or on its way: a second click asks for no other. */
  const choosing = useRef(false);
  const changeWorkspace = useCallback(async () => {
    if (choosing.current) return;
    choosing.current = true;
    // Nothing opens a page of this folder from here on: a page operation under
    // way opens at its end the page it closed for itself, which would be left in
    // an editor element that is gone once the folder changes (a page with a
    // title and nothing to click).
    const release = manager.hold();
    let nothingPicked = false;
    try {
      // Save and close the open page first: its path belongs to the old folder.
      if (!(await manager.closeCurrent())) return;
      // Once a folder is picked, Rust takes nothing about this one any more.
      await flushPlace();
      let picked: string | null;
      try {
        picked = await chooseWorkspace();
      } catch (e) {
        nothingPicked = true;
        setTreeError(describeError(e));
        return;
      }
      if (!picked) {
        nothingPicked = true;
        return;
      }
      // Rust has the picked folder open from here on, the same one again too.
      // Nothing the old one showed (its question, rows, recovery copies) is
      // left to act on, and as at launch, the picked one is shown only once
      // its format is known; then the effects list it.
      opening.current++;
      stopPlace();
      folds.stop();
      manager.setListing([]);
      // Back and Forward held the old folder's pages.
      manager.clearHistory();
      renames.current = { back: null, again: null };
      setDialog(null);
      setSearching(false);
      setFinding(false);
      setReviewing(null);
      setOpsNote(null);
      setPortableTry(null);
      setAway(false);
      setRenaming(null);
      setWorkspace(undefined);
      setTree([]);
      setListed(false);
      setTreeError(null);
      setIgnoreNote([]);
      setExpanded(new Set());
      shownPage.current = null;
      setRecoveries([]);
      setRecoveryError(null);
      setKeptJournal(null);
      setFormat(null);
      setFormatError(null);
      setFormatBusy(false);
      setVault(null);
      const [state, left, folded] = await Promise.all([loadFormat(), readPlace(), readFolds()]);
      setFormat(state);
      goBackTo(picked, left, folded);
      setWorkspace(picked);
    } finally {
      choosing.current = false;
      release();
      // The folder stays: the person is where they were.
      if (nothingPicked) void manager.reopenHeld();
    }
  }, [manager, loadFormat, goBackTo, stopPlace, flushPlace, folds]);

  /** What the search panel offers by name (lib/commands.ts), of what can be
   * done now. */
  const commands = (): CommandId[] => {
    const node = openPath === null ? null : pageNode(tree, openPath);
    return [
      ...(readOnly ? [] : (["new-page", ...(node ? ["new-subpage", "rename", "duplicate", "move"] as const : [])] as const)),
      ...(proposals.listed?.proposals.some(({ state }) => state === "waiting" || state === "outdated") ? (["proposals"] as const) : []),
      ...(openPath === null || reviewing !== null ? [] : (["find", ...(readOnly ? [] : (["replace"] as const)), "versions", "copy-markdown", "print"] as const)),
      // (Both: macOS may have the other one in the morning.)
      "dark-appearance",
      "light-appearance",
      ...(appearance === null ? [] : (["system-appearance"] as const)),
      ...LOOKS.filter(({ id }) => id !== look).map(({ id }) => `${id}-look` as const),
      "text-larger",
      "text-smaller",
      ...(textSize === NORMAL_SIZE ? [] : (["text-normal"] as const)),
      pageWidth === "wide" ? "normal-page" : "wide-page",
      "settings",
      "shortcuts",
      "tasks",
      "sidebar",
      ...(readOnly ? [] : (["trash", "empty-trash", "unused-files"] as const)),
      "change-folder",
    ];
  };
  const runFromSearch = ({ id, rest }: Command) => {
    const node = openPath === null ? null : pageNode(tree, openPath);
    // First, so the keyboard is back where it was.
    closeSearch();
    const appearances = { "dark-appearance": "dark", "light-appearance": "light", "system-appearance": null } as const;
    switch (id) {
      case "new-page":
        return createAt("top", "New page", rest);
      case "new-subpage":
        return node?.pagePath ? createAt({ page: node.pagePath }, `New subpage in “${toldApart(node)}”`, rest) : undefined;
      case "rename":
      case "duplicate":
      case "move":
        return node ? void rowAction(id, node, []) : undefined;
      case "sidebar":
        return sidebar.toggle();
      case "tasks":
        return showView(id);
      case "proposals":
        return openReview(null);
      case "find":
        return runSearchKey("find");
      case "replace":
        return runSearchKey("replace");
      case "versions":
        return void showVersions(openPath);
      case "dark-appearance":
      case "light-appearance":
      case "system-appearance":
        return sayNotKept(chooseLightOrDark(appearances[id]));
      case "raised-look":
        return sayNotKept(chooseLook("raised"));
      case "plain-look":
        return sayNotKept(chooseLook("plain"));
      case "colour-look":
        return sayNotKept(chooseLook("colour"));
      case "copy-markdown":
        return void copyMarkdown();
      case "print":
        return printOpenPage();
      case "wide-page":
        return sayNotKept(choosePageWidth("wide"));
      case "normal-page":
        return sayNotKept(choosePageWidth("normal"));
      case "text-larger":
      case "text-smaller":
      case "text-normal":
        return sizeText(id);
      case "settings":
      case "shortcuts":
        return showDialog({ kind: id });
      case "trash":
        return showDialog({ kind: "trash" });
      case "empty-trash":
      case "unused-files":
        return void runCommand(id);
      case "change-folder":
        return void changeWorkspace();
    }
  };

  if (workspace === undefined || look === null) return <div className="app loading" />;

  const settings = dialog?.kind === "settings" && (
    <SettingsDialog
      key={dialogId}
      look={look}
      onLook={(next) => void chooseLook(next)}
      appearance={appearance}
      onAppearance={(next) => void chooseLightOrDark(next)}
      size={textSize}
      onSize={(next) => void chooseTextSize(next)}
      width={pageWidth}
      onWidth={(next) => void choosePageWidth(next)}
      behind={glass.there}
      glass={glass.kind}
      onGlass={(next) => void glass.choose(next)}
      problem={lookProblem ?? appearanceProblem ?? textSizeProblem ?? pageWidthProblem ?? glass.problem}
      hue={head.hue}
      onClose={() => setDialog(null)}
    />
  );

  const shortcuts = dialog?.kind === "shortcuts" && <ShortcutsDialog key={dialogId} onClose={() => setDialog(null)} />;

  if (workspace === null) {
    return (
      <div className="app welcome">
        <div className="welcome-card">
          <h1>
            <span className="unseen">Relievo</span>
            <Wordmark />
          </h1>
          <p>Your notes stay plain .md files in a folder you choose. Starting fresh? Make a new, empty folder in the next window.</p>
          <button type="button" className="primary" onClick={() => void changeWorkspace()}>
            Choose folder…
          </button>
          {treeError && <p className="error">{treeError}</p>}
        </div>
        {settings}
        {shortcuts}
      </div>
    );
  }

  const { sidebarWidth } = sidebar.kept;
  const openBacklink = async (page: string, at: { line: string; shown: string } | null) => {
    // (By the words of its line: a link may be called anything.)
    await manager.openFound(page, at?.line ?? null, at?.shown.split(/\s+/).slice(0, 8).join(" ") ?? "");
  };
  const unfinished = keptJournal && (
    <JournalBanner
      text={journalNoteText(keptJournal.note)}
      busy={keptJournal.busy}
      error={keptJournal.error}
      readOnly={readOnly}
      onRetry={() => void retryKeptJournal(workspace)}
      // (What another copy is at isn't this one's to leave.)
      onLeave={keptJournal.note.inUse ? null : () => void leaveKeptJournal(workspace, keptJournal.note)}
    />
  );

  return (
    <div className="app" style={sidebarWidth === null ? undefined : ({ "--sidebar": `min(${sidebarWidth}px, 50vw)` } as React.CSSProperties)}>
      <Sidebar
        ref={sidebarRef}
        icons={icons}
        hues={hues}
        onSettings={() => showDialog({ kind: "settings" })}
        onLeave={() => manager.focus()}
        show={showRow}
        onShown={rowShown}
        onMoveInto={(moved, target) => void moveInto(moved, target)}
        shown={sidebar.shown}
        over={sidebar.over}
        onHide={putSidebarAway}
        view={sidebarView}
        onView={setSidebarView}
        contents={
          openPath && (
            <SidebarContents
              manager={manager}
              row={pageNode(tree, openPath)}
              icons={icons}
              onOpen={(page) => void open(page, false)}
              onWent={() => {
                setReviewing(null);
                putSidebarAway();
              }}
              onLeave={() => manager.focus()}
            />
          )
        }
        tasks={
          <SidebarTasks
            key={workspace}
            manager={manager}
            tree={tree}
            shown={sidebar.shown}
            page={openPath}
            saved={!snapshot.unsaved}
            readOnly={readOnly}
            listings={listings}
            onOpen={(page) => void open(page, false)}
            onTask={(page, task, nth, go) => {
              setReviewing(null);
              putSidebarAway();
              if (go) go();
              else void manager.openTask(page, task, nth);
            }}
            onRefused={(page, why) => setOpsNote(why === null ? `Nothing was ticked: “${pageNode(tree, page)?.title ?? page}” has changed since.` : `Nothing was ticked. ${why}`)}
            onLeave={() => manager.focus()}
          />
        }
        width={sidebarWidth}
        onWidth={sidebar.setWidth}
        workspaceName={folderName(workspace)}
        tree={tree}
        listed={listed}
        error={treeError}
        activePath={snapshot.path}
        expanded={expanded}
        readOnly={readOnly}
        note={opsNote}
        standing={ignoreNote}
        working={working && !dialog}
        onToggle={toggle}
        onOpen={open}
        onRefresh={() => {
          void refreshTree();
          void manager.lookOutside();
        }}
        onSearch={openSearch}
        onChangeWorkspace={() => void changeWorkspace()}
        onNewPage={() => !readOnly && createAt("top", "New page")}
        onAction={(action, node, siblings) => void rowAction(action, node, siblings)}
        onReorder={(parent, moved, before) => void reorderRow(parent, moved, before)}
        onTrash={() => !readOnly && showDialog({ kind: "trash" })}
        waiting={{ count: proposals.count, pages: proposals.waiting, onOpen: () => openReview(null) }}
      />
      <div className="pane-room">
      <EditorPane
        covered={reviewing !== null}
        sign={
          openPath && (
            <PageSign
              waiting={proposals.waiting.get(openPath) ?? []}
              outdated={proposals.listed?.proposals.filter((one) => one.page === openPath && one.state === "outdated").length ?? 0}
              onOpen={() => openReview(openPath)}
            />
          )
        }
        navSign={!sidebar.shown && proposals.count > 0 && <NavSign count={proposals.count} onOpen={() => openReview(null)} />}
        manager={manager}
        snapshot={snapshot}
        head={renaming === null || openPath ? head : { ...head, title: renaming, waiting: false }}
        titleRef={titleField}
        onRename={renameTitle}
        onIcon={openPath && !readOnly && settable ? () => showDialog({ kind: "icon", page: openPath, title: pageTitle ?? "", has: hasIcon, section: tree.some((node) => node.pagePath === openPath) }) : undefined}
        onCloseKeepingCopy={() => void closeKeepingCopy()}
        returning={kept.returning}
        below={!loading && <Backlinks here={backlinks} apart={apart} icons={icons} open={backlinksOpen} onToggle={setBacklinksOpen} onOpen={(page, at) => void openBacklink(page, at)} />}
        sidebar={sidebar}
        empty={listed && !treeError && tree.length === 0 ? { newPage: readOnly ? undefined : () => createAt("top", "New page") } : null}
        // A refused page operation says that what waits is there. (In a read-only
        // workspace nothing can be done about it, so it doesn't stay in view.)
        pinned={!readOnly && unfinished}
        notice={
          portable &&
          openPath && (
            <PortableNameNote
              fileName={fileNameOf(openPath)}
              rename={portable}
              busy={portableTry?.page === openPath && portableTry.busy}
              problem={portableTry?.page === openPath ? portableTry.problem : null}
              onRename={() => void renamePortably(openPath)}
            />
          )
        }
        top={
          <>
            {readOnly && unfinished}
            <RecoveryBanner
              items={recoveries}
              error={recoveryError}
              readOnly={readOnly}
              busy={recoveryBusy}
              onRestore={(item) => void withCopy(() => restore(item))}
              onTrash={(item) => void withCopy(() => trashRecovered(item))}
            />
          </>
        }
        hints={
          <>
            {vault && <VaultBanner vault={vault} onDismiss={() => dismissVault(workspace)} />}
            <FormatBanner
              format={format?.info ?? null}
              ask={format?.ask ?? false}
              busy={formatBusy}
              error={formatError}
              onYes={() => void markWorkspace(workspace)}
              onNo={() => void answerNo(workspace)}
            />
          </>
        }
      />
      {reviewing && (
        <ProposalsPane
          workspace={workspace}
          proposals={proposals}
          page={reviewing.page}
          save={saveAll}
          decisions={decisions}
          readOnly={readOnly}
          unfinished={unfinished}
          titleOf={(page) => {
            const node = pageNode(tree, page);
            return node && toldApart(node);
          }}
          markOf={(page) => pageNode(tree, page)?.mark}
          within={(page) => ancestorIds(tree, page).map((id) => pageLevel(tree, id)!.node.title)}
          confirm={confirmRejects}
          onOpenPage={(page) => void open(page, true)}
          onClose={closeReview}
        />
      )}
      </div>
      {!sidebar.shown && <NotesWithoutSidebar error={treeError} note={opsNote} working={working && !dialog && !reviewing} onDismiss={() => setOpsNote(null)} />}
      {finding && openPath && (
        <FindBar
          ref={findBar}
          manager={manager}
          ready={!loading}
          last={lastFind.current}
          onTyped={(typed) => {
            lastFind.current = typed;
          }}
          replacing={finding === "replace"}
          lastPut={lastPut.current}
          onPut={(text) => {
            lastPut.current = text;
          }}
          canReplace={!readOnly}
          onClose={() => setFinding(false)}
        />
      )}
      {searching && (
        <SearchPanel
          ref={panel}
          pages={manager.pages}
          tree={tree}
          recent={manager.recent}
          used={used.now()}
          openPath={openPath ?? (working ? here.current : null)}
          openTitle={pageTitle}
          commands={commands()}
          search={searchPages}
          onCommand={runFromSearch}
          onOpen={(found) => void openFound(found)}
          onClose={closeSearch}
        />
      )}
      {settings}
      {shortcuts}
      {dialog?.kind === "name" && (
        <NameDialog
          key={dialogId}
          title={dialog.title}
          confirmLabel={dialog.confirmLabel}
          initial={dialog.initial}
          run={dialog.run}
          onClose={(outcome) => {
            dialog.onClosed?.(outcome);
            dialogClosed(outcome);
          }}
        />
      )}
      {dialog?.kind === "icon" && (
        <IconDialog key={dialogId} title={`Icon for “${dialog.title}”`} has={dialog.has} section={dialog.section} run={(icon) => ops.setIcon(dialog.page, icon)} onClose={dialogClosed} />
      )}
      {dialog?.kind === "move" && (
        <MoveDialog
          key={dialogId}
          node={dialog.node}
          tree={tree}
          last={used.lastInto()}
          run={(place, answers) => movePage(dialog.node.pagePath ?? "", place, answers)}
          onClose={dialogClosed}
        />
      )}
      {dialog?.kind === "join" && (
        <JoinDialog
          key={dialogId}
          folder={dialog.folder}
          pages={dialog.pages}
          run={(page, answers) => ops.join(dialog.folder.folderPath ?? dialog.folder.id, page, answers)}
          onClose={dialogClosed}
        />
      )}
      {dialog?.kind === "question" && (
        <QuestionDialog
          key={dialogId}
          question={dialog.question}
          run={dialog.run}
          onClose={(outcome) => {
            dialog.onClosed?.(outcome);
            dialogClosed(outcome);
          }}
        />
      )}
      {dialog?.kind === "message" && (
        <MessageDialog key={dialogId} title={dialog.title} message={dialog.message} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "trash" && (
        <TrashDialog
          key={dialogId}
          list={ops.listTrash}
          restore={ops.restore}
          onEmpty={() => void runCommand("empty-trash")}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "versions" && (
        <VersionsDialog
          key={dialogId}
          manager={manager}
          title={toldApart({ title: pageTitle ?? "", mark: openPath ? apart.get(openPath)?.mark : undefined })}
          onKeep={keepsNone && workspace ? () => markWorkspace(workspace) : undefined}
          onClose={closeVersions}
          onTakenBack={(note) => {
            // The page has the keyboard, for ⌘Z.
            pageNext.current = true;
            manager.say(note);
          }}
        />
      )}
    </div>
  );
}
