// Which HTML is a block in the file: it takes in the rest of its line, and most kinds
// the lines below it too, up to an empty one (CommonMark's HTML blocks,
// https://spec.commonmark.org/0.31.2/#html-blocks).

const BLOCK_NAMES =
  "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul";
const STARTS = new RegExp(`^(?:<(?:script|pre|style|textarea)(?:[ \\t>]|$)|<!--|<\\?|<![A-Za-z]|<!\\[CDATA\\[|</?(?:${BLOCK_NAMES})(?:[ \\t]|/?>|$))`, "i");
/** A tag of any other name starts one only when it is all there is on the line, below an empty one. */
const ALONE = /^(?:<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>)[ \t]*$/;
/** One tag, comment, instruction, declaration or CDATA section, which can be inline. Anything longer came as a block. */
const INLINE =
  /^(?:<\/?[A-Za-z][A-Za-z0-9-]*(?:"[^"]*"|'[^']*'|[^'"<>])*>|<!--(?:>|->|(?:(?!-->)[^])*-->)|<\?(?:(?!\?>)[^])*\?>|<![A-Za-z][^>]*>|<!\[CDATA\[(?:(?!\]\]>)[^])*\]\]>)$/;

/** Whether a line that starts with HTML is read as a block. `first`: it is a paragraph's first line. */
export const startsHtmlBlock = (line: string, first: boolean) => STARTS.test(line) || (first && ALONE.test(line));

/** Whether a piece of HTML can only be a block; a link definition kept as its source (editorSetup.ts) is one too. */
export const isBlockSource = (source: string) => !INLINE.test(source.trim()) || /\n[ \t]*\n/.test(source.trim());

/** The kinds that end with a sign of their own, not at an empty line, and that sign. */
const CLOSED: [start: RegExp, end: RegExp][] = [
  [/^<(?:script|pre|style|textarea)(?:[ \t\n>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [/^<![A-Za-z]/, />/],
];
/** Whether HTML was never closed: it goes on to the end of the page, or of the list item or quote it is in. */
export const isUnclosed = (source: string) => {
  const text = source.trim();
  const kind = CLOSED.find(([start]) => start.test(text));
  return kind !== undefined && !kind[1].test(text);
};
