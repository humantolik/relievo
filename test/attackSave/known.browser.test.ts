// What the attack on saving found, each in its smallest form (attack.ts judges
// every run; the file is given too where one is right).

import { afterAll, beforeAll, expect, test } from "vitest";
import { Attack } from "./attack";
import type { Edit } from "./edits";

let attack: Attack;
beforeAll(async () => {
  attack = await Attack.start();
});
afterAll(() => attack.stop());

const after = (find: string, keys: string): Edit => ({ k: "at", find, keys });
const before = (find: string, keys: string): Edit => ({ k: "at", find, before: true, keys });
const over = (find: string, keys: string): Edit => ({ k: "sel", find, keys });
const type = (pos: number, text: string): Edit => ({ k: "type", pos, text });
const save: Edit = { k: "save" };
const NB = "\u00a0";

const cases: [what: string, page: string, edits: Edit[], file?: string][] = [
  // The recovery copy written while typing wasn't read back.
  ["copy: a heading with a line under it whose title starts with an escape", "\\- a\n===\n", [after("a", "!")], "# - a!\n"],
  ["copy: a fenced block indented in the file, with deeper lines in it", "  ```\n  a\n    b\n  ```\n", [after("a", "!")], "```\n!a\n  b\n```\n"],
  ["copy: an empty list item with text below it", "-\n\n  foo\n\n* other\n", [type(3, "typed")], "- typed\n\nfoo\n\n* other\n"],
  ["copy: code right after a list", "* a\n\nmid\n\n    code\n", [over("mid", "{Backspace}{Backspace}")], "* a\n\n```\ncode\n```\n"],
  ["copy: text typed right before a definition", "[foo][bar]\n\n[foo]: /url1\n[bar]: /url2\n", [type(6, "m")], "[foo][bar]\n\nm\n\n[foo]: /url1\n[bar]: /url2\n"],
  // What a block's source says can depend on the line above it: right below text no list starts at 0.
  ["a numbered line below indented code that becomes a fenced one", "    a\n\n9. x\n\nend\n", [type(2, "b")]],
  ["a numbered list moved below indented code", "9. x\n\ntext\n\n    a\n\nend\n", [{ k: "move", from: 0, to: 2 }]],
  ["a quote moved away from the text right above it", "para\n> 0. x\n\nend\n", [{ k: "move", from: 0, to: 2 }], "> 0\\. x\n\nend\n\npara\n"],
  ["a definition in a quote, its last link edited", "[foo]\n\n> [foo]: /url\n\n* a\n", [after("foo", "x")], "[foox][foo]\n\n> [foo]: /url\n\n* a\n"],
  ["a definition in a quote, its last link gone", "[foo] a\n\n> [foo]: /url\n\n* a\n", [over("foo", "{Backspace}")], "a\n\n>\n\n* a\n"],
  ["a definition given twice, the text between them edited", "* a [x][1]\n\n[1]: /first\n\ntext\n\n[1]: /second\n", [after("text", "!")], "* a [x][1]\n\n[1]: /first\n\ntext!\n\n[1]: /second\n"],
  ["the first of two moved below the second", "[1]: /first\n\ntext\n\n[1]: /second\n\n* a [x][1]\n", [{ k: "move", from: 2, to: 0 }]],
  // With --- under it, a title with a | in it is a table to markdown-it (one with a \\| anywhere, too).
  ["a | typed at the start of a heading with --- under it", "Foo\n---\n", [before("Foo", "|")], "## |Foo\n"],
  ["a | typed at its end", "Foo\n---\n\ntext\n", [after("Foo", "|")], "## Foo|\n\ntext\n"],
  ["a \\| typed in it", "Foo\n---\n", [after("Fo", "\\|")], "## Fo\\|o\n"],
  ["a | typed in one in a quote", "> Foo\n> ---\n", [before("Foo", "|")], "> ## |Foo\n"],
  ["a | typed in one in a list", "* Foo\n  ---\n* b\n", [before("Foo", "|")], "* ## |Foo\n* b\n"],
  ["a | typed at the start of a heading with === under it", "Foo\n===\n", [before("Foo", "|")], "|Foo\n===\n"],
  // Only spaces and tabs make an empty line: one with a no-break space (Option-Space) is text.
  ["a last line of a no-break space", `* a\n\n${NB}\n`, [after("a", "!")], `* a!\n\n${NB}\n`],
  ["a last line of an ideographic space", "* a\n\n\u3000\n", [after("a", "!")], "* a!\n\n\u3000\n"],
  ["a line of a no-break space next to a change", `* a\n\ntext\n\n${NB}\n\nend\n`, [over("text", "{Backspace}{Backspace}")], `* a\n\n${NB}\n\nend\n`],
  ["a no-break space typed on a line of its own", "- a\n\ntext\n", [after("text", `{Enter}${NB}`)], `- a\n\ntext\n\n${NB}\n`],
  ["a no-break space typed at the end of a cell", "|a|b|\n|-|-|\n|1|2|\n", [after("1", NB)], `|a|b|\n|-|-|\n|1${NB}|2|\n`],
  ["spaces typed on a line of their own at the end aren't saved", "* a\n\ntext\n", [after("text", "{Enter}   ")], "* a\n\ntext\n"],
  // Markers between a letter and punctuation don't work; the letter as a reference reads the same everywhere.
  ["bold that starts with a wikilink, the space before it deleted", "Open **[[Settings]] → General**.\n", [after("Open ", "{Backspace}")], "Ope&#x6E;**[[Settings]] → General**.\n"],
  ["bold that starts with a parenthesis", "Open **(bold)** text\n", [after("Open ", "{Backspace}")], "Ope&#x6E;**(bold)** text\n"],
  ["italic that ends with one, the space after it deleted", "Open *(it)* text\n", [after(")", "{Delete}")], "Open *(it)*&#x74;ext\n"],
  ["strikethrough in quotes", 'Open ~~"it"~~ text\n', [after("Open ", "{Backspace}")], 'Ope&#x6E;~~"it"~~ text\n'],
  ["a highlight in quotes", 'Open =="it"== text\n', [after("Open ", "{Backspace}")]],
  ["italic with _, the space before it deleted", "Open _it_ text\n", [after("Open ", "{Backspace}")], "Open*it* text\n"],
  ["bold with __ and punctuation", "Open __(it)__ text\n", [after("Open ", "{Backspace}")], "Ope&#x6E;**(it)** text\n"],
  ["bold in a table cell", "| a |\n| - |\n| x **(b)** |\n", [after("x ", "{Backspace}")]],
  ["bold after plain text stays as it was", "Open **bold** text\n", [after("Open ", "{Backspace}")], "Open**bold** text\n"],
  // The <br /> of an empty line starts HTML that goes on to the next empty line.
  ["an item emptied above a numbered list", "- a\n  1. c\n- d\n", [over("a", "{Backspace}")], "- 1. c\n- d\n"],
  ["an item emptied above a list", "* a\n  * c\n* d\n", [over("a", "{Backspace}")], "* * c\n* d\n"],
  ["an item with only spaces left above a list", "- a b\n  - c\n", [over("a", "{Backspace}"), over("b", "{Backspace}")], "- - c\n"],
  ["an item emptied above a quote", "- a\n  > q\n- d\n", [over("a", "{Backspace}")], "- > q\n- d\n"],
  ["an item emptied above code", "- a\n  ```\n  c\n  ```\n- d\n", [over("a", "{Backspace}")], "- ```\n  c\n  ```\n- d\n"],
  ["an item emptied above text", "- a\n\n  b\n- d\n", [over("a", "{Backspace}")], "- <br />\n\n  b\n- d\n"],
  ["a to-do emptied above a list", "- [ ] a\n  - c\n- d\n", [over("a", "{Backspace}")], "- [ ]\n  - c\n- d\n"],
  ["an item emptied above a picture", "- a\n\n  ![p](x.png)\n- d\n", [over("a", "{Backspace}")]],
  ["an item emptied above a list, typed into again", "- a\n  - c\n", [over("a", "{Backspace}"), save, type(3, "b")], "- b\n  - c\n"],
  ["a line emptied in an item, right above its list", "- a\n\n  b\n  - c\n", [over("b", "{Backspace}")]],
  // What is written with a backslash or as a reference to stay text shows as the text it is.
  ["[x] typed in a sentence", "text here\n", [after("text", " [[x]")], "text \\[x] here\n"],
  ["signs that need a backslash", "text\n", [after("text", " ^[[a] $x$ {Enter}#tag [[[[b]] a|b 5%%")]],
  ["== in a highlight", "a ==b== c\n", [after("b", "=")]],
  ["escapes the file has", "\\[a] and &#37;&#37;b\n\nend\n", [after("end", "!")], "\\[a] and &#37;&#37;b\n\nend!\n"],
  // What is typed next to a line shown as its source is a line of its own: in the file it would be part of it.
  ["text typed after a line of HTML", "<div>x</div>\n\nend\n", [type(2, "yz")], "<div>x</div>\n\nyz\n\nend\n"],
  ["text typed before a line of HTML", "<div>x</div>\n\nend\n", [type(1, "yz")], "yz\n\n<div>x</div>\n\nend\n"],
  ["text typed after a comment", "<!-- c -->\n", [type(2, "yz")], "<!-- c -->\n\nyz\n"],
  ["text typed after HTML of any name over lines", "<ins>\nx\n</ins>\n", [type(2, "yz")], "<ins>\nx\n</ins>\n\nyz\n"],
  ["text typed after an unused definition", "[u]: https://x.y\n\nend\n", [type(2, "yz")], "[u]: https://x.y\n\nyz\n\nend\n"],
  ["text typed before one", "[u]: <https://x.y> \"T\"\n\nend\n", [type(1, "yz")], "yz\n\n[u]: <https://x.y> \"T\"\n\nend\n"],
  ["a line joined to HTML", "<div>x</div>\n\nend\n", [before("end", "{Backspace}")], "<div>x</div>\n\nend\n"],
  ["text typed before a comment, inline HTML then", "<!-- c -->\n\nend\n", [type(1, "yz")], "yz<!-- c -->\n\nend\n"],
  ["text typed before HTML with Markdown's signs in it", "<div>\n*foo*\n</div>\n", [type(1, "yz")], "yz\n\n<div>\n*foo*\n</div>\n"],
  ["HTML left first on its line", "a <!-- c --> b\n", [over("a ", "{Backspace}")], "<!-- c -->\n\nb\n"],
  ["a definition that becomes a heading", "[u]: https://x.y\n\nend\n", [{ k: "kind", pos: 1, to: "heading", level: 1 }]],
  ["text typed after a $$ block", "$$\nx\n$$\n\nend\n", [type(8, "yz")], "$$\nx\n$$\n\nyz\n\nend\n"],
  ["text typed before one", "$$\nx\n$$\n\nend\n", [type(1, "yz")], "yz\n\n$$\nx\n$$\n\nend\n"],
  ["$$ typed on a line of its own", "text\n\n- a\n", [after("text", "{Enter}$$")], "text\n\n\\$$\n\n- a\n"],
  ["text typed on the first line of a $$ block", "$$\nx\n$$\n", [type(3, "y")]],
  ["an empty line in a $$ block", "$$\nx\n$$\n\nend\n", [{ k: "enter", pos: 5, n: 2 }], "$$\nx\n$$\n\nend\n"],
  ["a $$ block emptied", "a\n\n$$\nx\n$$\n\nend\n", [{ k: "range", from: 4, to: 11, text: "" }]],
  ["a line break in a heading of level 3", "### ab\n", [{ k: "enter", pos: 2, shift: true }], "### a b\n"],
  ["a line break at the start of a heading of level 2", "## ab\n", [{ k: "enter", pos: 1, shift: true }]],
  ["a line break at the start of a line", "ab\n", [{ k: "enter", pos: 1, shift: true }]],
  ["a line of only a line break", "a\n\nb\n\nc\n", [over("b", "{Backspace}{Shift>}{Enter}{/Shift}")]],
  ["code pasted into text", "ab\n", [{ k: "paste", pos: 2, text: "<pre><code>x\ny</code></pre>", html: true }], "ax\\\nyb\n"],
  ["a table pasted before a line of HTML", "<div>\n\n*x*\n</div>\n", [{ k: "paste", pos: 1, text: "| a | b |\n| - | - |\n| 1 | 2 |" }]],
  ["a table's cell with a line break pasted as text", "| a |\n| - |\n| x<br>y |\n\nend\n", [{ k: "cutPaste", from: 10, to: 13, pos: 20 }]],
  ["a cell with a line break made code", "| a |\n| - |\n| x<br>y |\n", [{ k: "mark", from: 10, to: 13, key: "e" }]],
  ["a table right below HTML in an item", "- a\n", [over("a", "{Backspace}"), { k: "paste", pos: 3, text: "| a | b |\n| - | - |\n| 1 | 2 |" }, { k: "paste", pos: 3, text: "<div>h</div>" }]],
  ["a <br> of text that comes into a cell", "x<br>y\n", [{ k: "paste", pos: 1, text: "| a |\n| - |\n| 1 |" }]],
  ["a $$ block whose first line is broken, with lines that would be a list", "$$\n- x\n# y\n$$\n", [{ k: "del", pos: 1, n: 1 }]],
  ["HTML in the middle of text made code", "a<br>b\n", [{ k: "mark", from: 1, to: 4, key: "e" }], "`a<br>b`\n"],
  ["a picture in the middle of text made code", "a ![p](x.png) b\n", [{ k: "mark", from: 1, to: 6, key: "e" }]],
  ["a definition pasted after a task's box", "- [ ] a\n", [over("a", "{Backspace}"), { k: "paste", pos: 3, text: "[r]: https://r.y" }]],
  ["text typed next to HTML and undone", "<div>x</div>\n\nend\n", [type(2, "y"), { k: "undo", n: 1 }], "<div>x</div>\n\nend\n"],
  ["two quotes joined in an item", "- a\n\n  > b\n\n  c\n\n  > d\n", [over("c", "{Backspace}{Backspace}")]],
  ["a table right below a list in an item", "+ s\n  * mike\n+ three\n", [{ k: "paste", pos: 20, text: "| a | b |\n| - | - |\n| 1 | 2 |" }, { k: "range", from: 9, to: 26, text: "&" }]],
  ["text right below a list in an item", "- a\n  - b\n\n    c\n", [{ k: "lift", pos: 11 }, { k: "lift", pos: 11 }]],
  ["code next to code", "`a` b `c`\n", [over(" b ", "{Backspace}")], "`ac`\n"],
  ["text typed after a tag with a > in it", 'a <b title="x>y">c</b>\n', [after("c", "d")], 'a <b title="x>y">cd</b>\n'],
  ["text typed after HTML never closed", "<!-- a\nb\n", [type(2, "c")], "<!-- a\nb\nc\n"],
  ["signs typed after HTML never closed", "<!-- a\nb\n", [{ k: "enter", pos: 2, shift: true }, type(3, "=== [x] a_b")], "<!-- a\nb\n\n=== [x] a_b\n"],
  ["a tag over two lines in a table's cell", "a <b\nc>\n", [{ k: "paste", pos: 1, text: "| a | b |\n| - | - |\n| 1 | 2 |" }]],
  ["a $$ block of an item made a heading", "- $$\n  - x\n  $$\n", [{ k: "lift", pos: 3 }, { k: "kind", pos: 1, to: "heading", level: 1 }]],
  ["a $$ block with spaces before it moved below a list", "  $$\n  - x\n  $$\n\n- a\n", [{ k: "move", from: 1, to: 0 }], "- a\n\n$$\n- x\n$$\n"],
  ["a link typed into a web address", "see https://x.yz/abc ok\n", [after("https://x.yz/a", "[[t](u)")]],
  ["a web address with &name; at its end", "www.x.yz/ab?c&hl;\n", [over("b", "{Backspace}")]],
  ["a ; typed after a web address that ends in &name", "https://x.yz/a?b&hl\n", [after("&hl", ";")]],
  ["a tab typed before the $$ of a block", "a\n\n$$\nx\n$$\n", [type(4, "\t")]],
  ["a web address that ends in a sign now", "see https://x.yz/a.b ok\n", [over("b", "{Backspace}")]],
  ["a comment after a space on a new line", "foo <!-- a -->\n", [{ k: "enter", pos: 4, shift: true }]],
  ["<style> left at the start of a line", "<b> <style> <i>\n\nc\n", [{ k: "del", pos: 1, n: 1 }]],
  ["a mail address that <> can't hold", "a.b-c_d@a.b\n\na.b-c_d@a.b.\n\na.b-c_d@a.b-\n\na.b-c_d@a.b_\n", [{ k: "cutPaste", from: 28, to: 40, pos: 42 }]],
  ["a backslash typed before a letter written as a reference", "f&#x6F;**(bar)**\n", [type(2, "\\")], "f\\\\&#x6F;**(bar)**\n"],
  ["text below code never closed", "> a\n<div>\n\n~~~js\nb\n", [{ k: "move", from: 2, to: 3 }, type(18, "c")]],
  ["a block moved below code never closed", "> a\n<div>\n\n~~~js\nb\n", [{ k: "move", from: 2, to: 1 }], "> a\n\n~~~js\nb\n~~~\n\n<div>\n"],
  ["such code in an item, text below it", "- ~~~\n  b\n- c\n", [{ k: "lift", pos: 9 }]],
  ["an address typed before code on a quote's second line", "> a\n> `b` c\n", [type(4, "https://x.y")]],
  ["text below HTML never closed", "<!-- a\nb\n", [{ k: "enter", pos: 2 }, type(4, "c")], "\\<!-- a\\\nb\n\nc\n"],
  ["a list moved below HTML never closed, and back", "* a\n\n<!-- b\nc\n", [{ k: "move", from: 0, to: 1 }, save, { k: "move", from: 1, to: 0 }], "* a\n\n<!-- b\nc\n"],
  ["a ~ typed at the start of struck text", "a\n", [type(1, "~~s~~"), type(1, "~")]],
  ["a ~ typed at the end of struck text", "~~s~~ a\n", [type(2, "~")]],
  ["text below a quote that ends in empty lines", "a\n\n> b\n>  \n>\n", [{ k: "enter", pos: 6, n: 2 }, type(9, "c")], "a\n\n> b\n>  \n>\n\nc\n"],
  ["such a quote moved up", "a\n\n> b\n>  \n", [{ k: "move", from: 1, to: 0 }], "> b\n>  \n\na\n"],
  ["text before a comment with an empty line in it", "<!-- a\n\nb -->\nc\n", [type(1, "x")], "x\n\n<!-- a\n\nb -->\nc\n"],
  ["HTML with spaces before it, made a heading", "  <div>\n", [{ k: "kind", pos: 1, to: "heading", level: 1 }], "# <div>\n"],
  ["a wikilink typed at the start of a link", "[a](https://x.y)\n", [type(1, "[[P]]")], "[[P]][a](https://x.y)\n"],
  ["a definition no link needs, joined to a task", 'a\n\n[r]: https://x.y/8 "T"\n', [type(4, "[] "), { k: "del", pos: 6, n: 3 }]],
  ["indented code that comes right below a list", "- a\n\n~~~\nx\n~~~\n\n\tcode\n\nb\n===\n", [{ k: "delBlock", index: 1 }], "- a\n\n```\ncode\n```\n\nb\n===\n"],
  ["text typed before HTML with spaces before it", "a\n\n  </tr>\n", [type(4, "x ")]],
  ["a footnote deleted, and what names it", "a[^1] b\n\n[^1]: c\n", [{ k: "delBlock", index: 1 }]],
  ["a footnote deleted and brought back", "a[^X y] b\n\n[^x Y]: c\n", [{ k: "delBlock", index: 1 }, { k: "undo", n: 1 }], "a[^X y] b\n\n[^x Y]: c\n"],
  ["a footnote given twice, and code that has to be written anew", "a[^1]\n\n[^1]: c\n\n[^1]: d\n\n* e\n\n~~~\nx\n~~~\n\n\tcode\n\n* f\n", [{ k: "delBlock", index: 4 }], "a[^1]\n\n[^1]: c\n\n[^1]: d\n\n* e\n\n```\ncode\n```\n\n* f\n"],
  ["a footnote pasted whose label is text elsewhere", "a [^2] b\n\nc\n\n* d\n", [{ k: "paste", pos: 12, text: "x\n\n[^2]: e" }]],
  ["lines that look like list items, one after another", "x\n\\-\n\\- a\n1\\.\n2\\. b\n", [after("x", "!")]],
  ["an item with a divider, its list below another now", "x\n\n- ***\n", [type(1, "- ")]],
  ["an item with a divider, its list written anew", "x\n\n- ***\n- y\n", [type(1, "- "), after("y", "!")]],
  ["a list that needs another bullet, above one that has it", "x\n\n- a\n* b\n", [type(1, "- ")], "- x\n\n+ a\n* b\n"],
  ["italic that ends with italic, in a word", "x*foo *b* c*\n", [{ k: "range", from: 7, to: 9, text: "" }], "x*foo _b_*\n"],
  ["italic that starts with italic, before a letter", "**b* foo* x\n", [{ k: "range", from: 6, to: 7, text: "" }], "*_b_ foo*x\n"],
  ["bold that ends with bold, in a word", "x **foo **bar****\n", [{ k: "range", from: 2, to: 3, text: "" }], "x**foo __bar__**\n"],
  ["code with \\| typed in a cell", "| a |\n| - |\n| b |\n", [type(8, "`c\\|d` ")], "| a        |\n| -------- |\n| `c\\|d` b |\n"],
  ["a backslash typed before the | of code in a cell", "| `c\\|d` |\n| - |\n| b |\n", [after("c", "\\")], "| `c\\|d` |\n| - |\n| b |\n"],
  ["two backslashes before the | of code in a cell", "| `c\\\\\\|d` |\n| - |\n| b |\n", [after("c", "e")]],
  // (Never on the break: Obsidian doesn't read bold over a callout's title and body. lineBreaks.ts)
  ["bold over a line break", "a\\\nb\n", [{ k: "mark", from: 1, to: 4, key: "b" }], "**a**\\\n**b**\n"],
  ["bold up to a line break", "a\\\nb\n", [{ k: "mark", from: 1, to: 3, key: "b" }], "**a**\\\nb\n"],
  ["code over a line break", "a\\\nb\n", [{ k: "mark", from: 1, to: 4, key: "e" }]],
  // A table or a list item cut off at its edge is whole where it is pasted (mend.ts, src/editor/cutPaste.browser.test.ts).
  ["a cut from the text above a table into its header", "ab\n\n| c | d |\n| - | - |\n| 1 | 2 |\n\nend\n", [{ k: "cutPaste", from: 2, to: 8, pos: 1 }]],
  ["a cut over the end of one table's row, pasted in text", "| a | b |\n| - | - |\n| 1 | 2 |\n\nend\n", [{ k: "cutPaste", from: 17, to: 22, pos: 31 }]],
  ["a cut from an item's list into the quote below it", "- one\n  1. aa\n     - bb\n\n     > qq\n- two\n", [{ k: "cutPaste", from: 16, to: 24, pos: 11 }]],
  // The line under a picture is the app's until something is made of it; a to-do there couldn't be saved.
  ["a to-do begun right under a pasted picture", "ab\n", [{ k: "picture", pos: 3 }, type(5, "[] ")]],
  ["a list begun there", "ab\n", [{ k: "picture", pos: 3 }, type(5, "- ")]],
  ["a quote begun there", "ab\n", [{ k: "picture", pos: 3 }, type(5, "> ")]],
  // Callout blocks (src/editor/callouts/).
  ["a picture pasted in a card's title", "> [!card] T\n> b\n", [{ k: "picture", pos: 4 }]],
  ["a letter typed in an empty column", "> [!columns]\n> > [!col]\n>\n> > [!col]\n", [type(6, "x")], "> [!columns]\n> > [!col]\n> > x\n>\n> > [!col]\n"],
  ["a line break after a formula right below a title", "> [!block|blue]\n> $$\n> x\n> $$\n", [{ k: "enter", pos: 5, shift: true }, { k: "block", nth: 0, what: "Closed by default" }], "> [!block|blue]-\n> $$\n> x\n> $$\n"],
  ["a list from 10, first in a quote right below an item's text", "- one\n  > two\n- three\n", [type(9, "10. ")]],
  ["a list from 10, first in a quote right below a card's title", "> [!card] T\n> > two\n\nthree\n", [type(7, "10. ")]],
  ["a line emptied right above a list in a colored block", "> [!block|purple]-\n> -\n> - a\n", [{ k: "enter", pos: 2 }, type(3, "[[P]]"), type(3, "> ")]],
  ["an empty bullet, first in a quote right below a title", "> [!toggle] T\n> > a\n", [{ k: "wrap", pos: 7, to: "bullet_list" }, over("a", "{Backspace}")], "> [!toggle] T\n> > - <br />\n"],
  // Nothing but spaces between markers, or next to one, isn't formatting.
  ["a space made bold", "a b\n", [{ k: "mark", from: 2, to: 3, key: "b" }], "a b\n"],
  ["bold up to a no-break space", `a${NB}b\n`, [{ k: "mark", from: 1, to: 3, key: "b" }], `**a**${NB}b\n`],
  ["italic split at the end of a line", "*foo\nbar*\n", [{ k: "enter", pos: 4 }], "*foo*\n\n*bar*\n"],
  ["a new paragraph typed at the end of a line that others follow", "a\nb\n", [after("a", "{Enter}new")], "a\n\nnew\nb\n"],
  // Its spaces alone would be an empty line of the file, and end the link and the paragraph.
  ["a line that ends in spaces emptied, in a link", "[one  \ntwo  \nthree](https://x.example)\n", [over("two", "{Backspace}")], "[one  \n\\\nthree](https://x.example)\n"],
  ["the middle line of a paragraph emptied", "a\nb\nc\n", [over("b", "{Backspace}")], "a\n\\\nc\n"],
  ["HTML that is typed is text", "text\n", [after("text", "{Enter}<div>x</div>")]],
  // A first line that would be taken for front matter gets an empty line above it, and is on the page again.
  ["a JSON object typed on the first line", "text\n\nend\n", [over("text", '{{"a": 1}')], '\n{"a": 1}\n\nend\n'],
  ["a +++ typed below one on the first line", "+++\n\ntext\n", [after("text", "{Enter}+++")], "\n+++\n\ntext\n\n+++\n"],
  // Every line keeps its own ending.
  ["mixed line endings, typed and taken back", "Title\r\n===\n\n* a\r\n* b\n", [after("b", "!"), save, after("b!", "{Backspace}")], "Title\r\n===\n\n* a\r\n* b\n"],
  ["mixed line endings, a word added", "Title\r\n===\n\n* a\r\n* b\n", [after("b", "!")], "Title\r\n===\n\n* a\r\n* b!\n"],
  ["an old Mac's line endings", "Title\r===\r\r* a\r* b\r\rtext\r", [after("text", "!")], "Title\r===\r\r* a\r* b\r\rtext!\r"],
];

