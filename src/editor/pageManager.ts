// Owns the editor area: which page is open, switching pages (saving the old
// one first), back and forward through the pages opened, what a clicked link
// opens, and saving everything before the window closes or the app quits.

import type { FoldKeeper } from "../lib/keptFolds";
import { openUrl } from "@tauri-apps/plugin-opener";
import { describeError, isFsError, type OpenPage, type PageStore, type PageWrite } from "../lib/api";
import { workspaceIndex, type WorkspaceIndex } from "../lib/linkResolver";
import { mapPath, type Move } from "../lib/linkRewrite";
import { pageLookup, type PageLookup } from "../lib/links";
import { pageIcon, pagePreview, type PagePreview } from "../lib/pagePreview";
import { byTitle, notebookPages, type PickablePage } from "../lib/pageSearch";
import { pagePaths, type TreeEntry } from "../lib/pageTree";
import type { ScrollPlace } from "../lib/place";
import { headingParts } from "./headings";
import { cardTarget, linkNote, linkTarget, pageToMake, type CardTarget, type ClickedLink } from "./linkTarget";
import { PageSession, type CreatedSubpage, type PagePlace, type PageSessionOptions, type SessionStatus } from "./pageSession";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { looksOf } from "../lib/markdownLines";
import { placeAmongAlike, remarked, type OpenTask } from "../lib/pageFacts";
import { markAt } from "./taskStates";
import { contentsOf, goToPart, headingInView, NO_CONTENTS, taskLike, type PageContents } from "./pageContents";
import { workspaceKey } from "./pastedLinks";
import { goToScrollPlace, scrollPlaceOf } from "./scrollPlace";

export type SessionTimings = Pick<PageSessionOptions, "autosaveMs" | "maxWaitMs" | "retryMs" | "uploadWaitMs">;

const notKeptNote = (why: string) => `Earlier versions of your pages can't be kept: ${why}${/[.!?]$/.test(why) ? "" : "."} Pages are saved as usual.`;

export interface PageManagerSnapshot {
  path: string | null;
  status: SessionStatus | null;
  frontmatter: string;
  /** A page switch was refused because the open page has unsaved edits. */
  blocked: boolean;
  /** So was closing the window or quitting (stayOpen). */
  stayedOpen: boolean;
  /** The open page has edits that are not on disk yet. */
  unsaved: boolean;
  /** A one-off message, e.g. where discarded edits were kept. */
  note: string | null;
  /** What the message offers to do about it. */
  noteAction: NoteAction | null;
  /** Discarding the open page's edits failed, or the workspace refused them
   * for its newer format, and their recovery copy is on disk: the page can
   * be closed keeping them there (closeKeepingCopy). */
  canCloseKeepingCopy: boolean;
  /** The last write of the open page's recovery copy failed. */
  recoveryCopyFailed: boolean;
  /** The open page is only shown, never changed or saved (its workspace
   * has a newer format; FORMAT "Version"). */
  readOnly: boolean;
  /** Back and Forward have a page to go to (one that may turn out to be
   * gone: it is skipped then, with a note). */
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface NoteAction {
  label: string;
  run: () => void;
}

/** Opens a website or mail link in the system's own app. */
export type OpenUrl = (url: string) => Promise<void>;

/** What the pages ask of the app around them, which holds the page operations
 * and their dialogs (App.tsx). */
export interface PageActions {
  /** Whether the page `link` on `page` names is in `.trash/`. */
  canRestore(page: string, link: ClickedLink): Promise<boolean>;
  /** Restores it, asking first where a restore asks. Resolves when that has ended. */
  restore(page: string, link: ClickedLink): Promise<void>;
  /** Asks for a name and makes a subpage of `page`, leaving it open (the
   * slash menu's Page); null when none was made. */
  createSubpage(page: string): Promise<CreatedSubpage | null>;
  /** Makes the page at `path`, which a link names, and opens it. */
  createPage(path: string): Promise<void>;
}

export interface PageManagerOptions {
  /** How website and mail links are opened (tests pass their own). */
  openUrl?: OpenUrl;
}

/** How long after a change of the page's text what it holds is looked at again. */
const CONTENTS_MS = 200;
/** A page doesn't wait longer than this to open for ticks on it. */
const MOST_TICKS_MS = 3000;

/** How many recent pages are remembered. */
const RECENT = 20;

/** Where the person was in a page that was closed to be opened again. */
interface Left {
  path: string;
  /** Where the page's element was in the window: what is shown above it (a bar
   * about its edits) may have gone since. */
  top: number;
  place: PagePlace | null;
  focused: boolean;
}

/** A page's name for a note: its file name without `.md`. */
const fileTitle = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** Whether a line that reads like a task is one in the file, by the Markdown reader. */
function tasksIn(file: string): (task: OpenTask) => boolean {
  const looks = looksOf(file);
  return ({ line, mark }) => looks[line]?.item?.task === mark;
}

export class PageManager {
  #store: PageStore;
  #container: HTMLElement | null = null;
  #session: PageSession | null = null;
  #nav: Promise<unknown> = Promise.resolve();
  #listeners = new Set<() => void>();
  /** What was refused last because the open page's edits can't be saved:
   * another page, or closing the window or the app. */
  #refused: "page" | "app" | null = null;
  /** How much of the page is covered at its top (cover). */
  #covered = 0;
  #note: string | null = null;
  /** What there is to say once the next page is open (#start). */
  #noteNext: string | null = null;
  /** The open page is being closed (#leave). */
  #leaving = false;
  #noteAction: NoteAction | null = null;
  #folds: Pick<FoldKeeper, "of" | "keep"> | null = null;
  /** Pages open read-only (setReadOnly). */
  #readOnly = false;
  /** How many hold() calls keep pages from opening. */
  #holds = 0;
  /** While held: the page closed, or the last one asked for since (reopenHeld). */
  #held: string | null = null;
  /** The page closeCurrent closed last, until another opens. */
  #left: Left | null = null;
  /** The workspace's pages (setPages). */
  #isPage: PageLookup = () => false;
  /** What moved since the last listing: a row or a result that names a page's old
   * path until the next one means the page. */
  #moved: readonly Move[] = [];
  /** The last listing's index (setListing). */
  #index: WorkspaceIndex = workspaceIndex([]);
  /** The last listing, and its pages, for the search panel and by title for
   * the `[[` picker, worked out when they are first asked for (a listing comes
   * on every focus). */
  #entries: TreeEntry[] = [];
  #pages: readonly PickablePage[] | null = null;
  #pickable: readonly PickablePage[] | null = null;
  #actions: PageActions | null = null;
  /** What the cards have shown of the notebook's pages: a cache, in memory. */
  #previews = new Map<string, { hash: string; preview: PagePreview }>();
  /** The open workspace's `workspaceKey` (setWorkspace). */
  #workspace = "";
  /** The pages opened, oldest first, for Back and Forward. */
  #history: string[] = [];
  /** The entry of the open page; with none open (#onEntry false), the
   * entry Back goes to, the page that was open last. */
  #at = -1;
  /** The open page is `#history[#at]`. */
  #onEntry = false;
  /** The pages opened, the last one first, each once: the search panel's
   * recent ones. Going Back or closing a page takes none out. */
  #recent: string[] = [];
  #openUrl: OpenUrl;
  #snapshot: PageManagerSnapshot = {
    path: null,
    status: null,
    frontmatter: "",
    blocked: false,
    stayedOpen: false,
    unsaved: false,
    note: null,
    noteAction: null,
    canCloseKeepingCopy: false,
    recoveryCopyFailed: false,
    readOnly: false,
    canGoBack: false,
    canGoForward: false,
  };
  #sessionOptions: SessionTimings;

