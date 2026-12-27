// One open page: loads the file into Milkdown Crepe, notices real edits and
// saves them. The core rule: a page that was opened and closed without an
// edit is never written, even though Milkdown would re-serialize it in its
// own style.
//
// How an edit is recognised (all must hold):
// - the editor has finished loading ("armed");
// - the transaction changed the document, was not appended by a plugin and
//   is not plugin housekeeping (`addToHistory: false`);
// - the person did something (key, paste, click, drag...) just before.
//
// Before writing, the editor's markdown is compared with the markdown it
// produced for the version on disk, and the full text with the bytes on
// disk; if either is equal there is nothing to write.
//
// Every unsaved edit also goes into a recovery copy of the page text at once,
// in the app's data folder (src-tauri/src/recovery.rs, flushed to disk), and
// the copy goes once the page holds the edits. So a crash, a power loss or a
// quit the app can't wait on loses nothing typed: the copy is offered at the
// next start (BB-13). Only the copy is written in the background, never the
// page. While edits can't be saved (conflict or failed write) the copy is
// all there is.
//
// A page of a workspace with a newer format (FORMAT "Version") opens
// read-only: the editor never becomes editable and nothing is saved. When
// another device marks the workspace with a newer format while a page is
// open, the page's next write is refused: the page turns read-only, nothing
// is tried again, and the edits stay in their recovery copy until the page
// is closed keeping them there.

import type { Crepe } from "@milkdown/crepe";
import { editorViewCtx } from "@milkdown/kit/core";
import { splitBlock } from "@milkdown/kit/prose/commands";
import { closeHistory, redo, redoDepth, undo, undoDepth } from "@milkdown/kit/prose/history";
import type { Node } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type Selection, type Transaction } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import type { EditorView } from "@milkdown/kit/prose/view";
import { describeError, isFsError, pickFiles, type PageStore, type PageWrite, type PickFiles } from "../lib/api";
import { pastedFileName } from "../lib/fileNames";
import { fileUrl } from "../lib/fileUrl";
import { pageMarkedNewerMessage } from "../lib/formatVersion";
import { isInIgnored, obsidianOpens, resolveHrefIn, wikilinkPath, workspaceIndex, type WorkspaceIndex } from "../lib/linkResolver";
import { relativeHref, typedHref, type PageLookup } from "../lib/links";
import { composeMarkdownFile, editorMarkdown, splitMarkdownFile, type MarkdownFile } from "../lib/markdownFile";
import { fileNameOf } from "../lib/pageTitle";
import type { PickablePage } from "../lib/pageSearch";
import { foldAs, foldAsKept, foldsOf, openAround, unlikeMarks, watchFolds, type Folds } from "./callouts/fold";
import type { KeptFold } from "../lib/keptFolds";
import { composeBody, createCrepe, headingSource, markdownOfSelection, parseBody, rememberOpened, serializeBody, writeFrom } from "./editorSetup";
import { routeFilePanels } from "./filePanels";
import { FileStep } from "./fileStep";
import { findHeading, type PageHeading } from "./headings";
import { dispatchAlone } from "./callouts/undo";
import { PageFinder } from "./pageFind";
import { replaceFound, type Replaced } from "./pageReplace";
import { dropFiles } from "./pictures";
import type { EmbeddedPicture } from "./embeddedPictures";
import { lineAfterSelectedBlock } from "./selectedBlocks";
import { linkTarget, type ClickedLink } from "./linkTarget";
import type { PasteContext } from "./pastedLinks";
import { lookForPicturesAgain } from "./images";
import { MissingLinks } from "./missingLinks";
import { SubpageCards, type CardHost } from "./subpageCards";
import type { NewSubpage } from "./subpageCommand";
import { wikilinkParts } from "./syntax/wikilinks";
import { UserIntent } from "./userIntent";
import { holdingPlace } from "./scrollPlace";
import { compareVersion, stepsBack, takePart, type VersionPart, type VersionRow } from "./versionParts";

export const AUTOSAVE_MS = 500;
/** Save at least this often while someone types without pausing. */
export const MAX_WAIT_MS = 3000;
/** After a failed write (not a conflict), try again this much later. */
export const RETRY_MS = 5000;
export const UPLOAD_WAIT_MS = 15000;
/** Leaving a page waits this long at most for its last text to be kept among
 * its earlier versions. */
const KEEP_WAIT_MS = 1500;
/** Between two writes of a recovery copy, at least this many times what
 * the last one took to turn the page into Markdown: on a long page (about
 * 0.6 ms a KB) the copy then takes at most a fifth of the time, and typing
 * stays smooth. On an everyday page the pause is a few milliseconds. */
export const COPY_PAUSE_FACTOR = 4;
/** …but never more than this. */
export const COPY_PAUSE_MAX_MS = 1000;

/** While another program writes the page, it is asked this often whether it is done. */
const LOOK_AGAIN_MS = 250;

/** How far above the window's bottom edge the caret's line stays, in pixels. */
export const ROOM_BELOW = 96;

/** "refused": the workspace refused the write because it has a newer format
 * now; nothing on the page can be saved any more. */
export type SaveState = "loading" | "clean" | "dirty" | "saving" | "saved" | "conflict" | "error" | "refused";

export interface SessionStatus {
  state: SaveState;
  /** Error text for "error" and "refused", or for "conflict" when "Keep
   * mine" failed. */
  message?: string;
  /** For "conflict": the file was deleted (not just changed) outside. */
  deleted?: boolean;
  /** After "Keep mine": where the outside version was put. */
  trashed?: string;
  /** For "refused": the workspace's newer format. */
  format?: string;
  /** For "clean": another program wrote the page just now, and its text is shown. */
  outside?: boolean;
}

/** What differs between an older version and the page on screen. */
export interface VersionDifference {
  /** The version's whole text, as it was compared. */
  version: string;
  /** The page as it was compared: what is taken back is of this one. */
  page: Node;
  /** Its frontmatter as each has it; null when that is the same. */
  properties: { was: string; is: string } | null;
  rows: VersionRow[];
}

export interface PageSessionOptions {
  path: string;
  store: PageStore;
  /** The session adds its own element here and removes it when closed. */
  container: HTMLElement;
  /** Called when the status changes, and when `canCloseKeepingCopy` may have. */
  onStatus?: (status: SessionStatus) => void;
  /** Earlier versions can't be kept (why; told once a run). The page is saved
   * all the same. */
  onHistoryFailed?: (why: string) => void;
  autosaveMs?: number;
  maxWaitMs?: number;
  retryMs?: number;
  /** How long closing the page waits for an unfinished image upload. */
  uploadWaitMs?: number;
  /** One-off messages for the person (e.g. an image couldn't be added). */
  onNotice?: (message: string) => void;
  /** Another program wrote the page, and its text is shown (takeOutside);
   * `properties`: its frontmatter is another one too. `again`: it can't be shown on
   * the page as it is; opened again, the page has it. */
  onOutside?: (what: { properties: boolean; again: boolean }) => void;
  /** Edits of an earlier run wait for the person to say what becomes of them: the
   * page stays as it is until then. */
  recovering?: () => boolean;
  /** The page is only shown, never changed or saved: its workspace has a
   * newer format than the app's (FORMAT "Version"). */
  readOnly?: boolean;
  /** The workspace's pages, for links typed to one whose name holds `#` or
   * `?` (typedHref). */
  isPage?: PageLookup;
  /** The workspace as the last listing found it, for an image named with a `?`
   * (`What?.png`), which only a listing tells from a query (`photo.png?v=2`). */
  index?: () => WorkspaceIndex;
  /** A link on the page was clicked (linkClicks.ts), also while it loads
   * and on a read-only page. Never called once the page is closed. */
  onLink?: (link: ClickedLink) => void;
  /** What the page's subpage cards need; without it no cards are drawn. */
  cards?: CardHost;
  /** The page's text is there, or has changed. */
  onDocument?: () => void;
  /** Whether a link leads nowhere, by the last listing; without it no link looks
   * different. */
  isMissing?: (link: ClickedLink) => boolean;
  /** Makes a subpage of this page for the slash menu's Page (`offered`: it is on the menu). */
  subpages?: {
    offered(): boolean;
    create(): Promise<CreatedSubpage | null>;
  };
  /** What links in pasted text are rebased with; `page` is this page. */
  paste?: Omit<PasteContext, "page" | "notice">;
  /** The pages the `[[` picker offers (the sidebar's last listing); without
   * it, typing `[[` offers nothing. */
  pages?: () => readonly PickablePage[];
  /** Which toggles and cards of the page the person left otherwise than the file says
   * (lib/keptFolds.ts), and what keeps them. */
  folds?: { kept: () => readonly KeptFold[]; keep: (folds: readonly KeptFold[]) => void };
  /** The open panel a file input on the page shows (filePanels.ts): the
   * app's pick_files command unless a test gives its own. */
  pickFiles?: PickFiles;
}