/** The shapes files come in (after the list BlockMD tests with, github.com/RuiquanQiao/BlockMD, test/real-world-files.test.js). */
const shapes: [what: string, page: string, saved: string][] = [
  ["an empty file", "", "x\n"],
  ["only empty lines", "\n\n\n", "x\n"],
  ["only a byte order mark", "\uFEFF", "\uFEFFx\n"],
  ["only front matter, closed on the last line", "---\na: 1\n---", "---\na: 1\n---\nx\n"],
  ["no Markdown at all, in CRLF, no last line break", "Notes\r\nBring it\r\nCall Ada", "Notes\r\nBring it\r\nCall Adax"],
  ["a code fence never closed", "a\n\n```js\nb\n", "ax\n\n```js\nb\n"],
  ["a comment never closed", "a\n\n<!-- b\n\nc\n", "ax\n\n<!-- b\n\nc\n"],
  ["a character nobody can store", "a\n\nn\u0000l\n", "ax\n\nn\u0000l\n"],
  ["a byte order mark, mixed endings, no last one", "\uFEFFa\r\n\r\nb\n\n* c", "\uFEFFax\r\n\r\nb\n\n* c"],
  ["spaces at the ends of lines", "a  \nb\t\n\nc   \nd  \n", "a  \nbx\n\nc   \nd  \n"],
];
test.each(shapes)("a word typed at the end of the first paragraph: %s", async (_, page, file) => {
  const { faults, saved } = await attack.play(page, [{ k: "type", pos: -1, text: "x" }]);
  expect(faults.map((fault) => `${fault.check}: ${fault.detail}`)).toEqual([]);
  expect(saved).toBe(file);
});

test.each(cases)("%s", async (_, page, edits, file) => {
  const { faults, saved } = await attack.play(page, edits);
  expect(faults.map((fault) => `${fault.check}: ${fault.detail}`)).toEqual([]);
  if (file !== undefined) expect(saved).toBe(file);
});
