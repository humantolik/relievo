// The page in the app's own notation, block by block.
//
// Turning a page into Markdown takes about 0.5 ms a KB, and a save and every
// recovery copy did it for the whole page: on a page of 400 KB the window stood
// still for a fifth of a second, again and again while someone typed. But an edit
// changes one block, and the editor's document keeps every other one as the same
// object. So what a block was written as is kept with it, and only a new block is
// written, together with the blocks around it, which say how much space goes
// between them (and, for a list right below another list, which bullets it gets).
// What comes out is what writing the whole page would give: attack.ts and
// blockWriter.browser.test.ts compare the two.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { recorded, signOf, withBlanks, type Written } from "./keptSource";
import { isBlankLine } from "./syntax/emptyBlocks";

/** A page as the app writes it. */
export interface OwnPage {
  text: string;
  /** Its blocks, one for each of the document's; null when they don't pair up. */
  root: Written | null;
}

const isList = (node: ProseNode | undefined) => node?.type.name === "bullet_list" || node?.type.name === "ordered_list";

/** The space between two blocks (mdast-util-to-markdown's `between`). */
const SPACE = (blanks: number) => (blanks < 0 ? "\n\n<!---->\n\n" : "\n".repeat(1 + blanks));

export class BlockWriter {
  readonly #serialize: (doc: ProseNode) => string;
  /** What a block was written as, the bullet of the list right above it then ("" for
   * none), and whether it was the last one (HTML never closed takes in what follows). */
  readonly #blocks = new WeakMap<ProseNode, { written: Written; above: string; last: boolean }>();
  /** The space between a block and the one that was below it. */
  readonly #spaces = new WeakMap<ProseNode, { below: ProseNode; blanks: number }>();

  constructor(serialize: (doc: ProseNode) => string) {
    this.#serialize = serialize;
  }

  /** Writes `blocks` as a page, or as a part of one that more blocks follow (`goesOn`). */
  write(blocks: readonly ProseNode[], goesOn = false): OwnPage {
    if (blocks.length === 0) return { text: "", root: null };
    const { schema } = blocks[0].type;
    // A word stands for what follows. (After an empty line too: Milkdown leaves one out at the end of a page.)
    const pageOf = (some: readonly ProseNode[], more: boolean) =>
      schema.topNodeType.create(null, [...some, ...(more || isBlankLine(some.at(-1)!) ? [schema.nodes.paragraph.create(null, schema.text("x"))] : [])]);
    const stale = this.#stale(blocks, goesOn);
    const all = stale.reduce((sum, [from, to]) => sum + to - from, 0);
    // Written in one go where that is most of the page.
    for (const [from, to] of all > blocks.length / 2 ? [[0, blocks.length] as const] : stale) {
      const page = pageOf(blocks.slice(from, to), goesOn || to < blocks.length);
      const written = recorded(() => this.#serialize(page)).root.children!;
      if (written.length !== page.childCount) return { text: this.#serialize(schema.topNodeType.create(null, [...blocks])), root: null };
      written.length = to - from;
      written.forEach((block, i) => {
        const node = blocks[from + i];
        // The first one may have a list above it only when it is no list itself.
        const above = isList(node) && i > 0 && isList(blocks[from + i - 1]) ? signOf(written[i - 1].text) : "";
        this.#blocks.set(node, { written: block, above, last: !goesOn && from + i === blocks.length - 1 });
        if (i + 1 < written.length) this.#spaces.set(node, { below: blocks[from + i + 1], blanks: block.blanks });
      });
    }
    const children = blocks.map((node, i) => {
      const known = this.#blocks.get(node)!;
      return (known.written = withBlanks(known.written, i + 1 < blocks.length ? this.#spaces.get(node)!.blanks : 1));
    });
    let text = "";
    children.forEach((block, i) => (text += block.text + (i + 1 < children.length ? SPACE(block.blanks) : "")));
    if (text && !text.endsWith("\n")) text += "\n";
    return { text, root: { type: "root", text, blanks: 1, ordered: false, children } };
  }

  /** The stretches of `blocks` to write: the new ones, each with its neighbours. */
  #stale(blocks: readonly ProseNode[], goesOn: boolean): (readonly [from: number, to: number])[] {
    const stretches: [number, number][] = [];
    let above = "";
    blocks.forEach((node, i) => {
      const known = this.#blocks.get(node);
      const below = i + 1 < blocks.length ? blocks[i + 1] : null;
      const [list, joined] = [isList(node), isList(node) && isList(blocks[i - 1])];
      const fresh = known !== undefined && known.last === (!goesOn && !below) && (!list || known.above === (joined ? above : ""));
      // A list whose own bullet isn't known yet leaves the next one's open too.
      above = list ? (fresh ? signOf(known.written.text) : "?") : "";
      if (fresh && (!below || this.#spaces.get(node)?.below === below)) return;
      let from = fresh ? i : Math.max(0, i - 1);
      // Lists right after each other take turns with their bullets, from the first one on.
      while (from > 0 && isList(blocks[from]) && isList(blocks[from - 1])) from--;
      const to = Math.min(blocks.length, i + 2);
      const last = stretches.at(-1);
      if (last && from <= last[1]) last[1] = to;
      else stretches.push([from, to]);
    });
    return stretches;
  }
}
