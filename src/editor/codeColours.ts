// Which parts of code get a colour. The colours themselves are variables
// (`--code-…` in look.css, used by page.css), so a code block follows light and
// dark like the rest of the page: Crepe's own theme, One Dark, is made for a
// dark page only.

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

const parts = HighlightStyle.define([
  { tag: [t.comment, t.meta, t.processingInstruction], class: "code-comment" },
  { tag: [t.keyword, t.modifier, t.bool, t.null, t.atom, t.self], class: "code-keyword" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character, t.escape, t.inserted], class: "code-string" },
  { tag: [t.number, t.color, t.unit], class: "code-number" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.propertyName, t.labelName, t.macroName], class: "code-name" },
  { tag: [t.typeName, t.className, t.namespace, t.tagName, t.attributeName], class: "code-type" },
  { tag: [t.link, t.url], class: "code-link" },
  { tag: [t.invalid, t.deleted], class: "code-wrong" },
  { tag: [t.heading, t.strong], fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
]);

/** An object, not a list: Crepe fills what a list has room for with its own
 * theme's parts, and One Dark's colours would come along. */
export const codeColours = { extension: syntaxHighlighting(parts) };
