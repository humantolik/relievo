// Links saved as written (gap 37; CLAUDE.md Decisions, 2026-10-25).
//
// Stock Milkdown rewrote links in three ways:
// - A link whose text is partly formatted was split in two:
//   `[**Bold** brief](x.md)` → `**[Bold](x.md)** [brief](x.md)`. Formatting
//   is now nested as written (marks.ts).
// - GFM reads bare URLs as links (`https://x.y`, `www.x.y`, `a@b.c`), and a
//   save wrote them `<https://x.y>`, `[www.x.y](http://www.x.y)` and
//   `<a@b.c>`. A link read from a bare URL is marked `literal`, and is written
//   bare again while its text is still that URL and what is around it would
//   read it back as the same link (bareUrls). Otherwise it is written as a
//   normal link, which means the same.
//   A link GFM's later pass over the text makes from a URL whose source
//   differs from its text (a character reference in it: `https&#58;//x.y`)
//   keeps its source (`source`), and is written back as it was while its
//   text and URL are unchanged and nothing next to it would join it (gap 55):
//   written bare, a `|` in it split its table cell, and a `*` or `~` at its
//   end, or a highlight right after it, changed the link. A URL typed as text
//   (saved with escapes, `https\://x.y\|d`) is text before this step reads
//   it (escapedUrls, BB-07), as GFM itself reads it.
// - `&` in a link's URL or title was written `\&`. It is escaped only where
//   it would start a character reference (`&amp;`, `&#38;`); in text it is
//   escaped as before.
//
// Stock Milkdown also draws a link with an empty `href` when its scheme isn't one
// it allows (`obsidian://…`, `Q1:Q2.md`, a Windows path), and copy and paste go
// through the DOM, so a pasted one lost its destination (`[text]()`). The DOM
// keeps it in `data-href` then (gap 23); pastedLinks.ts takes that attribute off
// HTML that isn't from the app's own clipboard.

import type { Ctx } from "@milkdown/kit/ctx";
import { linkSchema } from "@milkdown/kit/preset/commonmark";
import type { Attrs } from "@milkdown/kit/prose/model";
import { forEachInlineBlock, placeUnpositioned, referenceDecoder, type DecodeReference, type MdNode } from "./inline";
import type { StringifyState, Syntax, Unsafe } from "./types";
import { verbatim } from "./verbatim";

// --- Bare URLs ------------------------------------------------------------------

/**
 * A link written bare in the source (not `[…](…)` or `<…>`) is marked
 * `literal`. One whose source differs from its text (a character reference
 * in it: GFM's later pass found it in text) gets that source as `source`. Links that pass
 * made have no position yet unless an earlier step placed them (tasks.ts
 * does); they are placed here.
 */
function remarkLiteralLinks(this: { parse: (text: string) => unknown }) {
  const decode = referenceDecoder(this);
  return (tree: MdNode, file: { value?: unknown }) => {
    const source = typeof file.value === "string" ? file.value : "";
    const literal: MdNode[] = [];
    let unplaced = false;
    const visit = (node: MdNode) => {
      const at = node.position?.start.offset;
      if (node.type === "link" && (at === undefined || !"[<".includes(source[at] ?? "["))) {
        node.literal = true;
        literal.push(node);
        unplaced ||= at === undefined;
      }
      node.children?.forEach(visit);
    };
    visit(tree);
    if (!literal.length || !source) return;
    if (unplaced) forEachInlineBlock(tree, (block) => placeUnpositioned(source, block, decode));
    for (const link of literal) {
      const start = link.position?.start.offset;
      const end = link.position?.end.offset;
      const text = link.children?.length === 1 ? link.children[0].value : undefined;
      if (start === undefined || end === undefined || text === undefined) continue;
      const raw = source.slice(start, end);
      if (raw !== text && !/[\r\n]/.test(raw)) link.source = raw;
    }
  };
}

// --- Escaped URLs are text --------------------------------------------------------

