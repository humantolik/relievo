// Every reference in a page's bytes, and what a rename or move does to them
// (gaps 16 and 19, FORMAT "Links" and "Frontmatter keys").
//
// Finding: Markdown links, images and definitions, wikilinks and embeds,
// `src` and `href` in inline HTML and HTML blocks, `cover:` and `icon:` (as a
// plain path or in Obsidian's `"[[…]]"` form), and quoted wikilinks in user
// properties. The body is read with micromark (GFM, plus the editor's
// wikilink and math block constructs), so code spans, fences, indented code,
// escapes, autolinks, math blocks, HTML comments and the inside of `<script>`
// / `<style>` never count, and a wikilink is read before the Markdown around
// it, as the editor and Obsidian read it. A big page is read in pieces
// (markdownEvents.ts).
//
// Rewriting: given the moves (old path → new path: a page, its same-name
// folder, `_assets` and everything inside), only references the moves would
// break change, and only their path part: every other byte stays, the
// `#fragment`, `?query`, title, `<…>` form, `|alias`, `#heading`, `^block`
// and `\|` included. What a reference finds goes through linkResolver.ts:
// - Markdown links and HTML keep their form. One read relative to the page
//   stays relative (what VS Code and GitHub read), and when it must change it
//   is written as the app writes links, saying so (`./`, `../`); Obsidian's
//   root-relative and shortest-path ones stay while they still find the same
//   file, and keep that form when they must change (a shortest path as long as
//   it was, or longer when it no longer tells). A link spelled exactly as on
//   disk stays exact (a case-sensitive disk needs it); one that wasn't stays
//   as loose as it was. `.md` left out stays left out, a folder's `/` stays.
//   One the moves leave matching both next to the page and at the root gets
//   `./`: real Obsidian opens the root's (HANDOFF.md, "What real Obsidian does").
// - Wikilinks: a bare one that still finds the same file stays bare; one
//   that becomes ambiguous or would be captured by another file gets the
//   shortest path that settles it, else a relative one. A file at the root
//   captures one too, in Obsidian, while it finds the file next to the page:
//   that one gets `./`. `./` and `../` ones stay relative, `/` ones stay rooted.
//   A path a wikilink can't hold (`#`, `|`, `^`, `[`, `]`) is left and reported.
// - The page's own relative links are worked out again when it moves.
//   A link that climbs out of the workspace keeps pointing at the same place.
//   One to something missing keeps pointing at the same place too (it moves
//   along when it was inside what moved), so a restore finds it again; a
//   wikilink to nothing is left alone.
// - What is in a folder the app stays out of (`.notebookignore`) isn't listed, so
//   a link into one reads as missing here while it works on disk, in Obsidian
//   and on GitHub. Its folder tells how it is meant (linkResolver.ts,
//   `isInIgnored`): a relative one, a `../` wikilink too, keeps leading there
//   from the page's new place, and one from the root is left as it is. With
//   such folders, so is a link by name alone that finds nothing: it may be the
//   short path of a file in one.
// - A reference that was ambiguous before isn't touched, nor one that already
//   matched at the root too, and one that was missing and finds something after
//   the moves isn't changed.
// - Link text equal to the page's old title follows a rename (FORMAT
//   "Subpage cards"): the text of inline links and of full references, never
//   alt text, an alias, or a label that is its own reference.
// - Frontmatter edits go through frontmatter.ts, so YAML the app can't read
//   is never written, and an edit it refuses is reported (`notUpdated`).
//
// Every href the app writes comes from relativeHref (or the same per-segment
// encoding for the Obsidian forms), with `?` bare, in HTML attributes too: real
// Obsidian shows that and not `%3F` (`htmlSafe`), though a plain browser reads a
// query there. Pure functions: nothing reads the disk.
//
// A `?` in a destination is part of the path when the text up to a later `?` or
// the end names a file, read before the moves; with nothing there to tell, when it
// is in the name of a folder that is there, or the text ends in `.md` (links.ts's
// `pathCut`). Else it starts a query, which stays where it is.
//
// Known limits: inline math (`$…$`) isn't read here, so a link written
// inside it counts; `<a href>` text doesn't follow a rename.

import { decodeString } from "micromark-util-decode-string";
import type { Event, Token } from "../editor/syntax/micromark";
import { nameKey } from "./fileNames";
import {
  ONE_WIKILINK,
  quotedWikilinks,
  readFrontmatter,
  setFrontmatterKey,
  setQuotedWikilink,
  type EditRefusal,
  type QuotedWikilink,
} from "./frontmatter";
import {
  indexOfPaths,
  isInIgnored,
  linkPathOf,
  linkSplitsAtRoot,
  namesFile,
  obsidianTakenBy,
  pageFolderOf,
  resolveLinkPath,
  resolvePlainPath,
  resolveWikilink,
  wikilinkSplitsAtRoot,
  type Resolution,
  type WorkspaceIndex,
} from "./linkResolver";
import { decodeSegment, encodeHrefSegment, isExternalHref, pageDir, pageFolder, pathCut, relativeHref, resolvePath } from "./links";
import { eventPieces } from "./markdownEvents";
import { splitMarkdownFile } from "./markdownFile";
import { substringSet, type SubstringSet } from "./substringSearch";

// ---------------------------------------------------------------------------
// Moves

/** A page, folder or file that moves. A folder's move covers everything in it. */
export interface Move {
  readonly from: string;
  readonly to: string;
}

const isUnder = (key: string, prefix: string) => key === prefix || key.startsWith(`${prefix}/`);

const nfc = (path: string) => path.normalize("NFC");

/** The move that applies to `path`: the most specific one, matched by `key`. */
function moveFor(path: string, moves: readonly Move[], key: (path: string) => string = nfc): Move | null {
  const wanted = key(path);
  let best: Move | null = null;
  let depth = -1;
  for (const move of moves) {
    const segments = move.from.split("/").length;
    if (segments > depth && isUnder(wanted, key(move.from))) {
      best = move;
      depth = segments;
    }
  }
  return best;
}

const moved = (path: string, move: Move | null) =>
  move ? [move.to, ...path.split("/").slice(move.from.split("/").length)].join("/") : path;

/** Where `path` (spelled as on disk, as the listing has it) is after the
 * moves; the part below the moved entry keeps its own spelling. Matched by
 * NFC with letter case kept: on a case-sensitive disk `notes.md` is another
 * page than `Notes.md`. */
export function mapPath(path: string, moves: readonly Move[]): string {
  return moved(path, moveFor(path, moves));
}

/** mapPath for a path as a link spells it (a link to something missing):
 * the exact spelling first, else ignoring letter case. */
function mapLoosely(path: string, moves: readonly Move[]): string {
  return moved(path, moveFor(path, moves) ?? moveFor(path, moves, nameKey));
}

/** The moves for a page going from `from` to `to`: the page, and its same-name
 * folder as spelled on disk when it has one (a page named `_assets` never has). */
export function movesForPage(index: WorkspaceIndex, from: string, to: string): Move[] {
  const moves: Move[] = [{ from, to }];
  const folder = pageFolderOf(index, from);
  if (folder !== null) moves.push({ from: folder, to: pageFolder(to) });
  return moves;
}

/** The index after the moves. */
export function applyMoves(index: WorkspaceIndex, moves: readonly Move[]): WorkspaceIndex {
  return indexOfPaths(
    [...index.files].map((file) => mapPath(file, moves)),
    [...index.folders].map((folder) => mapPath(folder, moves)),
    // (Never moved, nor is a folder that holds one.)
    index.ignored,
  );
}

/** A page's title before and after a rename. */
export interface TitleChange {
  readonly from: string;
  readonly to: string;
}

/** What rewritePage needs: the workspace before and after, the moves, and
 * the titles that change (by the page's path before). */