/** Where the caret, or what is selected, starts and ends in a page. */
export interface PagePlace {
  anchor: number;
  head: number;
  /** The text after it, and the page's size then. */
  after: string;
  size: number;
  /** The caret is after a space at the end of a line, which the file doesn't keep. */
  space: boolean;
  /** Which callouts are closed on screen. */
  folds: Folds;
}

/** A subpage just made: its path, and the title its card's link text shows. */
export interface CreatedSubpage {
  path: string;
  title: string;
}

type OutsideAnswer = "no" | "writing" | "later" | { properties: boolean; again: boolean };

const NO_LISTING = workspaceIndex([]);

export function isUserEditTransaction(tr: Transaction): boolean {
  return tr.docChanged && !tr.getMeta("appendedTransaction") && tr.getMeta("addToHistory") !== false;
}

/** Puts a space at the end of the line the caret ends, which the file doesn't keep:
 * the next word is written after it, and without it became one with the last.
 * Whether it did. */
function spaceAtEnd(tr: Transaction): boolean {
  const { $head, empty } = tr.selection;
  if (!empty || !/^(paragraph|heading)$/.test($head.parent.type.name) || $head.parentOffset !== $head.parent.content.size) return false;
  if (!$head.nodeBefore?.isText || $head.nodeBefore.text!.endsWith(" ")) return false;
  tr.insertText(" ").setMeta("addToHistory", false);
  return true;
}

/** After `tr` put other blocks in the place of some: a caret that stood in one that
 * went stands as far into the one that came for it. */
function keepCaret(tr: Transaction, { empty, $head }: Selection) {
  if (!empty || !$head.parent.isTextblock || !tr.mapping.mapResult($head.pos).deleted) return;
  const at = tr.mapping.map($head.before(), -1);
  const block = tr.doc.nodeAt(at);
  if (block?.isTextblock) tr.setSelection(TextSelection.create(tr.doc, at + 1 + Math.min($head.parentOffset, block.content.size)));
}

async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const nextFrame = () =>
  new Promise<void>((resolve) => {
    // rAF doesn't run in a hidden window; don't wait forever for it.
    const timer = setTimeout(resolve, 50);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    });
  });

export class PageSession {
  readonly path: string;
  readonly host: HTMLDivElement;
  /** Resolves once the editor is ready for edits, or loading failed. */
  readonly ready: Promise<void>;
  /** Only shown, never changed or saved (PageSessionOptions.readOnly). */
  readonly readOnly: boolean;
  /** Raw frontmatter of the file ("" if none), shown read-only; front
   * matter in another format (Hugo's TOML or JSON) shows there too, as the
   * editor never gets it. */
  frontmatter = "";
  /** Finds and marks text on the page (⌘F, a search result's place). */
  readonly finder = new PageFinder(() => this.view);

  #store: PageStore;
  #onStatus?: (status: SessionStatus) => void;
  #onHistoryFailed?: (why: string) => void;
  #autosaveMs: number;
  #maxWaitMs: number;
  #retryMs: number;
  #uploadWaitMs: number;
  #onNotice?: (message: string) => void;
  #onOutside?: PageSessionOptions["onOutside"];
  #recovering: () => boolean;
  /** An older version, or its properties, were taken back on this page: what an undo
   * of that writes the page from is no longer so once another program wrote it. */
  #fileSteps = false;
  #onDocument?: () => void;
  #isPage: PageLookup;
  #index: () => WorkspaceIndex;
  /** Images added on this page: link → where it was saved. The listing doesn't
   * have them yet, and without it a `?` in the path would read as a query. */
  #savedImages = new Map<string, string>();
  #onLink?: (link: ClickedLink) => void;
  #cards: SubpageCards | null;
  #missing: MissingLinks | null;
  #subpages?: PageSessionOptions["subpages"];
  #paste?: PageSessionOptions["paste"];
  #pages?: PageSessionOptions["pages"];
  #folds?: PageSessionOptions["folds"];
  #intent: UserIntent;
  #crepe: Crepe | null = null;
  #file: MarkdownFile | null = null;
  /** Exact text and hash of the file on disk (as last read or written). */
  #diskText = "";
  #diskHash = "";
  /** The page in the app's own notation, for the version on disk. */
  #baseline = "";
  /** The next save is the first of a sitting: the version it replaces is kept,
   * since once the page is left nothing here brings it back (docs/history.md).
   * (For `live`: so is the first one after another program's text was taken in.) */
  #first = true;
  /** Something was saved since the page's text was last kept (endSitting). */
  #toKeep = false;
  #armed = false;
  #loadFailed = false;
  /** The edits are being put somewhere (discard, closeKeepingCopy): nothing
   * is saved, and no autosave or retry is scheduled. */
  #frozen = false;
  #dirty = false;
  #edits = 0;
  /** Of every page since the app started, saved or not: it only grows. */
  static edits = 0;
  /** What unsavedText gave last, and after how many edits. */
  #unsaved: { edits: number; text: string | null } | null = null;
  #dirtySince: number | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #queue: Promise<void> = Promise.resolve();
  #status: SessionStatus = { state: "loading" };
  /** The file on disk is not the version we loaded; waiting for a decision. */
  #conflict = false;
  #conflictDeleted = false;
  /** The last write failed (not a conflict); a retry is scheduled. */
  #failed = false;
  /** The workspace's newer format that refused a write (another device
   * marked it meanwhile): nothing is saved or tried again from then on. */
  #refusedFormat: string | null = null;
  #destroyed = false;
  /** This session's recovery copy (one id per session, so a copy left by an
   * earlier run is never overwritten). */
  readonly recoveryId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  /** A copy was asked for and isn't done with (removed or moved to .trash/). */
  #recoveryActive = false;
  /** What the copy is to become next: the page's latest text ("write",
   * worked out only when it is written, so typing never waits for it), or
   * gone ("remove": its edits are in the page). The newest wish wins, and
   * the copy's writes and removals run one at a time, in order. */
  #copyWish: "write" | "remove" | null = null;
  /** The loop carrying out the wishes, while it runs. */
  #recoveryWriting: Promise<void> | null = null;
  /** When the next copy may be worked out (COPY_PAUSE_FACTOR). */
  #copyFreeAt = 0;
  /** Ends the loop's pause early, while it waits one out. */
  #wakeCopyLoop: (() => void) | null = null;
  /** How the copy's last write went (null before one ends). Only a write
   * that worked says the copy on disk holds the text it was given. */
  #recoveryLastWrite: { ok: true } | { ok: false; error: unknown } | null = null;
  /** Discarding the edits failed (.trash/ couldn't take them) and they
   * haven't been saved since. */
  #discardFailed = false;
  /** A look at what another program wrote is under way (takeOutside), and something
   * happened to the file since it began. */
  #looking = false;
  #touched = false;
  /** Another program may have written the page while it couldn't be shown (something
   * was unsaved, a word half put together): it is looked at when that has ended. */
  #lookLater = false;
  /** An input method is in the middle of a word, here or in a code block's editor. */
  #composing = false;
  /** Image uploads still in flight; their links land in the page when done. */
  #uploads = new Set<Promise<unknown>>();
  /** Set while a paste is handled: the editor hands pasted files to
   * #uploadImage during the paste event itself. */
  #pasting = false;
  /** Stops routing the page's file inputs to the app's open panel. */
  #unrouteFilePanels: () => void;