/** A backslash escape: `\` and ASCII punctuation. */
const ESCAPE = /\\[!-/:-@[-`{-~]/;

/**
 * GFM finds a bare URL (`https://x.y`, `www.x.y`, `a@b.c`) in the file as
 * written, so a backslash escape inside one keeps it text: `https\://x.y`
 * and `me\@x.y` are how a save writes text that only looks like a URL, and
 * `<foo\+@bar.example.com>` is text in CommonMark (micromark's own HTML and
 * markdown-it agree). remark's autolink transform also looks in the text the
 * escapes stand for, after the parse (links without a source position), so
 * it read those as links, which a save then wrote as links
 * (`<<foo+@bar.example.com>>`, black-box BB-07). Such a link is text again
 * here: its text takes its place, and a save escapes it as text. Character
 * references don't count: GFM keeps them in the URL as written. The
 * round-trip comparator (src/test/mdast.ts) reads files the same way.
 */
export function escapedUrlsAsText(tree: MdNode, source: string, decode: DecodeReference): void {
  const found = new Set<MdNode>();
  const collect = (node: MdNode) => {
    if (node.type === "link" && !node.position) found.add(node);
    node.children?.forEach(collect);
  };
  collect(tree);
  if (found.size === 0) return;
  forEachInlineBlock(tree, (block) => placeUnpositioned(source, block, decode));
  const escaped = (node: MdNode) => {
    if (!found.has(node)) return false;
    const [start, end] = [node.position?.start.offset, node.position?.end.offset];
    return start !== undefined && end !== undefined && ESCAPE.test(source.slice(start, end));
  };
  const visit = (node: MdNode) => {
    if (!node.children) return;
    if (node.children.some(escaped)) node.children = joinTexts(node.children.flatMap((child) => (escaped(child) ? (child.children ?? []) : [child])));
    node.children.forEach(visit);
  };
  visit(tree);
}

/** Neighboring text nodes as one, as the parser makes them. */
function joinTexts(nodes: MdNode[]): MdNode[] {
  const joined: MdNode[] = [];
  for (const node of nodes) {
    const last = joined.at(-1);
    if (last?.type === "text" && node.type === "text" && last.position && node.position) {
      joined[joined.length - 1] = { ...last, value: `${last.value ?? ""}${node.value ?? ""}`, position: { start: last.position.start, end: node.position.end } };
    } else {
      joined.push(node);
    }
  }
  return joined;
}

function remarkEscapedUrlsAsText(this: { parse: (text: string) => unknown }) {
  const decode = referenceDecoder(this);
  return (tree: MdNode, file: { value?: unknown }) => {
    if (typeof file.value === "string") escapedUrlsAsText(tree, file.value, decode);
  };
}

/** First in the list (index.ts), before any step gives those links a position. */
export const escapedUrls: Syntax = {
  name: "escaped URLs",
  remark: [remarkEscapedUrlsAsText],
};

// --- Links with empty text ------------------------------------------------------

/**
 * A link with no text (`[](./target.md)`, `[](url "title")`) can't be a link
 * mark (a mark needs text), so the editor dropped it and a save deleted it
 * (gap check 2026-11-17, item 8). Each one is kept as a verbatim piece of its
 * own source: shown as written, written back byte for byte. Renames still
 * find and rewrite it, as they read the file's text.
 */
function remarkEmptyLinks() {
  return (tree: MdNode, file: { value?: unknown }) => {
    const source = typeof file.value === "string" ? file.value : "";
    const visit = (node: MdNode, prefixed: boolean) => {
      node.children = node.children?.map((child) => {
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        const empty = (child.type === "link" || child.type === "linkReference") && (child.children ?? []).length === 0;
        if (empty && start !== undefined && end !== undefined && source[start] === "[") {
          return verbatim("emptyLink", prefixed ? withoutLinePrefixes(source.slice(start, end)) : source.slice(start, end));
        }
        visit(child, prefixed || PREFIXED.has(child.type));
        return child;
      });
    };
    visit(tree, false);
  };
}

/** Containers whose lines all get a prefix (`> `, a list item's indent) that the serializer writes again. */
const PREFIXED = new Set(["blockquote", "listItem", "footnoteDefinition"]);

/**
 * A link's source from inside a quote or list, its later lines without the
 * prefix the serializer adds again (`> `, indentation), or the line breaks
 * as spaces where a later line would then start a block (a title's spaces
 * mean the same).
 */
function withoutLinePrefixes(raw: string): string {
  const stripped = raw.replace(/\n[ \t]*(?:>[ \t]?)*/g, "\n");
  return /\n[ \t]*[#>*+\-=_`~<|0-9]/.test(stripped) ? raw.replace(/\n[ \t>]*/g, " ") : stripped;
}

/** The link mark keeps `literal` and its destination through copy and paste, and passes `literal` to the saved link. */
const literalLinkMark = (ctx: Ctx) => {
  ctx.update(linkSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      // `source` isn't copied through the DOM: pasted elsewhere (into a
      // table cell, say), what the file had there may not fit.
      attrs: { ...base.attrs, literal: { default: false, validate: "boolean" }, source: { default: null, validate: "string|null" } },
      parseDOM: base.parseDOM?.map((rule) => {
        const stock = rule.getAttrs as ((dom: HTMLElement) => Attrs | false | null) | undefined;
        const getAttrs = (dom: HTMLElement) => {
          const attrs = stock ? stock(dom) : {};
          if (!attrs) return attrs;
          const href = dom.dataset.href === undefined ? {} : { href: dom.dataset.href };
          return { ...attrs, ...href, literal: dom.dataset.literal === "true" };
        };
        return { ...rule, getAttrs } as typeof rule;
      }),
      toDOM: (mark, inline) => {
        // `source` stays out of the DOM (see the attribute).
        const [tag, { literal, source: _source, ...attrs }, ...rest] = base.toDOM!(mark, inline) as unknown as [string, Record<string, unknown>];
        const kept = attrs.href === mark.attrs.href ? {} : { "data-href": mark.attrs.href };
        return [tag, { ...attrs, ...kept, ...(literal ? { "data-literal": "true" } : {}) }, ...rest] as never;
      },
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, markType) => {
          const source = typeof node.source === "string" ? node.source : null;
          state.openMark(markType, { href: node.url, title: node.title, literal: node.literal === true, source });
          state.next(node.children);
          state.closeMark(markType);
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, mark) => {
          const { href: url, title, literal, source } = mark.attrs;
          const props = literal ? { title, url, literal: true, ...(source ? { source } : {}) } : { title, url };
          state.withMark(mark, "link", undefined, props);
        },
      },
    };
  });
};

