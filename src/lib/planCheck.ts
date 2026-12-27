// Whether a plan does what a proposal says, and nothing else: the check Rust
// makes at the accept (src-tauri/src/plan_check.rs, where the rules are written
// down), in TypeScript, so a view never offers a plan that would be refused then.
// test/contract/plan-check.json holds the two to the same answers.

import type { PageMove, PageWrite } from "./api";

/** What a proposal asks for, as the plan is held against it. */
export interface Asked {
  /** Where the page is; for a new one, where it goes. */
  page: string;
  /** Where it is after: `page` when it doesn't move. */
  to: string;
  name?: string;
  isNew: boolean;
  version: string;
  before: string;
  text?: string;
}

/** The notebook as it is before the plan. */
export interface Before {
  /** The text a page to be written holds; undefined when there is none. */
  text(page: string): string | undefined;
  /** Whether something is at a path. */
  has(path: string): boolean;
  /** The page's folder, as spelled on disk. */
  folderOf(page: string): string | null;
}

const ROOT_ORDER_FILE = ".notebook-root.md";
const TRASH = ".trash/";

const key = (path: string) => path.normalize("NFC").toLowerCase();
const stem = (page: string) => page.replace(/\.md$/i, "");
const last = (path: string) => {
  const bare = path.replace(/\/+$/, "");
  return bare.slice(bare.lastIndexOf("/") + 1);
};
const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const EVENT = /^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d (?:deleted|outside version|unsaved edits)(?: \(\d+\))?$/;

/** Where `path` is from the folder whose layout it keeps: the notebook's, or
 * its event's in `.trash/` (pageops.rs `origin`). */
function origin(path: string): string {
  if (!path.startsWith(TRASH)) return path;
  const rest = path.slice(TRASH.length);
  const slash = rest.indexOf("/");
  return slash >= 0 && EVENT.test(rest.slice(0, slash)) ? rest.slice(slash + 1) : rest;
}

export function planFits(before: Before, asked: Asked, moves: readonly PageMove[], writes: readonly PageWrite[]): boolean {
  const check = new Check(before, asked, moves);
  if (new Set(writes.map((w) => w.path)).size !== writes.length || writes.some((w) => w.expectedHash === "") || !check.movesFit()) return false;
  const own = writes.find((w) => w.path === asked.page);
  const moved = asked.to !== asked.page;
  const ownFits = own
    ? !asked.isNew && own.expectedHash === asked.version && check.ownTextFits(own.text)
    : asked.isNew || (asked.text === undefined && (asked.name === undefined || moved));
  return (
    ownFits &&
    writes
      .filter((w) => w.path !== asked.page)
      .every((w) => {
        const text = before.text(w.path);
        return (
          (asked.isNew || asked.name !== undefined || moved) &&
          !(asked.isNew && (w.path === ROOT_ORDER_FILE || w.path.startsWith(TRASH))) &&
          text !== undefined &&
          check.differsAsItMay(w.path, text, w.text, false)
        );
      })
  );
}

/** What moves or gets another name, or a new page that may take another one's links:
 * the pages a plan has to answer for (plan_check.rs `Moving`). In the app Rust alone
 * asks this (`Shown::follows`); this one is for the tests' copy of it
 * (test/proposal-commands.ts), held to the same answers by the contract. */