  constructor(store: PageStore, sessionOptions: SessionTimings = {}, options: PageManagerOptions = {}) {
    this.#store = store;
    this.#sessionOptions = sessionOptions;
    this.#openUrl = options.openUrl ?? ((url) => openUrl(url));
  }

  /** The element editors are mounted in. */
  attach(container: HTMLElement | null) {
    this.#container = container;
  }

  get session(): PageSession | null {
    return this.#session;
  }

  /** The element that scrolls the page: the container, or what holds it. */
  #scroller(): HTMLElement | null {
    for (let el = this.#container; el; el = el.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    }
    return null;
  }

  /** Whether pages open read-only, as for a workspace with a newer format
   * than the app's (FORMAT "Version"). Set when a workspace is opened,
   * before any of its pages, and when a save finds it newer; a page already
   * open keeps how it was opened. */
  setReadOnly(readOnly: boolean) {
    this.#readOnly = readOnly;
  }

  /** The workspace's pages (workspace-relative paths), as the sidebar's
   * last listing found them: a link typed to one whose name holds `#` or
   * `?` keeps them in its path (typedHref). The open page sees a new list
   * too. */
  setPages(paths: Iterable<string>) {
    this.#isPage = pageLookup(paths);
  }

  /** The sidebar's last listing (list_tree): its pages for typed links, as
   * setPages, the index links are resolved in (linkResolver.ts), and the pages
   * the `[[` picker offers (pageSearch.ts). `ignored`: the folders the app
   * stays out of (ignored_folders), where links may still lead. */
  setListing(entries: TreeEntry[], ignored: readonly string[] = []) {
    this.setPages(pagePaths(entries));
    this.#index = workspaceIndex(entries, ignored);
    this.#moved = [];
    this.#entries = entries;
    this.#pages = null;
    this.#pickable = null;
    this.#session?.refreshCards();
  }