type Kind = "protocol" | "www" | "email";

/** The kind of bare URL a link still is: its text alone, and the URL GFM makes of that text. */
function bareKind(link: MdNode): Kind | null {
  const [text, ...rest] = link.children ?? [];
  if (link.literal !== true || link.title || rest.length || text?.type !== "text") return null;
  const value = text.value ?? "";
  // (GFM ends one before `](` and `][`.)
  if (!value || /[\s<]|\][([]/.test(value)) return null;
  if (/^https?:\/\//i.test(value) && link.url === value) return "protocol";
  if (/^www\./i.test(value) && link.url === `http://${value}`) return "www";
  if (/^[\w.+-]+@[\w.-]+$/.test(value) && link.url === `mailto:${value}`) return "email";
  return null;
}

// (A setext callout header is a `setextHeading` when saved, callouts.ts.)
const BLOCKS = new Set(["paragraph", "heading", "setextHeading", "tableCell"]);
const MARKED = new Set(["emphasis", "strong", "delete"]);
const marker = (node: MdNode) => (node.type === "delete" ? "~" : String(node.marker || "*"));

// Characters of text that are written with a backslash wherever they are
// (remark-stringify's rules, strikethrough.ts for `~`): a bare URL right
// before one takes the backslash in (`https://x.y\*`).
const ESCAPED_IN_TEXT = /[*_]|~(?=~)|(?<=~)~|<(?=[!/?A-Za-z])/g;

/** How a node is written, as far as it matters next to a bare URL: U+FFFC stands for other syntax. */
function written(node: MdNode): string {
  if (node.type === "text") return (node.value ?? "").replace(ESCAPED_IN_TEXT, "\\$&");
  if (node.type === "html" || node.type === "verbatim") return node.value ?? "";
  if (node.type === "break") return "\\\n";
  if (MARKED.has(node.type)) return marker(node) + (node.children ?? []).map(written).join("") + marker(node);
  return "￼";
}

/** The character written just before child `index` of the innermost of `parents` ("" at the start of a block). */
function charBefore(parents: MdNode[], index: number): string {
  const parent = parents.at(-1)!;
  const previous = parent.children![index - 1];
  if (previous) return written(previous).at(-1) ?? "";
  if (BLOCKS.has(parent.type)) return "";
  return MARKED.has(parent.type) ? marker(parent) : "￼";
}

/** What is written after child `index` of the innermost of `parents`, up to the first space ("\n" at the end of a block). */
function textAfter(parents: MdNode[], index: number, writtenAs: (node: MdNode) => string = written): string {
  let after = "";
  for (let depth = parents.length - 1; depth >= 0; depth--) {
    const parent = parents[depth];
    for (const next of parent.children!.slice(index + 1)) {
      after += writtenAs(next);
      if (/[\s<￼]/.test(after)) return after;
    }
    if (BLOCKS.has(parent.type)) return `${after}\n`;
    if (!MARKED.has(parent.type)) return `${after}￼`;
    after += marker(parent);
    index = parents[depth - 1]?.children!.indexOf(parent) ?? 0;
  }
  return `${after}\n`;
}

// GFM's rules (micromark-extension-gfm-autolink-literal): what may come
// before each kind, and the punctuation at its end that isn't part of it
// when whitespace or `<` follows. For www and protocol URLs that includes
// `]` (`https://x.y/[[a]] ok` ends before `]]`). GFM also ends one before
// `](` and `][`, but text writes that `(` and `[` escaped, and a backslash
// is part of a URL.
const BEFORE: Record<Kind, RegExp> = { www: /^(?:|[\s(*_[\]~])$/, protocol: /^[^A-Za-z]?$/, email: /^[^\w+./-]?$/ };
const TRAIL: Record<Kind, RegExp> = { www: /^[!"')*,.:;?_~\]]*/, protocol: /^[!"')*,.:;?_~\]]*/, email: /^[!"')*,.:;?~]*/ };
/** `&copy` with a `;` right after it isn't part of an address either. */
const referenceAtEnd = (url: string, after: string) => after.startsWith(";") && /&[A-Za-z]+$/.test(url);
const count = (text: string, ch: string) => text.split(ch).length - 1;

/** Whether `url`, written bare as child `index` of the innermost of `parents`, reads back as the same link. */
function readsBack(kind: Kind, url: string, parents: MdNode[], index: number): boolean {
  if (!BEFORE[kind].test(charBefore(parents, index))) return false;
  const after = textAfter(parents, index);
  if (referenceAtEnd(url, after)) return false;
  const trail = TRAIL[kind].exec(after)![0];
  // A `)` the URL has an unclosed `(` for would become part of it.
  if (trail.includes(")") && count(url, "(") > count(url, ")")) return false;
  return /^[\s<]/.test(after.slice(trail.length));
}

/** A `|` that would end a table cell. */
const UNESCAPED_PIPE = /(?<!\\)\|/;

/** A node as `sourceReadsBack` sees it: a line break ends a text node, as other syntax does. */
const writtenForTextPass = (node: MdNode) => (node.type === "break" ? "￼" : written(node));

/**
 * Whether a link GFM's later pass found in text, written as its `source`,
 * is found again the same: that pass reads each text node on its own, so
 * other syntax next to it, a line break included (U+FFFC), ends it as well
 * as a space does. In a table cell every `|` in it must be escaped, or it
 * ends the cell.
 */
function sourceReadsBack(kind: Kind, source: string, parents: MdNode[], index: number): boolean {
  if (parents.some((p) => p.type === "tableCell") && UNESCAPED_PIPE.test(source)) return false;
  if (!BEFORE[kind].test(charBefore(parents, index))) return false;
  const after = textAfter(parents, index, writtenForTextPass);
  if (referenceAtEnd(source, after)) return false;
  const trail = TRAIL[kind].exec(after)![0];
  if (trail.includes(")") && count(source, "(") > count(source, ")")) return false;
  return /^[\s<￼]/.test(after.slice(trail.length));
}

/** What CommonMark takes for a mail address between `<` and `>`. */
const MAIL = /^[\w.!#$%&'*+/=?^`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/** Links that were bare URLs, and still read back as the same link when written bare, become `bareUrl` nodes. */
function bareUrls(node: MdNode, parents: MdNode[] = []) {
  node.children?.forEach((child, index) => {
    const kind = child.type === "link" ? bareKind(child) : null;
    const text = child.children?.[0]?.value ?? "";
    const source = typeof child.source === "string" ? child.source : null;
    const inCell = node.type === "tableCell" || parents.some((p) => p.type === "tableCell");
    if (kind && source !== null && sourceReadsBack(kind, source, [...parents, node], index)) {
      node.children![index] = { type: "bareUrl", value: source };
    } else if (kind && !(inCell && UNESCAPED_PIPE.test(text)) && readsBack(kind, text, [...parents, node], index)) {
      node.children![index] = { type: "bareUrl", value: text };
    } else {
      // `<me@x.y>` is an address only for what CommonMark calls one. With another
      // piece in its text, an empty one, a link is written `[me@x_y](mailto:me@x_y)`.
      if (child.url === `mailto:${text}` && child.children?.length === 1 && !MAIL.test(text)) child.children.push({ type: "html", value: "" });
      bareUrls(child, [...parents, node]);
    }
  });
}

// --- `&` in URLs and titles ---------------------------------------------------------

const LINK_PARTS: Unsafe["inConstruct"] = ["destinationLiteral", "destinationRaw", "titleQuote", "titleApostrophe"];
// remark-stringify's own rule escapes `&` before any letter or `#`.
const isStockAmpersand = (p: Unsafe) =>
  p.character === "&" && p.after === "[#A-Za-z]" && p.inConstruct === "phrasing" && !p.notInConstruct && !p.before && !p.atBreak;
const ampersandRules: Unsafe[] = [
  { character: "&", after: "[#A-Za-z]", inConstruct: "phrasing", notInConstruct: LINK_PARTS },
  { character: "&", after: "(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{0,31});", inConstruct: LINK_PARTS },
];

/** In a link's URL or title, `&` is escaped only where it would start a character reference. */
export const ampersandInLinks = (patterns: Unsafe[]): Unsafe[] =>
  patterns.flatMap((p) => (isStockAmpersand(p) ? ampersandRules : [p]));

// --- Saving ------------------------------------------------------------------------

/** A `.` in text can be part of an address after `www` only; GFM's rule for remark escapes
 * it after any `w` (`a preview.md` was written `a preview\.md`). */
const dotsInAddresses = (patterns: Unsafe[]): Unsafe[] =>
  patterns.map((p) => (p.character === "." && p.before === "[Ww]" ? { character: ".", before: "[Ww]{3}", after: p.after, inConstruct: p.inConstruct, notInConstruct: p.notInConstruct } : p));

/**
 * Before anything is written: bare URLs are decided (bareUrls), and the `&`
 * rule changes for every handler that escapes (state.unsafe is the
 * serializer's list for this save).
 */
const prepare = (tree: MdNode, state: StringifyState) => {
  bareUrls(tree);
  state.unsafe = ampersandInLinks(state.unsafe);
};

export const links: Syntax = {
  name: "links",
  config: [literalLinkMark],
  remark: [remarkLiteralLinks, remarkEmptyLinks],
  handlers: { bareUrl: (node: MdNode) => node.value ?? "" },
  unsafe: dotsInAddresses,
  prepare,
};
