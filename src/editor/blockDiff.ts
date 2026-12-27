// Which blocks of two documents of the editor's are the same, and which became
// which. Pure. Page history compares a version with the page by it
// (versionParts.ts).
//
// It is what the branch `live` has in its outsideChanges.ts for merging what
// another program wrote, taken from there on its own (aa913b4: `keyOf`, `diff`,
// `pairs`, `refine`): when that joins, it takes these from here, with `exactly`.
//
// Two blocks are the same when they show the same: neither the way the file
// writes them (`*` or `-`, blank lines between items, a kept `\*`) nor what the
// editor adds by itself (a heading's id) counts. `exactly`: when they would be
// saved alike, too.

import type { Node } from "@milkdown/kit/prose/model";
import { decodeString } from "micromark-util-decode-string";

/** Attributes the editor sets by itself, some time after a page is read. */
const OWN: Record<string, readonly string[]> = { heading: ["id"], list_item: ["label"], paragraph: ["spare"] };
/** Attributes that say how the file writes a node. */
const NOTATION: Record<string, readonly string[]> = {
  blockquote: ["lineBreak"],
  bullet_list: ["spread"],
  ordered_list: ["spread"],
  list_item: ["spread", "boxTail", "leadingBlock", "lineBreak"],
  paragraph: ["below", "tight", "lineBreak"],
  // (A bare line ending and `\` are one line break on the page: lineEndings.ts.)
  hardbreak: ["spaces", "isInline"],
  cell_break: ["source"],
  math_block: ["tight"],
  "image-block": ["ratio"],
  verbatim: ["tight", "setext"],
  wikilink: ["bareParen"],
  emphasis: ["marker", "nesting"],
  strong: ["marker", "nesting"],
  strike_through: ["nesting"],
  highlight: ["nesting"],
  inlineCode: ["source"],
  link: ["literal", "source", "nesting"],
};

type Attrs = Readonly<Record<string, unknown>>;
const told = (name: string, attrs: Attrs, exactly: boolean): string => {
  const left = [...(OWN[name] ?? []), ...(exactly ? [] : (NOTATION[name] ?? []))];
  return `${name}${JSON.stringify(left.length === 0 ? attrs : Object.fromEntries(Object.entries(attrs).filter(([key]) => !left.includes(key))))}`;
};

/** The character a node kept as the file spells it stands for (`&#x20;`, `\*`),
 * or null when it is no such node. */
export function charOf(node: Node): string | null {
  if (node.type.name !== "verbatim" || !["charRef", "escape"].includes(node.attrs.kind as string)) return null;
  return decodeString(node.attrs.source as string);
}

/** A node without what is in it. */
export const head = (node: Node, exactly = false) => told(node.type.name, node.attrs, exactly);
/** A piece of text's formatting. */
export const marksOf = (node: Node, exactly = false) => node.marks.map((mark) => told(mark.type.name, mark.attrs, exactly)).join("");

const keys = [new WeakMap<Node, string>(), new WeakMap<Node, string>()] as const;

/** What a block says, as text: equal for two that are the same. */
export function keyOf(node: Node, exactly = false): string {
  const known = keys[exactly ? 1 : 0];
  let key = known.get(node);
  if (key === undefined) {
    const inside: string[] = [];
    if (node.isText) inside.push(JSON.stringify(node.text));
    // Text in one piece or in several, a character typed or kept as the file
    // spells it: the same.
    let run: { marks: string; text: string } | null = null;
    const end = () => {
      if (run) inside.push(`text${run.marks}(${JSON.stringify(run.text)})`);
      run = null;
    };
    node.forEach((child) => {
      const text = child.isText ? child.text! : charOf(child);
      if (text === null) {
        end();
        if (!isSpare(child)) inside.push(keyOf(child, exactly));
        return;
      }
      const marks = marksOf(child, exactly);
      if (run && run.marks === marks) run.text += text;
      else {
        end();
        run = { marks, text };
      }
    });
    end();
    key = `${head(node, exactly)}${marksOf(node, exactly)}(${inside.join(",")})`;
    known.set(node, key);
  }
  return key;
}

const same = (a: Node, b: Node, exactly: boolean) => a === b || keyOf(a, exactly) === keyOf(b, exactly);

/** A line the app put there to type in, which isn't written while it is empty
 * (subpageCommand.ts). */
const isSpare = (node: Node) => node.type.name === "paragraph" && node.attrs.spare === true && node.childCount === 0;

/** A block and where it starts in its document. */
export interface Placed {
  node: Node;
  pos: number;
}

/** The blocks in `node`, whose content starts at `start`, but for what isn't
 * written. */
export function placedIn(node: Node, start: number): Placed[] {
  const out: Placed[] = [];
  node.forEach((child, offset) => void (isSpare(child) || out.push({ node: child, pos: start + offset })));
  return out;
}