  /** The last listing's pages (pageSearch.ts), in no order: the same array
   * until the next listing. */
  get pages(): readonly PickablePage[] {
    return (this.#pages ??= notebookPages(this.#entries));
  }

  /** What a card shows of `page`, read from the disk. Its lines are worked out only
   * when its text isn't the one they were worked out from. */
  async #preview(page: string): Promise<PagePreview> {
    const { text, hash } = await this.#store.readPage(page).catch((e) => {
      this.#previews.delete(page);
      throw e;
    });
    const known = this.#previews.get(page);
    const preview = known?.hash === hash ? { ...known.preview, icon: pageIcon(text, page, this.#index) } : pagePreview(text, page, this.#index);
    this.#previews.set(page, { hash, preview });
    return preview;
  }

  /** A listing came that is the one before: only what the cards show of other
   * pages may have changed. */
  sameListing() {
    this.#session?.refreshCards();
  }

  /** The pages opened since the folder was, the last one first (they may be
   * gone since). */
  get recent(): readonly string[] {
    return this.#recent;
  }

  /** The open page's text while it has edits that aren't on disk: the search
   * looks in it as the person sees it. */
  unsavedPage(): OpenPage | null {
    const text = this.#session?.unsavedText() ?? null;
    return text === null ? null : { path: this.#session!.path, text };
  }

  /** The workspace folder that is open: text copied in another one isn't
   * rebased when it is pasted here, and nothing its cards showed is shown. */
  setWorkspace(path: string) {
    const opened = workspaceKey(path);
    if (opened !== this.#workspace) this.#previews.clear();
    this.#workspace = opened;
  }

  /** What keeps the toggles and cards as the person left them. */
  setFolds(folds: Pick<FoldKeeper, "of" | "keep">) {
    this.#folds = folds;
  }

  /** What the pages ask of the app (Restore on a missing card, `/page`). */
  setActions(actions: PageActions | null) {
    this.#actions = actions;
  }

  /** The workspace as the last listing found it, for resolving links. */
  get index(): WorkspaceIndex {
    return this.#index;
  }

  /** Whether the keyboard goes to the open page. */
  /** How many edits were made on any page: while it stays the same, nothing was typed,
   * pasted or ticked anywhere, whatever was saved meanwhile. */
  get edits(): number {
    return PageSession.edits;
  }

  get hasFocus(): boolean {
    return this.#session?.hasFocus ?? false;
  }

  #contents: PageContents = NO_CONTENTS;
  /** The document they were read from: a place in them is a place in it. */
  #contentsDoc: ProseNode | null = null;
  #contentsListeners = new Set<() => void>();
  #contentsTimer: ReturnType<typeof setTimeout> | null = null;

  /** What the open page holds (pageContents.ts), kept up to date only while
   * somebody listens; before that it is looked at when asked for, so the first
   * answer isn't another page's. */
  getContents = (): PageContents => {
    if (this.#contentsListeners.size === 0) this.#readContents();
    return this.#contents;
  };
  subscribeContents = (listener: () => void) => {
    this.#contentsListeners.add(listener);
    if (this.#contentsListeners.size === 1) this.#lookAtContents();
    return () => this.#contentsListeners.delete(listener);
  };
  #lookAtContents() {
    if (this.#contentsTimer !== null) clearTimeout(this.#contentsTimer);
    this.#contentsTimer = null;
    if (this.#readContents()) for (const listener of this.#contentsListeners) listener();
  }
  /** Whether they are others than they were. */
  #readContents(): boolean {
    const view = this.#session?.view;
    const now = view ? contentsOf(view.state.doc, this.#session!.path) : NO_CONTENTS;
    this.#contentsDoc = view?.state.doc ?? null;
    if (JSON.stringify(now) === JSON.stringify(this.#contents)) return false;
    this.#contents = now;
    return true;
  }
  #contentsChanged(soon: boolean) {
    if (this.#contentsListeners.size === 0) return;
    if (soon && this.#contentsTimer !== null) clearTimeout(this.#contentsTimer);
    if (soon || this.#contentsTimer === null) this.#contentsTimer = setTimeout(() => this.#lookAtContents(), soon ? 0 : CONTENTS_MS);
  }

  /** The heading the open page is scrolled to: its index in the contents, or -1. */
  headingInView(): number {
    const [view, pane] = [this.#session?.view, this.#scroller()];
    return view && pane ? headingInView(view, this.#contents.headings, pane, this.#covered) : -1;
  }

  /** Goes to a heading or task of the contents. */
  goToPart(pos: number): boolean {
    const view = this.#session?.view;
    return view ? goToPart(view, pos) : false;
  }

  /** Gives the open page the keyboard (PageSession.focus). */
  focus() {
    this.#session?.focus();
  }

  /** The same, on an empty line above the page's text. */
  focusAbove() {
    this.#session?.focusAbove();
  }

  /** Types `text` where the caret is, or on an empty line `above` the page's text: what
   * the person typed while the page wasn't there yet. */
  type(text: string, above = false) {
    if (text !== "") this.#session?.type(text, above);
  }

  /** What is said about the page covers this much of its top (EditorPane.tsx). */
  cover(height: number) {
    if (height === this.#covered) return;
    this.#covered = height;
    this.#session?.cover(height);
  }

  /** Where the person is in the open page. */
  #whereabouts(): Left | null {
    const session = this.#session;
    if (!session) return null;
    return { path: session.path, top: session.host.getBoundingClientRect().top, place: session.place, focused: session.hasFocus };
  }

  /** Puts the person back where they were in the page, opened again. The
   * keyboard too, unless something else has it by now. */
  #putBack({ top, place, focused }: Left) {
    if (place) this.#session?.goTo(place);
    if (focused && document.activeElement === document.body) this.focus();
    const scroller = this.#scroller();
    if (scroller && this.#session) scroller.scrollTop += this.#session.host.getBoundingClientRect().top - top;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): PageManagerSnapshot => this.#snapshot;

  #emit() {
    const s = this.#session;
    // Nothing is in the way any more, however it was saved or dropped.
    if (!s?.isDirty) this.#refused = null;
    this.#snapshot = {
      path: s?.path ?? null,
      status: s?.status ?? null,
      frontmatter: s?.frontmatter ?? "",
      blocked: this.#refused === "page",
      stayedOpen: this.#refused === "app",
      unsaved: s?.isDirty ?? false,
      note: this.#note,
      noteAction: this.#note === null ? null : this.#noteAction,
      canCloseKeepingCopy: s?.canCloseKeepingCopy ?? false,
      recoveryCopyFailed: s?.recoveryCopyFailed ?? false,
      readOnly: s?.readOnly ?? false,
      canGoBack: this.#backTarget() >= 0,
      canGoForward: this.#at + 1 < this.#history.length,
    };
    for (const listener of this.#listeners) listener();
  }

  /** Shows a one-off message under the page title (until another page opens). */
  #notify(message: string, action: NoteAction | null = null) {
    this.#note = message;
    this.#noteAction = action;
    this.#emit();
  }

  /** Says it on the page that opens next, after what is to be said there already. */
  #sayNext(note: string) {
    if (!this.#noteNext?.includes(note)) this.#noteNext = this.#noteNext === null ? note : `${this.#noteNext} ${note}`;
  }

  /** Says something about the open page, until another one opens. */
  say(message: string) {
    this.#notify(message);
  }

  /** Takes the one-off message away. */
  dismissNote() {
    this.#note = null;
    this.#emit();
  }

  /** The window or the app was to close and didn't, because of the open page's
   * unsaved edits: the page says so with what keeps them from being saved. */
  stayOpen() {
    this.#refused = "app";
    this.#emit();
  }

  #navigate<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#nav.then(job);
    this.#nav = run.catch(() => undefined);
    return run;
  }

  #start(path: string) {
    if (!this.#container) throw new Error("PageManager: no container attached");
    this.#note = this.#noteNext;
    this.#noteNext = null;
    this.#noteAction = null;
    const session = new PageSession({
      path,
      store: this.#store,
      container: this.#container,
      onStatus: () => {
        if (this.#session === session) this.#emit();
      },
      onHistoryFailed: (why) => {
        const note = notKeptNote(why);
        // (While the page is being left: on the next one.)
        if (this.#leaving) this.#sayNext(note);
        else if (this.#session === session) this.#notify(note);
      },
      ...this.#sessionOptions,
      readOnly: this.#readOnly,
      isPage: (path) => this.#isPage(path),
      index: () => this.#index,
      onNotice: (message) => {
        if (this.#session !== session) return;
        this.#notify(message);
        // (The page is being left: on the next one too, or nobody would read it.)
        if (this.#leaving) this.#sayNext(message);
      },
      onDocument: () => this.#contentsChanged(this.#contents === NO_CONTENTS),
      onOutside: ({ properties, again }) => {
        if (this.#session !== session) return;
        if (again) void this.#openAgain(session);
        if (properties) this.#onProperties?.();
      },
      recovering: () => this.#recovering.has(path),
      onLink: (link) => void this.#followLink(session, link),
      // (Before the first listing nothing is known to be missing.)
      isMissing: (link) => this.#index.files.size > 0 && linkTarget(this.#index, path, link).kind === "missing",
      cards: {
        target: (link) => this.#cardTarget(path, link),
        preview: (page) => this.#preview(page),
        remembered: (page) => this.#previews.get(page)?.preview ?? null,
        ...(this.#readOnly
          ? {}
          : {
              missing: {
                canRestore: async (link: ClickedLink) => (await this.#actions?.canRestore(path, link)) ?? false,
                restore: async (link: ClickedLink) => this.#actions?.restore(path, link),
              },
            }),
      },
      subpages: {
        offered: () => this.#actions !== null,
        create: async () => (await this.#actions?.createSubpage(path)) ?? null,
      },
      paste: { workspace: () => this.#workspace, index: () => this.#index },
      pages: () => (this.#pickable ??= [...this.pages].sort(byTitle)),
      folds: { kept: () => this.#folds?.of(path) ?? [], keep: (folds) => this.#folds?.keep(path, folds) },
    });
    this.#session = session;
    // (Another page's: gone at once.)
    this.#contentsChanged(true);
    this.#emit();
    return session.ready.then(() => {
      if (this.#covered > 0) session.cover(this.#covered);
    });
  }

  /** What a lone link on `page` draws as. Before the first listing nothing
   * is known to be missing. */
  #cardTarget(page: string, link: ClickedLink): CardTarget | null {
    const target = cardTarget(this.#index, page, link);
    return target?.kind === "missing" && this.#index.files.size === 0 ? { kind: "unknown" } : target;
  }

  /**
   * Opens a page, saving the current one first, and adds it to the history
   * (a page opened from the sidebar or a link drops the pages Forward would
   * have gone to). Resolves false (and stays on the current page) if the
   * current page has edits that could not be saved.
   */
  open(path: string): Promise<boolean> {
    return this.#navigate(() => this.#go(path));
  }

  /** Opens the page a page operation closed for itself again, where it is now;
   * not over one the person opened meanwhile. */
  reopen(path: string): Promise<boolean> {
    return this.#navigate(async () => this.#session === null && this.#go(path));
  }

  /**
   * Opens a page the search found: at the line of its file that answers
   * `query`, marked, or without a line at its top. The page has the keyboard
   * then, unless something else took it while the page was opening (the search
   * again, a dialog). Resolves as `open` does.
   */
  async openFound(path: string, line: string | null, query: string): Promise<boolean> {
    if (!(await this.open(path))) return false;
    const session = this.#session;
    if (session?.path !== path) return true;
    const active = document.activeElement;
    const free = !active || active === document.body || (this.#container?.contains(active) ?? false);
    if ((line === null || !session.finder.showPlace(line, query, free)) && free) session.view?.focus();
    return true;
  }

  /** Opens a page at one of its tasks, the `nth` of the open ones a list had; when it
   * isn't there any more, at the line most like it. The page takes the keyboard from
   * what had it, but not from what took it while the page was opening. */
  async openTask(path: string, task: OpenTask, nth: number): Promise<boolean> {
    const had = document.activeElement;
    if (!(await this.open(path))) return false;
    const among = await this.#store.readPage(path).then(
      ({ text }) => placeAmongAlike(text, task, tasksIn(text)),
      () => null,
    );
    const session = this.#session;
    const view = session?.path === path ? session.view : null;
    if (!session || !view) return true;
    const active = document.activeElement;
    const free = !active || active === document.body || active === had || (this.#container?.contains(active) ?? false);
    const found = taskLike(view.state.doc, task.text, among, nth);
    if (found) session.finder.showItem(found.pos, free);
    else if (!session.finder.showPlace(task.text, "", free) && free) view.focus();
    return true;
  }

  /** The document `getContents` was read from: a place in them is one in it. */
  get contentsDoc(): ProseNode | null {
    return this.#contentsDoc;
  }

  /** Goes to a task of the open page: the one at `pos` in `doc`, which is the page as it
   * was listed. */
  goToTask(doc: ProseNode, pos: number) {
    const at = this.#placeNow(doc, pos);
    if (at !== null) this.#session!.finder.showItem(at);
  }

  /** Puts `to` in the box of the task at `pos` in `doc`, the open page as it was listed,
   * as a click there does. Null, and nothing is changed, when it can't be told which task
   * that is by now. `moved`: the page isn't `doc` any more. The contents are the new
   * ones at once. */
  markHere(doc: ProseNode, pos: number, to: string): { moved: boolean } | null {
    const at = this.#placeNow(doc, pos);
    const moved = this.#session?.view?.state.doc !== doc;
    const done = at !== null && markAt(this.#session!.view!, at, to);
    this.#lookAtContents();
    return done ? { moved } : null;
  }

  /** Where what is at `pos` in `was` is on the open page by now; null when that isn't
   * sure: other words may stand there. */
  #placeNow(was: ProseNode, pos: number): number | null {
    const doc = this.#session?.view?.state.doc;
    if (!doc || doc === was) return doc ? pos : null;
    // (What an edit didn't touch is the same node still; an item is known by the line of
    // its words, whatever is under it.)
    const node = was.nodeAt(pos);
    const places: number[] = [];
    doc.descendants((other, at) => {
      if (other === node || (node?.firstChild && other.type === node.type && other.firstChild === node.firstChild)) places.push(at);
      return !other.isTextblock;
    });
    return places.length === 1 ? places[0] : null;
  }

  /** The ticks on pages that aren't open, written one after another. */
  #ticks: Promise<unknown> = Promise.resolve();
  /** Once those asked for so far are written, or it is said that they aren't. */
  ticksWritten(): Promise<void> {
    return this.#ticks.then(() => undefined);
  }

  /** Puts `to` in the box of a task on a page that isn't open: that one character of its
   * file, when the file is still a text the task's line is known from (`known`: the
   * hash of the one that was listed, and of those a tick made of it), the line is that
   * task by the Markdown reader too, and nobody writes there meanwhile. The new hash is
   * added to `known`. False when the page has changed: nothing is written then. */
  markTask(path: string, known: Set<string>, task: OpenTask, to: string): Promise<boolean> {
    const run = this.#ticks.then(() => this.#markTask(path, known, task, to));
    this.#ticks = run.catch(() => undefined);
    return run;
  }
  async #markTask(path: string, known: Set<string>, task: OpenTask, to: string): Promise<boolean> {
    if (this.#session?.path === path) return false;
    const page = await this.#store.readPage(path);
    if (!known.has(page.hash)) return false;
    if (!tasksIn(page.text)(task)) throw new Error("It is part of an example on that page, not a task.");
    const text = remarked(page.text, task, to);
    if (text === null || this.#session?.path === path) return false;
    try {
      const written = await this.#store.writePage(path, text, page.hash, false, true);
      if (written.historyFailed) this.#notify(notKeptNote(written.historyFailed));
      known.add(written.hash);
      return true;
    } catch (e) {
      if (isFsError(e) && e.kind === "conflict") return false;
      throw e;
    }
  }

  /** How far the open page is scrolled; null at its top, undefined when none is
   * open or drawn. */
  get scrollPlace(): ScrollPlace | null | undefined {
    const [view, pane] = [this.#session?.view, this.#scroller()];
    return view && pane ? scrollPlaceOf(view, pane) : undefined;
  }

  /** Opens the page the person left the notebook at, scrolled as it was as soon
   * as its text is there. The keyboard stays where it is. */
  async openAt(path: string, scroll: ScrollPlace | null): Promise<boolean> {
    let waiting = scroll !== null;
    const look = () => {
      const [session, pane] = [this.#session, this.#scroller()];
      if (!waiting || !scroll || !pane) return;
      const view = session?.path === path ? session.view : null;
      if (view) goToScrollPlace(view, pane, scroll);
      else requestAnimationFrame(look);
    };
    look();
    const opened = await this.open(path);
    // (A window nobody sees draws no frames.)
    look();
    waiting = false;
    return opened;
  }

  /** Where the page asked for is by now (#moved), if nothing is at `path` any more. */
  async #whereIs(path: string): Promise<string> {
    const now = this.#moved.reduce((at, move) => mapPath(at, [move]), path);
    if (now === path) return path;
    return this.#store.readPage(path).then(
      () => path,
      () => now,
    );
  }

  #moving: { moves: readonly Move[]; done: Promise<boolean> } | null = null;

  /** An operation is moving pages on the disk right now; `done`: whether it did. One of
   * them asked for meanwhile is opened after it, where it is then: opened before, it
   * would be gone from under what is typed in it. */
  moving(moves: readonly Move[], done: Promise<boolean>): void {
    const moving = { moves, done };
    this.#moving = moving;
    void done.then(() => {
      if (this.#moving === moving) this.#moving = null;
    });
  }

  /** Shows `asked`, as history entry `at` (Back, Forward) or as a new one. */
  async #go(asked: string, at?: number): Promise<boolean> {
    const { moves, done } = this.#moving ?? { moves: [], done: null };
    const goes = mapPath(asked, moves);
    if (goes !== asked && (await done)) asked = goes;
    const path = await this.#whereIs(asked);
    if (this.#holds > 0) {
      this.#held = path;
      return false;
    }
    if (this.#session?.path === path && !this.#session.loadFailed) {
      this.#record(path, at);
      this.#emit();
      return true;
    }
    // (Ticks from the list that wait may be this page's: it opens with them.)
    await Promise.race([this.#ticks, new Promise((resolve) => setTimeout(resolve, MOST_TICKS_MS))]);
    if (!(await this.#leave())) {
      this.#refused = "page";
      this.#emit();
      return false;
    }
    this.#record(path, at);
    const left = this.#left;
    this.#left = null;
    const ready = this.#start(path);
    // A page starts at its top. The scroller outlives the page before it, and
    // keeps that page's place unless the webview happens to lay it out empty.
    const scroller = this.#scroller();
    if (scroller) scroller.scrollTop = 0;
    await ready;
    // Closed for a page operation, say, and opened again.
    if (left?.path === path) this.#putBack(left);
    return true;
  }

  /** Saves and closes the open page, if there is one; false if it can't be saved. */
  async #leave(): Promise<boolean> {
    this.#leaving = true;
    try {
      const left = (await this.#session?.close()) ?? true;
      // (It stayed: what was to be said on the next page is said on it.)
      if (!left && this.#noteNext !== null) {
        this.#notify(this.#noteNext);
        this.#noteNext = null;
      }
      return left;
    } finally {
      this.#leaving = false;
    }
  }

  /** Notes that `path` is the open page now: history entry `at`, or a new
   * entry after the current one (unless it is the current one). */
  #record(path: string, at?: number) {
    this.#recent = [path, ...this.#recent.filter((other) => other !== path)].slice(0, RECENT);
    if (at !== undefined) {
      this.#at = at;
    } else if (this.#history[this.#at] !== path) {
      this.#history = [...this.#history.slice(0, this.#at + 1), path];
      this.#at = this.#history.length - 1;
    }
    this.#onEntry = true;
  }

  /** The entry Back goes to (-1: none). */
  #backTarget(): number {
    return this.#onEntry ? this.#at - 1 : this.#at;
  }

  /** Whether a history entry's page is still in the workspace, as the last
   * listing has it. Before any listing nothing is known: it counts. */
  #exists(path: string): boolean {
    return this.#index.files.size === 0 || this.#index.files.has(path);
  }

  /** Back (-1) or Forward (1): the next page that way that still exists.
   * Pages that are gone (deleted, or renamed outside the app) are dropped
   * from the history, and a note names them. */
  #step(direction: -1 | 1): Promise<boolean> {
    return this.#navigate(async () => {
      let target = direction < 0 ? this.#backTarget() : this.#at + 1;
      const gone: string[] = [];
      while (target >= 0 && target < this.#history.length) {
        const path = this.#history[target];
        const missing = !this.#exists(path);
        // With a page that is gone dropped, the open page can end up next
        // to itself: one entry, as renamed() makes it.
        const again = this.#onEntry && path === this.#history[this.#at];
        if (!missing && !again) break;
        if (missing) gone.push(path);
        this.#history.splice(target, 1);
        if (target <= this.#at) this.#at--;
        if (direction < 0) target--;
      }
      const note =
        gone.length === 0
          ? null
          : gone.length === 1
            ? `"${fileTitle(gone[0])}" no longer exists, so it was skipped.`
            : `These pages no longer exist, so they were skipped: ${gone.map(fileTitle).join(", ")}.`;
      if (target < 0 || target >= this.#history.length) {
        if (note) this.#notify(note);
        else this.#emit();
        return false;
      }
      const went = await this.#go(this.#history[target], target);
      if (note) this.#notify(note);
      return went;
    });
  }

  /** Goes to the page opened before this one (Mod+[). False if there is
   * none, or the open page has edits that can't be saved. */
  back(): Promise<boolean> {
    return this.#step(-1);
  }

  /** Goes to the page Back came from (Mod+]). */
  forward(): Promise<boolean> {
    return this.#step(1);
  }

  /**
   * After a rename or move (pageOps.ts): history entries follow the pages
   * and folders that moved (`moves`, as a MovePlan has them). Call it after
   * the operation, with the open page closed for it; reopening the page at
   * its new path then adds no entry. Entries that end up next to each other
   * twice become one.
   */
  renamed(moves: readonly Move[]): Promise<void> {
    // In turn with page switches, so none of them sees half of it.
    return this.#navigate(async () => {
      const kept: string[] = [];
      let at = -1;
      this.#history.forEach((path, i) => {
        const mapped = mapPath(path, moves);
        if (kept[kept.length - 1] !== mapped) kept.push(mapped);
        if (i === this.#at) at = kept.length - 1;
      });
      this.#history = kept;
      this.#at = at;
      this.#recent = [...new Set(this.#recent.map((path) => mapPath(path, moves)))];
      if (this.#left) this.#left.path = mapPath(this.#left.path, moves);
      this.#moved = [...this.#moved, ...moves];
      this.#emit();
      // One opened at its old path while it moved: nothing is there any more, and
      // what is typed couldn't be saved.
      const open = this.#session?.path;
      if (open !== undefined && mapPath(open, moves) !== open) await this.#go(mapPath(open, moves));
    });
  }

  /** Forgets Back and Forward, the recent pages and where the person was:
   * another workspace folder was opened, and their paths belong to the old one. */
  clearHistory(): Promise<void> {
    return this.#navigate(async () => {
      this.#history = [];
      this.#recent = [];
      this.#moved = [];
      this.#left = null;
      this.#at = -1;
      this.#onEntry = false;
      this.#emit();
    });
  }

  /** A link on `session`'s page was clicked: a page opens here (saving
   * this one first), at the heading the link names if it has that heading, a
   * link within the page scrolls there, a website or mail link opens in the
   * system's own app, and anything else gets a note saying why it didn't open. */
  async #followLink(session: PageSession, link: ClickedLink) {
    if (this.#session !== session) return;
    const target = linkTarget(this.#index, session.path, link);
    switch (target.kind) {
      case "page":
        if (await this.open(target.path)) this.#session?.scrollToHeading(headingParts(link, target.fragment));
        return;
      case "self":
        session.scrollToHeading(headingParts(link, target.fragment));
        return;
      case "web":
        try {
          await this.#openUrl(target.url);
        } catch (e) {
          if (this.#session === session) this.#notify(`Couldn't open ${target.url}: ${describeError(e)}`);
        }
        return;
      default: {
        const note = linkNote(target);
        if (note === null) return;
        const action = target.kind === "missing" ? await this.#offerFor(session, link) : null;
        if (this.#session === session) this.#notify(note, action);
      }
    }
  }

  /** What to do about a link that leads nowhere: the page back from the Trash,
   * when it is there, else made where the link leads. */
  async #offerFor(session: PageSession, link: ClickedLink): Promise<NoteAction | null> {
    const actions = this.#actions;
    if (!actions || session.readOnly) return null;
    if (await actions.canRestore(session.path, link).catch(() => false)) return { label: "Restore it from the Trash", run: () => void actions.restore(session.path, link) };
    const page = pageToMake(this.#index, session.path, link);
    return page === null ? null : { label: "Create it", run: () => void actions.createPage(page) };
  }

  /** A page operation changes only the open page's frontmatter: the page takes
   * that as it is (PageSession.takeFrontmatter). False, with nothing run, when
   * another page is open or that page can't. In turn with page switches. */
  takeFrontmatter(write: PageWrite, run: () => Promise<string>): Promise<boolean> {
    return this.#navigate(async () => {
      const session = this.#session;
      if (session?.path.normalize("NFC") !== write.path.normalize("NFC")) return false;
      return session.takeFrontmatter(write, run);
    });
  }

  /** No page opens until the function this gives back is called: another folder
   * is being opened, so the workspace's pages are on their way out, and the
   * editor's element with them. A page asked for meanwhile (open, Back, Forward)
   * resolves false; one that was opening when this was called still does, so
   * closeCurrent right after it closes that one too. */
  hold(): () => void {
    if (this.#holds === 0) this.#held = null;
    this.#holds++;
    let held = true;
    return () => {
      if (held) this.#holds--;
      held = false;
    };
  }

  /** After a hold() that came to nothing (no other folder was picked): the page
   * closed during it opens again, or the one a page operation under way asked for
   * meanwhile, with no new step in Back and Forward. */
  reopenHeld(): Promise<boolean> {
    return this.#navigate(async () => {
      const path = this.#held;
      this.#held = null;
      return path === null || this.#session ? false : this.#go(path);
    });
  }

  /** Closes the open page (saving first). False if it couldn't be saved. */
  closeCurrent(): Promise<boolean> {
    return this.#navigate(async () => {
      const left = this.#whereabouts();
      if (!(await this.#leave())) {
        this.#refused = "page";
        this.#emit();
        return false;
      }
      if (this.#session) {
        this.#left = left;
        this.#onEntry = false;
        if (this.#holds > 0) this.#held = this.#session.path;
      }
      this.#session = null;
      this.#emit();
      return true;
    });
  }

  // --- What another program wrote into the open page ---------------------------------

  /** The pages whose edits of an earlier run wait for the person (RecoveryBanner). */
  #recovering: ReadonlySet<string> = new Set();
  #onProperties: (() => void) | null = null;

  /** The open page's file may be another one than it was: something happened to it
   * (watch.rs), or the person came back to the app or asked to refresh. With nothing
   * unsaved, the page shows it (PageSession.takeOutside). */
  async lookOutside(): Promise<void> {
    await this.#session?.takeOutside();
  }

  setRecovering(pages: Iterable<string>) {
    this.#recovering = new Set(pages);
  }

  /** `changed`: called when another program gave the open page other properties, which
   * the sidebar shows too. */
  onOutsideProperties(changed: (() => void) | null) {
    this.#onProperties = changed;
  }

  /** Reads the page again from its file, with the person where they were. Edits made
   * meanwhile are saved first, or keep the page as it is. */
  #openAgain(session: PageSession): Promise<void> {
    return this.#navigate(async () => {
      if (session !== this.#session) return;
      const left = this.#whereabouts();
      if (!(await this.#leave())) return this.#emit();
      await this.#start(session.path);
      if (left) this.#putBack(left);
      this.#session?.saysOutside();
    });
  }

  /** Re-reads the open page from disk, dropping its unsaved edits (they
   * are kept in .trash/, and a note says where). If they can't be put
   * there, the page stays open with them and says why. Acts only on the
   * page open when it is called: an earlier click may reload it first. */
  reload(): Promise<void> {
    const session = this.#session;
    return this.#navigate(async () => {
      if (!session || session !== this.#session) return;
      const left = this.#whereabouts();
      const note = await session.discard();
      if (note === false) return;
      const ready = this.#start(session.path);
      if (note) {
        this.#note = note;
        this.#emit();
      }
      await ready;
      if (left) this.#putBack(left);
    });
  }

  /**
   * After a failed discard, or a save the workspace refused for its newer
   * format: closes the open page, keeping its unsaved edits only in their
   * recovery copy in the app's data folder, where they are offered like
   * copies an earlier run left. False, with the page left open (and a note
   * when there's something to say), unless one of those happened and the
   * copy holds the latest edits. Acts only on the page open when it is
   * called: a discard clicked before it may have reloaded that page.
   */
  closeKeepingCopy(): Promise<boolean> {
    const session = this.#session;
    return this.#navigate(async () => {
      if (!session || session !== this.#session || !(await session.closeKeepingCopy())) return false;
      this.#session = null;
      this.#onEntry = false;
      this.#note = null;
      this.#emit();
      return true;
    });
  }

  /** After a failed write or a page that couldn't be read: try again now. */
  async retry(): Promise<void> {
    if (this.#session?.loadFailed) {
      await this.open(this.#session.path);
      return;
    }
    await this.#session?.flush();
    this.#emit();
  }

  /** Conflict resolution: trash the outside version, save ours. */
  async keepMine(): Promise<void> {
    await this.#session?.keepMine();
    this.#emit();
  }

  /** Drops the open page without saving (tests, app teardown). */
  dispose() {
    this.#session?.destroy();
    if (this.#session) this.#onEntry = false;
    this.#session = null;
    this.#emit();
  }

  /**
   * Saves pending edits right away (window close, quit, app switch).
   * Resolves false if something is still unsaved.
   */
  async flushAll(): Promise<boolean> {
    await this.#nav;
    return this.#session ? this.#session.saveAll() : true;
  }

  /** The app or its window ends with everything saved: the open page's text is
   * kept among its earlier versions, as when the person goes to another page. */
  async endSitting(): Promise<void> {
    await this.#session?.endSitting();
  }

  /**
   * The system asks the app to quit (the Dock's Quit, logout, shutdown):
   * saves everything, and edits that can't be saved are made sure to be in
   * their recovery copy, offered at the next start (PageSession.keepForQuit).
   * Resolves false, with a note, when they are in neither: the app stays.
   */
  async keepForQuit(): Promise<boolean> {
    await this.#nav;
    const session = this.#session;
    if (!session || (await session.keepForQuit())) return true;
    if (this.#session === session) {
      this.#notify("Relievo didn't quit: your edits couldn't be saved or kept as a recovery copy, so they are still here.");
    }
    return false;
  }
}
