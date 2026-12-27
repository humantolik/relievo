// The attack on saving (2026-12-22): a page is opened in the real editor, edited as
// a person does it (edits.ts), saved, closed and opened again, and what happened
// is judged by means that share nothing with the app's own checks (keptSource.ts):
// - the screen after reopening is the screen before saving (`shown`), and the
//   recovery copy, had the app died, reads as that screen too;
// - markdown-it reads the file as it reads the app's own notation of the page,
//   and finds the words in it that are on the screen;
// - blocks nobody touched keep their bytes, line endings included;
// - the file keeps its habits (BOM, front matter, line endings, last line break),
//   a second save changes nothing, and undoing everything gives the file back;
// - nothing throws on the way, and the page keeps to the editor's schema.
//
// Run by attack.browser.test.ts (a short round in every test run) and by
// full.mjs (as long as wanted). Every run is told by its page, variant, seed and
// edits, and plays again from them.

import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../../src/styles.css";
import MarkdownIt from "markdown-it";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Selection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { PageManager } from "../../src/editor/pageManager";
import type { PageSession } from "../../src/editor/pageSession";
import { serializedPageStore, tauriPageStore } from "../../src/lib/api";
import { joinImageAlt } from "../../src/lib/imageAlt";
import { composeMarkdownFile, splitMarkdownFile } from "../../src/lib/markdownFile";
import { createTestWorkspace, type TestWorkspace } from "../../src/test/workspace";
import { random, variant, type Page, type Variant } from "./corpus";
import { apply, generate, settle, type Edit, type Mode } from "./edits";

// --- Another reader -------------------------------------------------------------

const md = new MarkdownIt({ html: true });
const html = (text: string) => md.render(text).replace(/\s*<br\s*\/?>\s*/g, "<br>").replace(/\n(?=<\/)/g, "").trim();
/** A line that is a footnote, which it takes for text, or a definition, which it doesn't show. */
const LABELLED = /^[ \t>]*(?:(?:[*+-]|\d+[.)])[ \t]+)*\[[^\]]+\]:/m;

interface Lines {
  type: string;
  from: number;
  to: number;
}
/** The top-level blocks markdown-it reads, with their lines. */
const topBlocks = (text: string): Lines[] =>
  md
    .parse(text, {})
    .filter((token) => token.level === 0 && token.nesting >= 0 && token.map)
    .map((token) => ({ type: token.type.replace(/_open$/, ""), from: token.map![0], to: token.map![1] }));

/** The text markdown-it reads, in order, without the boxes of tasks. */
function readText(text: string): string {
  const tokens = md.parse(text, {});
  let read = "";
  tokens.forEach((token, i) => {
    if (["fence", "code_block", "html_block"].includes(token.type)) read += token.content;
    if (token.type !== "inline") return;
    let first = tokens[i - 2]?.type === "list_item_open";
    for (const child of token.children ?? []) {
      if (!["text", "code_inline", "html_inline"].includes(child.type)) continue;
      read += first ? child.content.replace(/^\[.\](\s|$)/, "") : child.content;
      first = false;
    }
    read += "\n";
  });
  return read;
}
/** Text without what readers show differently: spaces, line breaks, backslashes, `==`. */
const squeeze = (text: string) => text.replace(/<br\s*\/?>/gi, "").replace(/[\s\\]|==|\u00a0/g, "");

// --- The screen --------------------------------------------------------------------

