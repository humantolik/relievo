// Web and mail addresses become links as they are typed (tester 1, finding 13).
//
// A typed `https://x.y` was plain text, on screen and in the file, where a save
// escaped it (`https\://x.y`) to keep it text: copied out of the file, it was
// broken. Now an address GFM would link (`https://…`, `www.…`, `me@x.y`) is a
// link from the moment it reads as one, and is saved as typed. Its address
// follows its text while it is edited, whether it was typed or came from the
// file: `literal` links only, those written as the bare address (links.ts); a
// link with its own text is never touched. An address the file has escaped stays
// text (BB-07) until something is typed into it.
//
// `<https://x.y>` typed with its brackets is a link without them, as in Markdown.

import { linkSchema } from "@milkdown/kit/preset/commonmark";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import type { Mark, Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, type Transaction } from "@milkdown/kit/prose/state";
import { $inputRule, $prose } from "@milkdown/kit/utils";

/** An address found in a line's text. */
interface Address {
  from: number;
  to: number;
  href: string;
}

// GFM's rules (micromark-extension-gfm-autolink-literal), as links.ts has them
// for writing: what may come right before each kind, and how it ends.
const WEB = /^(?:https?:\/\/(?=[\p{L}\p{N}])|www\.)([^\s<\/?#:￼]+)[^\s<￼]*/iu;
const MAIL = /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const BEFORE_WEB = /^(?:|[^A-Za-z])$/;
const BEFORE_WWW = /^(?:|[\s(*_[\]~])$/;
const BEFORE_MAIL = /^(?:|[^\w+./-])$/;

/** A web address without the punctuation after it, which GFM leaves out too:
 * a `)` only when the address didn't open it, and `&copy;` whole. */
function withoutTrail(url: string): string {
  for (;;) {
    const reference = /&[A-Za-z]+;$/.exec(url);
    if (reference) url = url.slice(0, reference.index);
    const last = url.at(-1) ?? "";
    const closes = last === ")" && url.split(")").length > url.split("(").length;
    if (!closes && !/[!"'*,.:;?_~\]]/.test(last)) return url;
    url = url.slice(0, -1);
  }
}

/** The address that starts at `at` in `text`, if one does. `inCell`: a `|` ends
 * it. `linked`: it is a link already, so what comes before it doesn't matter. */
export function addressAt(text: string, at: number, inCell = false, linked = false): Address | null {
  const before = linked ? "" : (text[at - 1] ?? "");
  let rest = text.slice(at);
  if (inCell) rest = rest.split("|")[0];
  const web = WEB.exec(rest);
  if (web) {
    const www = /^www\./i.test(web[0]);
    const domain = web[1].split(".").slice(-2);
    const url = withoutTrail(web[0]);
    if (!(www ? BEFORE_WWW : BEFORE_WEB).test(before) || domain.some((part) => part.includes("_"))) return null;
    if (!/^(?:https?:\/\/|www\.)[^.]/i.test(url)) return null;
    return { from: at, to: at + url.length, href: www ? `http://${url}` : url };
  }
  const mail = MAIL.exec(rest)?.[0].replace(/[.]+$/, "");
  if (mail && /[A-Za-z]$/.test(mail) && BEFORE_MAIL.test(before)) return { from: at, to: at + mail.length, href: `mailto:${mail}` };
  return null;
}

/** Every address in `text` between two places. */
function addressesIn(text: string, from: number, to: number, inCell: boolean): Address[] {
  const found: Address[] = [];
  for (let at = from; at < to; at++) {
    const address = addressAt(text, at, inCell);
    if (!address) continue;
    found.push(address);
    at = address.to - 1;
  }
  return found;
}

/** What changed in one line of text: from where to where, and whether something was typed there. */
interface Change {
  from: number;
  to: number;
  typed: boolean;
}

/** The changes `transactions` made, in the last one's document. */
function changesOf(transactions: readonly Transaction[], doc: ProseNode): Change[] {
  const changes: Change[] = [];
  transactions.forEach((tr, i) => {
    // Undo and redo bring links back themselves; the app's own changes aren't typing.
    if (!tr.docChanged || tr.getMeta("history$") || tr.getMeta("addToHistory") === false) return;
    const moved = ["paste", "drop"].includes(tr.getMeta("uiEvent") as string);
    tr.mapping.maps.forEach((map, k) =>
      map.forEach((_oldFrom, _oldTo, newFrom, newTo) => {
        const now = (pos: number, side: number) =>
          transactions.slice(i + 1).reduce((p, later) => later.mapping.map(p, side), tr.mapping.slice(k + 1).map(pos, side));
        const [from, to] = [now(newFrom, -1), now(newTo, 1)];
        const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
        if ($from.sameParent($to)) {
          const typed = !moved && $from.parent.inlineContent && /\S/.test(doc.textBetween(from, to));
          changes.push({ from, to, typed });
        } else changes.push({ from, to: from, typed: false }, { from: to, to, typed: false });
      }),
    );
  });
  return changes;
}

const isCode = (mark: Mark) => mark.type.spec.code === true;

/** Makes the links around one change follow the text. */
function follow(tr: Transaction, change: Change) {
  const $at = tr.doc.resolve(Math.min(change.from, tr.doc.content.size));
  const line = $at.parent;
  if (!line.isTextblock || line.type.spec.code) return;
  const start = $at.start();
  const type = tr.doc.type.schema.marks.link;
  const text = line.textBetween(0, line.content.size, undefined, "￼");
  const inCell = $at.depth > 1 && /cell|header/.test(String($at.node(-1).type.spec.tableRole ?? ""));
  // The words the change is in or next to.
  let from = change.from - start;
  let to = Math.min(change.to - start, text.length);
  while (from > 0 && /[^\s￼]/.test(text[from - 1])) from--;
  while (to < text.length && /[^\s￼]/.test(text[to])) to++;

  /** The links in or next to those words; pieces of one link are one. */
  const links: { from: number; to: number; mark: Mark }[] = [];
  /** Code there. An address in it is code, also one just made code. */
  let code = false;
  line.forEach((node, offset) => {
    const end = offset + node.nodeSize;
    if (end < from || offset > to) return;
    const mark = type.isInSet(node.marks);
    if (end > from && offset < to && node.marks.some(isCode)) {
      code = true;
      if (mark?.attrs.literal) tr.removeMark(start + offset, start + end, mark);
    }
    const last = links.at(-1);
    if (mark && last?.to === offset && last.mark.eq(mark)) last.to = end;
    else if (mark) links.push({ from: offset, to: end, mark });
  });
  if (code) return;

  const put = ({ from, to, href }: Address, was?: Mark) =>
    tr.addMark(start + from, start + to, type.create({ ...was?.attrs, href, title: null, literal: true, source: null }));
  for (const link of links) {
    if (!link.mark.attrs.literal) continue;
    // (A link with a text of its own that comes to touch it keeps its text, and where it leads.)
    const next = links.find((other) => other.from >= link.to && !other.mark.attrs.literal);
    const shown = addressAt(next ? text.slice(0, next.from) : text, link.from, inCell, true);
    const same = shown?.href === link.mark.attrs.href && shown?.to === link.to;
    // An address with something GFM reads otherwise keeps its source (links.ts).
    if (same || link.mark.attrs.source !== null) continue;
    // Nothing was typed: a word that came next to the link isn't part of it.
    if (!change.typed && addressAt(text.slice(0, link.to), link.from, inCell, true)?.href === link.mark.attrs.href) continue;
    tr.removeMark(start + link.from, start + link.to, type);
    if (shown) put(shown, link.mark);
  }
  if (!change.typed || links.length) return;
  // Only an address something was typed into: one next to it may be text the file has escaped.
  for (const address of addressesIn(text, from, to, inCell)) {
    if (address.to >= change.from - start && address.from <= change.to - start) put(address);
  }
}

export const typedUrls = $prose(() => {
  let composing = () => false;
  return new Plugin({
    key: new PluginKey("relievo-typed-urls"),
    view: (view) => {
      composing = () => view.composing;
      return {};
    },
    appendTransaction: (transactions, _old, state) => {
      // An input method holds the text it is composing: its marks stay as they are.
      if (composing() || !transactions.some((tr) => tr.docChanged)) return null;
      const tr = state.tr;
      for (const change of changesOf(transactions, state.doc)) follow(tr, change);
      if (!tr.docChanged) return null;
      // What is typed next is in the link or out of it as the text says.
      return state.storedMarks ? tr.setStoredMarks(state.storedMarks) : tr;
    },
  });
});

/** `<https://x.y>` or `<me@x.y>` typed: a link, without the brackets. */
export const typedAutolink = $inputRule(
  (ctx) =>
    new InputRule(
      /<((?:https?:\/\/|www\.)[^\s<>]+|[\w.+-]+@[\w.-]+)>$/i,
      (state, match, start, end) => {
        const address = addressAt(` ${match[1]}`, 1);
        if (!address || address.to !== match[1].length + 1) return null;
        const marks = state.doc.resolve(start).marks().filter((mark) => mark.type.name !== "link");
        const link = linkSchema.type(ctx).create({ href: address.href });
        return state.tr.replaceWith(start, end, state.schema.text(match[1], [...marks, link])).setStoredMarks(marks);
      },
      { inCodeMark: false },
    ),
);
