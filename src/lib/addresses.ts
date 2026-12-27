// The addresses on a page that lead out of the notebook: what a person has to know
// of a proposed text before they accept it. A picture's is asked for as soon as the
// page is opened, which tells its site so, and whatever the address carries.
//
// They are taken from the page as Markdown is read (markdownEvents.ts), and each is
// read as a browser reads it, by `new URL`: tabs and line ends inside it go first,
// character references and escapes before that, a name before an `@` is no site. So
// the site told is the one that is asked, and the one the editor names next to a
// picture (imageViewer.ts `siteOf`). Whatever looks like an address outside of links
// (in code, say) is told too.

import { decodeString } from "micromark-util-decode-string";
import { readFrontmatter } from "./frontmatter";
import { eventPieces } from "./markdownEvents";
import { splitMarkdownFile } from "./markdownFile";
import { isTangled } from "./showable";

export interface Address {
  /** The whole address, as a browser asks for it. */
  url: string;
  /** Its site; for an address without one (`mailto:`, `javascript:`), how it
   * starts. */
  site: string;
  /** It is asked for when the page is opened, as a picture's is. */
  picture: boolean;
  /** Asked for only by apps that show the page's HTML or its icon from the web
   * (Obsidian, a browser): Relievo shows those as text, or not at all. */
  elsewhere?: true;
  /** Its line in the text, from 1. */
  line: number;
}

/** What `written` leads to outside the notebook, read as a browser reads an
 * address; null when it is a path. */
function outside(written: string): Pick<Address, "url" | "site"> | null {
  let [from, to] = [0, written.length];
  while (from < to && written.charCodeAt(from) <= 0x20) from++;
  while (to > from && written.charCodeAt(to - 1) <= 0x20) to--;
  const address = written.slice(from, to).replace(/[\t\n\r]/g, "");
  const absolute = /^[\\/]{2}/.test(address) ? `https:${address}` : address;
  // (One letter before the `:` is a drive of Windows'.)
  if (!/^[a-z][a-z0-9+.-]+:/i.test(absolute)) return null;
  try {
    const url = new URL(absolute);
    return { url: url.href, site: url.hostname.replace(/^www\./i, "") || url.protocol };
  } catch {
    // Nothing opens it, and it is still told.
    return { url: absolute, site: absolute.slice(0, 80) };
  }
}

interface Found {
  /** Where it is in the text, from and to. */
  start: number;
  end: number;
  written: string;
  picture: boolean;
  /** In a tag. */
  html?: true;
}

