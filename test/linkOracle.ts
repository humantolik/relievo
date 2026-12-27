// An independent link oracle for whole-workspace tests.
//
// It reads a workspace's bytes the way Obsidian and FORMAT.md read them and
// says what every reference points at, so a test can state "this rename broke
// nothing" without trusting the app's own link code. It must never import that
// code or copy its logic (docs/format-gaps.md, item 20): the app's resolver and
// rewriter are what it checks. linkOracle.test.ts guards the imports.
//
//   const before = scanWorkspace(await readTree(dir));
//   ... rename ...
//   const after = scanWorkspace(await readTree(dir));
//   expect(brokenReferences(after)).toEqual([]);
//   expect(diffVerdicts(before, after, { "Old.md": "New.md", Old: "New" })).toEqual([]);
//
// remark-parse is used only to tell which lines are code, HTML, definitions or
// text. Everything inside a block is scanned here, from the source text, since
// remark's tree can't see escapes or Obsidian syntax (CLAUDE.md, Lessons).
//
// WHERE THE RULES COME FROM
// FORMAT.md v0.4 first. Where it is silent, Obsidian 1.14.5, read from its
// app.js (MetadataCache.getLinkpathDest, the wikilink, comment and math
// tokenizers, and the frontmatter link walker). That is reading, not running.
//
// Followed from Obsidian:
// - The same resolver serves wikilinks and Markdown links: `./` and `../` are
//   relative to the page, `/` is from the root, and a bare path may be relative,
//   from the root, or a shorter path of a unique file. `.md` is optional, letter
//   case is ignored, and paths are compared after NFC, with NBSP read as a space.
// - A name with a dot is tried as written, then with `.md`; a name without one
//   only with `.md` (`![[photo]]` doesn't find photo.png).
// - Markdown link paths go through decodeURI, not decodeURIComponent: `%20`,
//   `%28`, `%25` and `%D0%9A` decode, but `; / ? : @ & = + $ , #` stay encoded.
//   So `[x](R%26D.md)` does NOT find `R&D.md`: the verdict is `missing`, with a
//   `hint` saying a full decode would find it. Gap 11 asked exactly this.
// - A destination with a `:` that doesn't start with `./` or `../` is not an
//   internal link. When it names a workspace file (`[Q](Q1:Q2.md)`) that is a
//   broken link to the file: `missing` with a hint. `./Q1:Q2.md` works; `%3A`
//   doesn't, see above. Otherwise it is `external`.
// - `?` is an ordinary character in a Markdown link path. Heading and block
//   parts start at the first `#`; `^` means nothing without it.
// - `\|` separates an alias everywhere, not only in table cells.
// - Links inside `%%comments%%` count (Obsidian indexes them). Math doesn't,
//   with Obsidian's delimiter rules. Text in an HTML block is not Markdown.
//
// Chosen differently from Obsidian, on purpose:
// - Ambiguity. Obsidian always picks a file (exact root path first, then files
//   under the page's folder, then shortest). FORMAT shows more than one match as
//   ambiguous. A file next to the page still wins over matches elsewhere, as in
//   Obsidian. But a bare path that finds one file next to the page and another
//   from the root is `ambiguous`: Obsidian opens the root one, while GitHub and
//   VS Code open the one next to the page. `./Brief.md` means the same to all.
// - Dot entries. Obsidian doesn't index them. FORMAT keeps links into them, so
//   they resolve by exact path but are never found by a shorter path.
// - Markdown-link strings in properties. Obsidian indexes them; FORMAT says they
//   don't count.
// - `../` above the root is `outside` (Obsidian stops at the root), and `./x`
//   that isn't there is `missing` (Obsidian goes on to search).
// - A shorter path must match whole folder names. Obsidian's check is a plain
//   text ending, so `[[ent A/Brief]]` finds `Client A/Brief.md` there. Not here.
// - A Markdown link or HTML attribute naming a folder that exists is `ok`, since
//   GitHub and VS Code open it and a rename must keep it right. A wikilink to a
//   folder is `missing`, as in Obsidian.
//
// Chosen where neither source decides:
// - `src` and `href` in HTML: any tag; relative to the page or from the root,
//   exact path only, full percent decoding, `?` and `#` cut, like a browser.
// - `cover:` and `icon:` are paths when they hold a `/` or end in an extension.
//   Anything else (an emoji, `none`) is no reference. They are exact paths, with
//   real spaces and no decoding. The `"[[x]]"` form resolves like a wikilink.
// - `title`, `order`, `cover-y`, `width`, `view` and `group-by` are not user
//   properties, so a wikilink in them doesn't count (FORMAT, "Links in properties").
// - A `.md` file inside `_assets/` is scanned: the app hides it, Obsidian reads it.
//   Symlinks are targets, never followed, and never scanned.
// - The file is checked, not the heading or block inside it.
// - A Markdown link that was relative must stay relative across an operation
//   (`reach`, see diffVerdicts). FORMAT writes relative paths and promises they
//   work in GitHub and VS Code; Obsidian's lenient search would hide a stale one.
//
// Known limits, each can only cause a false alarm: a `$$` block with a blank line
// inside is read paragraph by paragraph; a Markdown link inside another link's
// text also counts the outer one.
//
// Needs a check in real Obsidian (read from its source, never seen running):
// the root-before-relative order; `%26` unresolved; `[x](Q1:Q2.md)` not internal;
// `\|` outside tables; links in `%%comments%%` indexed and text in HTML blocks not;
// `[x](a b.md)` not a link; whether `[a][label]` opens a page through the same
// resolver as an inline link (its definition is judged as one here); and whether
// `<img src>` shows a workspace file at all.