export interface Plan {
  readonly before: WorkspaceIndex;
  readonly after: WorkspaceIndex;
  /** The same, with the files in `.trash/` at the paths a restore puts them
   * back to: links are resolved in these, so a link to a deleted page keeps
   * pointing where the restore brings it back (FORMAT "Trash"). */
  readonly beforeWithTrash: WorkspaceIndex;
  readonly afterWithTrash: WorkspaceIndex;
  /** Those paths (NFC) that only the trash has: they move only by `follow`. */
  readonly trashed: ReadonlySet<string>;
  readonly moves: readonly Move[];
  /** Files in `.trash/` that follow the page they were under (FORMAT v0.5
   * "Trash"), each from and to the path a restore puts it back to. */
  readonly follow: readonly Move[];
  /** By nameKey of the page's path before the moves. */
  readonly titles: ReadonlyMap<string, TitleChange>;
}

/** `restorable`: the files in `.trash/`, each at the path a restore puts it
 * back to (pageOps.ts reads them from list_trash); `follow`: those of them
 * that move with the page they were under, file by file. */
export function planMoves(
  index: WorkspaceIndex,
  moves: readonly Move[],
  titles: ReadonlyMap<string, TitleChange> = new Map(),
  restorable: Iterable<string> = [],
  follow: readonly Move[] = [],
): Plan {
  const after = applyMoves(index, moves);
  const plan = { before: index, after, moves, titles: new Map([...titles].map(([path, change]) => [nameKey(path), change])) };
  return withTrash(plan, restorable, follow);
}

/** `plan` with other files in `.trash/` (`restorable`, of which `follow`
 * move): a deleted page's links are read with its own event's files only. */
export function withTrash(
  plan: Pick<Plan, "before" | "after" | "moves" | "titles">,
  restorable: Iterable<string>,
  follow: readonly Move[] = [],
): Plan {
  const live = new Set([...plan.before.files].map(nfc));
  const trashed = new Set([...restorable].map(nfc).filter((path) => !live.has(path)));
  const add = (base: WorkspaceIndex, files: Iterable<string>) => (trashed.size === 0 ? base : indexOfPaths([...base.files, ...files], base.folders, base.ignored));
  return {
    before: plan.before,
    after: plan.after,
    beforeWithTrash: add(plan.before, trashed),
    afterWithTrash: add(plan.after, [...trashed].map((path) => mapPath(path, follow))),
    trashed,
    moves: plan.moves,
    follow,
    titles: plan.titles,
  };
}

// ---------------------------------------------------------------------------
// Finding

export type ReferenceKind = "link" | "image" | "definition" | "html" | "wikilink" | "embed" | "property" | "cover" | "icon";

/** How a reference names its target: a URL path (Markdown, HTML), a
 * wikilink's path, or a plain path with real spaces (`cover:`, `icon:`). */
export type ReferenceSyntax = "href" | "wikilink" | "plain";

export interface Reference {
  kind: ReferenceKind;
  syntax: ReferenceSyntax;
  /** The path part as its reader reads it: a destination with its escapes
   * and character references decoded (still %-encoded), up to its first `#`
   * and to a `?` unless that is part of a name the listing has (findReferences
   * has none), a wikilink's path (before `#`, `^` or `|`, spaces at its ends
   * left out), a property's value. */
  path: string;
  /** The path part as written. */
  raw: string;
  /** Where `raw` is in the page's text (references in the body). */
  range?: { start: number; end: number };
  /** The frontmatter key it is under (property, cover, icon). */
  key?: string;
}

/** The text of a link's label, when it is plain text. */
interface Label {
  start: number;
  end: number;
  /** What Markdown reads: escapes and character references decoded. */
  text: string;
}

type Found =
  | (Reference & {
      syntax: "href";
      range: { start: number; end: number };
      quote?: string;
      label?: Label;
      identifier?: string;
      /** The whole destination as written, when a `?` in it may be part of a name. */
      whole?: string;
    })
  | (Reference & { syntax: "wikilink"; range: { start: number; end: number } })
  | (Reference & { syntax: "wikilink" | "plain"; key: string; link?: QuotedWikilink });

/** A full reference link (`[text][label]`): its text follows its definition's target. */
interface ReferenceLink {
  identifier: string;
  label?: Label;
}