const REFERENCE = /&(?:#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/gi;
const VALUES = /(?<![^\s"'<>/=])([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

/** Every address in the body of a page, in or out of the notebook, and the pictures
 * and tags they are in. */
function read(text: string): { found: Found[]; pictures: [number, number][]; tags: [number, number][]; autolinks: [number, number][] } {
  const { bom, frontmatter, body } = splitMarkdownFile(text);
  const [found, pictures, tags, autolinks, code]: [Found[], [number, number][], [number, number][], [number, number][], [number, number][]] = [[], [], [], [], []];
  const anyPicture = body.includes("![");
  // (Nothing to read when nothing in it could be one.)
  if (!/[\]<@:]|www\./i.test(body)) return { found, pictures, tags, autolinks };
  for (const { at, events } of eventPieces(body)) {
    const base = bom.length + frontmatter.length + at;
    const open: boolean[] = [];
    for (const [kind, token] of events) {
      const [start, end] = [base + token.start.offset, base + token.end.offset];
      if (token.type === "image" || token.type === "link") {
        if (kind === "exit") open.pop();
        else {
          open.push(token.type === "image");
          if (token.type === "image") pictures.push([start, end]);
        }
        continue;
      }
      if (kind === "exit") continue;
      const raw = () => text.slice(start, end);
      switch (token.type) {
        case "resourceDestinationString":
          found.push({ start, end, written: decodeString(raw()), picture: open.at(-1) ?? false });
          break;
        case "definitionDestinationString":
          found.push({ start, end, written: decodeString(raw()), picture: anyPicture });
          break;
        case "autolink":
        case "literalAutolink": {
          autolinks.push([start, end]);
          const said = raw().replace(/^<|>$/g, "");
          found.push({ start, end, written: /^www\./i.test(said) ? `http://${said}` : /^[a-z][a-z0-9+.-]*:/i.test(said) ? said : `mailto:${said}`, picture: false });
          break;
        }
        case "wikilink":
          found.push({ start, end, written: raw().replace(/^!?\[\[|\]\]$/g, "").split("|")[0], picture: raw().startsWith("!") });
          break;
        case "htmlFlow":
        case "htmlText":
          tags.push([start, end]);
          for (const [tag, name, attributes] of raw().matchAll(TAG)) found.push(...inTag(name, attributes ?? tag).map((one) => ({ ...one, start, end, html: true as const })));
          found.push(...inStyle(raw()).map((written) => ({ start, end, written, picture: true, html: true as const })));
          break;
        case "codeFenced":
        case "codeIndented":
        case "codeText":
        case "mathFlow":
        case "mathText":
          code.push([start, end]);
          break;
      }
    }
  }
  // Tags this reader takes for text and others don't: `<img src=https://…>`, whose
  // value isn't quoted and has a slash in it.
  const known = [...code, ...tags].sort((a, b) => a[0] - b[0]);
  let next = 0;
  const from = bom.length + frontmatter.length;
  for (const match of body.matchAll(TAG)) {
    const [start, end] = [from + match.index, from + match.index + match[0].length];
    while (next < known.length && known[next][1] <= start) next++;
    if (next < known.length && known[next][0] <= start) continue;
    const inside = inTag(match[1], match[2] ?? "");
    if (inside.length === 0) continue;
    tags.push([start, end]);
    found.push(...inside.map((one) => ({ ...one, start, end, html: true as const })));
  }
  return { found, pictures, tags, autolinks };
}

/** A tag with its attributes, its quoted values whole. */
const TAG = /<([a-z][a-z0-9:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)/gi;

/** What a tag's attributes lead to. Only an `<a>`'s `href`, a form's `action` and the
 * like wait for a click: a `<link>`, a `<base>`, an `<image>` in a drawing don't. */
function inTag(tag: string, attributes: string): { written: string; picture: boolean }[] {
  return [...attributes.matchAll(VALUES)].flatMap(([, name, double, single, bare]) => {
    const value = (double ?? single ?? bare).replace(REFERENCE, (reference) => decodeString(reference));
    const waits = /^(?:action|formaction|cite|ping|longdesc)$/i.test(name) || (/^(?:xlink:)?href$/i.test(name) && /^(?:a|area)$/i.test(tag));
    // (`<meta http-equiv=refresh content="0;url=…">`)
    const refresh = /^content$/i.test(name) ? /^[\d\s.;,]*url\s*=\s*["']?([^"']*)/i.exec(value)?.[1] : undefined;
    const asked = [...value.matchAll(ASKED)].map((m) => m[1]);
    const parts = /^style$/i.test(name) ? asked : /srcset$/i.test(name) ? value.split(/[\s,]+/) : [value, ...asked, ...(refresh === undefined ? [] : [refresh])];
    return parts.map((written) => ({ written, picture: !waits }));
  });
}
/** What a style asks for: `url(…)`. */
const ASKED = /url\(\s*["']?([^"')]+)/gi;
/** What a `<style>` asks for: `url(…)` and `@import "…"`. */
const inStyle = (html: string) => (/<style\b/i.test(html) ? [...html.matchAll(ASKED), ...html.matchAll(/@import\s+["']([^"']+)/gi)].map((m) => m[1]) : []);

/** What looks like a site's address anywhere in the text. */
const LOOKS_LIKE = /\b(?:https?|wss?|ftp|file|smb):[\\/]*[^\s<>"'`)\]|\\/]+[^\s<>"'`)\]|]*/gi;

/** Every address in `text` that leads out of the notebook, in order, each once. */
export function addressesIn(text: string): Address[] {
  const out = new Map<string, Address>();
  const lines = linesBefore(text);
  const add = (written: string, picture: boolean, at: number, elsewhere = false) => {
    const to = outside(written);
    if (to === null) return;
    const known = out.get(to.url);
    if (!known) return void out.set(to.url, { ...to, picture, ...(picture && elsewhere ? { elsewhere: true as const } : {}), line: lines(at) });
    // (Asked for here counts more than elsewhere.)
    if (picture && !elsewhere) delete known.elsewhere;
    else if (picture && !known.picture) known.elsewhere = true;
    known.picture ||= picture;
  };
  const settings = readFrontmatter(text);
  if (settings.kind === "settings") {
    const walk = (value: unknown, picture: boolean, elsewhere: boolean) => {
      // (On its line, where it is written there as it is read.)
      if (typeof value === "string") add(value.replace(/^\[\[|\]\]$/g, ""), picture, Math.max(0, text.indexOf(value)), elsewhere);
      else if (Array.isArray(value)) for (const one of value) walk(one, picture, elsewhere);
      else if (value instanceof Map) for (const one of value.values()) walk(one, picture, elsewhere);
    };
    // (A cover from the web is shown here too, pagePreview.ts `pageCover`; an icon isn't.)
    const isShown = (key: string, value: unknown) => key === "cover" && typeof value === "string" && /^https?:\/\//i.test(value);
    for (const [key, value] of settings.settings) walk(value, key === "cover" || key === "icon", !isShown(key, value));
  }
  // (One that can't be read in reasonable time: what looks like an address is all.)
  const { found } = isTangled(text) ? { found: [] } : read(text);
  for (const { written, picture, start, html } of found) add(written, picture, start, html);
  const { bom, frontmatter } = splitMarkdownFile(text);
  const head: [number, number][] = settings.kind === "settings" ? [[0, bom.length + frontmatter.length]] : [];
  const covered = [...head, ...found.map(({ start, end }): [number, number] => [start, end])].sort((a, b) => a[0] - b[0]);
  let next = 0;
  for (const match of text.matchAll(LOOKS_LIKE)) {
    while (next < covered.length && covered[next][1] <= match.index) next++;
    if (next < covered.length && covered[next][0] <= match.index) continue;
    add(match[0], false, match.index);
  }
  return [...out.values()].sort((a, b) => a.line - b.line);
}

/** The line of a place in the text, asked for in any order. */
function linesBefore(text: string): (at: number) => number {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (at) => {
    let [low, high] = [0, starts.length];
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (starts[mid] <= at) low = mid;
      else high = mid;
    }
    return low + 1;
  };
}

/** The addresses `after` has and `before` hasn't; and of their sites, those that
 * are new to the page. */
export function newAddresses(before: string, after: string): { addresses: Address[]; sites: string[] } {
  const had = addressesIn(before);
  /** Who asks for an address when the page is opened: nobody, other apps, this one too. */
  const asked = (a: Address) => (!a.picture ? 0 : a.elsewhere ? 1 : 2);
  const were = new Map(had.map((a) => [a.url, asked(a)]));
  // (A picture where there was only a link, or a cover where there was an icon, is asked for now.)
  const addresses = addressesIn(after).filter((a) => asked(a) > (were.get(a.url) ?? -1));
  const sites = new Set(had.map((a) => a.site));
  return { addresses, sites: [...new Set(addresses.map((a) => a.site))].filter((site) => !sites.has(site)) };
}

/**
 * `text` for showing a proposal drawn as a page: whatever leads out of the notebook is
 * there to read and does nothing. A picture from outside becomes the words that name
 * its site, a link goes nowhere, a bare address and HTML are plain text. The page's
 * settings aren't part of it (`cover:` may name a picture): they are in the lines.
 * Only for drawing: what is accepted is never this.
 */
export function inertText(text: string): string {
  const { bom, frontmatter } = splitMarkdownFile(text);
  const start = bom.length + frontmatter.length;
  if (isTangled(text)) return text.slice(start).replace(/[\\[\]<>!:.]/g, "\\$&");
  const { found, pictures, tags, autolinks } = read(text);
  const edits: { start: number; end: number; text: string }[] = [];
  const escaped = (raw: string) => raw.replace(/[\\<>[\]:.&]/g, "\\$&");
  for (const [start, end] of [...tags, ...autolinks]) edits.push({ start, end, text: escaped(text.slice(start, end)) });
  const out = found.filter((one) => outside(one.written) !== null).sort((a, b) => a.start - b.start);
  // (Pictures come in order, and one in another's words is the outer one's.)
  const own = new Map<number, Found>();
  const loose: Found[] = [];
  let next = 0;
  for (const one of out) {
    while (next < pictures.length && pictures[next][1] < one.end) next++;
    if (next < pictures.length && pictures[next][0] <= one.start) own.set(next, own.get(next) ?? one);
    else loose.push(one);
  }
  pictures.forEach(([start, end], i) => {
    const from = own.get(i);
    // (One that names a definition, whose address may be outside.)
    const byLabel = !from && loose.length > 0 && !text.slice(start, end).includes("](");
    if (from || byLabel) edits.push({ start, end, text: `\\[${from ? `picture from ${escaped(outside(from.written)!.site)}` : "picture"}\\]` });
  });
  for (const one of loose) edits.push({ start: one.start, end: one.end, text: text.startsWith("![[", one.start) || text.startsWith("[[", one.start) ? escaped(text.slice(one.start, one.end)) : "#" });
  const drawn: string[] = [];
  let from = start;
  for (const edit of edits.sort((a, b) => a.start - b.start || b.end - a.end)) {
    // (What is inside of one that is written already goes with it.)
    if (edit.start < from) continue;
    drawn.push(text.slice(from, edit.start), edit.text);
    from = edit.end;
  }
  return drawn.join("") + text.slice(from);
}