/** A page's blocks without the empty lines at its end, which aren't saved. */
export function blocksOf(doc: Node): Placed[] {
  const blocks = placedIn(doc, 0);
  const isEmpty = ({ node }: Placed) => node.type.name === "paragraph" && node.childCount === 0;
  while (blocks.length > 0 && isEmpty(blocks[blocks.length - 1])) blocks.pop();
  return blocks;
}

/** Whether two pages would be saved alike. */
export function samePage(a: Node, b: Node): boolean {
  const [x, y] = [blocksOf(a), blocksOf(b)];
  return x.length === y.length && x.every(({ node }, i) => same(node, y[i].node, true));
}

/** Nodes whose content is blocks of its own that can be compared one by one. */
const HOLDS_BLOCKS = new Set(["bullet_list", "ordered_list", "list_item", "blockquote", "footnote_definition", "table"]);

/** Tables are compared row by row, never a row that has other columns now. */
export function comparable(a: Node, b: Node): boolean {
  if (!HOLDS_BLOCKS.has(a.type.name) || a.type !== b.type) return false;
  return a.type.name !== "table" || a.firstChild?.childCount === b.firstChild?.childCount;
}

// --- Which blocks changed --------------------------------------------------------

/** Blocks `a0`–`a1` of one list are `b0`–`b1` in the other. */
interface Hunk {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

/** Compared pair by pair up to this many; a longer stretch counts as one hunk. */
const MOST_PAIRS = 4_000_000;

export function diff(a: readonly Node[], b: readonly Node[], exactly = false): Hunk[] {
  let start = 0;
  while (start < a.length && start < b.length && same(a[start], b[start], exactly)) start++;
  let [endA, endB] = [a.length, b.length];
  while (endA > start && endB > start && same(a[endA - 1], b[endB - 1], exactly)) [endA, endB] = [endA - 1, endB - 1];
  const [n, m] = [endA - start, endB - start];
  if (n === 0 && m === 0) return [];
  const whole = { a0: start, a1: endA, b0: start, b1: endB };
  if (n === 0 || m === 0) return [whole];
  if (n * m > MOST_PAIRS) return [whole];
  // The longest run of blocks both have, in order.
  const kept = pairs(n, m, (i, j) => (same(a[start + i], b[start + j], exactly) ? 1 : 0));
  const hunks: Hunk[] = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...kept, [n, m] as const]) {
    if (x > i || y > j) hunks.push(...refine(a, b, { a0: start + i, a1: start + x, b0: start + j, b1: start + y }));
    [i, j] = [x + 1, y + 1];
  }
  return hunks;
}

/** The pairs of an n × m table, in order in both, that score highest. */
export function pairs(n: number, m: number, score: (i: number, j: number) => number): [number, number][] {
  const best = new Float32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = score(i, j);
      best[at(i, j)] = Math.max(best[at(i + 1, j)], best[at(i, j + 1)], s > 0 ? s + best[at(i + 1, j + 1)] : 0);
    }
  }
  const out: [number, number][] = [];
  let [i, j] = [0, 0];
  while (i < n && j < m && best[at(i, j)] > 0) {
    if (best[at(i, j)] === best[at(i + 1, j)]) i++;
    else if (best[at(i, j)] === best[at(i, j + 1)]) j++;
    else out.push([i++, j++]);
  }
  return out;
}

/** Splits a hunk where a block is another one edited: the edited pair is a
 * hunk of its own, so what was put in next to it isn't tied to it. */
function refine(a: readonly Node[], b: readonly Node[], hunk: Hunk): Hunk[] {
  const [n, m] = [hunk.a1 - hunk.a0, hunk.b1 - hunk.b0];
  if (n === 0 || m === 0 || (n === 1 && m === 1) || n * m > 10_000) return [hunk];
  const edited = pairs(n, m, (i, j) => alike(a[hunk.a0 + i], b[hunk.b0 + j]));
  const out: Hunk[] = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...edited, [n, m] as const]) {
    if (x > i || y > j) out.push({ a0: hunk.a0 + i, a1: hunk.a0 + x, b0: hunk.b0 + j, b1: hunk.b0 + y });
    if (x < n) out.push({ a0: hunk.a0 + x, a1: hunk.a0 + x + 1, b0: hunk.b0 + y, b1: hunk.b0 + y + 1 });
    [i, j] = [x + 1, y + 1];
  }
  return out;
}

/** How much of the longer block's text the two have in common at its start
 * and end, 0 when it is less than a third or they are of different kinds. */
function alike(a: Node, b: Node): number {
  if (a.type !== b.type) return 0;
  const [s, t] = [a.textContent, b.textContent];
  const longer = Math.max(s.length, t.length);
  if (longer === 0) return 0.5;
  const shorter = Math.min(s.length, t.length);
  let front = 0;
  while (front < shorter && s[front] === t[front]) front++;
  let back = 0;
  while (back < shorter - front && s[s.length - 1 - back] === t[t.length - 1 - back]) back++;
  const share = (front + back) / longer;
  return share < 1 / 3 ? 0 : share;
}
