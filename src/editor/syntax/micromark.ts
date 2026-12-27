// The parts of micromark (the parser behind remark) that syntax extensions
// need, typed locally: micromark's own type and helper packages aren't
// dependencies of the app.
//
// A micromark extension adds constructs: state machines that read a file one
// character code at a time. See https://github.com/micromark/micromark for
// the model; highlight.ts (inline) and math.ts (a block) are the examples.

import type { RemarkProcessor } from "./types";

/** A character code: a code point, a negative code for a line ending or tab part, or null at the end. */
export type Code = number | null;

export const codes = {
  carriageReturn: -5,
  lineFeed: -4,
  carriageReturnLineFeed: -3,
  horizontalTab: -2,
  virtualSpace: -1,
  space: 32,
  exclamationMark: 33,
  dollarSign: 36,
  equalsTo: 61,
  leftSquareBracket: 91,
  backslash: 92,
  rightSquareBracket: 93,
  caret: 94,
} as const;

export interface Point {
  line: number;
  column: number;
  offset: number;
  _index: number;
  _bufferIndex: number;
}

export interface Token {
  type: string;
  start: Point;
  end: Point;
  _open?: boolean;
  _close?: boolean;
}

export type Event = ["enter" | "exit", Token, TokenizeContext];

export type State = (code: Code) => State | undefined;

export interface Effects {
  enter: (type: string) => Token;
  exit: (type: string) => Token;
  consume: (code: Code) => void;
  attempt: (construct: Construct | Construct[], ok: State, nok?: State) => State;
  check: (construct: Construct | Construct[], ok: State, nok?: State) => State;
  /** As `check`, with the constructs told they would interrupt a paragraph (`interrupt`). */
  interrupt: (constructs: ConstructRecord, ok: State, nok?: State) => State;
}

/** Constructs by the character code they start at (`null`: at any). */
export type ConstructRecord = Record<string, Construct | Construct[]>;

export interface TokenizeContext {
  previous: Code;
  events: Event[];
  interrupt?: boolean;
  parser: {
    constructs: { insideSpan: { null?: Construct[] }; flow: ConstructRecord };
    /** Lines (by number) without the prefix of a quote or list item they may still continue: lazy lines. */
    lazy: Record<number, boolean>;
  };
  now: () => Point;
  sliceSerialize: (token: Token) => string;
}

export interface Construct {
  name?: string;
  tokenize: (this: TokenizeContext, effects: Effects, ok: State, nok: State) => State;
  resolveAll?: (events: Event[], context: TokenizeContext) => Event[];
  partial?: boolean;
  concrete?: boolean;
}

/** A micromark syntax extension: constructs by the character code they start at. */
export interface MicromarkExtension {
  flow?: Record<number, Construct>;
  text?: Record<number, Construct>;
  insideSpan?: { null: Construct[] };
}

/** What mdast-util-from-markdown gives its handlers as `this`. */
export interface CompileContext {
  stack: { type: string; value?: string; children?: unknown[] }[];
  enter: (node: { type: string; [key: string]: unknown }, token: Token) => void;
  exit: (token: Token) => void;
  sliceSerialize: (token: Token) => string;
}

type Handler = (this: CompileContext, token: Token) => void;

/** An mdast-util-from-markdown extension: how tokens become mdast nodes. */
export interface FromMarkdownExtension {
  canContainEols?: string[];
  enter?: Record<string, Handler>;
  exit?: Record<string, Handler>;
}

export const markdownLineEnding = (code: Code) => code !== null && code < codes.horizontalTab;
export const markdownSpace = (code: Code) =>
  code === codes.horizontalTab || code === codes.virtualSpace || code === codes.space;
/** What a backslash escapes: ASCII punctuation. */
export const asciiPunctuation = (code: Code) =>
  code !== null && ((code >= 33 && code <= 47) || (code >= 58 && code <= 64) || (code >= 91 && code <= 96) || (code >= 123 && code <= 126));

/**
 * micromark's classifyCharacter: 1 for whitespace (and the edges of the
 * text), 2 for punctuation and symbols, undefined for anything else. It
 * decides whether a run of markers can open or close.
 */
export function classifyCharacter(code: Code): 1 | 2 | undefined {
  if (code === null || code < 0 || code === codes.space) return 1;
  const ch = String.fromCodePoint(code);
  if (/\s/.test(ch)) return 1;
  if (/[\p{P}\p{S}]/u.test(ch)) return 2;
  return undefined;
}

/** micromark's resolveAll: runs each construct's resolver once over the events. */
export function resolveAll(constructs: Construct[], events: Event[], context: TokenizeContext): Event[] {
  const called: Construct["resolveAll"][] = [];
  for (const { resolveAll: resolve } of constructs) {
    if (resolve && !called.includes(resolve)) {
      events = resolve(events, context);
      called.push(resolve);
    }
  }
  return events;
}

/** Adds a parser (`micromarkExtensions`) or tree (`fromMarkdownExtensions`) extension to a processor. */
export function addExtension(
  processor: RemarkProcessor,
  key: "micromarkExtensions" | "fromMarkdownExtensions",
  extension: MicromarkExtension | FromMarkdownExtension,
) {
  const list = (processor.data(key) as unknown[] | undefined) ?? [];
  processor.data(key, [...list, extension]);
}