/** Attributes nobody sees: how something is written, or counted. (Tight and loose lists look the same.) */
const UNSEEN = new Set(
  "id spare marker nesting spaces isInline literal boxTail leadingBlock lineBreak below extraCells headerOnly colwidth colspan rowspan ratio tight setext bareParen spread".split(" "),
);
/** Atoms that show the source they keep. */
const sourceOf = (node: ProseNode): string | null => {
  if (node.isText) return node.text!;
  if (node.type.name === "html") return String(node.attrs.value);
  // One whose footnote is gone is text.
  if (node.type.name === "footnote_reference") return `[^${node.attrs.label}]`;
  if (node.type.name !== "verbatim") return null;
  const source = String(node.attrs.source);
  // An escape is the character it stands for, and so is a reference to one that can be seen.
  if (node.attrs.kind === "escape") return source.slice(1);
  if (node.attrs.kind !== "charRef") return source;
  const decoder = document.createElement("textarea");
  decoder.innerHTML = source;
  return /[\p{Z}\p{C}]/u.test(decoder.value) ? source : decoder.value;
};
const isBlank = (node: ProseNode) => {
  let blank = node.type.name === "paragraph";
  node.forEach((child) => (blank &&= child.type.name === "hardbreak" || (child.isText && /^[ \t\n]*$/.test(child.text!))));
  return blank;
};
/** The line `/page` and a pasted picture leave under them to go on typing in: the app
 * made it, not the person, and while nothing is in it the file doesn't get it. (With so
 * much as a space in it, it is a line like any other, and so is one that `- ` or `> `
 * typed there made the first of an item or all of a quote.) Nor does it get the empty
 * line of an item above a picture that was pasted there: the item starts with the picture.
 * (A to-do's box has a line of its own.) */
const isSpare = (node: ProseNode, index: number, parent: ProseNode) => {
  if (node.content.size > 0) return false;
  if (index > 0 || !["list_item", "blockquote"].includes(parent.type.name)) return node.attrs.spare === true;
  if (parent.type.name === "blockquote") return node.attrs.spare === true && parent.childCount > 1;
  return parent.attrs.leadingBlock === true && parent.attrs.checked == null && parent.maybeChild(1)?.type.name === "image-block";
};
const marksOf = (node: ProseNode) =>
  node.marks
    .map((mark) => (mark.type.name === "link" ? `link ${mark.attrs.href} ${mark.attrs.title ?? ""}` : mark.type.name))
    .sort()
    .join(",");

/** How a line break comes out of `shown`. */
const LINE_END = [["hardbreak", {}, []], ""];