export function concernsOf(asked: { page: string; to?: string; name?: string; isNew: boolean }, files: readonly string[]): ((path: string, text: string) => boolean) | null {
  const { page, to = page, name, isNew } = asked;
  if (!isNew && asked.to === undefined && name === undefined) return null;
  const nameOf = (path: string) => key(last(stem(path)));
  const old = nameOf(page);
  // What a link by its name alone may open another file for afterwards.
  const names = new Set([old, nameOf(to), ...(isNew ? [] : files.filter((file) => key(file).startsWith(`${key(stem(page))}/`)).map(nameOf))]);
  const leaves = key(dirOf(page)) !== key(dirOf(to));
  const isNamed = (kind: Kind, whole: string, along: boolean): boolean => {
    const [address] = cut(kind, whole);
    if (address === "" || address.includes("://") || isAddress(address)) return false;
    const path = decoded(kind, address);
    return (
      along ||
      [path, path.split("?")[0]].some((path) => {
        const parts = key(path).split("/").filter((part) => part !== "");
        return parts.some((part) => part === old || part === `${old}.md`) || names.has(nameOf(path));
      })
    );
  };
  return (path, text) => {
    const at = key(origin(path));
    if (!isNew && at === key(page)) return true;
    const along = !isNew && leaves && at.startsWith(`${key(stem(page))}/`);
    const keys = keysOf(split(text).front);
    if (keys.some(([name, block]) => (name === "cover" || name === "icon") && isNamed("plain", valueOf(block), along))) return true;
    if (keys.some(([name, block]) => name === "order" && listEntries(block).some((entry) => key(entry) === old))) return true;
    return pieces(text).some(({ kind, text }) => {
      if (kind === "text" || kind === "label") return false;
      return isNamed(kind, text, along) || (kind === "html" && text.split(/[ \t\n\r,]/).some((part) => isNamed("html", part, along)));
    });
  };
}

/** A short sum of a text, to hold what a plan says of it to what it holds: a guard
 * against a mistake, not against anyone (plan_check.rs `sum_of` is the same). */