import remarkParse from "remark-parse";
import { unified } from "unified";
import type { Node } from "./workspaceTree.ts";

/** A whole workspace, as `readTree` returns it, hidden entries included. */
export type Workspace = ReadonlyMap<string, Node>;

export type ReferenceKind =
  | "markdownLink" // [text](dest)
  | "markdownImage" // ![alt](dest)
  | "definition" // [label]: dest
  | "wikilink" // [[target]]
  | "embed" // ![[target]]
  | "htmlAttribute" // src="..." or href="..." on any tag
  | "frontmatterPath" // cover: or icon: holding a plain path or URL
  | "frontmatterLink"; // a property holding a quoted "[[target]]"

/**
 * - `ok`: names one workspace file (or folder), `target` says which.
 * - `missing`: names nothing in the workspace.
 * - `ambiguous`: names more than one file, `candidates` says which.
 * - `outside`: climbs above the workspace root; `target` is `../…` from the root.
 * - `external`: a URL.
 */
export type Verdict = "ok" | "missing" | "ambiguous" | "outside" | "external";

export interface Reference {
  /** The page holding it, as on disk. */
  source: string;
  line: number;
  kind: ReferenceKind;
  /** The target as written, without `[[ ]]`, `< >` or YAML quotes. */
  written: string;
  /** What follows the path in `written`: `#Goals`, `#^id\|alias`, `|300`. */
  suffix: string;
  verdict: Verdict;
  /** The path it resolves to, as on disk. */
  target: string | null;
  candidates: string[];
  /** How an `ok` reference got there. Only a `relative` one is sure to work
   * outside Obsidian (GitHub, VS Code, a browser). */
  reach: "relative" | "root" | "shorter" | null;
  /** The frontmatter key, for the frontmatter kinds. */
  key?: string;
  /** Why a `missing` reference fails although the file exists. */
  hint?: string;
}

/** Builds a workspace from plain values, for tests that don't need real files.
 * `null` is an empty folder. */
export function workspaceOf(files: Record<string, string | Buffer | null>): Workspace {
  const out = new Map<string, Node>();
  for (const [path, content] of Object.entries(files)) {
    out.set(path, content === null ? { kind: "emptyDir" } : { kind: "file", bytes: Buffer.from(content), mode: 0o644 });
  }
  return out;
}

/** Every reference in every page, pages in path order, each in document order
 * (frontmatter first). */
export function scanWorkspace(workspace: Workspace): Reference[] {
  const index = buildIndex(workspace);
  const references: Reference[] = [];
  const pages = [...workspace.keys()].filter((path) => isPage(path, workspace)).sort();
  for (const source of pages) {
    const node = workspace.get(source);
    if (node?.kind !== "file") continue;
    const text = node.bytes.toString("utf8").replace(/^﻿/, "");
    for (const found of findReferences(text)) {
      references.push({
        source,
        line: text.slice(0, found.offset).split("\n").length,
        kind: found.kind,
        written: found.written,
        ...(found.key === undefined ? {} : { key: found.key }),
        ...judge(found, source, index),
      });
    }
  }
  return references;
}

/** The references a test should treat as broken: `ok` and `external` are fine.
 * `outside` counts, because a rewrite at the wrong depth lands there. A test
 * with a deliberate link out of the workspace filters it, or uses diffVerdicts. */
export function brokenReferences(references: readonly Reference[]): Reference[] {
  return references.filter((r) => r.verdict === "missing" || r.verdict === "ambiguous" || r.verdict === "outside");
}

/** Old path → new path of each file or folder an operation moved. */
export type Moves = Readonly<Record<string, string>>;