/** What the page shows: its blocks with their text and formatting, not how they are written. */
export function shown(doc: ProseNode): string {
  const line = (node: ProseNode): unknown[] => {
    type Run = { text: string | null; marks: string; atom?: unknown };
    const runs: Run[] = [];
    const add = (text: string, marks: string) => {
      const last = runs.at(-1);
      if (last && last.text !== null && last.marks === marks) last.text += text;
      else runs.push({ text, marks });
    };
    node.forEach((child) => {
      const text = sourceOf(child);
      // An empty line a paragraph begins with, as Enter leaves it at the end of a line of
      // the file, is only somewhere to type.
      if (child.type.name === "hardbreak" && child.attrs.isInline && !runs.some((run) => run.text === null || run.text.trim())) return;
      if (child.type.name === "html") {
        // Shown on its own lines.
        text!.split("\n").forEach((part, i) => {
          if (i > 0) runs.push({ text: null, marks: "", atom: LINE_END[0] });
          add(part.trim(), "");
        });
      } else if (text === null) runs.push({ text: null, marks: "", atom: one(child) });
      // Nobody sees whether a space is bold.
      else for (const part of text.split(/(\s+)/)) if (part) add(part, /\S/.test(part) ? marksOf(child) : "");
    });
    // Spaces at the ends of a line show nothing, nor does a line break with nothing after it.
    const breaks = (run: Run | undefined) => !run || (run.text === null && /hardbreak|cell_break/.test(JSON.stringify(run.atom)));
    runs.forEach((run, i) => {
      if (run.text === null) return;
      if (breaks(runs[i - 1])) run.text = run.text.replace(/^[ \t\n]+/, "");
      if (breaks(runs[i + 1])) run.text = run.text.replace(/[ \t\n]+$/, "");
      run.text = run.text.replace(/[ \t]*\n[ \t]*/g, " ");
    });
    const seen = runs.filter((run) => run.text !== "");
    while (seen.length && breaks(seen.at(-1))) seen.pop();
    return seen.map((run) => [run.text ?? run.atom, run.marks]);
  };
  const one = (node: ProseNode): unknown => {
    const attrs: Record<string, unknown> = Object.fromEntries(Object.entries(node.attrs).filter(([key]) => !UNSEEN.has(key) && !(key === "source" && node.type.name !== "wikilink")));
    // (In a table cell the `|` in one has a backslash, as Obsidian writes it.)
    if (typeof attrs.source === "string") attrs.source = attrs.source.replace(/\\\|/g, "|");
    // A task made by typing has no status of its own yet: its box is the same.
    if (node.type.name === "list_item" && attrs.checked != null) attrs.status ??= attrs.checked ? "x" : " ";
    if (node.type.name === "code_block") return [node.type.name, attrs, node.textContent];
    if (node.type.name === "math_block") {
      const lines = node.textContent.split("\n").map((text) => text.trim()).filter(Boolean);
      // With its first `$$` broken it is lines of text to every reader.
      if (lines[0] !== "$$") return ["paragraph", {}, lines.flatMap((text, i) => [...(i > 0 ? [LINE_END] : []), [text, ""]])];
      return [node.type.name, attrs, lines];
    }
    if (node.type.name === "image-block") {
      // Its caption and its width, which one in a line of text has in one.
      return ["paragraph", {}, [[["image", { src: attrs.src, alt: joinImageAlt(String(attrs.caption), attrs.size as string | null), title: attrs.title || "" }, []], ""]]];
    }
    // (A `$$` block that starts a list item, or is right below a callout's title, is inline to the editor.)
    const inside = node.children.filter((child) => !child.isText || child.text!.trim());
    while (inside.at(-1)?.type.name === "hardbreak") inside.pop();
    while (inside[0]?.type.name === "hardbreak" && inside[0].attrs.isInline) inside.shift();
    if (node.type.name === "paragraph" && inside.length === 1 && /^\s*\$\$[ \t]*\n/.test(String(inside[0].attrs.source))) {
      return ["math_block", {}, String(inside[0].attrs.source).split("\n").map((text) => text.trim()).filter(Boolean)];
    }
    if (node.isTextblock) return [node.type.name, attrs, line(node)];
    const children: unknown[] = [];
    // A callout's title is a line of its own, whether the body is in the same paragraph
    // (in a file right below it) or in one of its own (as Enter made it).
    const head = node.type.name === "blockquote" && node.firstChild?.type.name === "paragraph" ? node.firstChild : null;
    if (head?.firstChild?.type.name === "verbatim" && head.firstChild.attrs.kind === "callout") {
      let end = 0;
      let at = 0;
      while (at < head.childCount && head.child(at).type.name !== "hardbreak") end += head.child(at++).nodeSize;
      // (With nothing after the title's line break, there is no line of the body.)
      const body: ProseNode[] = at + 1 < head.childCount ? [head.cut(end + head.child(at).nodeSize)] : [];
      // An empty line right below the title, and those at the end, are only somewhere to type.
      node.forEach((child, _, i) => i > 0 && !(isBlank(child) && child.attrs.below) && !isSpare(child, i, node) && body.push(child));
      while (body.length && isBlank(body.at(-1)!) && !body.at(-1)!.attrs.lineBreak) body.pop();
      children.push(one(head.cut(0, end)), ...body.map(one));
    } else node.forEach((child, _, i) => !isSpare(child, i, node) && children.push(one(child)));
    // A row's empty cells at its end: a file's row may leave them out, and the empty
    // row below a header that has none in the file gets its cells with the first edit.
    const least = node.type.name === "table_header_row" ? 1 : 0;
    if (/^table_(row|header_row)$/.test(node.type.name)) while (children.length > least && /\[\["paragraph",\{\},\[\]\]\]\]$/.test(JSON.stringify(children.at(-1)))) children.pop();
    return [node.type.name, attrs, children];
  };
  const blocks: ProseNode[] = [];
  doc.forEach((child, _, i) => !isSpare(child, i, doc) && blocks.push(child));
  while (blocks.length && isBlank(blocks.at(-1)!)) blocks.pop();
  return JSON.stringify(blocks.map(one));
}