export function sumOf(text: string): string {
  let sum = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) sum = Math.imul(sum ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}-${(sum >>> 0).toString(16).padStart(8, "0")}`;
}

type Kind = "href" | "html" | "wiki" | "plain";
type Places = readonly [before: string, after: string];

class Check {
  constructor(
    readonly before: Before,
    readonly asked: Asked,
    readonly moves: readonly PageMove[],
  ) {}

  movesFit(): boolean {
    const { page, to, isNew } = this.asked;
    if (isNew || page === to) return this.moves.length === 0;
    const folder = this.before.folderOf(page);
    const isPage = (m: PageMove) => m.from === page && m.to === to;
    const isFolder = (m: PageMove) => folder !== null && m.from === folder && m.to === stem(to);
    const follows = (m: PageMove) => {
      if (!m.from.startsWith(TRASH) || !m.to.startsWith(TRASH)) return false;
      const [event, same] = [m.from, m.to].map((path) => path.slice(TRASH.length).split("/"));
      if (event.length < 2 || same.length < 2 || event[0] !== same[0]) return false;
      const [was, is] = [key(origin(m.from)), key(origin(m.to))];
      const [old, now] = [key(stem(page)), key(stem(to))];
      return `${was}/`.startsWith(`${old}/`) && `${is}/`.startsWith(`${now}/`) && was.slice(old.length) === is.slice(now.length);
    };
    return (
      this.moves.filter(isPage).length === 1 &&
      this.moves.filter(isFolder).length === (folder === null ? 0 : 1) &&
      this.moves.every((m) => !m.join && (isPage(m) || isFolder(m) || follows(m)))
    );
  }

  ownTextFits(after: string): boolean {
    const { page, to, name, before, text } = this.asked;
    const proposed = text ?? before;
    return name === undefined && page === to ? after === proposed : this.differsAsItMay(page, proposed, after, true);
  }

  differsAsItMay(path: string, old: string, now: string, own: boolean): boolean {
    if (old === now) return true;
    const [was, is] = [split(old), split(now)];
    const places: Places = [origin(path), origin(this.map(path))];
    // (Blank lines after the settings are counted with them: where only one of the two
    // has settings, a page that starts with a blank line has it on both sides.)
    const [body, bodyNow] = (was.front === "") === (is.front === "") ? [was.body, is.body] : [was.body, is.body].map(pastBlankLines);
    return was.bom === is.bom && this.settingsFit(places, was.front, is.front, own) && this.sameButLinks(places, body, bodyNow);
  }

  settingsFit(places: Places, old: string, now: string, own: boolean): boolean {
    if (old !== "" && now !== "" && !endsAs(old, now)) return false;
    const [was, is] = [keysOf(old), keysOf(now)];
    const moving = this.moves.length > 0;
    const titled = own && this.isRenamed();
    const mayDiffer = (name: string) => (name === "title" && titled) || (name === "order" && moving);
    const [restOld, restNow] = [was, is].map((all) => all.filter(([name]) => !mayDiffer(name)));
    const ownNames = [this.asked.page, this.asked.to].map((path) => key(last(stem(path))));
    const order = (all: Keys) =>
      all
        .filter(([name]) => name === "order")
        .flatMap(([, block]) => listEntries(block))
        .map(key)
        .filter((name) => !ownNames.includes(name));
    const title = (all: Keys) => all.filter(([name]) => name === "title").map(([, block]) => valueOf(block))[0];
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
    return (
      restOld.length === restNow.length &&
      (!moving || same(order(was), order(is))) &&
      (!titled || title(is) === undefined || this.isNewTitleAs(title(is)) || title(is) === title(was)) &&
      restOld.every(([name, block], i) => {
        const [other, next] = restNow[i];
        return (
          name === other &&
          (block === next || this.sameButLinks(places, block, next) || (["cover", "icon"].includes(name) && this.leadsAlike(places, "plain", valueOf(block), valueOf(next))))
        );
      })
    );
  }

  sameButLinks(places: Places, old: string, now: string): boolean {
    const [was, is] = [pieces(old), pieces(now)];
    return (
      was.length === is.length &&
      was.every((piece, i) => {
        const next = is[i];
        if (piece.kind !== next.kind) return false;
        if (piece.text === next.text) return true;
        if (piece.kind === "text") return false;
        return piece.kind === "label" ? this.isNewTitle(next.text) : this.linkFits(places, piece.kind, piece.text, next.text);
      })
    );
  }

  isRenamed(): boolean {
    return this.asked.name !== undefined || last(this.asked.page) !== last(this.asked.to);
  }

  isNewTitle(label: string): boolean {
    return this.isRenamed() && this.isNewTitleAs(unescaped(label));
  }

  isNewTitleAs(title: string): boolean {
    const said = clean(title);
    return said === clean(last(stem(this.asked.to))) || (this.asked.name !== undefined && said === clean(this.asked.name));
  }

  linkFits(places: Places, kind: Kind, was: string, is: string): boolean {
    if (this.leadsAlike(places, kind, was, is)) return true;
    if (kind !== "html") return false;
    // `srcset`: addresses with a size after each.
    const [old, now] = [was, is].map((value) => value.split(/[ \t\n\r,]/));
    return old.length === now.length && old.every((address, i) => address === now[i] || this.leadsAlike(places, kind, address, now[i]));
  }

  leadsAlike([before, after]: Places, kind: Kind, old: string, now: string): boolean {
    const [[was, wasRest], [is, isRest]] = [cut(kind, old), cut(kind, now)];
    const nameIn = (address: string) => key(last(stem(decoded(kind, address))));
    const mayChange = this.asked.isNew ? nameIn(is) === key(last(stem(this.asked.page))) : this.moves.length > 0;
    if (!mayChange || wasRest !== isRest || is === "" || was.includes("://") || isAddress(is) || (!isPath(kind) && startsAsOne(is) && !startsAsOne(was))) return false;
    // (A `?` can be part of a name or start a query, which stays.)
    const readings: [string, string][] = [[was, is]];
    const [wasMark, isMark] = [was.indexOf("?"), is.indexOf("?")];
    if (wasMark >= 0 && isMark >= 0 && was.slice(wasMark) === is.slice(isMark)) readings.push([was.slice(0, wasMark), is.slice(0, isMark)]);
    return readings.some(([was, is]) => {
      const [from, to] = [decoded(kind, was), decoded(kind, is)];
      const there = (isDotted(from) ? [resolved(before, from)] : [resolved(before, from), resolved("", from)])
        .flatMap((path) => (path === null || path === "" ? [] : [`${path}.md`, path]))
        .filter((path) => isDotted(from) || this.before.has(path));
      if (there.some((path) => this.leads(after, to, this.map(path)))) return true;
      const [oldName, newName] = [from, to].map((path) => key(last(stem(path))));
      const renamed = oldName === key(last(stem(this.asked.page))) && newName === key(last(stem(this.asked.to)));
      // (Which of several pages of one name a wikilink by the name alone opens is
      // Obsidian's word, by rules of its own: it gets a folder, or the new name, so that
      // it goes on opening that one.)
      const byName = kind === "wiki" && !from.includes("/");
      return (byName || there.length === 0) && (oldName === newName || renamed);
    });
  }

  /** Whether `link` on the page at `on` can open `wanted`. */
  leads(on: string, link: string, wanted: string): boolean {
    const target = key(wanted);
    const is = (path: string | null) => path !== null && (key(path) === target || key(`${path}.md`) === target);
    const end = key(link.replace(/^\/+|\/+$/g, ""));
    const climbs = link.split("/").some((part) => part === "." || part === "..");
    return is(resolved(on, link)) || (!isDotted(link) && is(resolved("", link))) || (!climbs && [end, `${end}.md`].some((name) => `/${target}`.endsWith(`/${name}`)));
  }

  /** Where `path` is after the moves. */
  map(path: string): string {
    let best: PageMove | null = null;
    for (const move of this.moves) {
      const under = `${key(path)}/`.startsWith(`${key(move.from)}/`);
      if (under && (best === null || move.from.split("/").length > best.from.split("/").length)) best = move;
    }
    return best === null ? path : [best.to, ...path.split("/").slice(best.from.split("/").length)].join("/");
  }
}

// --- Reading a page's text ------------------------------------------------------

interface Piece {
  kind: "text" | "label" | Kind;
  text: string;
}

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
const isLetter = (c: string | undefined) => c !== undefined && /^[A-Za-z]$/.test(c);
const isPunctuation = (c: string | undefined) => c !== undefined && /^[!-/:-@[-`{-~]$/.test(c);