export interface VerdictChange {
  what: "kind" | "verdict" | "target" | "reach" | "suffix" | "added" | "removed";
  before: Reference | null;
  after: Reference | null;
}

/**
 * What changed between two scans, as seen through `moves`. Empty means every
 * reference still means what it meant: same kind, same verdict, same target
 * (once moved), and the same `#heading`, `^block` and `|alias`.
 *
 * `reach` catches a link only Obsidian can still read. A Markdown link that was
 * relative must stay relative: left as it was after a move, or rewritten to the
 * wrong depth, it can still find the file by a shorter path or from the root in
 * Obsidian, while GitHub and VS Code fail (FORMAT, "Compatibility contract").
 * A Markdown link Obsidian wrote in another form may keep that form, and
 * wikilinks have no such duty.
 *
 * Pages are matched by moved path and references by position in the page, so
 * "still resolves, but to the wrong page" and two swapped targets both show up.
 * That also means a page that gained a reference in the middle shows changes
 * after that point; use brokenReferences for operations that add links.
 *
 * FORMAT lets a rename update link text that equals the old title, so an alias
 * like `[[Old|Old]]` turning into `[[New|New]]` shows up as `suffix`.
 */
export function diffVerdicts(before: readonly Reference[], after: readonly Reference[], moves: Moves = {}): VerdictChange[] {
  const moved = (path: string) => movedPath(path, moves);
  const beforeByPage = groupBy(before, (r) => fold(moved(r.source)));
  const afterByPage = groupBy(after, (r) => fold(r.source));
  const changes: VerdictChange[] = [];
  for (const page of [...new Set([...beforeByPage.keys(), ...afterByPage.keys()])].sort()) {
    const was = beforeByPage.get(page) ?? [];
    const now = afterByPage.get(page) ?? [];
    for (let i = 0; i < Math.max(was.length, now.length); i++) {
      const what = changeBetween(was[i], now[i], moved);
      if (what) changes.push({ what, before: was[i] ?? null, after: now[i] ?? null });
    }
  }
  return changes;
}

/**
 * The changes a delete of `deleted` (files and folders) does NOT explain, so a
 * test can state "this delete broke only links into the deleted pages":
 *
 *   expect(changesOutside(diffVerdicts(before, after), ["A.md", "A"])).toEqual([]);
 *
 * Explained: references that went with their page, and references that pointed
 * into the deleted paths and now resolve differently. Not explained: anything
 * else, including a surviving page losing a reference (a delete never rewrites
 * other pages). Pair it with a check that the links you expected did break.
 */
export function changesOutside(changes: readonly VerdictChange[], deleted: readonly string[]): VerdictChange[] {
  const isDeleted = (path: string | null) => path !== null && deleted.some((d) => isInside(path, d));
  return changes.filter(({ what, before }) => {
    if (what === "removed") return !isDeleted(before?.source ?? null);
    if (what === "verdict" || what === "target") {
      return !(isDeleted(before?.target ?? null) || (before?.candidates ?? []).some(isDeleted));
    }
    return true;
  });
}

function changeBetween(was: Reference | undefined, now: Reference | undefined, moved: (path: string) => string): VerdictChange["what"] | null {
  if (!now) return "removed";
  if (!was) return "added";
  if (was.kind !== now.kind) return "kind";
  if (was.verdict !== now.verdict) return "verdict";
  const sameTarget = was.target === null ? now.target === null : now.target !== null && fold(moved(was.target)) === fold(now.target);
  const sameCandidates = sameMembers(was.candidates.map((c) => fold(moved(c))), now.candidates.map(fold));
  const sameUrl = was.verdict !== "external" || was.written === now.written;
  if (!sameTarget || !sameCandidates || !sameUrl) return "target";
  if (MARKDOWN_KINDS.has(was.kind) && was.reach === "relative" && now.reach !== "relative") return "reach";
  if (was.suffix !== now.suffix) return "suffix";
  return null;
}

const MARKDOWN_KINDS = new Set<ReferenceKind>(["markdownLink", "markdownImage", "definition"]);

function movedPath(path: string, moves: Moves): string {
  const from = Object.keys(moves)
    .filter((candidate) => isInside(path, candidate))
    .sort((a, b) => b.length - a.length)[0];
  if (from === undefined) return path;
  return [moves[from], ...path.split("/").slice(from.split("/").length)].join("/");
}

const isInside = (path: string, folder: string) => fold(path) === fold(folder) || fold(path).startsWith(`${fold(folder)}/`);

const sameMembers = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("\0") === [...b].sort().join("\0");

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}

// ---------------------------------------------------------------------------
// The workspace: what exists, and what counts as a page.
// ---------------------------------------------------------------------------