/** The words on the page, in order. */
function screenText(doc: ProseNode): string {
  let text = "";
  doc.descendants((node) => {
    if (node.isTextblock) text += "\n";
    else if (node.isText) text += node.text;
    else if (node.type.name === "footnote_definition") text += `[^${node.attrs.label}]:`;
    else if (node.isLeaf && !/^image/.test(node.type.name)) text += String(node.attrs.source ?? node.attrs.value ?? (node.attrs.label ? `[^${node.attrs.label}]` : ""));
    return true;
  });
  return squeeze(text);
}

/** The words in the window, as they are drawn: the backslash of an escape isn't one of them. */
const drawn = (view: EditorView) => {
  let words = "";
  /** What the style puts there. */
  const put = (node: Element, where: string) => /^"(.*)"$/.exec(getComputedStyle(node, where).content)?.[1] ?? "";
  const walk = (node: Node) => {
    if (node instanceof Element && node.matches("sup")) {
      words += put(node, "::before") + node.textContent + put(node, "::after");
      return;
    }
    // A code block is an editor of its own, drawn as it comes into view.
    if (node instanceof Element && node.matches(".milkdown-code-block")) return;
    if (node instanceof Text) words += node.data;
    else node.childNodes.forEach(walk);
  };
  walk(view.dom);
  return words.replace(/[\s\u00a0\u200b\ufeff]/g, "");
};

/** Which of markdown-it's blocks an editor's block can be. */
const BLOCKS: Record<string, string[]> = {
  heading: ["heading"],
  paragraph: ["paragraph", "image-block", "math_block", "footnote_definition"],
  bullet_list: ["bullet_list"],
  ordered_list: ["ordered_list"],
  blockquote: ["blockquote"],
  table: ["table"],
  fence: ["code_block"],
  code_block: ["code_block"],
  hr: ["hr"],
  html_block: ["paragraph"],
};

// --- One run -------------------------------------------------------------------------

/** What a run found wrong. */
export interface Fault {
  check: string;
  detail: string;
  page: string;
  variant: Variant;
  seed: number;
  edits: Edit[];
  file: string;
  saved: string;
  own: string;
}
export type Counts = Record<string, number>;

export interface Run {
  page: Page;
  variant: Variant;
  seed: number;
  /** The edits to make; without them they are made up from the seed. */
  edits?: Edit[];
  mode?: Mode;
  most?: number;
}

const differ = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `at ${i}: ${JSON.stringify(a.slice(Math.max(0, i - 60), i + 90))} <> ${JSON.stringify(b.slice(Math.max(0, i - 60), i + 90))}`;
};
const holdsLines = (text: string, lines: string) => `\n${text}\n`.includes(`\n${lines}\n`);
const oneEnding = (text: string) => text.replace(/\r\n?/g, "\n");
const bodyOf = (file: string) => {
  const { body, foreign } = splitMarkdownFile(file);
  return oneEnding(body.slice(foreign.length));
};
const headOf = (file: string) => {
  const { bom, frontmatter, foreign } = splitMarkdownFile(file);
  return bom + frontmatter + foreign;
};

/** A page open in the editor. */
interface Opened {
  manager: PageManager;
  session: PageSession;
  view: EditorView;
}

/** A workspace, a window's worth of page, and what is thrown meanwhile. */
export class Attack {
  readonly counts: Counts = {};
  readonly #ws: TestWorkspace;
  readonly #container: HTMLDivElement;
  readonly #thrown: string[] = [];
  readonly #consoleError = console.error;

  static async start(): Promise<Attack> {
    return new Attack(await createTestWorkspace({ "Page.md": "" }));
  }

