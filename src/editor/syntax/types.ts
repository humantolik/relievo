// The shape of one syntax module (see index.ts).

import type { remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin, SliceType } from "@milkdown/kit/ctx";
import type { MdNode } from "./inline";

type StringifyOptions = typeof remarkStringifyOptionsCtx extends SliceType<infer O, string> ? O : never;

/** remark-stringify (mdast-util-to-markdown) handlers, by mdast node type. */
export type Handlers = NonNullable<StringifyOptions["handlers"]>;
export type Handle = NonNullable<Handlers["text"]>;
/** The serializer's state, as a handler gets it. */
export type StringifyState = Parameters<Handle>[2];
/** An mdast-util-to-markdown escaping rule ("this character is unsafe here"). */
export type Unsafe = NonNullable<StringifyOptions["unsafe"]>[number];
/** An mdast-util-to-markdown join rule: how many blank lines go between two blocks. */
export type Join = NonNullable<StringifyOptions["join"]>[number];

/** The unified processor, as a remark attacher sees it. */
export interface RemarkProcessor {
  parse: (text: string) => unknown;
  /** unified's data store: `micromarkExtensions` (parsing), `toMarkdownExtensions` (saving). */
  data: (key: string, value?: unknown) => unknown;
}

/**
 * A remark plugin: an attacher, called with the processor as `this`. It may
 * add micromark or mdast extensions through `this.data`, and returns the
 * transformer that runs on every parse, if it has one.
 */
export type RemarkStep = (this: RemarkProcessor) => ((tree: never, file: never) => void) | void;

export interface Syntax {
  /** For messages and docs. */
  name: string;
  /**
   * Editor configs (`editor.config`), run before any plugin: the place to
   * change a schema another plugin defines (`ctx.update(someSchema.key, …)`)
   * or a stock plugin's options.
   */
  config?: ((ctx: Ctx) => void)[];
  /** Remark steps run on every parse (file, paste), before Milkdown's own, in list order. */
  remark?: RemarkStep[];
  /** Milkdown plugins: node and mark schemas, input rules, ProseMirror plugins. */
  milkdown?: (MilkdownPlugin | MilkdownPlugin[])[];
  /**
   * remark-stringify handlers for the module's mdast nodes, by type. `text`
   * can't be replaced (use `unsafe`), and `root` neither (use `prepare`).
   */
  handlers?: Record<string, Handle>;
  /**
   * A step over the whole remark tree before it is written (every save and
   * copy as Markdown), in list order: for what depends on more than one
   * node, like whether a bare URL can stay bare (links.ts) or which `=` must
   * be escaped (highlight.ts). It may change the tree, which is made for
   * this one save, and the serializer's state.
   */
  prepare?: (tree: MdNode, state: StringifyState) => void;
  /**
   * The module's mdast node types that the parser reads before any Markdown
   * syntax next to them (a micromark construct takes the whole node), each
   * with a test: whether text right after `node`, written after `previous`
   * (its sibling, if any), is escaped as if nothing came before. Only where
   * the node is read that way again is that safe (text can't attach to it);
   * wikilinks.ts also asks that the file had it so (`[[Note]](draft)` keeps
   * its bare `(`, a typed one is escaped for other Markdown readers).
   */
  parsedFirst?: Record<string, (node: MdNode, previous: MdNode | undefined) => boolean>;
  /**
   * Changes to the rules plain text is escaped by, applied in list order
   * (see text.ts). Return a new list; don't change the patterns in place.
   */
  unsafe?: (patterns: Unsafe[]) => Unsafe[];
}