/** Paths compare as one spelling: NFC, letter case ignored. */
const fold = (path: string) => path.normalize("NFC").toLowerCase();

const isDotEntry = (path: string) => path.split("/").some((segment) => segment.startsWith("."));

const isPage = (path: string, workspace: Workspace) =>
  workspace.get(path)?.kind === "file" && /\.md$/i.test(path) && !isDotEntry(path);

interface Index {
  /** Folded path → the files with that spelling (several only on a case-sensitive disk). */
  files: Map<string, string[]>;
  folders: Map<string, string>;
  /** What a shorter path can find: every file outside dot entries. */
  searchable: string[];
}

function buildIndex(workspace: Workspace): Index {
  const index: Index = { files: new Map(), folders: new Map(), searchable: [] };
  for (const [path, node] of workspace) {
    if (node.kind === "emptyDir") {
      index.folders.set(fold(path), path);
    } else {
      index.files.set(fold(path), [...(index.files.get(fold(path)) ?? []), path]);
      if (!isDotEntry(path)) index.searchable.push(path);
    }
    const segments = path.split("/");
    for (let depth = 1; depth < segments.length; depth++) {
      const folder = segments.slice(0, depth).join("/");
      index.folders.set(fold(folder), folder);
    }
  }
  return index;
}

// ---------------------------------------------------------------------------
// Resolving a path.
// ---------------------------------------------------------------------------

type Resolution = Pick<Reference, "verdict" | "target" | "candidates" | "reach">;

const missing: Resolution = { verdict: "missing", target: null, candidates: [], reach: null };
const external: Resolution = { verdict: "external", target: null, candidates: [], reach: null };
const outside = (location: string): Resolution => ({ verdict: "outside", target: location, candidates: [], reach: null });

function matched(matches: string[], reach: "relative" | "root" | "shorter"): Resolution {
  return matches.length === 1
    ? { verdict: "ok", target: matches[0], candidates: [], reach }
    : { verdict: "ambiguous", target: null, candidates: [...matches].sort(), reach: null };
}

const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** `path` from `base`, with `.` and `..` gone. Keeps leading `..` when it climbs
 * above the root. */
function joinPath(base: string, path: string): string {
  const out: string[] = [];
  for (const segment of `${base}/${path}`.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === ".." && out.length > 0 && out[out.length - 1] !== "..") out.pop();
    else out.push(segment);
  }
  return out.join("/");
}

const isAboveRoot = (path: string) => path === ".." || path.startsWith("../");

/** A name with a dot as written, then with `.md`; one without only with `.md`. */
function spellings(path: string): string[] {
  return path.split("/").pop()!.includes(".") ? [path, `${path}.md`] : [`${path}.md`];
}

function filesAtWithOptionalMd(location: string, index: Index): string[] {
  for (const spelling of spellings(location)) {
    const hits = index.files.get(fold(spelling));
    if (hits) return hits;
  }
  return [];
}

/** Files whose path ends with `path`, whole segments only, never in a dot entry. */
function shorterPathMatches(path: string, index: Index): string[] {
  const segments = path.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.includes("..")) return [];
  for (const spelling of spellings(segments.join("/"))) {
    const wanted = fold(spelling);
    const hits = index.searchable.filter((file) => fold(file) === wanted || fold(file).endsWith(`/${wanted}`));
    if (hits.length > 0) return hits;
  }
  return [];
}

function folderAt(location: string, index: Index): string | undefined {
  return index.folders.get(fold(location));
}

/** Wikilinks, and Markdown links when `folders` is true. */
function resolveObsidianPath(path: string, source: string, index: Index, folders: boolean): Resolution {
  if (path === "") return matched([source], "relative");

  const exact = (location: string, reach: "relative" | "root"): Resolution => {
    if (isAboveRoot(location)) return outside(location);
    const hits = filesAtWithOptionalMd(location, index);
    if (hits.length > 0) return matched(hits, reach);
    const folder = folders ? folderAt(location, index) : undefined;
    return folder === undefined ? missing : matched([folder], reach);
  };
  if (path.startsWith("./") || path.startsWith("../")) return exact(joinPath(folderOf(source), path), "relative");
  if (path.startsWith("/")) return exact(joinPath("", path), "root");

  const nearby = joinPath(folderOf(source), path);
  const fromRoot = joinPath("", path);
  if (isAboveRoot(nearby)) return outside(nearby);
  const hitsNearby = filesAtWithOptionalMd(nearby, index);
  const hitsFromRoot = isAboveRoot(fromRoot) ? [] : filesAtWithOptionalMd(fromRoot, index);
  const hits = new Set([...hitsNearby, ...hitsFromRoot]);
  if (hits.size > 0) return matched([...hits], hitsNearby.length > 0 ? "relative" : "root");

  if (folders) {
    const folderNearby = folderAt(nearby, index);
    if (folderNearby !== undefined) return matched([folderNearby], "relative");
    const folderFromRoot = folderAt(fromRoot, index);
    if (folderFromRoot !== undefined) return matched([folderFromRoot], "root");
  }

  const shorter = shorterPathMatches(path, index);
  return shorter.length > 0 ? matched(shorter, "shorter") : missing;
}