// A backslash escape or a character reference, as in micromark-util-decode-string.
const ESCAPE_OR_REFERENCE = /\\[!-/:-@[-`{-~]|&(?:#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/gi;
const REFERENCE = /&(?:#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/gi;

/** Whether a path part, taken whole, names a file (linkResolver.ts). */
export type Names = (path: string) => boolean;

/**
 * A destination as written, split into its path part, decoded as its reader
 * reads it (still %-encoded), and the `?query` / `#fragment` after it, as
 * written. `html`: only character references are decoded, as in an HTML
 * attribute. The rule of links.ts's `pathEnd`, with a `?` written as an escape
 * or a reference counted too: the first `#` ends the path, and a `?` is part of
 * it when links.ts's `pathCut` says so, which asks `names` when there is one
 * (`asks`).
 */
function splitDestination(raw: string, html = false, names?: Names): { path: string; suffix: string; asks: boolean } {
  /** The places the path can end: where in `raw`, and what is read up to there. */
  const cuts: { at: number; path: string }[] = [];
  let path = "";
  let last = 0;
  /** Reads the plain text up to `end`; true at a `#`. */
  const readTo = (end: number): boolean => {
    const plain = raw.slice(last, end);
    for (const mark of plain.matchAll(/[?#]/g)) {
      cuts.push({ at: last + mark.index, path: path + plain.slice(0, mark.index) });
      if (mark[0] === "#") return true;
    }
    path += plain;
    return false;
  };
  let ended = false;
  for (const match of raw.matchAll(html ? REFERENCE : ESCAPE_OR_REFERENCE)) {
    ended = readTo(match.index);
    if (ended) break;
    const decoded = decodeString(match[0]);
    if (/[?#]/.test(decoded)) cuts.push({ at: match.index, path });
    ended = decoded.includes("#");
    if (ended) break;
    path += decoded;
    last = match.index + match[0].length;
  }
  if (!ended && !readTo(raw.length)) cuts.push({ at: raw.length, path });
  const { path: found, at } = cuts[pathCut(cuts.map((c) => c.path), names)];
  return { path: found, suffix: raw.slice(at), asks: cuts.length > 1 };
}

/** A label's identifier as CommonMark matches it to a definition. */
const normalizeLabel = (label: string) => label.replace(/[\t\n\r ]+/g, " ").trim().toLowerCase().toUpperCase();

/** A wikilink's path part, where it is in the source. */
function wikilinkPathIn(source: string): { start: number; end: number; path: string } {
  const open = source.startsWith("!") ? 3 : 2;
  const inner = source.slice(open, -2);
  const bar = /\\?\|/.exec(inner);
  const link = bar ? inner.slice(0, bar.index) : inner;
  const hash = link.indexOf("#");
  const target = hash < 0 ? link : link.slice(0, hash);
  const caret = target.indexOf("^");
  const before = caret < 0 ? target : target.slice(0, caret);
  const lead = before.length - before.trimStart().length;
  const path = before.trim();
  return { start: open + lead, end: open + lead + path.length, path };
}

// HTML: tags and their attributes, with comments and the text of raw-text
// elements skipped.
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);
const TAG_NAME = /<([a-zA-Z][a-zA-Z0-9-]*)/y;
const ATTRIBUTE = /[\t\n\f\r ]+([^\t\n\f\r "'>/=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r "'=<>`]+)))?/y;
const TAG_END = /[\t\n\f\r ]*\/?>/y;

interface HtmlState {
  /** Inside a raw-text element: its name. */
  rawText: string | null;
}

interface Attribute {
  name: string;
  start: number;
  end: number;
  quote: string;
}

/** The attributes in `html` (one HTML block or inline tag), as a browser reads them. */
function htmlAttributes(html: string, state: HtmlState): Attribute[] {
  const found: Attribute[] = [];
  let i = 0;
  while (i < html.length) {
    if (state.rawText) {
      const close = html.toLowerCase().indexOf(`</${state.rawText}`, i);
      if (close < 0) break;
      i = close + 2 + state.rawText.length;
      state.rawText = null;
      continue;
    }
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    const skipTo = (end: string, from: number) => {
      const at = html.indexOf(end, from);
      return at < 0 ? html.length : at + end.length;
    };
    if (html.startsWith("<!--", lt)) {
      i = skipTo("-->", lt + 4);
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      i = skipTo("]]>", lt + 9);
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      i = skipTo(">", lt + 2);
      continue;
    }
    TAG_NAME.lastIndex = lt;
    const tag = TAG_NAME.exec(html);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    let j = TAG_NAME.lastIndex;
    const attributes: Attribute[] = [];
    for (;;) {
      ATTRIBUTE.lastIndex = j;
      const attribute = ATTRIBUTE.exec(html);
      if (!attribute) break;
      j = ATTRIBUTE.lastIndex;
      const value = attribute[2] ?? attribute[3] ?? attribute[4];
      if (value === undefined) continue;
      const quote = attribute[2] !== undefined ? '"' : attribute[3] !== undefined ? "'" : "";
      const end = j - quote.length;
      attributes.push({ name: attribute[1].toLowerCase(), start: end - value.length, end, quote });
    }
    TAG_END.lastIndex = j;
    if (!TAG_END.exec(html)) {
      i = j;
      continue;
    }
    i = TAG_END.lastIndex;
    found.push(...attributes);
    if (RAW_TEXT.has(tag[1].toLowerCase()) && !html.slice(j, i).includes("/")) state.rawText = tag[1].toLowerCase();
  }
  return found;
}

const PLAIN_LABEL = new Set(["data", "characterEscape", "characterReference"]);

interface Open {
  kind: "link" | "image";
  token: Token;
  label?: Label | null;
  ref?: Found;
  identifier?: string;
}

/** Every reference in a body, in file order, and the full reference links. */
interface BodyRead {
  refs: Found[];
  referenceLinks: ReferenceLink[];
  definitions: Map<string, Found>;
}

/** The pages one operation read, by their text: it asks for a page's links more
 * than once (before and after a rename, say), and reading is what takes the time. */
export type Reads = Map<string, BodyRead>;

/** The references in the body of `text`. `names`: what the workspace has, to tell
 * a `?` in a name from a query; nothing else of a page depends on it. */
function scanBody(text: string, names?: Names, reads?: Reads): BodyRead {
  let read = reads?.get(text);
  if (!read) {
    read = readBody(text);
    reads?.set(text, read);
  }
  if (!names) return read;
  const named = new Map<Found, Found>();
  const refs = read.refs.map((ref) => {
    if (ref.syntax !== "href" || ref.whole === undefined) return ref;
    const kind = ref.kind as HrefKind;
    const next = { ...ref, ...hrefRef(kind, ref.whole, ref.range.start, kind === "html", names) };
    named.set(ref, next);
    return next;
  });
  if (named.size === 0) return read;
  return { ...read, refs, definitions: new Map([...read.definitions].map(([label, ref]) => [label, named.get(ref) ?? ref])) };
}

function readBody(text: string): BodyRead {
  const refs: Found[] = [];
  const referenceLinks: ReferenceLink[] = [];
  const definitions = new Map<string, Found>();
  const { bom, frontmatter, body } = splitMarkdownFile(text);
  if (!/[\]<]/.test(body)) return { refs, referenceLinks, definitions };
  // Where the offsets of the piece being read count from.
  let base = 0;
  // Offsets that don't match the token's own text would mean editing the
  // wrong bytes: such a token is left alone (a defense: no token read here
  // was seen to mismatch otherwise, so no test reaches it). A token that starts inside a
  // tab (`>\t<img …>`, the quote's prefix takes part of it) serializes the
  // rest of the tab as spaces; its text in the file starts right after it.
  const sliceOf = (token: Token, context: Event[2]): string | null => {
    const start = base + token.start.offset;
    const raw = text.slice(start, base + token.end.offset);
    const serialized = context.sliceSerialize(token);
    if (raw === serialized) return raw;
    const virtual = serialized.length - raw.length;
    const fromTab = virtual > 0 && text[start - 1] === "\t" && serialized.endsWith(raw) && /^ +$/.test(serialized.slice(0, virtual));
    return fromTab ? raw : null;
  };
  const opens: Open[] = [];
  let definition: string | null = null;
  let html: HtmlState = { rawText: null };
  // Text that micromark didn't read as HTML but CommonMark, GitHub and
  // browsers do: micromark ends an unquoted attribute value at a `/`
  // (`<img src=a/b.png>`). Runs of text are looked through for tags.
  let run: { start: number; text: string } | null = null;
  let notText = 0; // inside a destination, title or label string
  const flush = () => {
    if (run) for (const ref of htmlRefs(run.text, [{ at: 0, start: run.start, length: run.text.length }], { rawText: null })) refs.push(ref);
    run = null;
  };

  // (A `<script>` left open in a paragraph hides tags in what follows it.)
  for (const { at, events } of eventPieces(body, () => html.rawText === null)) {
    base = bom.length + frontmatter.length + at;
    for (let i = 0; i < events.length; i++) {
      const [kind, token, context] = events[i];
      if (NOT_TEXT.has(token.type)) notText += kind === "enter" ? 1 : -1;
      if (kind === "enter" && token.type === "data" && notText === 0) {
        const raw = sliceOf(token, context);
        const start = base + token.start.offset;
        if (raw === null) flush();
        else if (run && run.start + run.text.length === start) run.text += raw;
        else {
          flush();
          run = { start, text: raw };
        }
        continue;
      }
      if (kind === "enter") flush();
      if (kind === "exit") {
        if ((token.type === "link" || token.type === "image") && opens.at(-1)?.token === token) {
          const open = opens.pop()!;
          if (open.ref && open.ref.syntax === "href" && open.kind === "link" && open.label) open.ref.label = open.label;
          if (open.ref) refs.push(open.ref);
          else if (open.identifier !== undefined && open.kind === "link") {
            referenceLinks.push({ identifier: open.identifier, label: open.label ?? undefined });
          }
        }
        continue;
      }
      switch (token.type) {
        case "paragraph":
          html = { rawText: null };
          break;
        case "link":
        case "image":
          opens.push({ kind: token.type, token });
          break;
        case "labelText": {
          const open = opens.at(-1);
          if (!open || open.label !== undefined) break;
          open.label = null;
          // Plain text only: data, escapes and character references.
          let depth = 0;
          let plain = true;
          for (let j = i + 1; j < events.length; j++) {
            const [k, t] = events[j];
            if (k === "exit" && t === token) break;
            if (k === "enter") {
              if (depth === 0 && !PLAIN_LABEL.has(t.type)) plain = false;
              depth++;
            } else depth--;
          }
          const raw = sliceOf(token, context);
          if (plain && raw !== null) {
            open.label = { start: base + token.start.offset, end: base + token.end.offset, text: decodeString(raw) };
          }
          break;
        }
        case "resourceDestinationString": {
          const open = opens.at(-1);
          const raw = sliceOf(token, context);
          if (!open || raw === null) break;
          open.ref = hrefRef(open.kind, raw, base + token.start.offset);
          break;
        }
        case "referenceString": {
          const open = opens.at(-1);
          const raw = sliceOf(token, context);
          if (open && raw !== null) open.identifier = normalizeLabel(raw);
          break;
        }
        case "definitionLabelString": {
          const raw = sliceOf(token, context);
          definition = raw === null ? null : normalizeLabel(raw);
          break;
        }
        case "definitionDestinationString": {
          const raw = sliceOf(token, context);
          if (raw === null) break;
          const ref = hrefRef("definition", raw, base + token.start.offset);
          refs.push(ref);
          // The first definition of a label is the one links use.
          if (definition !== null && !definitions.has(definition)) definitions.set(definition, ref);
          break;
        }
        case "wikilink": {
          const raw = sliceOf(token, context);
          if (raw === null) break;
          const start = base + token.start.offset;
          const part = wikilinkPathIn(raw);
          refs.push({
            kind: raw.startsWith("!") ? "embed" : "wikilink",
            syntax: "wikilink",
            path: part.path,
            raw: part.path,
            range: { start: start + part.start, end: start + part.end },
          });
          break;
        }
        case "htmlFlow":
        case "htmlText": {
          if (token.type === "htmlFlow") html = { rawText: null };
          // The tag's text without the prefixes of the quotes or list items it
          // is in: its data chunks, joined by line breaks.
          const chunks: { at: number; start: number; length: number }[] = [];
          let joined = "";
          let ok = true;
          for (let j = i + 1; j < events.length; j++) {
            const [k, t, c] = events[j];
            if (k === "exit" && t === token) {
              i = j;
              break;
            }
            if (k !== "enter" || (t.type !== "htmlFlowData" && t.type !== "htmlTextData")) continue;
            const raw = sliceOf(t, c);
            if (raw === null) ok = false;
            if (chunks.length > 0) joined += "\n";
            chunks.push({ at: joined.length, start: base + t.start.offset, length: (raw ?? "").length });
            joined += raw ?? "";
          }
          // (One by one: a call can't take a hundred thousand arguments.)
          if (ok) for (const ref of htmlRefs(joined, chunks, html)) refs.push(ref);
          break;
        }
      }
    }
    flush();
  }
  refs.sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0));
  return { refs, referenceLinks, definitions };
}

/** Types whose text is no running text: destinations, titles and labels. */
const NOT_TEXT = new Set([
  "resourceDestinationString",
  "resourceTitleString",
  "definitionDestinationString",
  "definitionTitleString",
  "definitionLabelString",
  "referenceString",
]);

/** The `src` and `href` values in `joined`, HTML made of chunks of the text
 * (`at` in joined, `start` in the text); a value over two chunks is left out. */
function htmlRefs(joined: string, chunks: readonly { at: number; start: number; length: number }[], state: HtmlState): Found[] {
  const refs: Found[] = [];
  let next = 0;
  for (const attribute of htmlAttributes(joined, state)) {
    const urls = URL_ATTRIBUTES.has(attribute.name)
      ? [{ start: attribute.start, end: attribute.end }]
      : attribute.name === "srcset"
        ? srcsetUrls(joined, attribute.start, attribute.end)
        : [];
    // (They come in order, as the chunks do.)
    while (next < chunks.length && chunks[next].at <= attribute.start) next++;
    const chunk = chunks[next - 1];
    if (!chunk || attribute.end > chunk.at + chunk.length) continue;
    for (const url of urls) {
      const raw = joined.slice(url.start, url.end);
      refs.push({ ...hrefRef("html", raw, chunk.start + url.start - chunk.at, true), quote: attribute.quote });
    }
  }
  return refs;
}

/** Attributes that hold one URL: links, images, media and their posters. */
const URL_ATTRIBUTES = new Set(["src", "href", "poster"]);

/** The URLs in a `srcset` value (`a.png 1x, b.png 2x`), where they are in
 * `text`, as the HTML standard splits it: a URL is a run without spaces (a
 * comma at its end is a separator), then a descriptor up to the next comma. */
function srcsetUrls(text: string, start: number, end: number): { start: number; end: number }[] {
  const urls: { start: number; end: number }[] = [];
  let i = start;
  while (i < end) {
    while (i < end && /[\s,]/.test(text[i])) i++;
    if (i >= end) break;
    let j = i;
    while (j < end && !/\s/.test(text[j])) j++;
    let urlEnd = j;
    while (urlEnd > i && text[urlEnd - 1] === ",") urlEnd--;
    if (urlEnd > i) urls.push({ start: i, end: urlEnd });
    // The descriptor, unless the URL itself ended in a comma.
    if (urlEnd === j) while (j < end && text[j] !== ",") j++;
    i = j;
  }
  return urls;
}

type HrefKind = "link" | "image" | "definition" | "html";

function hrefRef(kind: HrefKind, raw: string, start: number, html = false, names?: Names): Found & { syntax: "href" } {
  const { path, suffix, asks } = splitDestination(raw, html, names);
  const written = raw.slice(0, raw.length - suffix.length);
  return { kind, syntax: "href", path, raw: written, range: { start, end: start + written.length }, ...(asks ? { whole: raw } : {}) };
}

/** The references in the frontmatter: quoted wikilinks (in file order), then
 * `cover:` and `icon:` as plain values. Nothing in YAML the app can't read. */
function scanFrontmatter(text: string): Found[] {
  const frontmatter = readFrontmatter(text);
  if (frontmatter.kind !== "settings") return [];
  const refs: Found[] = [];
  for (const link of quotedWikilinks(text)) {
    const key = link.at[0] as string;
    // Not links, whatever they say.
    if (key === "title" || key === "order") continue;
    const kind = (key === "cover" || key === "icon") && link.at.length === 1 ? key : "property";
    const { path } = wikilinkPathIn(link.value);
    refs.push({ kind, syntax: "wikilink", path, raw: path, key, link });
  }
  for (const key of ["cover", "icon"] as const) {
    const value = frontmatter.settings.get(key);
    if (typeof value !== "string" || ONE_WIKILINK.test(value) || /[\r\n]/.test(value)) continue;
    refs.push({ kind: key, syntax: "plain", path: value, raw: value, key });
  }
  return refs;
}

const publicView = ({ kind, syntax, path, raw, range, key }: Found): Reference => ({
  kind,
  syntax,
  path,
  raw,
  ...(range ? { range } : {}),
  ...(key !== undefined ? { key } : {}),
});

/** Every reference in a page (its whole text), body first in file order,
 * then the frontmatter's. */
export function findReferences(text: string): Reference[] {
  return referencesIn(text);
}

/** findReferences with what the workspace has (`names`, as linksInto reads a
 * `?`): the numbers replacePaths takes are places in this list. */
export function referencesIn(text: string, names?: Names, reads?: Reads): Reference[] {
  return [...scanBody(text, names, reads).refs, ...scanFrontmatter(text)].map(publicView);
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** `text` with each edit's part of it replaced; they don't overlap. Put together
 * once: the text cut anew for each edit costs the page times its links. */
function withEdits(text: string, edits: Edit[]): string {
  let out = "";
  let from = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    out += text.slice(from, edit.start) + edit.text;
    from = edit.end;
  }
  return out + text.slice(from);
}

/**
 * `text` with the path part of the references `paths` numbers (their places in
 * referencesIn, read with the same `names`) replaced by the path given, as
 * rewritePage changes one: every other byte stays (`!`, `#heading`, `^block`,
 * `|alias`, a link's text and title). Wikilinks, in the body and in properties,
 * Markdown links, images and definitions, and HTML (written for its quotes);
 * a frontmatter edit the app can't make is reported.
 */
export function replacePaths(text: string, paths: ReadonlyMap<number, string>, names?: Names, reads?: Reads): Rewritten {
  const body = scanBody(text, names, reads).refs;
  const notUpdated: NotUpdated[] = [];
  const edits: Edit[] = [];
  body.forEach((ref, i) => {
    const next = paths.get(i);
    if (next === undefined || !ref.range) return;
    edits.push({ ...ref.range, text: "quote" in ref && ref.kind === "html" ? htmlSafe(next, ref.quote ?? "") : next });
  });
  let out = withEdits(text, edits);
  // The frontmatter is before the body, so its offsets are still good: from
  // the last one up.
  const front = scanFrontmatter(out);
  for (let i = front.length - 1; i >= 0; i--) {
    const [ref, next] = [front[i], paths.get(body.length + i)];
    const link = (ref as { link?: QuotedWikilink }).link;
    if (next === undefined || ref.syntax !== "wikilink" || !link) continue;
    const part = wikilinkPathIn(link.value);
    const edit = setQuotedWikilink(out, link, link.value.slice(0, part.start) + next + link.value.slice(part.end));
    if (edit.ok) out = edit.text;
    else notUpdated.push({ kind: ref.kind, path: ref.path, reason: edit.reason });
  }
  return { text: out, notUpdated };
}

// ---------------------------------------------------------------------------
// Resolving

/** What a reference on `from` finds in `index`, by its syntax. */
const resolversOn = (index: WorkspaceIndex, from: string): Record<ReferenceSyntax, (path: string) => Resolution> => ({
  wikilink: onceFor((path) => resolveWikilink(index, from, path)),
  plain: onceFor((path) => resolvePlainPath(index, from, path)),
  href: onceFor((path) => resolveLinkPath(index, from, path)),
});

/** The references in `text` (the page at `on`) that find something inside
 * `roots` (pages or folders, matched as on disk): what the delete warning
 * asks about. Nothing from a page inside them; ambiguous ones don't count. */
export function linksInto(text: string, on: string, index: WorkspaceIndex, roots: readonly string[]): Reference[] {
  // A root spelled as on disk matches exactly (a letter-case twin on a
  // case-sensitive disk is another page); one that isn't, ignoring letter case.
  const onDisk = (root: string) => index.files.has(root) || index.folders.has(root);
  const matchers = roots.map((root) => (onDisk(root) ? { key: nfc, root: nfc(root) } : { key: nameKey, root: nameKey(root) }));
  const inside = (path: string) => matchers.some(({ key, root }) => isUnder(key(path), root));
  if (inside(on)) return [];
  const resolve = resolversOn(index, on);
  return [...scanBody(text, namesFile(index, on)).refs, ...scanFrontmatter(text)]
    .filter((ref) => {
      const found = resolve[ref.syntax](ref.path);
      return found.status === "found" && inside(found.path);
    })
    .map(publicView);
}

// ---------------------------------------------------------------------------
// Rewriting

/** A reference a rewrite had to leave as it was although a move breaks it. */
export interface NotUpdated {
  kind: ReferenceKind;
  path: string;
  /** "obsidian-tie": a link that opens one of several pages in Obsidian now,
   * by an order the app can't know, so no folder can keep it (sameName.ts). */
  reason: "wikilink-cant-hold-path" | "obsidian-tie" | EditRefusal;
}

export interface Rewritten {
  /** The page's new text: the same string when nothing changed. */
  text: string;
  notUpdated: NotUpdated[];
}

type FoundResolution = Extract<Resolution, { status: "found" }>;

const depthOf = (page: string) => pageDir(page).split("/").filter(Boolean).length;
const lastSegment = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const endsInMd = (name: string) => /\.md$/i.test(name);
const WINDOWS_PATH = /^[a-z]:[\\/]/i;
/** Whether a path starts as a URL does, `scheme:`. The app knows few schemes
 * without `//` (links.ts); any other (`spotify:track:…`, `sms:+1…`) reads as a
 * relative path, since a file's name can hold a `:` (`Q1:Q2/photo.png`). With no
 * such file there, it is another app's address: never rewritten. */
const readsAsUrl = (path: string) => /^[a-z][a-z0-9+.-]*:/i.test(path) && !WINDOWS_PATH.test(path);
/** Images (`cover:`, `icon:`): a value that names one is a path even when nothing is there. */
export const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?|heic|heif|avif|ico)$/i;

/** A path taken as written, in the form resolvePath takes. */
const asHref = (path: string) => path.split("/").map(encodeHrefSegment).join("/");

/** A link that climbs out of the workspace: how far above its root, and the
 * rest of the path (decoded). Null for any other. */
function outsideOf(page: string, path: string): { up: number; rest: string[] } | null {
  if (!path || isExternalHref(path) || WINDOWS_PATH.test(path)) return null;
  let inside = depthOf(page);
  let up = 0;
  const rest: string[] = [];
  for (const raw of path.split("/")) {
    const segment = decodeSegment(raw);
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") rest.push(segment);
    else if (rest.length > 0) rest.pop();
    else if (inside > 0) inside--;
    else up++;
  }
  return up > 0 ? { up, rest } : null;
}

/** The relative path from `from` (a page) to `target`, segments as they are. */
function relativeSegments(from: string, target: string): string[] {
  const dir = pageDir(from).split("/").filter(Boolean);
  const to = target.split("/");
  let common = 0;
  while (common < dir.length && common < to.length - 1 && dir[common] === to[common]) common++;
  return [...dir.slice(common).map(() => ".."), ...to.slice(common)];
}

/** Whether a link names its target exactly as spelled on disk by the step that found it. */
function spelledExactly(from: string, path: string, found: FoundResolution): boolean {
  if (found.via === "self") return true;
  const named = resolvePath(found.via === "relative" ? from : "", path);
  if (named === null) return false;
  const tries = found.isFolder ? [named] : [named, `${named}.md`];
  if (found.via === "name") return tries.some((name) => found.path === name || found.path.endsWith(`/${name}`));
  return tries.includes(found.path);
}

/** Whether a link found the way it did before: a relative one relatively, a
 * root-relative one from the root (or relatively), a shortest path any way. */
function sameWay(before: FoundResolution["via"], after: FoundResolution["via"]): boolean {
  if (before === "relative") return after === "relative";
  if (before === "root") return after === "relative" || after === "root";
  return true;
}

/** A Markdown or HTML path as real Obsidian reads it (`decodeURI`), or null. */
function decodedForObsidian(path: string): string | null {
  try {
    return decodeURI(path);
  } catch {
    return null;
  }
}

/** `work`, done once for each text: a big page links to the same places over and
 * over, and where a link leads may take a look at everything in the notebook. */
export function onceFor<T>(work: (text: string) => T): (text: string) => T {
  const done = new Map<string, T>();
  return (text) => {
    if (!done.has(text)) done.set(text, work(text));
    return done.get(text)!;
  };
}

const folderNames = new WeakMap<WorkspaceIndex, ReadonlySet<string>>();

/** Whether the workspace has a folder at `dir`, by NFC. */
function hasFolder(index: WorkspaceIndex, dir: string): boolean {
  let names = folderNames.get(index);
  if (!names) folderNames.set(index, (names = new Set([...index.folders].map(nfc))));
  return names.has(nfc(dir));
}

const movedByPlan = new WeakMap<Plan, ReadonlySet<string>>();

/** The files the plan's moves move, at their paths after them (NFC). */
function movedFiles(plan: Plan): ReadonlySet<string> {
  let files = movedByPlan.get(plan);
  if (!files) {
    files = new Set([...plan.before.files].filter((file) => moveFor(file, plan.moves) !== null).map((file) => nfc(mapPath(file, plan.moves))));
    movedByPlan.set(plan, files);
  }
  return files;
}

class Rewriter {
  readonly onNew: string;
  constructor(
    readonly plan: Plan,
    readonly on: string,
    onNew?: string,
    /** RewriteOptions.holdCaptured. */
    readonly holdCaptured = false,
  ) {
    this.onNew = onNew ?? mapPath(on, plan.moves);
  }

  /** Whether a change to a reference whose `target` was found at `was` is one
   * to hold back (RewriteOptions.holdCaptured): its file doesn't move, and real
   * Obsidian would open a file the moves bring in for `linkpath` (what it reads
   * as the path; null when it reads none) instead, read where this page is
   * after them, whether or not the page moves. A link that a moving page's new
   * place sends to a file that doesn't move isn't held: that is the rewriter's
   * own job. */
  holds(was: string, target: string, linkpath: string | null): boolean {
    if (!this.holdCaptured || target !== was || linkpath === null) return false;
    const { before, after, moves } = this.plan;
    return obsidianTakenBy(before, this.on, linkpath, after, this.onNew, linkpath, (path) => mapPath(path, moves), movedFiles(this.plan)) !== null;
  }

  get moves() {
    return this.plan.moves;
  }

  /** Where a found target is after the moves: a file only the trash has
   * is where a restore brings it back, after it followed its page. */
  target(path: string): string {
    return this.plan.trashed.has(nfc(path)) ? mapPath(path, this.plan.follow) : mapPath(path, this.moves);
  }

  /** A reference resolved in the workspace (before or after the moves),
   * and only where nothing there matches, with the trash's files too: a
   * deleted page never captures a link, or makes it ambiguous, while a
   * live page answers it. */
  resolve<R extends { status: string }>(after: boolean, find: (index: WorkspaceIndex) => R): R {
    const { plan } = this;
    const [live, all] = after ? [plan.after, plan.afterWithTrash] : [plan.before, plan.beforeWithTrash];
    const found = find(live);
    return found.status === "missing" && all !== live ? find(all) : found;
  }

  /** Whether a destination's path, taken whole, names something here before
   * the moves, deleted pages included (`What?.md`, which keeps its `?`). */
  names = (path: string): boolean => {
    const { status } = this.resolve(false, (index) => resolveLinkPath(index, this.on, path));
    return status === "found" || status === "ambiguous";
  };

  /** For a link to something missing (in the workspace and the trash):
   * whether to read it as relative and keep it pointing at the same place.
   * Not when that reading names a folder that isn't there while reading it
   * from the root names one that is: a missing `Projects/Brief.md` on
   * `Projects/Index.md` is a root-relative link, not one into
   * `Projects/Projects/`, and is kept as written. A link that says it is
   * relative, or into a hidden folder (the listing doesn't know those), is
   * relative. In a folder the app stays out of, by whichever reading leads
   * there; and with such folders, one no known folder tells about is kept: it
   * may be the short path of a file in one. */
  rebasesMissing(path: string, target: string): boolean {
    if (path.split("/").some((s) => /^\.\.?$/.test(decodeSegment(s)))) return true;
    const { before } = this.plan;
    const fromRoot = resolvePath("", path);
    if (isInIgnored(before, target)) return true;
    if (fromRoot !== null && isInIgnored(before, fromRoot)) return false;
    const known = (dir: string) => dir === "" || hasFolder(before, dir);
    if (before.ignored.length > 0 && fromRoot !== null && !(path.includes("/") && known(pageDir(target)))) return false;
    return known(pageDir(target)) || fromRoot === null || !known(pageDir(fromRoot));
  }

  /** A wikilink that finds nothing: null to keep it, or its new path when it
   * says it is relative and leads into a folder the app stays out of. */
  wikilinkIntoIgnored(path: string): string | null {
    if (!path.split("/").some((s) => s === "." || s === "..")) return null;
    const target = resolvePath(this.on, asHref(path));
    if (target === null || !isInIgnored(this.plan.before, target) || resolvePath(this.onNew, asHref(path)) === target) return null;
    const next = relativeSegments(this.onNew, target).join("/");
    return next.startsWith("../") ? next : `./${next}`;
  }

  /** The new path part (encoded) of a Markdown or HTML destination, or null to keep it. */
  href = onceFor((path) => this.#href(path));
  #href(path: string): string | null {
    if (path === "") return null;
    const { moves } = this.plan;
    const { on, onNew } = this;
    const slash = path.endsWith("/") ? "/" : "";
    const was = this.resolve(false, (index) => resolveLinkPath(index, on, path));
    if (was.status === "ambiguous") return null;
    if (was.status !== "found" && readsAsUrl(path)) return null;
    if (was.status === "outside") return this.outside(path, encodeHrefSegment);
    if (was.status === "missing") {
      const target = resolvePath(on, path);
      if (!target || !this.rebasesMissing(path, target)) return null;
      const moved = mapLoosely(target, moves);
      return resolvePath(onNew, path) === moved ? null : relativeHref(onNew, moved) + slash;
    }
    const target = this.target(was.path);
    if (this.holds(was.path, target, decodedForObsidian(path))) return null;
    const now = this.resolve(true, (index) => resolveLinkPath(index, onNew, path));
    const exact = spelledExactly(on, path, was);
    const splitNow = linkSplitsAtRoot(this.plan.after, onNew, path) && !linkSplitsAtRoot(this.plan.before, on, path);
    if (now.status === "found" && now.path === target && sameWay(was.via, now.via) && (!exact || spelledExactly(onNew, path, now)) && !splitNow) {
      return null;
    }
    const omitMd = !was.isFolder && endsInMd(target) && !endsInMd(decodeSegment(lastSegment(path.replace(/\/$/, ""))));
    const finish = (href: string) => (omitMd ? href.replace(/\.md$/i, "") : href) + slash;
    const relative = finish(relativeHref(onNew, target));
    const segments = target.split("/").map(encodeHrefSegment);
    const candidates: string[] = [];
    if (was.via === "root") candidates.push(finish(segments.join("/")));
    if (was.via === "name") {
      const written = path.split("/").filter(Boolean).length;
      for (let k = written; k <= segments.length; k++) candidates.push(finish(segments.slice(-k).join("/")));
    }
    for (const candidate of candidates) {
      // A first segment with `:` reads as a URL scheme (`Q1:Q2/x.md`):
      // only the relative form can say `./` in front of it.
      if (candidate.split("/", 1)[0].includes(":")) continue;
      const found = this.resolve(true, (index) => resolveLinkPath(index, onNew, candidate));
      if (found.status === "found" && found.path === target && sameWay(was.via, found.via)) return candidate;
    }
    return relative;
  }

  /** A link that climbs out of the workspace, for the page's new depth, or null to keep it. */
  outside(path: string, encode: (segment: string) => string): string | null {
    if (depthOf(this.on) === depthOf(this.onNew)) return null;
    const out = outsideOf(this.on, path);
    if (!out) return null;
    const ups = Array<string>(depthOf(this.onNew) + out.up).fill("..");
    return [...ups, ...out.rest.map(encode)].join("/") + (path.endsWith("/") ? "/" : "");
  }

  /** A wikilink's new path, null to keep it, or "cant-hold" when no path
   * that would work can be written in a wikilink. */
  wikilink = onceFor((path) => this.#wikilink(path));
  #wikilink(path: string): string | null | "cant-hold" {
    if (path === "") return null;
    const { on, onNew } = this;
    const was = this.resolve(false, (index) => resolveWikilink(index, on, path));
    if (was.status === "missing") return this.wikilinkIntoIgnored(path);
    if (was.status !== "found") return null;
    const target = this.target(was.path);
    if (this.holds(was.path, target, path)) return null;
    const now = this.resolve(true, (index) => resolveWikilink(index, onNew, path));
    const { before, after } = this.plan;
    const splitNow = wikilinkSplitsAtRoot(after, onNew, path) && !wikilinkSplitsAtRoot(before, on, path);
    if (now.status === "found" && now.path === target && !splitNow) return null;
    const omitMd = endsInMd(target) && !endsInMd(lastSegment(path));
    const strip = (p: string) => (omitMd ? p.replace(/\.md$/i, "") : p);
    const relative = () => {
      const p = strip(relativeSegments(onNew, target).join("/"));
      return p.startsWith("../") ? p : `./${p}`;
    };
    const candidates: string[] = [];
    if (path.startsWith("/")) candidates.push(`/${strip(target)}`);
    else if (path.split("/").some((s) => s === "." || s === "..")) {
      const renamed = this.renamedInPlace(path, was.path);
      if (renamed) candidates.push(renamed);
      candidates.push(relative());
    } else {
      const segments = target.split("/");
      const written = path.split("/").filter(Boolean).length;
      for (let k = written; k <= segments.length; k++) candidates.push(strip(segments.slice(-k).join("/")));
      candidates.push(relative());
    }
    let cantHold = false;
    for (const candidate of candidates) {
      if (/[#|^[\]\r\n]/.test(candidate)) {
        cantHold = true;
        continue;
      }
      const found = this.resolve(true, (index) => resolveWikilink(index, onNew, candidate));
      if (found.status === "found" && found.path === target) return wikilinkSplitsAtRoot(after, onNew, candidate) ? relative() : candidate;
    }
    return cantHold ? "cant-hold" : null;
  }

  /** A relative wikilink path with only the renamed segment changed, when
   * the move is a rename in place (`[[./Client A]]` → `[[./Client B]]`). */
  renamedInPlace(path: string, target: string): string | null {
    const move = moveFor(target, this.moves);
    if (!move || pageDir(move.from) !== pageDir(move.to)) return null;
    const segments = path.split("/");
    const parts = pageDir(this.on).split("/").filter(Boolean);
    const from = nameKey(move.from);
    const name = lastSegment(move.to);
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (segment === "" || segment === ".") continue;
      if (segment === "..") {
        parts.pop();
        continue;
      }
      parts.push(segment);
      const here = nameKey(parts.join("/"));
      const last = i === segments.length - 1;
      if (here === from || (last && `${here}.md` === from)) {
        const written = here === from ? name : name.replace(/\.md$/i, "");
        return [...segments.slice(0, i), written, ...segments.slice(i + 1)].join("/");
      }
    }
    return null;
  }

  /** A plain `cover:` / `icon:` value's new path, or null to keep it. */
  plain(value: string): string | null {
    const { moves } = this.plan;
    const { on, onNew } = this;
    const href = asHref(value);
    // URLs, absolute and Windows paths are "outside" below, and never paths there.
    if (value === "") return null;
    const relative = (target: string) => relativeSegments(onNew, target).join("/");
    const was = this.resolve(false, (index) => resolvePlainPath(index, on, value));
    if (was.status === "found") {
      const target = this.target(was.path);
      const now = this.resolve(true, (index) => resolvePlainPath(index, onNew, value));
      const exact = resolvePath(on, href) === was.path;
      if (now.status === "found" && now.path === target && (!exact || resolvePath(onNew, href) === target)) return null;
      return relative(target);
    }
    // Something not there is a path only when it names an image.
    if (!IMAGE_FILE.test(value) || readsAsUrl(value)) return null;
    if (was.status === "outside") return this.outside(href, (segment) => segment);
    if (was.status !== "missing") return null;
    // One that reads from the root (Obsidian Publish) isn't FORMAT's.
    if (this.resolve(false, (index) => resolvePlainPath(index, "", value)).status === "found") return null;
    const target = resolvePath(on, href);
    if (!target) return null;
    const fromRoot = resolvePath("", href);
    if (fromRoot !== null && isInIgnored(this.plan.before, fromRoot) && !isInIgnored(this.plan.before, target)) return null;
    const moved = mapLoosely(target, moves);
    return resolvePath(onNew, href) === moved ? null : relative(moved);
  }
}

/** An HTML attribute's path part as the quotes around it need it. A `?` stays
 * bare, as in a Markdown link: real Obsidian shows `<img src="./Why?.png">` and
 * not `./Why%3F.png` (`pnpm e2e:obsidian`). */
function htmlSafe(path: string, quote: string): string {
  if (quote === '"') return path;
  const safe = path.replaceAll("'", "%27");
  return quote === "'" ? safe : safe.replaceAll("=", "%3D");
}

/**
 * Text written as a link's text so that Markdown, and Obsidian, read it back
 * as the same plain text: `\ * _ ` [ ] | $ < ~` escaped, `==` and `%%`
 * escaped at every other character, `&` only where it would start a
 * character reference.
 */
export function escapeLinkText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    // A `^` first would make `[^1](x)` a footnote call.
    if ("\\*_`[]|$<~".includes(c) || (c === "^" && i === 0)) out += `\\${c}`;
    else if ((c === "=" || c === "%") && text[i + 1] === c) {
      let j = i;
      while (text[j] === c) j++;
      for (let k = 0; k < j - i; k++) out += k % 2 === 0 ? `\\${c}` : c;
      i = j - 1;
    } else if (c === "&" && /^&(?:#\d+|#x[\da-f]+|[\da-z]+);/i.test(text.slice(i))) out += "\\&";
    else out += c;
  }
  return out;
}

/**
 * The page at `on` (its path before the moves) after the plan's moves: every
 * reference the moves would break, with its new path, and link text that
 * equals a renamed page's old title. Every other byte stays. `onNew`:
 * where the page is after the moves, when that isn't where the moves put
 * `on` (a page in `.trash/`, at the path a restore uses).
 */
/**
 * Whether page `on` (whose text is `text`) can hold a reference that `plan`
 * changes, judged without parsing it: any reference to a moved file or
 * folder, or one a move could make point there, names it (or a folder on its
 * way) in its path, its wikilink or a frontmatter value. The names are
 * looked for as they are on disk, in the text as written, with escapes,
 * character references and %-encoding decoded, and as YAML reads a quoted
 * value (`''`, `\u…` escapes, a value folded over lines), in NFC and ignoring
 * letter case (searchForms). A page under a moved path, or that moves, is always
 * read, as its own relative links change. False lets the caller skip
 * `rewritePage` (night run 2026-11-24: a rename on 10,000 pages parsed every
 * one; gap check item 6). It may say true for a page that holds none.
 */
export function mayReferenceMoves(text: string, on: string, plan: Plan, onNew?: string): boolean {
  if (onNew !== undefined && nfc(onNew) !== nfc(on)) return true;
  const key = nfc(on);
  if ([...plan.moves, ...plan.follow].some((m) => isUnder(key, nfc(m.from)) || isUnder(key, nfc(m.to)))) return true;
  const names = needlesOf(plan);
  // One pass over each form for all the names at once: a folder of thousands
  // of files moving names thousands (the review of 2026-11-24).
  return searchForms(text).some((form) => names.foundIn(form));
}

/** A check of whether a page's text can hold a reference to a file whose
 * name is one of `names` (last segments as on disk, `.md` optional), judged
 * without parsing it as mayReferenceMoves judges: any link that finds such a
 * file by its name spells it. It may say true for a page that holds none.
 * Built once for all the pages: one pass over each form of a text for all
 * the names at once (a folder of thousands of files moving names thousands;
 * the night2 review found a rename 8-12x slower with a search per name). */
export function nameFinder(names: Iterable<string>): (text: string) => boolean {
  const wanted = new Set<string>();
  for (const name of names) {
    wanted.add(fold(name));
    if (/.\.md$/i.test(name)) wanted.add(fold(name.slice(0, -3)));
  }
  wanted.delete("");
  if (wanted.size === 0) return () => false;
  const found = substringSet(wanted);
  return (text) => searchForms(text).some((form) => found.foundIn(form));
}

const needles = new WeakMap<Plan, SubstringSet>();

/** What a reference that `plan` changes must name: the names as they are
 * on disk (never decoded: `Discount %50 off.md` is linked as
 * `Discount%20%2550%20off.md`, which decodes to the name, not further),
 * in NFC and lowercase. */
function needlesOf(plan: Plan): SubstringSet {
  const known = needles.get(plan);
  if (known) return known;
  const names = new Set<string>();
  const add = (path: string) => {
    for (const segment of path.split("/")) {
      if (!segment) continue;
      names.add(segment);
      if (/\.md$/i.test(segment)) names.add(segment.slice(0, -3));
    }
  };
  const moves = [...plan.moves, ...plan.follow];
  for (const m of moves) {
    add(m.from);
    add(m.to);
    // What's inside a moved folder can be named by its own name alone.
    const inside = (all: Iterable<string>) => {
      for (const path of all) if (isUnder(nfc(path), nfc(m.from)) && nfc(path) !== nfc(m.from)) add(path.slice(m.from.length + 1));
    };
    inside(plan.beforeWithTrash.files);
    inside(plan.beforeWithTrash.folders);
  }
  for (const change of plan.titles.values()) {
    names.add(change.from);
    names.add(change.to);
  }
  const folded = substringSet(new Set([...names].map(fold).filter((n) => n.length > 0)));
  needles.set(plan, folded);
  return folded;
}

const fold = (text: string) => text.normalize("NFC").toLowerCase();

/** Markdown escapes and character references decoded, then %-encoding. */
function decodeMarkdown(text: string): string {
  return decodeString(text).replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** The text as YAML reads a quoted value, over the whole text: lines folded
 * into one, `''` as `'`, and `\"`, `\\`, `\/`, `\x..`, `\u....`, `\U........`
 * decoded. */
function unquoteYaml(text: string): string {
  return text
    .replace(/[ \t]*\r?\n[ \t]*/g, " ")
    .replaceAll("''", "'")
    .replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|(["\\/]))/g, (all, x, u, U, ch) => {
      if (ch) return ch;
      try {
        return String.fromCodePoint(parseInt(x ?? u ?? U, 16));
      } catch {
        return all;
      }
    });
}

/** Every form of the text a reference in it can spell a name in (see
 * mayReferenceMoves), in NFC and lowercase. */
export function searchForms(text: string): string[] {
  const yaml = unquoteYaml(text);
  const values = frontmatterValues(text);
  return [fold(text), fold(decodeMarkdown(text)), fold(yaml), fold(decodeMarkdown(yaml)), fold(values), fold(decodeMarkdown(values))];
}

/** The frontmatter's values as the YAML parser reads them, the way the
 * rewriter reads its property links and `cover:` and `icon:`: every escape
 * decoded (`\ `, `\t`, an escaped line break), "" without frontmatter. */
function frontmatterValues(text: string): string {
  if (!/^\uFEFF?---/.test(text)) return "";
  const out: string[] = quotedWikilinks(text).map((link) => link.value);
  const frontmatter = readFrontmatter(text);
  if (frontmatter.kind === "settings") {
    const walk = (value: unknown) => {
      if (typeof value === "string") out.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value instanceof Map)
        for (const [key, inner] of value) {
          if (typeof key === "string") out.push(key);
          walk(inner);
        }
    };
    for (const value of frontmatter.settings.values()) walk(value);
  }
  return out.join("\n");
}

export interface RewriteOptions {
  /** Leave a reference whose file doesn't move when the moves make real
   * Obsidian open a file they bring in for it instead (a page that takes the
   * name of a page in another folder, BB-11; linkResolver.ts
   * obsidianTakenBy), on any page, the moved page and its subpages too: the
   * page operations ask the person first (sameName.ts), and add the folder
   * only when they say so. One that only the app would read as another file
   * or ambiguous, or that a moved page's new place sends to a file that
   * doesn't move, still gets the path that settles it. */
  holdCaptured?: boolean;
  /** What the operation has read already, and adds to. */
  reads?: Reads;
}

export function rewritePage(text: string, on: string, plan: Plan, onNew?: string, options: RewriteOptions = {}): Rewritten {
  const rewriter = new Rewriter(plan, on, onNew, options.holdCaptured);
  const notUpdated: NotUpdated[] = [];
  const edits: Edit[] = [];
  const { refs, referenceLinks, definitions } = scanBody(text, rewriter.names, options.reads);

  /** The title change of what an href reference finds, if its text should follow. */
  const titleAt = onceFor((path) => {
    const found = resolveLinkPath(plan.before, on, path);
    return found.status === "found" ? plan.titles.get(nameKey(found.path)) : undefined;
  });
  const titleOf = (ref: Found): TitleChange | undefined => (plan.titles.size === 0 ? undefined : titleAt(ref.path));
  const retitle = (label: Label | undefined, change: TitleChange | undefined) => {
    if (label && change && label.text.normalize("NFC") === change.from.normalize("NFC")) {
      edits.push({ start: label.start, end: label.end, text: escapeLinkText(change.to) });
    }
  };

  for (const ref of refs) {
    if (!ref.range) continue;
    if (ref.syntax === "href") {
      const next = rewriter.href(ref.path);
      if (next !== null) edits.push({ ...ref.range, text: "quote" in ref && ref.kind === "html" ? htmlSafe(next, ref.quote ?? "") : next });
      if ("label" in ref) retitle(ref.label, titleOf(ref));
    } else {
      const next = rewriter.wikilink(ref.path);
      if (next === "cant-hold") notUpdated.push({ kind: ref.kind, path: ref.path, reason: "wikilink-cant-hold-path" });
      else if (next !== null) edits.push({ ...ref.range, text: next });
    }
  }
  for (const link of referenceLinks) {
    const definition = definitions.get(link.identifier);
    if (definition) retitle(link.label, titleOf(definition));
  }

  let out = withEdits(text, edits);

  // The frontmatter is before the body, so its offsets are still good:
  // quoted wikilinks from the last one up, then cover: and icon:.
  const front = scanFrontmatter(out);
  for (const ref of front.filter((r) => r.syntax === "wikilink").reverse()) {
    const link = (ref as { link?: QuotedWikilink }).link!;
    const next = rewriter.wikilink(ref.path);
    if (next === null) continue;
    if (next === "cant-hold") {
      notUpdated.push({ kind: ref.kind, path: ref.path, reason: "wikilink-cant-hold-path" });
      continue;
    }
    const part = wikilinkPathIn(link.value);
    const value = link.value.slice(0, part.start) + next + link.value.slice(part.end);
    const edit = setQuotedWikilink(out, link, value);
    if (edit.ok) out = edit.text;
    else notUpdated.push({ kind: ref.kind, path: ref.path, reason: edit.reason });
  }
  for (const ref of front.filter((r) => r.syntax === "plain")) {
    const next = rewriter.plain(ref.path);
    if (next === null) continue;
    const edit = setFrontmatterKey(out, ref.key as "cover" | "icon", next);
    if (edit.ok) out = edit.text;
    else notUpdated.push({ kind: ref.kind, path: ref.path, reason: edit.reason });
  }
  // notUpdated in file order: the body's first.
  return { text: out, notUpdated };
}

// ---------------------------------------------------------------------------
// Pasting

/** Writes links in text that came from another page for the page it lands on. */
export interface PasteRewriter {
  /** A link's or image's destination as Markdown reads it (still %-encoded). */
  href(href: string): string;
  /** Source text holding references: a wikilink, inline HTML, an inline footnote. */
  source(text: string): string;
}

/** What comes after an empty path when a reference names a heading or block on
 * its own page: `#`, however it is written. */
const NAMES_HEADING = /(?:#|&#0*35;|&#x0*23;)/iy;

/**
 * Text copied from the page at `on`, pasted into the page at `onNew`: no file
 * moves, only the text, so it is the rewrite of a page that moved there. Only
 * what would mean something else changes, and only its path part (gap 23). A
 * reference to a heading on the page it came from (`#Goals`, `[[#Goals]]`, in
 * source text too) gets that page's path: on another page it would name a
 * heading there. `notHeld` is told of each wikilink that needed a path it can't
 * hold (`W#1`), which stays as it was.
 */
export function pasteRewriter(index: WorkspaceIndex, on: string, onNew: string, notHeld?: () => void): PasteRewriter {
  const plan = planMoves(index, []);
  const rewriter = new Rewriter(plan, on, onNew);

  /** How a wikilink on `onNew` names the page it came from, or null: as
   * Rewriter.wikilink names any page. */
  const nameOfSource = (): string | null => {
    const path = on.replace(/\.md$/i, "");
    const up = relativeSegments(onNew, path).join("/");
    const relative = up.startsWith("../") ? up : `./${up}`;
    for (const candidate of [lastSegment(path), path, relative]) {
      if (/[#|^[\]\r\n]/.test(candidate)) continue;
      const found = resolveWikilink(index, onNew, candidate);
      if (found.status === "found" && found.path === on) return wikilinkSplitsAtRoot(index, onNew, candidate) ? relative : candidate;
    }
    return null;
  };

  return {
    href(href) {
      const path = linkPathOf(index, on, href);
      const suffix = href.slice(path.length);
      if (path === "") return suffix.startsWith("#") ? relativeHref(onNew, on) + suffix : href;
      return (rewriter.href(path) ?? path) + suffix;
    },
    source(text) {
      const rewritten = rewritePage(text, on, plan, onNew);
      const out = rewritten.text;
      rewritten.notUpdated.forEach(() => notHeld?.());
      // What names a heading here (`<a href="#Goals">`, `[a]: #Goals`, a footnote's
      // `[g](#Goals)` or `[[#Goals]]`) has no path for the rewrite to change.
      const edits: Edit[] = [];
      for (const ref of scanBody(out).refs) {
        if (ref.path !== "" || !ref.range) continue;
        NAMES_HEADING.lastIndex = ref.range.end;
        if (!NAMES_HEADING.test(out)) continue;
        const named = ref.syntax === "wikilink" ? nameOfSource() : htmlSafe(relativeHref(onNew, on), "quote" in ref ? (ref.quote ?? "") : '"');
        if (named !== null) edits.push({ start: ref.range.start, end: ref.range.start, text: named });
        else notHeld?.();
      }
      return withEdits(out, edits);
    },
  };
}
