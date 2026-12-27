// Lines on a pipe: both of the connector's pipes (MCP on stdin and stdout, the
// engine's) carry one JSON message per line, ended by `\n` and by nothing
// else. Node's `readline` also ends a line at U+2028 and U+2029, which JSON
// allows inside a string: a page pasted from the web cut an answer in two.
// The bytes are looked at, not the text, so a character split between two
// chunks stays whole.

import type { Readable } from "node:stream";

/** A line longer than the most allowed: nothing of it was kept. */
export const TOO_LONG = Symbol("too long");

const LF = 0x0a;

/** Cuts what comes in into lines, keeping at most `longest` bytes. */
export class LineSplitter {
  #parts: Buffer[] = [];
  #size = 0;
  #tooLong = false;
  readonly #longest: number;
  readonly #line: (line: string | typeof TOO_LONG) => void;

  constructor(longest: number, line: (line: string | typeof TOO_LONG) => void) {
    this.#longest = longest;
    this.#line = line;
  }

  push(chunk: Buffer): void {
    let from = 0;
    for (let at = chunk.indexOf(LF); at !== -1; at = chunk.indexOf(LF, from)) {
      this.#keep(chunk.subarray(from, at));
      this.#end();
      from = at + 1;
    }
    this.#keep(chunk.subarray(from));
  }

  /** The input ended: what is left is a line too. */
  end(): void {
    if (this.#size > 0 || this.#tooLong) this.#end();
  }

  #keep(part: Buffer): void {
    if (part.length === 0) return;
    if (this.#tooLong || this.#size + part.length > this.#longest) {
      this.#tooLong = true;
      this.#parts = [];
      this.#size = 0;
      return;
    }
    this.#parts.push(part);
    this.#size += part.length;
  }

  #end(): void {
    const line = this.#tooLong ? TOO_LONG : Buffer.concat(this.#parts).toString("utf8");
    this.#parts = [];
    this.#size = 0;
    this.#tooLong = false;
    this.#line(line);
  }
}

/** Calls `line` for each line of `input`; resolves when it ends. */
export function readLines(input: Readable, longest: number, line: (line: string | typeof TOO_LONG) => void): Promise<void> {
  const splitter = new LineSplitter(longest, line);
  return new Promise((resolve) => {
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      splitter.end();
      resolve();
    };
    input.on("data", (chunk: Buffer | string) => splitter.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
    input.on("end", end);
    input.on("close", end);
    input.on("error", end);
  });
}

// Characters some program takes for a line's end (NEXT LINE, LINE and
// PARAGRAPH SEPARATOR; Python's splitlines does all three), and a byte order
// mark, which some readers drop.
const ESCAPED = /[\u0085\u2028\u2029\ufeff]/g;

/** `value` as JSON on one line, whatever its reader takes for a line's end:
 * those characters are escaped, which JSON reads back as the same text. */
export const oneLine = (value: unknown): string => JSON.stringify(value).replace(ESCAPED, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