/** HTML attributes and plain frontmatter paths: one exact place, relative to the
 * page, or from the root with a leading `/`. */
function resolveExactPath(path: string, source: string, index: Index, folders: boolean): Resolution {
  if (path === "") return matched([source], "relative");
  const reach = path.startsWith("/") ? "root" : "relative";
  const location = joinPath(reach === "root" ? "" : folderOf(source), path);
  if (isAboveRoot(location)) return outside(location);
  const hits = index.files.get(fold(location));
  if (hits) return matched(hits, reach);
  const folder = folders ? folderAt(location, index) : undefined;
  return folder === undefined ? missing : matched([folder], reach);
}

// ---------------------------------------------------------------------------
// Judging what was found.
// ---------------------------------------------------------------------------

type Judgement = Resolution & Pick<Reference, "suffix" | "hint">;

function judge(reference: Found, source: string, index: Index): Judgement {
  switch (reference.kind) {
    case "wikilink":
    case "embed":
    case "frontmatterLink":
      return judgeWikilink(reference.written, source, index);
    case "markdownLink":
    case "markdownImage":
    case "definition":
      return judgeMarkdownDestination(reference.written, source, index);
    case "htmlAttribute":
      return judgeHtmlAttribute(reference.written, source, index);
    case "frontmatterPath":
      return isUrlValue(reference.written)
        ? { ...external, suffix: "" }
        : { ...resolveExactPath(reference.written, source, index, false), suffix: "" };
  }
}

/** Obsidian's clean-up of a link path: NBSP is a space, ends are trimmed. */
const cleanPath = (path: string) => path.replace(/ /g, " ").trim();

/** `target#heading|alias`, or `target\|alias` as a table cell spells it. */
function judgeWikilink(written: string, source: string, index: Index): Judgement {
  const bar = written.indexOf("|");
  let pathEnd = written.length;
  if (bar > 0) pathEnd = written[bar - 1] === "\\" ? bar - 1 : bar;
  const hash = written.slice(0, pathEnd).indexOf("#");
  if (hash !== -1) pathEnd = hash;
  const path = cleanPath(written.slice(0, pathEnd)).replace(/\\$/, "");
  return { ...resolveObsidianPath(path, source, index, false), suffix: written.slice(pathEnd).trimEnd() };
}

function judgeMarkdownDestination(written: string, source: string, index: Index): Judgement {
  const url = unescapeMarkdown(written);
  const hash = url.indexOf("#");
  const pathPart = hash === -1 ? url : url.slice(0, hash);
  const suffix = hash === -1 ? "" : url.slice(hash);

  if (url.includes(":") && !url.startsWith("./") && !url.startsWith("../")) {
    const meant = resolveExactPath(cleanPath(decodeLikeObsidian(pathPart)), source, index, false);
    if (meant.verdict !== "ok") return { ...external, suffix };
    return { ...missing, suffix, hint: `Obsidian reads a ":" here as a URL. Only "./${written}" reaches ${meant.target}.` };
  }

  const resolution = resolveObsidianPath(cleanPath(decodeLikeObsidian(pathPart)), source, index, true);
  if (resolution.verdict !== "missing") return { ...resolution, suffix };
  const decodedFully = resolveObsidianPath(cleanPath(decodeFully(pathPart)), source, index, true);
  if (decodedFully.verdict !== "ok") return { ...resolution, suffix };
  return {
    ...resolution,
    suffix,
    hint: `Obsidian decodes with decodeURI, so it can't reach ${decodedFully.target} through this encoding. Browsers can.`,
  };
}