  private constructor(ws: TestWorkspace) {
    this.#ws = ws;
    this.#container = document.createElement("div");
    // The app's own styles say what is drawn (a footnote's mark without its footnote).
    this.#container.className = "editor-host";
    document.body.appendChild(this.#container);
    window.addEventListener("error", this.#onError, true);
    window.addEventListener("unhandledrejection", this.#onRejection, true);
    console.error = (...args: unknown[]) => this.#thrown.push(args.map(told).join(" "));
  }

  async stop() {
    console.error = this.#consoleError;
    window.removeEventListener("error", this.#onError, true);
    window.removeEventListener("unhandledrejection", this.#onRejection, true);
    this.#container.remove();
    await this.#ws.dispose();
  }

  // (Stopped here: the test runner would count it a second time.)
  #onError = (e: ErrorEvent) => {
    // A picture that didn't load comes here too, and the browser's own notices.
    if (!(e instanceof ErrorEvent)) return;
    if (!/ResizeObserver/.test(e.message)) this.#thrown.push(told(e.error ?? `${e.message} (${e.filename}:${e.lineno})`));
    e.stopImmediatePropagation();
    e.preventDefault();
  };
  #onRejection = (e: PromiseRejectionEvent) => {
    this.#thrown.push(`rejected: ${told(e.reason)}`);
    e.stopImmediatePropagation();
    e.preventDefault();
  };

  #count(key: string, n = 1) {
    this.counts[key] = (this.counts[key] ?? 0) + n;
  }

  /** The page, opened. No autosave: the run saves when it means to. */
  async #open(path: string): Promise<Opened> {
    const manager = new PageManager(serializedPageStore(tauriPageStore), { autosaveMs: 600_000, maxWaitMs: 600_000 });
    manager.attach(this.#container);
    const opened = await manager.open(path);
    const session = manager.session;
    if (!opened || !session?.view) {
      manager.dispose();
      throw new Error(`${path} didn't open: ${session?.status.state}`);
    }
    return { manager, session, view: session.view };
  }

  /** What a file shows once opened. */
  async #screenOf(text: string): Promise<string> {
    await this.#ws.writeOutside("Other.md", text);
    const { manager, view } = await this.#open("Other.md");
    try {
      return shown(view.state.doc);
    } finally {
      manager.dispose();
    }
  }

  /** The recovery copy, once it is the page's newest text. */
  async #copy(expected: string): Promise<string | null> {
    // A copy can lag behind by a second at most (COPY_PAUSE_MAX_MS).
    const until = performance.now() + 1500;
    for (;;) {
      const text = (await this.#ws.recoveries()).find((copy) => copy.path === "Page.md" && !this.#left.has(copy.id))?.text ?? null;
      if (text === expected || performance.now() > until) return text;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** One page with these edits. */
  play(text: string, edits: Edit[], id = "page") {
    return this.run({ page: { id, text }, variant: "asis", seed: 1, edits });
  }

  /** Copies that runs before this one left: a page that couldn't be saved keeps its own. */
  #left = new Set<string>();

  async run({ page, variant: v, seed, edits: given, mode = "random", most = 7 }: Run): Promise<{ faults: Fault[]; saved: string; own: string; copy: string | null }> {
    const faults: Fault[] = [];
    const file = variant(page.text, v);
    const edits: Edit[] = [];
    let saved = "";
    let own = "";
    let copy: string | null = null;
    const fault = (check: string, detail: string) => faults.push({ check, detail, page: page.id, variant: v, seed, edits, file, saved, own });
    this.#thrown.length = 0;
    await this.#ws.writeOutside("Page.md", file);
    this.#left = new Set((await this.#ws.recoveries()).map(({ id }) => id));
    let open: Opened | null = null;
    try {
      open = await this.#open("Page.md");
      let { manager, session, view } = open;
      const opened = view.state.doc;
      const openedOwn = session.currentMarkdown();
      const openedBody = bodyOf(file);

      // --- The edits
      const rnd = random(seed);
      const n = given ? given.length : mode === "random" ? 1 + rnd(most) : 1;
      let saves = 0;
      const undoAll = !given && mode === "random" && rnd(12) === 0;
      for (let i = 0; i < n + (undoAll ? 1 : 0); i++) {
        const edit = given ? given[i] : i < n ? generate(view, rnd, mode) : ({ k: "undo", n: 80 } as const);
        edits.push(edit);
        if (edit.k === "save") {
          await session.flush();
          saves++;
          if (!["saved", "clean"].includes(session.status.state)) fault("save", `while editing: ${session.status.state}`);
          continue;
        }
        let made = false;
        try {
          made = await apply(view, edit, (text) => session.type(text));
        } catch (e) {
          this.#thrown.push(`${JSON.stringify(edit)}: ${told(e)}`);
        }
        this.#count(made ? "edits" : "edits with nowhere to go");
        try {
          view.state.doc.check();
        } catch (e) {
          fault("page", `after edit ${edits.length}: ${told(e)}`);
          break;
        }
      }
      await settle(30);
      const doc = view.state.doc;
      const screen = shown(doc);
      const text = screenText(doc);
      const words = drawn(view);
      own = session.currentMarkdown();

      // --- What a crash now would leave
      if (session.status.state === "dirty") {
        copy = await this.#copy(composeMarkdownFile(splitMarkdownFile(file), session.pageMarkdown()));
        this.#count("copies");
      }

      // --- The save
      await session.flush();
      if (!["saved", "clean"].includes(session.status.state)) fault("save", `${session.status.state} ${session.status.message ?? ""}`);
      saved = await this.#ws.read("Page.md");
      await session.flush();
      if (!(await manager.closeCurrent())) fault("close", "the page stays open");
      const again = await this.#ws.read("Page.md");
      if (again !== saved) fault("saved twice", differ(saved, again));
      manager.dispose();
      this.#count("runs");
      if (own === openedOwn && saved !== file) fault("undone", `after ${saves} saves: ${differ(file, saved)}`);
      if (own === openedOwn) this.#count("undone");
      this.#habits(file, saved, own, fault);
      this.#otherReader({ file, openedBody, openedOwn, opened, saved, own, text }, fault);
      if (saved !== file) this.#untouched(opened, doc, openedBody, file, saved, own, fault);

      // --- Opened again
      open = await this.#open("Page.md");
      ({ manager, session, view } = open);
      const reopened = view.state.doc;
      const now = shown(reopened);
      if (now !== screen) {
        // The same page all in the app's own notation: does that read back?
        const plain = await this.#screenOf(composeMarkdownFile(splitMarkdownFile(file), own));
        fault(plain === screen ? "screen (kept source)" : "screen", differ(screen, now));
      }
      else if (drawn(view) !== words) fault("window", differ(words, drawn(view)));
      if (copy !== null && copy !== saved) {
        this.#count("copies unlike the save");
        const crashed = await this.#screenOf(copy);
        if (crashed !== screen && now === screen) fault("copy", `${JSON.stringify(copy.slice(0, 600))}: ${differ(screen, crashed)}`);
      }

      // --- Typed at the end and saved: nothing above it changes
      view.focus();
      view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
      await userEvent.keyboard("!");
      await settle(10);
      const typed = view.state.doc;
      let last = reopened.childCount - 1;
      while (last > 0 && isBlank(reopened.child(last))) last--;
      let onlyLast = typed.textContent.length === reopened.textContent.length + 1;
      for (let i = 0; i < last && onlyLast; i++) onlyLast = i < typed.childCount && typed.child(i) === reopened.child(i);
      if (!(await manager.closeCurrent())) fault("close", "the page stays open the second time");
      const second = await this.#ws.read("Page.md");
      if (onlyLast && second !== saved) {
        this.#count("typed at the end");
        const [before, after] = [bodyOf(saved).split("\n"), bodyOf(second).split("\n")];
        let at = 0;
        while (at < before.length && before[at] === after[at]) at++;
        // (A definition goes with the last link that needed it.)
        if (/^\[[^\]]+\]:/.test(before[at] ?? "")) at = before.length;
        const lines = topBlocks(bodyOf(saved)).at(-1);
        if (lines && at < lines.from) fault("typed at the end", `line ${at} (the last block is at ${lines.from}): ${differ(saved, second)}`);
      }
    } catch (e) {
      fault("run", told(e));
    } finally {
      open?.manager.dispose();
    }
    if (this.#thrown.length) fault("thrown", [...new Set(this.#thrown)].join("\n").slice(0, 3000));
    return { faults, saved, own, copy };
  }

  /**
   * One word typed at the end of the first, a middle or the last line of text, and
   * what else changed in the file: null for nothing, else where. `block`: in the
   * block it was typed into; `elsewhere`: the one thing that must not happen.
   */
  async word(text: string, where: 0 | 1 | 2): Promise<{ place: "block" | "elsewhere"; detail: string } | null> {
    const WORD = "zqx";
    await this.#ws.writeOutside("Page.md", text);
    const { manager, view } = await this.#open("Page.md");
    try {
      const lines: number[] = [];
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" || node.type.name === "heading") lines.push(pos + 1 + node.content.size);
        return !node.isTextblock;
      });
      if (lines.length === 0) return null;
      view.focus();
      const at = lines[[0, lines.length >> 1, lines.length - 1][where]];
      view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(at), -1)));
      await userEvent.keyboard(WORD);
      await settle(10);
      if (!(await manager.closeCurrent())) return { place: "elsewhere", detail: "the page stays open" };
    } finally {
      manager.dispose();
    }
    const saved = await this.#ws.read("Page.md");
    // The word alone came in, on a line of its own or not.
    let [same, after] = [0, 0];
    while (same < text.length && text[same] === saved[same]) same++;
    while (after < text.length - same && text.at(-1 - after) === saved.at(-1 - after)) after++;
    if (same + after === text.length && saved.slice(same, saved.length - after).replace(WORD, "").trim() === "") return null;
    // The lines that differ: between what is the same above and below them.
    const [was, now] = [text.split(/(?<=\n)/), saved.split(/(?<=\n)/)];
    let [top, bottom] = [0, 0];
    while (top < was.length && was[top] === now[top]) top++;
    while (bottom < was.length - top && was.at(-1 - bottom) === now.at(-1 - bottom)) bottom++;
    const [from, to] = [top, was.length - bottom];
    const detail = `${JSON.stringify(was.slice(from, to).join("").slice(0, 300))} is now ${JSON.stringify(now.slice(from, now.length - bottom).join("").slice(0, 300))}`;
    const head = headOf(text).split(/(?<=\n)/).length - 1;
    const own = topBlocks(bodyOf(text)).some((block) => from >= block.from + head && to <= block.to + head + 1);
    return { place: own && now.slice(from, now.length - bottom).join("").includes(WORD) ? "block" : "elsewhere", detail };
  }

  /** The file's own habits. */
  #habits(file: string, saved: string, own: string, fault: (check: string, detail: string) => void) {
    const head = headOf(file);
    if (!saved.startsWith(head)) fault("front matter", differ(head, saved.slice(0, head.length)));
    if (saved === file) return;
    this.#count("written");
    const count = (text: string, ending: RegExp) => (text.match(ending) ?? []).length;
    for (const [name, ending] of [["CRLF", /\r\n/g], ["LF", /(?<!\r)\n/g], ["CR", /\r(?!\n)/g]] as const) {
      const had = count(file, /\r\n?|\n/g);
      if (had > 0 && count(file, ending) === 0 && count(saved, ending) > 0) fault("line endings", `${name} in a file without`);
    }
    const body = saved.slice(head.length);
    if (bodyOf(file) !== "" && own.trim() !== "" && body !== "" && /[\r\n]$/.test(file) !== /[\r\n]$/.test(saved)) fault("last line break", `${JSON.stringify(file.slice(-5))} is now ${JSON.stringify(saved.slice(-5))}`);
  }

  /** markdown-it's reading of the file, where it read the page as the app does. */
  #otherReader(
    { file, openedBody, openedOwn, opened, saved, own, text }: { file: string; openedBody: string; openedOwn: string; opened: ProseNode; saved: string; own: string; text: string },
    fault: (check: string, detail: string) => void,
  ) {
    if (saved === file) return;
    const body = bodyOf(saved);
    // (To a reader without math, what is right below a `$$` block is one paragraph with it.)
    if (html(openedBody) === html(openedOwn) && !/\$\$[^$]*\$\$[ \t]*\n[ \t>]*[^\s>]/.test(own)) {
      this.#count("read by markdown-it");
      const [now, plain] = [html(body), html(own)];
      if (now !== plain) fault("markdown-it", differ(plain, now));
    }
    // (It has no math either.)
    // (And it ends a <textarea> or a comment in a list at the first empty line.)
    if (/^(?:[ \t>]+|[-+*] |[0-9]+[.)] )+<(?:script|pre|style|textarea|!--|\?)/im.test(own)) return;
    if (own.includes("$") || LABELLED.test(own) || LABELLED.test(body) || squeeze(readText(openedBody)) !== screenText(opened)) return;
    this.#count("text read by markdown-it");
    const read = squeeze(readText(body));
    // Two kinds of formatting that meet inside a word (`F**oo *b****ar*`) are read by
    // remark's rule, not by CommonMark's (its rule of 3 counts whole runs): known, and
    // rare. Only where three signs or more meet, and for no more of them than there are.
    const signs = (some: string) => some.replace(/[^*_]/g, "").length;
    const met = body.split("\n").filter((line) => /[*_]{3,}/.test(line)).reduce((sum, line) => sum + signs(squeeze(readText(line))), 0);
    if (signs(read) > signs(text) && signs(read) - signs(text) <= met && read.replace(/[*_]/g, "") === text.replace(/[*_]/g, "")) return this.#count("formatting inside a word that others don't see");
    if (read !== text) fault(squeeze(readText(own)) === text ? "markdown-it's text (kept source)" : "markdown-it's text", differ(text, read));
  }

  /** The bytes of the blocks nobody touched. One right next to a change may have to
   * be written anew (two lists that come next to each other need different bullets,
   * an indented line right below a list would be in it): those are only counted. */
  #untouched(opened: ProseNode, now: ProseNode, openedBody: string, file: string, saved: string, own: string, fault: (check: string, detail: string) => void) {
    const blocks: ProseNode[] = [];
    opened.forEach((child) => blocks.push(child));
    while (blocks.length && isBlank(blocks.at(-1)!)) blocks.pop();
    const tops = topBlocks(openedBody);
    // Only where markdown-it finds the blocks the editor has.
    if (tops.length !== blocks.length || !tops.every((top, i) => BLOCKS[top.type]?.includes(blocks[i].type.name))) return;
    this.#count("bytes compared");
    // Compared with their line endings, where nothing but those could differ.
    const raw = file.slice(headOf(file).length).split(/(?<=\r\n|\n|\r(?!\n))/);
    const body = saved.slice(headOf(file).length);
    const bare = bodyOf(saved);
    const lines = openedBody.split("\n");
    const left = new Set<ProseNode>();
    now.forEach((child) => left.add(child));
    const twin = (block: ProseNode, i: number) => blocks.some((other, j) => j !== i && other.eq(block));
    /** Between the same two blocks as before. */
    const between = (block: ProseNode, i: number) => {
      let at = -1;
      now.forEach((child, _, k) => {
        if (child === block) at = k;
      });
      return now.maybeChild(at - 1) === (blocks[i - 1] ?? null) && (i + 1 === blocks.length ? at + 1 === now.childCount || isBlank(now.child(at + 1)) : now.maybeChild(at + 1) === blocks[i + 1]);
    };
    const lost: string[] = [];
    const endings: string[] = [];
    blocks.forEach((block, i) => {
      if (!left.has(block)) return;
      this.#count("blocks untouched");
      const source = lines.slice(tops[i].from, tops[i].to).join("\n").replace(/\n+$/, "");
      if (!holdsLines(bare, source)) {
        if (!between(block, i)) this.#count("blocks written anew next to a change");
        else if (!twin(block, i)) lost.push(`${tops[i].type} ${JSON.stringify(source.slice(0, 160))}`);
        return;
      }
      // (The last line's ending may be new, or gone.)
      const bytes = raw.slice(tops[i].from, tops[i].to).join("").replace(/[\r\n]+$/, "");
      if (raw.length >= lines.length - 1 && !body.includes(bytes)) endings.push(JSON.stringify(bytes.slice(0, 160)));
    });
    // Where the check of the kept source said no, the page is all in the app's notation.
    if (lost.length) fault(body.trimEnd() === own.trimEnd() ? "bytes (all rewritten)" : "bytes", `${lost.length}: ${lost.slice(0, 3).join("; ")}`);
    if (endings.length) fault("bytes of line endings", endings.slice(0, 3).join("; "));
  }
}

const told = (thing: unknown) => (thing instanceof Error || (thing as Error | null)?.stack ? `${(thing as Error).message}\n${(thing as Error).stack ?? ""}` : String(thing));