/** Where the next `mark` is from a place on, looked for once. */
function next(text: string, mark: string): (at: number) => number {
  let found = -2;
  return (at) => {
    if (found === -2 || (found >= 0 && found < at)) found = text.indexOf(mark, at);
    return found;
  };
}

/** `text` cut where a rename can change it (plan_check.rs `pieces`). */
function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  let i = 0;
  const cutAt = (start: number, end: number, kind: Piece["kind"]) => {
    out.push({ kind: "text", text: text.slice(from, start) }, { kind, text: text.slice(start, end) });
    from = end;
  };
  const [wikiEnd, angle, double, single, line] = ["]]", ">", '"', "'", "\n"].map((mark) => next(text, mark));
  const lineEnd = (at: number) => {
    const end = line(at);
    return end < 0 ? text.length : end;
  };
  while (i < text.length) {
    const [c, after] = [text[i], text[i + 1]];
    if (c === "\\") i += isPunctuation(after) ? 2 : 1;
    else if (c === "[" && after === "[") {
      const close = wikiEnd(i + 2);
      if (close >= 0 && close <= lineEnd(i + 2)) {
        const inner = text.slice(i + 2, close);
        const mark = inner.search(/[#^|]/);
        const path = mark < 0 ? inner : inner.slice(0, mark).replace(/\\+$/, "");
        const start = i + 2 + (path.length - path.trimStart().length);
        cutAt(start, start + path.trim().length, "wiki");
        i = close;
      } else i += 2;
    } else if (c === "[") {
      const close = labelEnd(text, i + 1);
      if (close >= 0 && (text[close + 1] === "(" || text[close + 1] === "[")) {
        cutAt(i + 1, close, "label");
        i = close;
      } else i++;
    } else if (c === "]" && (after === "(" || after === ":")) {
      let start = skipSpace(text, i + 2);
      let end: number;
      if (text[start] === "<") {
        start++;
        end = angle(start);
        if (end > lineEnd(start)) end = -1;
      } else end = addressEnd(text, start, after === "(");
      if (end >= 0) cutAt(start, end, "href");
      i = end >= 0 ? end : start;
    } else if (c === "<" && isLetter(after)) {
      // A tag as Markdown has it: a name, attributes, and its end. What looks like one
      // and isn't (`<img src="a.png" and so on`) is text, with links of its own.
      const start = i;
      const values: [number, number][] = [];
      i += 2;
      while (/^[A-Za-z0-9-]$/.test(text[i] ?? "")) i++;
      const pastSpace = (at: number) => {
        while (isSpace(text[at])) at++;
        return at;
      };
      for (;;) {
        const at = pastSpace(i);
        if (at === i || !/^[A-Za-z_:]$/.test(text[at] ?? "")) break;
        i = at + 1;
        while (/^[A-Za-z0-9_.:-]$/.test(text[i] ?? "")) i++;
        const equals = pastSpace(i);
        if (text[equals] !== "=") continue;
        const value = pastSpace(equals + 1);
        const quote = text[value] === '"' || text[value] === "'" ? 1 : 0;
        let end: number;
        if (quote === 1) end = (text[value] === '"' ? double : single)(value + 1);
        else for (end = value; end < text.length && !isSpace(text[end]) && !"\"'=<>`".includes(text[end]); ) end++;
        if (end < 0 || (quote === 0 && end === value)) break;
        values.push([value + quote, end]);
        i = end + quote;
      }
      i = pastSpace(i);
      if (text[i] === "/") i++;
      if (text[i] === ">" && !/\n[ \t\r]*\n/.test(text.slice(start, i))) for (const [from, to] of values) cutAt(from, to, "html");
      else i = start + 1;
    } else i++;
  }
  out.push({ kind: "text", text: text.slice(from) });
  return out;
}

/** Past the spaces at `at`, and past a line's end with the marks of the quote the
 * next line is in. */
function skipSpace(text: string, at: number): number {
  let i = at;
  let newLine = false;
  while (isSpace(text[i]) || (newLine && text[i] === ">")) {
    newLine ||= text[i] === "\n";
    i++;
  }
  return i;
}

function labelEnd(text: string, at: number): number {
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "]") return i;
    else if (c === "[" || (c === "\n" && text[i + 1] === "\n")) return -1;
  }
  return -1;
}