  constructor(options: PageSessionOptions) {
    this.path = options.path;
    this.#store = options.store;
    this.#onStatus = options.onStatus;
    this.#onHistoryFailed = options.onHistoryFailed;
    this.#autosaveMs = options.autosaveMs ?? AUTOSAVE_MS;
    this.#maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
    this.#retryMs = options.retryMs ?? RETRY_MS;
    this.#uploadWaitMs = options.uploadWaitMs ?? UPLOAD_WAIT_MS;
    this.#onNotice = options.onNotice;
    this.#onOutside = options.onOutside;
    this.#recovering = options.recovering ?? (() => false);
    this.#onDocument = options.onDocument;
    this.#isPage = options.isPage ?? (() => false);
    this.#index = options.index ?? (() => NO_LISTING);
    this.#onLink = options.onLink;
    this.#cards = options.cards ? new SubpageCards(options.cards) : null;
    this.#missing = options.isMissing ? new MissingLinks(options.isMissing) : null;
    this.#subpages = options.subpages;
    this.#paste = options.paste;
    this.#pages = options.pages;
    this.#folds = options.folds;
    this.readOnly = options.readOnly ?? false;
    this.host = document.createElement("div");
    this.host.className = "page-editor";
    options.container.appendChild(this.host);
    this.#intent = new UserIntent(this.host.ownerDocument);
    // Capture phase: noted before the editor inside handles the paste.
    this.host.addEventListener("paste", this.#notePaste, true);
    for (const what of ["compositionstart", "compositionend", "dragend", "focusout"]) this.host.addEventListener(what, this.#noteHands, true);
    // "Choose a picture" opens the app's panel, a sheet on its window, not the
    // webview's (filePanels.ts); the picked file comes to #uploadImage.
    this.#unrouteFilePanels = routeFilePanels(this.host, {
      pick: options.pickFiles ?? pickFiles,
      onError: (e) => {
        if (!this.#destroyed) this.#onNotice?.(`Couldn't add the file: ${describeError(e)}`);
      },
    });
    this.ready = this.#load();
  }

  #notePaste = () => {
    this.#pasting = true;
    setTimeout(() => (this.#pasting = false), 0);
  };

  #noteHands = (e: Event) => {
    if (e.type === "compositionstart") this.#composing = true;
    if (e.type === "compositionend") this.#composing = false;
    // (Once the editor has made its own of it.)
    if (e.type !== "compositionstart" && this.#lookLater) setTimeout(() => this.#lookLater && void this.takeOutside(), 0);
  };

  get status(): SessionStatus {
    return this.#status;
  }

  /** True while there are edits that are not on disk yet. */
  get isDirty(): boolean {
    return this.#dirty;
  }

  /** Discarding the edits failed and their recovery copy's last write
   * worked, or the workspace refused them for its newer format: the page can
   * be closed keeping them there (closeKeepingCopy). A refused page has no
   * other way off it, so the offer stays even while the copy can't be saved:
   * closing tries the copy again, and says why when it still can't. */
  get canCloseKeepingCopy(): boolean {
    if (!this.#onlyCopyLeft() || !this.#dirty || this.#destroyed) return false;
    return this.#refusedFormat !== null || (this.#recoveryActive && this.#recoveryLastWrite?.ok === true);
  }

  /** The recovery copy's last write failed (none is under way or waiting
   * counts as no answer yet). */
  get recoveryCopyFailed(): boolean {
    return this.#recoveryActive && this.#recoveryLastWrite?.ok === false;
  }

  /** The page couldn't be read or shown: it holds nothing of the person's, and
   * asking for it again reads it again. */
  get loadFailed(): boolean {
    return this.#loadFailed;
  }

  get isDestroyed(): boolean {
    return this.#destroyed;
  }

  /** The edits can't go anywhere but their recovery copy: .trash/ refused
   * them, or the workspace refused to be written for its newer format. */
  #onlyCopyLeft(): boolean {
    return this.#discardFailed || this.#refusedFormat !== null;
  }

  /** The ProseMirror view, once loaded. */
  get view(): EditorView | null {
    return this.#crepe ? this.#view() : null;
  }

  /** Whether the keyboard goes to the page, or to a field in it. */
  get hasFocus(): boolean {
    return this.host.contains(document.activeElement);
  }

  get place(): PagePlace | null {
    if (!this.view) return null;
    const { doc, selection } = this.view.state;
    const { anchor, head, to, $to } = selection;
    const space = selection.empty && $to.parent.isTextblock && $to.parentOffset === $to.parent.content.size && $to.nodeBefore?.isText === true && $to.nodeBefore.marks.length === 0 && $to.nodeBefore.text!.endsWith(" ");
    return { anchor, head, space, after: doc.textBetween(to, doc.content.size, "\n"), size: doc.content.size, folds: foldsOf(this.view.state) };
  }

  /** The top of the caret's line in the window, while the page has the keyboard. */
  get caretTop(): number | null {
    const view = this.view;
    return view && this.hasFocus ? view.coordsAtPos(view.state.selection.head).top : null;
  }

  /** Puts the caret at `place`, and opens and closes the callouts, as an earlier session of this page had it. When
   * the text before it has changed since (a link that follows a rename, the
   * other version of the page), it still comes before the same text; when both
   * have, it is only about there. */
  goTo({ anchor, head, after, size, space, folds }: PagePlace) {
    const view = this.view;
    if (!view) return;
    const { doc, tr } = view.state;
    const longer = doc.content.size - size;
    const to = Math.max(anchor, head) + longer;
    const shift = to >= 0 && doc.textBetween(to, doc.content.size, "\n") === after ? longer : 0;
    const at = (pos: number) => doc.resolve(Math.max(0, Math.min(pos + shift, doc.content.size)));
    tr.setSelection(TextSelection.between(at(anchor), at(head)));
    if (space) spaceAtEnd(tr);
    view.dispatch(foldAs(tr, folds));
  }

  /** The top `height` pixels of what scrolls the page are covered, by what is
   * said about it: the editor scrolls the caret out from under it. At the bottom
   * the caret's line keeps room below it, so the end of a page isn't written on
   * the window's very edge. */
  cover(height: number) {
    this.view?.setProps({
      scrollThreshold: { top: height, right: 0, bottom: ROOM_BELOW, left: 0 },
      scrollMargin: { top: height + 5, right: 5, bottom: ROOM_BELOW, left: 5 },
    });
  }

  /** Whether files can be added to the page. */
  get takesFiles(): boolean {
    return this.view?.editable === true && !this.host.inert;
  }

  /** Files let go beside the page's text, not on it: they are added as those
   * let go on the block at that height. */
  dropFiles(files: File[], at: { x: number; y: number }) {
    if (this.view && this.takesFiles) dropFiles(this.view, files, at);
  }

  /** Gives the page the keyboard, with the caret where it is in it (the start,
   * in a page just opened). */
  focus() {
    this.view?.focus();
  }

  /** The caret on an empty line above the page's text, to begin writing there (Enter in
   * the title): at the start of the first heading, the next words became part of it. The
   * line is only somewhere to type, and isn't in the file while it is empty. */
  focusAbove() {
    this.#caretAbove();
    this.view?.focus();
  }

  /** The same without the keyboard, which stays where it is. */
  #caretAbove() {
    const view = this.view;
    if (!view) return;
    const { doc, schema, tr } = view.state;
    const first = doc.firstChild;
    const isEmpty = first?.type.name === "paragraph" && first.content.size === 0;
    if (!isEmpty && !this.readOnly) tr.insert(0, schema.nodes.paragraph.create({ spare: true })).setMeta("addToHistory", false);
    view.dispatch(tr.setSelection(TextSelection.atStart(tr.doc)).scrollIntoView());
  }

  /** Types `text` at the caret, a line break as Enter: an edit of the person's,
   * who typed it before the page was there. `above`: on an empty line above the page's
   * text, whatever is selected in it (Enter in the title, focusAbove). */
  type(text: string, above = false) {
    const view = this.view;
    if (!view || !this.#armed || this.readOnly) return;
    this.#intent.touch();
    if (above) this.#caretAbove();
    // (Not into the photos a page starts with.)
    const below = lineAfterSelectedBlock(view.state, "");
    if (below) view.dispatch(below);
    text.split("\n").forEach((line, i) => {
      if (i > 0) splitBlock(view.state, view.dispatch);
      if (line !== "") view.dispatch(view.state.tr.insertText(line).scrollIntoView());
    });
  }

  /** The page as Markdown, body only, all of it in the app's own notation. (A
   * save keeps the source of what wasn't changed: pageMarkdown.) */
  currentMarkdown(): string {
    return this.#serialize();
  }

  /** What Copy as Markdown copies: what is selected, else the page, as its file has it. */
  markdownToCopy(): { text: string; whole: boolean } {
    const selected = this.#crepe && markdownOfSelection(this.#crepe);
    return selected === null ? { text: this.#pageText(), whole: true } : { text: selected, whole: false };
  }

  /** The page as Markdown, body only, as a save writes it. */
  pageMarkdown(): string {
    return composeBody(this.#crepe!).text;
  }

  /** The page's full text while it has edits that aren't on disk, for the
   * search to look in; null when it has none (or can't be turned into
   * Markdown now). Worked out once for each edit. */
  unsavedText(): string | null {
    if (!this.#dirty || !this.#crepe || !this.#file) return null;
    if (this.#unsaved?.edits !== this.#edits) {
      let text: string | null = null;
      try {
        text = this.#pageText();
      } catch {
        // The disk's version is searched.
      }
      this.#unsaved = { edits: this.#edits, text };
    }
    return this.#unsaved.text;
  }

  /** Whether there is anything to undo, or redo, in the page's text. */
  has(way: "undo" | "redo"): boolean {
    const state = this.view?.state;
    return state !== undefined && (way === "undo" ? undoDepth(state) : redoDepth(state)) > 0;
  }

  /** The workspace may have changed: the cards are worked out again, and what
   * leads nowhere, and pictures that weren't there are looked for once more. */
  refreshCards() {
    this.#cards?.refresh();
    this.#missing?.refresh();
    lookForPicturesAgain(this.host);
  }

  /** Scrolls to the heading `parts` names (headings.ts), by its text as shown
   * or as the file writes it, opening the closed callouts that hide it; with no
   * such heading, nothing happens. */
  scrollToHeading(parts: readonly string[]) {
    const view = this.view;
    if (!view || parts.length === 0) return;
    const headings: (PageHeading & { pos: number })[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.name !== "heading") return true;
      headings.push({ pos, level: node.attrs.level as number, texts: [node.textContent, headingSource(this.#crepe!, node)] });
      return false;
    });
    const heading = headings[findHeading(headings, parts)];
    if (heading) openAround(view, heading.pos);
    const dom = heading ? view.nodeDOM(heading.pos) : null;
    if (dom instanceof Element) dom.scrollIntoView({ block: "start" });
  }

  /** The markdown the editor produced for the file as loaded or last saved. */
  baselineMarkdown(): string {
    return this.#baseline;
  }

  async #load(): Promise<void> {
    try {
      const page = await this.#store.readPage(this.path);
      if (this.#destroyed) return;
      this.#diskText = page.text;
      this.#diskHash = page.hash;
      this.#file = splitMarkdownFile(page.text);
      this.frontmatter = this.#file.frontmatter || this.#file.foreign;
      // Properties take their place now, not after the text, which they would push down.
      this.#onStatus?.(this.#status);

      const crepe = createCrepe({
        root: this.host,
        markdown: editorMarkdown(this.#file),
        images: {
          upload: (file) => this.#uploadImage(file),
          displayUrl: (src) => this.#imageUrl(src),
          keptOut: (src) => this.#isKeptOut(src),
          embedded: (source) => this.#embeddedPicture(source),
          notice: (message) => this.#onNotice?.(message),
        },
        // A typed path into the workspace is stored as the app writes links.
        links: {
          typed: (href) => typedHref(this.path, href, this.#isPage),
          open: (link) => {
            if (!this.#destroyed) this.#onLink?.(link);
          },
        },
        cards: this.#cards ?? undefined,
        missing: this.#missing ?? undefined,
        subpage: this.#subpages && {
          offered: () => this.#subpages!.offered(),
          create: () => this.#createSubpage(),
        },
        paste: this.#paste && { ...this.#paste, page: this.path, notice: (message) => this.#onNotice?.(message) },
        // A picked page is linked as the app links any page (`/page` too).
        pages: this.#pages && { pages: this.#pages, href: (path) => relativeHref(this.path, path) },
      });
      // Nothing can be typed or clicked until loading is done, so no keystroke
      // can slip in before edits are tracked. `inert`, not crepe.setReadonly:
      // code blocks and images read `editable` when they're made and when their
      // own node changes, which loading can do (the trailing paragraph after a
      // code block), and stock Milkdown doesn't tell them again when it's set
      // back: every one in the file would stay locked for good.
      this.host.inert = true;
      // A page that's read-only for good is so from the start.
      if (this.readOnly) crepe.setReadonly(true);
      crepe.editor.use(this.#editTracker());
      crepe.editor.use(watchFolds(() => this.#keepFolds()));
      await crepe.create();
      if (this.#destroyed) {
        await crepe.destroy();
        return;
      }
      this.#crepe = crepe;
      // Toggles and cards as the person left them, before anything is seen.
      const kept = this.#folds?.kept() ?? [];
      if (kept.length > 0) this.#view().dispatch(foldAsKept(this.#view().state.tr, kept).setMeta("addToHistory", false));
      this.#onDocument?.();

      // Let Milkdown finish its own load-time changes (list items restore
      // the selection a frame after mounting; plugins append fixes such as
      // a trailing paragraph on the first transaction), then run one empty
      // transaction so any remaining fixes happen now, not on the first click.
      await nextFrame();
      await nextFrame();
      if (this.#destroyed) return;
      this.#view().dispatch(this.#view().state.tr.setMeta("addToHistory", false));
      await nextFrame();
      if (this.#destroyed) return;

      // Read-only: never armed or editable, so no change is ever an edit to save.
      if (!this.readOnly) {
        this.#baseline = rememberOpened(crepe);
        this.#intent.reset();
        this.#armed = true;
      }
      this.host.inert = false;
      this.cover(0);
      this.#setStatus({ state: "clean" });
    } catch (e) {
      // An editor that is up by now stays inert: edits aren't tracked, so what
      // was typed in it would never be saved.
      this.#loadFailed = true;
      if (!this.#destroyed) this.#setStatus({ state: "error", message: describeError(e) });
    }
  }

  /** Tells the app which toggles and cards stand otherwise than the file says: when one
   * was opened or closed, and when the page closes (a title may have changed since). */
  #keepFolds() {
    if (this.#folds && this.#crepe && !this.#loadFailed && !this.host.inert) this.#folds.keep(unlikeMarks(this.#view().state, this.finder.openForNow));
  }

  /** Saves an added image into the page's `_assets` folder (Rust applies
   * FORMAT's file-name rules); returns the link to it. */
  #uploadImage(file: File): Promise<string> {
    // An image pasted without a name of its own (a screenshot, say) gets
    // "Pasted image <stamp>" (FORMAT "File names"); a dropped or picked file,
    // or one copied in Finder and pasted, keeps its name.
    const name = this.#pasting ? pastedFileName(file.name, file.type, new Date()) : file.name;
    const upload = (async () => {
      try {
        const saved = await this.#store.saveAttachment(this.path, name, await fileToBase64(file));
        const href = relativeHref(this.path, saved);
        this.#savedImages.set(href, saved);
        return href;
      } catch (e) {
        this.#onNotice?.(`Couldn't add the image "${name}": ${describeError(e)}`);
        throw e;
      } finally {
        // The picture lands in the page right after this, and so do others added
        // with it once the last of them has ended, stored or not: that change
        // comes from the person's upload, however long the upload took.
        this.#intent.touch();
      }
    })();
    this.#uploads.add(upload);
    void upload.finally(() => this.#uploads.delete(upload)).catch(() => undefined);
    return upload;
  }

  /**
   * Waits until in-flight uploads have put their links into the page, but
   * not forever: a stuck upload mustn't block switching pages or quitting
   * (the image file, if it arrives, is still saved in the page's `_assets`).
   */
  async #settleUploads() {
    const giveUpAt = performance.now() + this.#uploadWaitMs;
    while (this.#uploads.size > 0) {
      const left = giveUpAt - performance.now();
      if (left <= 0) {
        this.#onNotice?.(`A picture was still being added to “${fileNameOf(this.path)}”, so it isn't saved on that page.`);
        return;
      }
      await Promise.race([Promise.allSettled([...this.#uploads]), new Promise((r) => setTimeout(r, left))]);
      // The editor inserts the link in its own callback on the same promise.
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  /** Makes a subpage (the link to it goes where the `/` was): its card lands in
   * the page right after this resolves, a change that comes from the person's
   * choosing Page, however long the dialog took. */
  async #createSubpage(): Promise<NewSubpage | null> {
    const created = await this.#subpages!.create();
    if (!created || this.#destroyed) return null;
    this.#intent.touch();
    return { href: relativeHref(this.path, created.path), title: created.title };
  }

  /** Workspace images are shown through the app's own protocol, which only
   * serves the current workspace (src-tauri/src/media.rs). */
  #imageUrl(src: string): string {
    const target = this.#savedImages.get(src) ?? resolveHrefIn(this.#index(), this.path, src);
    return target === null ? src : (fileUrl(target) ?? src);
  }

  /** The picture an embed shows: the file real Obsidian opens for its name. */
  #embeddedPicture(source: string): EmbeddedPicture {
    const { target } = wikilinkParts(source);
    const { path } = obsidianOpens(this.#index(), this.path, wikilinkPath(target));
    if (path !== null) return { url: fileUrl(path) ?? path };
    return linkTarget(this.#index(), this.path, { kind: "wikilink", source }).kind === "ignored" ? { keptOut: target.trim() } : null;
  }

  #isKeptOut(src: string): boolean {
    const target = resolveHrefIn(this.#index(), this.path, src);
    return target !== null && isInIgnored(this.#index(), target);
  }

  #view() {
    return this.#crepe!.editor.action((ctx) => ctx.get(editorViewCtx));
  }

  #editTracker() {
    return $prose(
      () =>
        new Plugin({
          key: new PluginKey("relievo-edit-tracker"),
          state: {
            init: () => null,
            apply: (tr, value) => {
              this.#onTransaction(tr);
              return value;
            },
          },
        }),
    );
  }

  #onTransaction(tr: Transaction) {
    for (const step of tr.steps) if (step instanceof FileStep) this.#fileIs(step);
    if (tr.docChanged) this.#onDocument?.();
    if (!this.#armed || this.#destroyed) return;
    if (!isUserEditTransaction(tr) || !this.#intent.isRecent()) return;
    this.#edits++;
    PageSession.edits++;
    this.#dirty = true;
    this.#dirtySince ??= performance.now();
    // The recovery copy follows every change (a refused page takes none from
    // the person, but an image link still arriving goes in too). This runs
    // before the view has the new state; the copy takes it right after.
    queueMicrotask(() => this.#updateRecovery());
    // A conflict waits for a decision and a failed write for its retry;
    // typing meanwhile must not start a write on every keystroke.
    if (this.#conflict || this.#failed || this.#refusedFormat !== null) return;
    if (this.#status.state !== "dirty") this.#setStatus({ state: "dirty" });
    this.#schedule(this.#autosaveMs);
  }

  /** The page's file is another one but for what the editor holds: a version was
   * taken back, or its properties, or that was undone or done again. */
  #fileIs({ from, to }: FileStep) {
    if (!this.#file || !this.#crepe) return;
    this.#fileSteps = true;
    const [was, next] = [splitMarkdownFile(from), splitMarkdownFile(to)];
    // (Properties something else has changed since stay.)
    const { bom, frontmatter, foreign } = this.frontmatter === (was.frontmatter || was.foreign) ? next : this.#file;
    this.#file = { ...next, bom, frontmatter, foreign, body: foreign + next.body.slice(next.foreign.length) };
    this.frontmatter = frontmatter || foreign;
    if (editorMarkdown(was) !== editorMarkdown(next)) writeFrom(this.#crepe, editorMarkdown(next));
    queueMicrotask(() => this.#onStatus?.(this.#status));
  }

  /** Autosave timer: `delay` after the last edit, but no later than
   * `maxWaitMs` after the first unsaved one. Retries use a plain delay. */
  #schedule(delay: number, capByMaxWait = true) {
    // Thawing schedules what's due then.
    if (this.#frozen) return;
    this.#clearTimer();
    const waited = this.#dirtySince === null ? 0 : performance.now() - this.#dirtySince;
    const wait = capByMaxWait ? Math.max(0, Math.min(delay, this.#maxWaitMs - waited)) : delay;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush();
    }, wait);
  }

  #clearTimer() {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #serialize(): string {
    return serializeBody(this.#crepe!);
  }

  /** Saves pending edits now. Saves never overlap. */
  flush(): Promise<void> {
    this.#clearTimer();
    return this.#enqueue(() => this.#save(false));
  }

  /**
   * A page operation writes `write` over this page through `run`, changing only
   * its frontmatter (a reorder's `order:`), and the page takes that as it is:
   * it stays open, with its scroll, caret and undo. In turn with saves, so none
   * overlaps it, and what is typed meanwhile is saved after it, over the new
   * version: what it wrote is the version the outside-change check goes on from.
   * Resolves false, with nothing run, when the body it writes isn't the one the
   * page knows (changed outside since, or typed and saved since the plan was
   * made). `run` resolves to the new hash; if it fails, the page stays as it was
   * and the error comes back.
   */
  async takeFrontmatter(write: PageWrite, run: () => Promise<string>): Promise<boolean> {
    let took = false;
    await this.#enqueue(async () => {
      const [was, next] = [splitMarkdownFile(this.#diskText), splitMarkdownFile(write.text)];
      if (was.body !== next.body || was.bom !== next.bom) return;
      const hash = await run();
      this.#diskText = write.text;
      this.#diskHash = hash;
      this.#file = splitMarkdownFile(write.text);
      this.frontmatter = this.#file.frontmatter || this.#file.foreign;
      took = true;
      // Unsaved edits' copy: with the new frontmatter, on the new version.
      this.#updateRecovery();
      this.#onStatus?.(this.#status);
    });
    return took;
  }

  // --- What another program wrote (docs/history.md) -----------------------------------

  /** Whether the page is only what its file held: nothing typed, pasted or added that
   * isn't in it, or in a recovery copy, or on its way into the page. */
  #isJustItsFile(): boolean {
    if (!this.#crepe || !this.#file || this.#destroyed || this.#frozen || this.host.inert || !(this.#armed || this.readOnly)) return false;
    if (this.#dirty || this.#conflict || this.#failed || this.#refusedFormat !== null || this.#recoveryActive || this.#uploads.size > 0 || this.#recovering()) return false;
    const view = this.#view();
    const field = document.activeElement;
    // (What is typed in a caption or a link's field isn't an edit yet.)
    const inField = field !== null && this.host.contains(field) && /^(INPUT|TEXTAREA|SELECT)$/.test(field.tagName);
    return !this.#composing && !view.composing && !view.dragging && !inField;
  }

  /**
   * Another program may have written the page's file: when the page has nothing
   * unsaved, it shows what is there now, with the caret and the scroll where they
   * were. (What it showed goes to the page's earlier versions, by Rust.) With
   * anything unsaved nothing is taken: the next save finds the file changed, and
   * asks. Resolves once that is settled.
   */
  async takeOutside(): Promise<void> {
    if (this.#looking) {
      this.#touched = true;
      return;
    }
    this.#looking = true;
    try {
      let since = performance.now();
      while (!this.#destroyed) {
        this.#touched = false;
        this.#lookLater = false;
        // (A copy whose edits are saved is on its way out.)
        if (!this.#dirty) await this.#recoverySettled();
        const answer = await this.#lookOutside(Math.round(performance.now() - since));
        if (answer === "later") {
          this.#lookLater = true;
          return;
        }
        if (typeof answer === "object") {
          this.#onOutside?.(answer);
          if (answer.again) return;
          since = performance.now();
        }
        if (answer === "writing") await new Promise((r) => setTimeout(r, LOOK_AGAIN_MS));
        else if (!this.#touched) return;
      }
    } finally {
      this.#looking = false;
    }
  }

  /** One look, in turn with saves. "writing": to be asked again soon; "later": not
   * while the page is as it is. */
  async #lookOutside(waited: number): Promise<OutsideAnswer> {
    let answer: OutsideAnswer = "later";
    await this.#enqueue(async () => {
      if (!this.#isJustItsFile()) return;
      const [known, edits] = [this.#diskHash, this.#edits];
      const look = await this.#store.lookAtPage(this.path, known, waited).catch(() => null);
      // The person may have begun to type meanwhile. From here to the end nothing waits.
      if (!this.#isJustItsFile() || this.#edits !== edits || this.#diskHash !== known) return;
      if (look?.kind === "changed") answer = this.#show(look.text, look.hash);
      else answer = look?.kind === "notYet" && !look.open ? "writing" : "no";
    });
    return answer as OutsideAnswer;
  }

  /** Puts another program's text in the place of the page's. */
  #show(text: string, hash: string): { properties: boolean; again: boolean } {
    const crepe = this.#crepe!;
    const view = this.#view();
    const was = this.frontmatter;
    const file = splitMarkdownFile(text);
    const again = { properties: true, again: true };
    if (this.#fileSteps) return again;
    const { place } = this;
    try {
      const steps = stepsBack(parseBody(crepe, editorMarkdown(file)), view.state.doc, true);
      holdingPlace(view, () => {
        const tr = view.state.tr.setMeta("addToHistory", false);
        for (const step of steps) tr.step(step);
        keepCaret(tr, view.state.selection);
        view.dispatch(tr);
        return tr.mapping;
      });
      writeFrom(crepe, editorMarkdown(file));
      // What a save would write now must be what is there: then an edit elsewhere
      // changes nothing of it.
      const { own, text: body } = composeBody(crepe);
      if (composeMarkdownFile(file, body) !== text) return again;
      this.#baseline = own;
      const tr = view.state.tr;
      if (place?.space && spaceAtEnd(tr)) view.dispatch(tr);
    } catch {
      return again;
    }
    this.#file = file;
    this.frontmatter = file.frontmatter || file.foreign;
    this.#diskText = text;
    this.#diskHash = hash;
    // Their text is another program's until the person changes it: that is kept then.
    this.#first = true;
    this.#toKeep = false;
    this.#unsaved = null;
    this.#setStatus({ state: "clean", outside: true });
    return { properties: was !== this.frontmatter, again: false };
  }

  /** Opened again for another program's text: that is said here too. */
  saysOutside() {
    if (this.#status.state === "clean") this.#setStatus({ state: "clean", outside: true });
  }

  /** After a conflict: copy the outside version to .trash/ and save ours. */
  keepMine(): Promise<void> {
    return this.#enqueue(() => this.#save(true));
  }

  #enqueue(job: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(job);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #save(keepMine: boolean): Promise<void> {
    // Keep mine too: it skips the edit check below.
    if (!this.#crepe || !this.#file || this.#destroyed || this.#frozen || this.readOnly) return;
    // The workspace refused this page's edits: it would refuse them again.
    if (this.#refusedFormat !== null) return;
    if (!keepMine && (!this.#dirty || this.#conflict)) return;

    const editsAtStart = this.#edits;
    let markdown: string;
    let text: string;
    try {
      const body = composeBody(this.#crepe);
      markdown = body.own;
      text = composeMarkdownFile(this.#file, body.text);
    } catch (e) {
      this.#writeFailed(`Couldn't turn the page into Markdown: ${describeError(e)}`, keepMine);
      return;
    }

    const sameProperties = () => {
      const { frontmatter, foreign } = splitMarkdownFile(this.#diskText);
      return this.frontmatter === (frontmatter || foreign);
    };
    if (!keepMine && (text === this.#diskText || (markdown === this.#baseline && sameProperties()))) {
      // Same content as on disk (e.g. an edit was undone): nothing to write.
      if (this.#edits === editsAtStart) {
        this.#dirty = false;
        this.#dirtySince = null;
        this.#failed = false;
        this.#discardFailed = false;
        this.#setStatus({ state: "clean" });
        this.#dropRecovery();
      }
      return;
    }

    this.#setStatus({ state: "saving" });
    try {
      const result = await this.#store.writePage(this.path, text, this.#diskHash, keepMine, this.#first);
      this.#first = false;
      this.#toKeep = true;
      if (result.historyFailed) this.#onHistoryFailed?.(result.historyFailed);
      this.#diskText = text;
      this.#diskHash = result.hash;
      this.#baseline = markdown;
      this.#conflict = false;
      this.#failed = false;
      this.#discardFailed = false;
      if (this.#edits === editsAtStart) {
        this.#dirty = false;
        this.#dirtySince = null;
        this.#dropRecovery();
        this.#setStatus({ state: "saved", trashed: result.trashed });
      } else {
        // The copy holds those edits (or will): it stays, now based on what
        // this save wrote, so a Restore after a crash doesn't set the app's
        // own save aside as an outside version.
        this.#updateRecovery();
        // More edits arrived during the write: save them soon too.
        this.#setStatus({ state: "dirty" });
        if (this.#timer === null) this.#schedule(this.#autosaveMs);
      }
    } catch (e) {
      if (isFsError(e) && e.kind === "conflict") {
        this.#conflict = true;
        this.#conflictDeleted = e.deleted;
        this.#failed = false;
        this.#clearTimer();
        this.#setStatus({ state: "conflict", deleted: e.deleted });
        this.#updateRecovery();
      } else if (isFsError(e) && e.kind === "readOnly") {
        this.#refused(e.format);
      } else {
        this.#writeFailed(describeError(e), keepMine);
      }
    }
  }

  /** The workspace refused the write: another device marked it with a newer
   * format since it was opened (FORMAT "Version"), so nothing on the page
   * can be saved any more. Trying again would be refused too: the page
   * turns read-only, and its edits stay on it and in their recovery copy,
   * to be closed keeping them there (closeKeepingCopy). */
  #refused(format: string) {
    this.#refusedFormat = format;
    this.#failed = false;
    this.#clearTimer();
    // An image still uploading has its file saved already; its link lands
    // in the page when the upload answers, and a read-only editor would drop
    // it. So the page turns read-only once those links are in (the recovery
    // copy follows them, #onTransaction), at once when none is in flight.
    if (this.#uploads.size === 0) this.#crepe?.setReadonly(true);
    else void this.#settleUploads().then(() => !this.#destroyed && this.#crepe?.setReadonly(true));
    this.#setStatus({ state: "refused", format, message: pageMarkedNewerMessage(format) });
    this.#updateRecovery();
  }

  #writeFailed(message: string, keepMine: boolean) {
    if (keepMine || this.#conflict) {
      // Keep the conflict choices on screen; the person can try again.
      this.#setStatus({ state: "conflict", deleted: this.#conflictDeleted, message });
    } else {
      this.#failed = true;
      this.#setStatus({ state: "error", message });
      this.#schedule(this.#retryMs, false);
    }
    this.#updateRecovery();
  }

  /** The page's full text as a save would write it. */
  #pageText(): string {
    return composeMarkdownFile(this.#file!, composeBody(this.#crepe!).text);
  }

  /** Writes the current page text into the recovery copy (latest wins). */
  #updateRecovery() {
    if (!this.#dirty || this.#destroyed || !this.#file || !this.#crepe) return;
    this.#recoveryActive = true;
    this.#copyWish = "write";
    this.#recoveryWriting ??= this.#copyLoop();
  }

  /** The edits are in the page: the copy goes, unless newer unsaved text
   * goes into it meanwhile (a newer wish replaces this one). */
  #dropRecovery() {
    if (!this.#recoveryActive) return;
    this.#copyWish = "remove";
    // The pause is for working out copies; a removal needn't wait it out
    // (saving, closing and quitting wait for it).
    this.#wakeCopyLoop?.();
    this.#recoveryWriting ??= this.#copyLoop();
  }

  async #copyLoop(): Promise<void> {
    try {
      // Keys typed in one go (or the transactions of one paste) make one write.
      await new Promise((r) => setTimeout(r, 0));
      while (this.#copyWish !== null) {
        const wish = this.#copyWish;
        this.#copyWish = null;
        // A closed session (the app died, as far as it's concerned) writes no
        // more; a removal still goes, as its edits are in the page.
        if (wish === "write" && this.#destroyed) break;
        if (wish === "remove") {
          try {
            await this.#store.removeRecovery(this.recoveryId);
          } catch {
            // A copy left behind is offered again on the next launch, unless
            // its page holds its text by then.
          }
          if (this.#copyWish === null) {
            this.#recoveryActive = false;
            this.#recoveryLastWrite = null;
          }
          continue;
        }
        const wait = this.#copyFreeAt - performance.now();
        if (wait > 0) {
          // Still wanted, unless something newer comes meanwhile; a removal
          // ends the pause (#dropRecovery).
          this.#copyWish ??= "write";
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => this.#wakeCopyLoop?.(), wait);
            this.#wakeCopyLoop = () => {
              clearTimeout(timer);
              this.#wakeCopyLoop = null;
              resolve();
            };
          });
          continue;
        }
        let text: string;
        const started = performance.now();
        try {
          text = this.#pageText();
        } catch {
          // The page can't be turned into Markdown now: the copy keeps what
          // its last write put there.
          continue;
        } finally {
          const took = performance.now() - started;
          this.#copyFreeAt = performance.now() + Math.min(COPY_PAUSE_MAX_MS, took * COPY_PAUSE_FACTOR);
        }
        let outcome: { ok: true } | { ok: false; error: unknown };
        try {
          await this.#store.writeRecovery(this.recoveryId, this.path, text, this.#diskHash);
          outcome = { ok: true };
        } catch (error) {
          // The page itself still shows why it can't save; discarding the
          // edits and closing the page check how this went.
          outcome = { ok: false, error };
        }
        const changed = this.#recoveryLastWrite?.ok !== outcome.ok;
        this.#recoveryLastWrite = outcome;
        // Whether the page can be closed keeping its copy may have changed.
        if (changed && !this.#destroyed) this.#onStatus?.(this.#status);
      }
    } finally {
      this.#recoveryWriting = null;
    }
  }

  /** Resolves once no copy write is waiting or under way. */
  async #recoverySettled() {
    while (this.#recoveryWriting) await this.#recoveryWriting;
  }

  /** The copy on disk holds the page's latest text: its last write worked,
   * and nothing newer is waiting. */
  #copyIsCurrent(): boolean {
    return (
      this.#recoveryActive &&
      this.#copyWish === null &&
      this.#recoveryWriting === null &&
      this.#recoveryLastWrite?.ok === true
    );
  }

  /**
   * Keeps unsaved edits in .trash/ before they leave the page: the recovery
   * copy is moved there when it holds the latest text, else the page's own
   * text goes there (and the copy, if any, is dropped). Runs frozen, so
   * nothing saves or touches the copy meanwhile. Resolves to what the
   * person should be told about the edits (null when there were none), or
   * to `failed` when .trash/ can't take them; the copy then stays as it is.
   */
  async #trashEdits(): Promise<{ note: string | null } | { failed: string }> {
    const hadEdits = this.#dirty;
    // A save under way ends first; none starts while frozen.
    await this.#queue;
    if (this.#destroyed || !this.#file || !this.#crepe) return { note: null };
    if (!this.#dirty) {
      if (!hadEdits) return { note: null };
      // That save put them into the page.
      const outside = this.#status.trashed ? ` The other version is in the Trash.` : "";
      return { note: `Your edits were saved before they could be discarded.${outside}` };
    }
    let text: string | null = null;
    let unserializable: { error: unknown } | null = null;
    try {
      text = this.#pageText();
    } catch (error) {
      unserializable = { error };
    }
    // The copy first: if .trash/ fails, it's what still holds the edits.
    this.#updateRecovery();
    await this.#recoverySettled();
    try {
      if (text === null) {
        // The page can't be turned into Markdown: only what the copy holds
        // (its last write that worked) can be kept.
        const why = describeError(unserializable?.error);
        const trashed = this.#recoveryActive ? await this.#store.trashRecovery(this.recoveryId) : null;
        return {
          note:
            trashed === null
              ? `Your discarded edits couldn't be kept: the page couldn't be turned into Markdown (${why}).`
              : `Your discarded edits are in the Trash, except the newest changes: the page couldn't be turned into Markdown (${why}).`,
        };
      }
      if (this.#copyIsCurrent()) {
        const trashed = await this.#store.trashRecovery(this.recoveryId);
        if (trashed !== null) return { note: "Your discarded edits are in the Trash." };
        // The copy is gone (removed outside the app): the page's text goes instead.
        this.#recoveryLastWrite = null;
      }
      await this.#store.trashEdits(this.recoveryId, this.path, text);
      return { note: "Your discarded edits are in the Trash." };
    } catch (e) {
      return { failed: this.#notTrashedNote(e, unserializable) };
    }
  }

  /** What the person is told when .trash/ refused discarded edits (`error`). */
  #notTrashedNote(error: unknown, unserializable: { error: unknown } | null): string {
    const why = describeError(error);
    const copy = this.#recoveryLastWrite;
    const note = this.#copyIsCurrent()
      ? `Your edits couldn't be moved to the Trash, so they are still here: ${why}`
      : `Your edits can't be kept anywhere: the Trash can't take them (${why}), and ${
          copy?.ok === false
            ? `their recovery copy couldn't be saved (${describeError(copy.error)})`
            : "they have no recovery copy"
        }. They stay on this page until that is fixed.`;
    if (!unserializable) return note;
    return `${note}${note.endsWith(".") ? "" : "."} Their newest changes can't be turned into Markdown (${describeError(
      unserializable.error,
    )}), so they can't be kept at all.`;
  }

  /**
   * Saves until everything typed so far is on disk (more typing may arrive
   * while a write is in flight). False if saving failed and edits remain.
   */
  async saveAll(): Promise<boolean> {
    await this.#settleUploads();
    for (let round = 0; round < 5; round++) {
      if (this.#dirty) {
        if (this.#destroyed) break;
        await this.flush();
        if (this.#conflict || this.#failed || this.#refusedFormat !== null) break;
        // More typing landed during the write: save that too.
        if (this.#dirty) continue;
      }
      // Saved: the copy goes before this says so, so quitting right after
      // leaves none behind.
      await this.#recoverySettled();
      // A key typed while waiting for that goes round again.
      if (!this.#dirty) break;
    }
    return !this.#dirty;
  }

  /**
   * For the system's quit request (the Dock's Quit, logout, shutdown): saves
   * everything, and what can't be saved (a conflict, a failed write, a
   * workspace marked newer) is made sure to be in its recovery copy, offered
   * at the next start. False when the edits are in neither.
   */
  async keepForQuit(): Promise<boolean> {
    if (await this.saveAll()) return true;
    if (this.#destroyed) return false;
    await this.#recoverySettled();
    if (!this.#copyIsCurrent()) {
      // The last write didn't work, or none was made yet: one more try.
      this.#updateRecovery();
      await this.#recoverySettled();
    }
    if (!this.#copyIsCurrent()) return false;
    // The copy holds the newest text that could be turned into Markdown:
    // when the page can't be now, its newest edits are in neither.
    try {
      this.#pageText();
    } catch {
      return false;
    }
    return true;
  }

  /**
   * Saves pending edits and closes the editor. Returns false, leaving the
   * page open, if edits could not be saved (conflict or write error).
   */
  async close(): Promise<boolean> {
    if (this.#destroyed) return true;
    do {
      if (!(await this.saveAll())) return false;
      await this.endSitting();
      // (A key typed meanwhile goes round again.)
    } while (this.#dirty);
    this.destroy();
    return true;
  }

  /**
   * The person leaves the page: what they made of it is kept among its earlier
   * versions, since another program may write the page while it is closed.
   * Never in the way of leaving: a disk that doesn't answer isn't waited for.
   */
  async endSitting(): Promise<void> {
    // (Edits left in their recovery copy: the page isn't what they made of it.)
    if (!this.#toKeep || this.#dirty || this.#destroyed) return;
    this.#toKeep = false;
    this.#first = true;
    const kept = this.#store.keepVersion(this.path, "left").then(
      (failed) => (failed === null ? undefined : this.#onHistoryFailed?.(failed)),
      () => undefined,
    );
    await Promise.race([kept, new Promise((r) => setTimeout(r, KEEP_WAIT_MS))]);
  }

  // --- Earlier versions (docs/history.md) ---------------------------------------

  /** What differs between `version`, the whole text of an older version
   * (lib/versionText.ts), and the page on screen. Changes nothing. */
  compareWith(version: string): VersionDifference | null {
    if (!this.#crepe || this.#destroyed) return null;
    const file = splitMarkdownFile(version);
    const page = this.#view().state.doc;
    const was = file.frontmatter || file.foreign;
    return {
      version,
      page,
      properties: was === this.frontmatter ? null : { was, is: this.frontmatter },
      rows: compareVersion(parseBody(this.#crepe, editorMarkdown(file)), page),
    };
  }

  /** The URL a picture in an older version is shown from (versionView.ts). */
  pictureUrl = (link: string, embed = false): string | null => {
    if (!embed) return this.#imageUrl(link);
    const at = this.#embeddedPicture(link);
    return at && "url" in at ? at.url : null;
  };

  /**
   * Takes back what an older version has: all of it, one part, or its
   * properties. An edit of the person's like any other, one step to undo; what
   * the page held before is kept as a version first (`notKept`: why it couldn't
   * be). Null when there is nothing to take it into: the page changed since it
   * was compared, or can't be edited now.
   */
  async takeBack(difference: VersionDifference, what: "all" | "properties" | VersionPart): Promise<{ notKept: string | null } | null> {
    let taken: { notKept: string | null } | null = null;
    await this.#enqueue(async () => {
      const editable = () => this.#crepe && this.#file && this.#armed && !this.#destroyed && !this.#frozen && !this.readOnly && !this.#conflict && this.#refusedFormat === null;
      if (!editable()) return;
      await this.#save(false);
      if (this.#dirty) {
        if (!this.#conflict) this.#onNotice?.("Nothing was taken back: the page has edits that can't be saved yet.");
        return;
      }
      const notKept = await this.#store.keepVersion(this.path, "older").catch(describeError);
      const view = editable() ? this.#view() : null;
      if (!view || view.state.doc !== difference.page) return;
      this.#take(view, difference, what);
      taken = { notKept };
      await this.#save(false);
    });
    return taken;
  }

  #take(view: EditorView, { version, page, properties }: VersionDifference, what: "all" | "properties" | VersionPart) {
    const tr = closeHistory(view.state.tr);
    const [now, then] = [splitMarkdownFile(this.#diskText), splitMarkdownFile(version)];
    if (what === "all") {
      // (Saved to the byte: FileStep makes the version what the page is written from.)
      for (const step of stepsBack(parseBody(this.#crepe!, editorMarkdown(then)), page)) tr.step(step);
      tr.step(new FileStep(this.#diskText, version));
    } else if (what !== "properties") takePart(tr, page, what);
    else if (properties) {
      const body = now.body.slice(now.foreign.length);
      // (A version that ended right at its closing fence: the text would be glued to it.)
      const gap = properties.was !== "" && body !== "" && !/[\r\n]$/.test(properties.was) ? now.eol : "";
      tr.step(new FileStep(this.#diskText, then.bom + properties.was + gap + body));
    }
    this.#intent.touch();
    view.dispatch(tr);
  }

  /** Puts `text` in the place of the match the finder is at, or of `all` it found: one
   * edit of the person's, one step to undo. The finder goes on to the next one. Null
   * when the page can't be edited now. */
  replace(typed: string, text: string, all: boolean): Replaced | null {
    const view = this.view;
    if (!view || !this.#armed || this.#destroyed || this.#frozen || this.readOnly) return null;
    const { found, current } = this.finder.matches;
    const places = all ? found : current ? [current] : [];
    const { tr } = view.state;
    const replaced = replaceFound(tr, places, typed, text);
    const last = places.at(-1);
    if (replaced.done > 0) {
      this.#intent.touch();
      dispatchAlone(view, tr);
    }
    if (all) this.finder.goOn(0);
    else if (last?.caption) this.finder.goOn(last.from, last.caption[0] + text.length);
    else if (last) this.finder.goOn(replaced.done > 0 ? last.from + text.length : last.to);
    return replaced;
  }

  /** Undoes the last edit, as ⌘Z on the page does. */
  undo(): boolean {
    const view = this.view;
    if (!view || this.readOnly || this.#destroyed) return false;
    this.#intent.touch();
    return undo(view.state, view.dispatch);
  }

  /** Does again what `undo` took back, as ⇧⌘Z does. */
  redo(): boolean {
    const view = this.view;
    if (!view || this.readOnly || this.#destroyed) return false;
    this.#intent.touch();
    return redo(view.state, view.dispatch);
  }

  /**
   * Closes without saving, on the person's request ("Use the other version",
   * "Discard my edits"). Edits that couldn't be saved are kept in .trash/;
   * resolves to what the person should be told about them (where they were
   * kept), or null when there were none. If .trash/ can't take them,
   * nothing is dropped: the page stays open with the edits (and their
   * recovery copy, if it could be written), a notice says why, and this
   * resolves to false.
   */
  async discard(): Promise<string | null | false> {
    // The person chose to drop the edits: no typing or saving until they're in .trash/.
    const thaw = this.#freeze();
    let outcome: { note: string | null } | { failed: string };
    try {
      outcome = await this.#trashEdits();
    } catch (e) {
      // Not a refusal from .trash/ (that's `failed`): the page is the person's again.
      thaw();
      throw e;
    }
    if ("failed" in outcome) {
      thaw();
      this.#discardFailed = true;
      this.#onNotice?.(outcome.failed);
      return false;
    }
    this.destroy();
    return outcome.note;
  }

  /**
   * After a failed discard, or a save the workspace refused for its newer
   * format: closes the page without saving the edits or moving them to
   * .trash/, leaving them in their recovery copy in the app's data folder,
   * to be restored or moved to .trash/ later like a copy an earlier run
   * left. Resolves false, leaving the page open, unless one of those
   * happened and the copy is known to hold the latest text (a notice says
   * why when the page can't be closed).
   */
  async closeKeepingCopy(): Promise<boolean> {
    if (!this.#onlyCopyLeft() || this.#destroyed) return false;
    // Image links still on their way into the page go into the copy too.
    await this.#settleUploads();
    const thaw = this.#freeze();
    // A save under way ends first; none starts while frozen.
    await this.#queue;
    if (!this.#onlyCopyLeft() || this.#destroyed) {
      thaw();
      if (!this.#destroyed) this.#onNotice?.("Your edits were saved in the meantime, so the page stays open.");
      return false;
    }
    await this.#recoverySettled();
    if (!this.#copyIsCurrent()) {
      // The last write didn't work, or there is no copy yet: one more try.
      this.#updateRecovery();
      await this.#recoverySettled();
    }
    if (!this.#copyIsCurrent()) {
      thaw();
      const copy = this.#recoveryLastWrite;
      this.#onNotice?.(
        copy?.ok === false
          ? `Your edits couldn't be kept as a recovery copy, so they are still here: ${describeError(copy.error)}`
          : "Your edits couldn't be kept as a recovery copy, so they are still here.",
      );
      return false;
    }
    this.destroy();
    return true;
  }

  /** Stops typing, edit tracking and saving (the autosave and retry timer
   * too) while the edits are being put somewhere; returns what undoes that,
   * which also schedules the retry or autosave that is due. */
  #freeze(): () => void {
    const wasArmed = this.#armed;
    this.#armed = false;
    this.#frozen = true;
    this.#clearTimer();
    this.#crepe?.setReadonly(true);
    return () => {
      this.#frozen = false;
      if (this.#destroyed) return;
      if (wasArmed) {
        // A page the workspace refused stays read-only.
        if (this.#refusedFormat === null) this.#crepe?.setReadonly(false);
        this.#armed = true;
      }
      if (this.#failed) this.#schedule(this.#retryMs, false);
      else if (this.#dirty && !this.#conflict) this.#schedule(this.#autosaveMs);
    };
  }

  /** Closes without saving or touching the recovery copy (as if the app died). */
  destroy() {
    if (this.#destroyed) return;
    this.#keepFolds();
    this.#destroyed = true;
    this.#armed = false;
    this.#clearTimer();
    this.#intent.dispose();
    this.host.removeEventListener("paste", this.#notePaste, true);
    for (const what of ["compositionstart", "compositionend", "dragend", "focusout"]) this.host.removeEventListener(what, this.#noteHands, true);
    this.#unrouteFilePanels();
    this.finder.clear();
    const crepe = this.#crepe;
    this.#crepe = null;
    this.host.remove();
    // Crepe's drop indicator hides itself on a 30 ms timer that throws once
    // the editor is gone, so pending timers get to run first.
    if (crepe) setTimeout(() => void crepe.destroy(), 100);
  }

  #setStatus(status: SessionStatus) {
    this.#status = status;
    this.#onStatus?.(status);
    if (this.#lookLater && (status.state === "clean" || status.state === "saved")) setTimeout(() => this.#lookLater && void this.takeOutside(), 0);
  }
}