function judgeHtmlAttribute(written: string, source: string, index: Index): Judgement {
  const url = decodeEntities(written.trim());
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//")) return { ...external, suffix: "" };
  const cut = url.search(/[?#]/);
  const pathPart = cut === -1 ? url : url.slice(0, cut);
  return { ...resolveExactPath(decodeFully(pathPart), source, index, true), suffix: cut === -1 ? "" : url.slice(cut) };
}

const isUrlValue = (value: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^data:/i.test(value);

function decodeLikeObsidian(url: string): string {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

function decodeFully(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntity(whole: string, name: string): string {
  if (name[0] !== "#") return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

const decodeEntities = (text: string) => text.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, decodeEntity);

/** What a destination means after Markdown's backslash escapes and character references. */
function unescapeMarkdown(destination: string): string {
  return destination.replace(/\\([!-/:-@[-`{-~])|&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, escaped, entity) =>
    escaped === undefined ? decodeEntity(whole, entity) : escaped,
  );
}

// ---------------------------------------------------------------------------
// Finding references in a page.
// ---------------------------------------------------------------------------

interface Found {
  kind: ReferenceKind;
  written: string;
  offset: number;
  key?: string;
}

function findReferences(text: string): Found[] {
  const found: Found[] = [];
  const frontmatter = splitFrontmatter(text);
  if (frontmatter) scanFrontmatter(frontmatter.yaml, frontmatter.yamlStart, found);
  const bodyStart = frontmatter ? frontmatter.bodyStart : 0;
  scanBlocks(text.slice(bodyStart), bodyStart, found);
  return found;
}

// --- Blocks ----------------------------------------------------------------

interface BlockNode {
  type: string;
  children?: BlockNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

function scanBlocks(body: string, base: number, found: Found[]): void {
  const visit = (node: BlockNode): void => {
    const start = node.position?.start.offset ?? 0;
    const source = body.slice(start, node.position?.end.offset ?? 0);
    switch (node.type) {
      case "code":
        return;
      case "html":
        scanHtml(source, base + start, found);
        return;
      case "definition":
        // Plain remark reads `[^1]: text` as a definition; to Obsidian it's a
        // footnote, whose text is ordinary inline text.
        if (source.startsWith("[^")) scanInline(source, base + start, found);
        else scanDefinition(source, base + start, found);
        return;
      case "paragraph":
      case "heading":
        scanInline(source, base + start, found);
        return;
      default:
        node.children?.forEach(visit);
    }
  };
  visit(unified().use(remarkParse).parse(body) as unknown as BlockNode);
}

function scanDefinition(source: string, offset: number, found: Found[]): void {
  // The `>` covers a destination on the next line of a quote.
  const definition = /^\[(?:[^\[\]\\]|\\.)+\]:(?:\s|>)*(<[^<>\n]*>|\S+)/s.exec(source);
  if (!definition) return;
  const destination = definition[1].replace(/^<(.*)>$/s, "$1");
  if (destination !== "") found.push({ kind: "definition", written: destination, offset });
}

// --- Inline text -----------------------------------------------------------

function scanInline(text: string, base: number, found: Found[]): void {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") i += 2;
    else if (ch === "`") i = afterCodeSpan(text, i);
    else if (ch === "$") i = afterMath(text, i);
    else if (ch === "<") i = scanAngleBracket(text, i, base, found);
    else if (ch === "^" && text[i + 1] === "[") i += 2; // An inline footnote; its text is read on.
    else if (ch === "[" || (ch === "!" && text[i + 1] === "[")) i = scanBracket(text, i, base, found);
    else i += 1;
  }
}

/** A code span runs to the next run of exactly as many backticks; with none,
 * the backticks are plain text. */
function afterCodeSpan(text: string, start: number): number {
  let open = start;
  while (text[open] === "`") open++;
  for (let i = open; i < text.length; ) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let run = i;
    while (text[run] === "`") run++;
    if (run - i === open - start) return run;
    i = run;
  }
  return open;
}

/** Obsidian's math rules. `$$` closes at the next `$$`. `$` opens only before a
 * non-space and closes only after a non-space and not before a digit, so
 * `$5 and $10` is text. */
function afterMath(text: string, start: number): number {
  const double = text[start + 1] === "$";
  const first = text[start + 1];
  if (!double && (first === undefined || first === " " || first === "\t")) return start + 1;
  for (let i = start + (double ? 2 : 1); i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] !== "$") continue;
    if (double) {
      if (text[i + 1] === "$") return i + 2;
      continue;
    }
    const before = text[i - 1];
    const after = text[i + 1];
    if (before !== " " && before !== "\t" && !/[0-9]/.test(after ?? "")) return i + 1;
  }
  return start + 1;
}

/** At `[` or `![`: a wikilink, an embed, a link, an image, or just a bracket. */
function scanBracket(text: string, start: number, base: number, found: Found[]): number {
  const isEmbed = text[start] === "!";
  const open = isEmbed ? start + 1 : start;

  if (text.startsWith("[[", open)) {
    // As in Obsidian: to the first `]]` on the line, single brackets allowed,
    // and given up if another `[[` comes first. Read before Markdown links.
    const wikilink = /^\[\[(.+?)\]\]/.exec(text.slice(open));
    if (wikilink && !wikilink[1].includes("[[")) {
      if (wikilink[1].trim() !== "") {
        found.push({ kind: isEmbed ? "embed" : "wikilink", written: wikilink[1], offset: base + start });
      }
      return open + wikilink[0].length;
    }
  }

  const close = closingBracket(text, open);
  const link = close !== -1 && text[close + 1] === "(" ? readDestination(text, close + 2) : null;
  if (!link) return open + 1;
  if (link.destination !== "") {
    found.push({ kind: isEmbed ? "markdownImage" : "markdownLink", written: link.destination, offset: base + start });
  }
  scanInline(text.slice(open + 1, close), base + open + 1, found); // `[![alt](a.png)](b.md)`
  return link.end;
}

function closingBracket(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; ) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
    } else if (ch === "`") {
      i = afterCodeSpan(text, i);
    } else {
      if (ch === "[") depth++;
      if (ch === "]" && --depth === 0) return i;
      i++;
    }
  }
  return -1;
}

const skipSpace = (text: string, from: number) => {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
};

/** After `](`: a destination, an optional title and `)`, as CommonMark has them. */
function readDestination(text: string, start: number): { destination: string; end: number } | null {
  let i = skipSpace(text, start);
  let destination: string;
  if (text[i] === "<") {
    const angled = /^<((?:[^<>\\\n]|\\.)*)>/.exec(text.slice(i));
    if (!angled) return null;
    destination = angled[1];
    i += angled[0].length;
  } else {
    const from = i;
    let depth = 0;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === "\\") {
        i++;
        continue;
      }
      if (/[\s\x00-\x1f\x7f]/.test(ch)) break;
      if (ch === "(") depth++;
      if (ch === ")") {
        if (depth === 0) break;
        depth--;
      }
    }
    if (depth !== 0) return null;
    destination = text.slice(from, i);
  }
  const afterDestination = i;
  i = skipSpace(text, i);
  if (i > afterDestination) {
    const title = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\))/s.exec(text.slice(i));
    if (title) i = skipSpace(text, i + title[0].length);
  }
  return text[i] === ")" ? { destination, end: i + 1 } : null;
}