function addressEnd(text: string, at: number, inParens: boolean): number {
  let depth = 0;
  let i = at;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && isPunctuation(text[i + 1])) i++;
    else if (c === " " || c === "\t" || c === "\n" || c === "\r") break;
    else if (c === "(") depth++;
    else if (c === ")") {
      if (inParens && depth === 0) break;
      depth--;
    }
  }
  return Math.min(i, text.length);
}

const FRONT = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

function split(text: string): { bom: string; front: string; body: string } {
  const bom = text.charCodeAt(0) === 0xfeff ? text[0] : "";
  const rest = text.slice(bom.length);
  const front = FRONT.exec(rest)?.[0] ?? "";
  return { bom, front, body: rest.slice(front.length) };
}

/** `./` and `../` mean one place, from the page's folder, whether something is there or
 * not. Anything else may be meant from the top of the notebook. */
const isDotted = (address: string) => /^\.\.?\//.test(address);

const pastBlankLines = (text: string) => text.replace(/^(?:[ \t\r]*\n)+/, "");

/** Whether the lines of `now` end only as those of `old` do, and its last one too: a
 * list or a title written anew is no reason for others. */
function endsAs(old: string, now: string): boolean {
  const has = (text: string) => ({ crlf: text.includes("\r\n"), lf: /(?<!\r)\n/.test(text) });
  const [was, is] = [has(old), has(now)];
  return (was.crlf || !is.crlf) && (was.lf || !is.lf) && old.endsWith("\n") === now.endsWith("\n");
}