// --- HTML ------------------------------------------------------------------

const AUTOLINK = /^<(?:[a-z][a-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>]+)>/i;
const OPEN_TAG = /^<[a-z][a-z0-9-]*(?:\s+[a-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/i;
const ATTRIBUTE = /\s([a-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

function scanHtml(text: string, base: number, found: Found[]): void {
  for (let i = text.indexOf("<"); i !== -1; i = text.indexOf("<", i)) {
    i = scanAngleBracket(text, i, base, found);
  }
}

/** At `<`: a comment, an autolink, an opening tag (read for `src`/`href`), or
 * just a `<`. Returns where to go on from. */
function scanAngleBracket(text: string, start: number, base: number, found: Found[]): number {
  if (text.startsWith("<!--", start)) {
    const end = text.indexOf("-->", start + 4);
    return end === -1 ? start + 1 : end + 3;
  }
  const rest = text.slice(start);
  const autolink = AUTOLINK.exec(rest);
  if (autolink) return start + autolink[0].length;
  const tag = OPEN_TAG.exec(rest);
  if (!tag) return start + 1;
  for (const attribute of tag[0].matchAll(ATTRIBUTE)) {
    const name = attribute[1].toLowerCase();
    const value = attribute[2] ?? attribute[3] ?? attribute[4];
    if ((name === "src" || name === "href") && value.trim() !== "") {
      found.push({ kind: "htmlAttribute", written: value, offset: base + start + attribute.index });
    }
  }
  return start + tag[0].length;
}

// --- Frontmatter -----------------------------------------------------------

/** The rule Obsidian uses: `---` alone on the first line, up to the next `---`
 * alone on a line. Without the closing one, there is no frontmatter. */
function splitFrontmatter(text: string): { yaml: string; yamlStart: number; bodyStart: number } | null {
  const open = /^---\r?\n/.exec(text);
  if (!open) return null;
  const closing = /\n---(?:\r?\n|$)/g;
  closing.lastIndex = open[0].length - 1;
  const close = closing.exec(text);
  if (!close) return null;
  return { yaml: text.slice(open[0].length, close.index + 1), yamlStart: open[0].length, bodyStart: close.index + close[0].length };
}

const PATH_KEYS = new Set(["cover", "icon"]);
/** FORMAT's own keys that hold no paths. Everything else is a user property. */
const NOT_LINKS = new Set(["title", "order", "cover-y", "width", "view", "group-by"]);

/** A deliberately small reading of YAML, line by line. Obsidian walks every
 * string in the parsed YAML, so nesting inside a property counts the same as
 * the property itself. */
function scanFrontmatter(yaml: string, start: number, found: Found[]): void {
  let key = "";
  let blockScalarIndent = -1;
  let offset = start;
  for (const line of yaml.split("\n")) {
    const lineOffset = offset;
    offset += line.length + 1;
    const content = line.trim();
    const indent = line.length - line.trimStart().length;
    if (blockScalarIndent >= 0) {
      if (content === "" || indent > blockScalarIndent) continue;
      blockScalarIndent = -1;
    }
    if (content === "" || content.startsWith("#")) continue;

    const entry = parseYamlLine(content);
    const isListItem = content === "-" || content.startsWith("- ");
    if (indent === 0 && !isListItem && entry.key !== null) key = entry.key;
    if (/^[|>][-+0-9]*\s*(?:#.*)?$/.test(entry.value)) {
      blockScalarIndent = indent;
      continue;
    }
    if (NOT_LINKS.has(key)) continue;

    if (PATH_KEYS.has(key)) {
      if (indent === 0 && !isListItem && entry.key === key) scanPathValue(entry.value, key, lineOffset, found);
      continue;
    }
    for (const value of yamlStrings(entry.value)) {
      const inner = value.quoted ? wholeWikilink(value.text) : null;
      if (inner) found.push({ kind: "frontmatterLink", written: inner, offset: lineOffset, key });
    }
  }
}

function scanPathValue(rawValue: string, key: string, offset: number, found: Found[]): void {
  if (/^[\[{]/.test(rawValue.trim())) return; // A list or map isn't a path.
  const [value] = yamlStrings(rawValue);
  if (!value) return;
  const inner = wholeWikilink(value.text);
  if (inner) found.push({ kind: "frontmatterLink", written: inner, offset, key });
  else if (/^!?\[.*\]\(.*\)$/.test(value.text)) return; // FORMAT: Markdown-link strings don't count.
  else if (isUrlValue(value.text) || looksLikePath(value.text)) found.push({ kind: "frontmatterPath", written: value.text, offset, key });
}

const looksLikePath = (value: string) => value.includes("/") || /\.[a-z][a-z0-9]{0,7}$/i.test(value);

function wholeWikilink(text: string): string | null {
  const inner = /^\[\[(.+)\]\]$/.exec(text)?.[1];
  return inner && !inner.includes("[[") && !inner.includes("]]") ? inner : null;
}

/** `key: value`, with any `- ` list markers in front; a line that isn't one is all value. */
function parseYamlLine(content: string): { key: string | null; value: string } {
  let rest = content;
  while (rest === "-" || rest.startsWith("- ")) rest = rest.slice(1).trimStart();
  const entry = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'\[{][^:]*?)\s*:(?:\s+(.*))?$/.exec(rest);
  if (!entry) return { key: null, value: rest };
  return { key: entry[1].replace(/^(["'])(.*)\1$/, "$2"), value: entry[2] ?? "" };
}

/** The strings in a YAML value: one scalar, or each quoted item of a flow list or
 * map. A plain `[[x]]` is a list inside a list, so it holds no string at all. */
function yamlStrings(rawValue: string): { text: string; quoted: boolean }[] {
  const value = rawValue.trim();
  if (value.startsWith("[") || value.startsWith("{")) {
    const items: { text: string; quoted: boolean }[] = [];
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== '"' && value[i] !== "'") continue;
      const quoted = readQuoted(value, i);
      if (!quoted) break;
      items.push({ text: quoted.text, quoted: true });
      i = quoted.end - 1;
    }
    return items;
  }
  if (value.startsWith('"') || value.startsWith("'")) {
    const quoted = readQuoted(value, 0);
    return quoted ? [{ text: quoted.text, quoted: true }] : [];
  }
  const plain = value.replace(/\s+#.*$/, "").trim();
  return plain === "" ? [] : [{ text: plain, quoted: false }];
}

const YAML_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0" };

function readQuoted(text: string, start: number): { text: string; end: number } | null {
  const quote = text[start];
  let out = "";
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'" && ch === "'") {
      if (text[i + 1] !== "'") return { text: out, end: i + 1 };
      out += "'";
      i++;
    } else if (quote === '"' && ch === '"') {
      return { text: out, end: i + 1 };
    } else if (quote === '"' && ch === "\\") {
      const next = text[++i];
      if (next === "u") {
        out += String.fromCharCode(parseInt(text.slice(i + 1, i + 5), 16));
        i += 4;
      } else {
        out += YAML_ESCAPES[next] ?? next;
      }
    } else {
      out += ch;
    }
  }
  return null;
}