type Keys = [name: string, block: string][];

function keysOf(front: string): Keys {
  const out: Keys = [];
  for (const line of front.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const bare = line.trimEnd();
    if (bare.startsWith("---") || bare === "") continue;
    const colon = /^[ \t\-#]/.test(line) ? -1 : bare.indexOf(":");
    if (colon >= 0) out.push([bare.slice(0, colon).replace(/^["' ]+|["' ]+$/g, ""), line]);
    else if (out.length > 0) out[out.length - 1][1] += line;
    else out.push(["", line]);
  }
  return out;
}

const valueOf = (block: string) => (block.includes(":") ? scalar(block.slice(block.indexOf(":") + 1)) : "");

function scalar(value: string): string {
  const written = value.trim();
  if (written.startsWith('"')) return /^"((?:\\[\s\S]|[^"\\])*)/.exec(written)![1].replace(/\\([\s\S])/g, "$1");
  if (written.startsWith("'")) return /^'((?:''|[^'])*)/.exec(written)![1].replaceAll("''", "'");
  return written.split(" #")[0].trimEnd();
}

function listEntries(block: string): string[] {
  const value = block.includes(":") ? block.slice(block.indexOf(":") + 1).trim() : "";
  if (value.startsWith("[")) {
    const items = [""];
    let quote = "";
    let escaped = false;
    for (const c of value.slice(1)) {
      if (quote === "" && c === "]") break;
      if (quote === "" && c === ",") {
        items.push("");
        continue;
      }
      if (quote === "" && (c === '"' || c === "'")) quote = c;
      else if (quote === c && !escaped) quote = "";
      escaped = c === "\\" && !escaped;
      items[items.length - 1] += c;
    }
    return items.map(scalar).filter((name) => name !== "");
  }
  const lines = block.split(/\r?\n/).slice(1);
  return lines.flatMap((line) => (/^\s*-/.test(line) ? [scalar(line.trimStart().slice(1))] : [])).filter((name) => name !== "");
}

function cut(kind: Kind, address: string): [string, string] {
  const at = kind === "href" || kind === "html" ? address.search(/(?<!&)#/) : -1;
  return at < 0 ? [address, ""] : [address.slice(0, at), address.slice(at)];
}

/** Whether an address leads out of the notebook, or to the disk's root:
 * `scheme://`, `//host`, `\\host`, and the schemes that need no slashes (links.ts). */
const isAddress = (address: string) => /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|(?:mailto|tel|obsidian|data|javascript|vbscript|file|blob|about):|\/\/|\\)/i.test(address);

/** In a wikilink or a property a `word:` at the start is part of a name (`Q1: goals`).
 * In a link a browser takes any for a scheme: the planner writes `./` before one. */
const isPath = (kind: Kind) => kind === "wiki" || kind === "plain";
const startsAsOne = (address: string) => /^[A-Za-z][A-Za-z0-9+.-]*:/.test(address);

function decoded(kind: Kind, address: string): string {
  if (kind === "wiki" || kind === "plain") return address.trim();
  const text = references(kind === "href" ? unescaped(address) : address);
  try {
    // (A `%` that starts no byte is itself, as in percent_decode_str.)
    return decodeURIComponent(text.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"));
  } catch {
    return text;
  }
}

const unescaped = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

function references(text: string): string {
  return text.replace(/&(?:#(\d{1,8})|#[xX]([0-9A-Fa-f]{1,7})|([a-z]{1,9}));/g, (whole, decimal, hex, name) => {
    if (name !== undefined) return NAMED[name] ?? whole;
    const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex, 16);
    return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? whole : String.fromCodePoint(code);
  });
}

function resolved(on: string, path: string): string | null {
  const parts = dirOf(on).split("/").filter(Boolean);
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts.join("/");
}

/** A title as it is compared. */
const clean = (title: string) =>
  title
    .replace(/[\t\n\r]/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .trim()
    .normalize("NFC");
