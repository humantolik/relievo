// A callout's marker, `[!type|meta]±` (FORMAT "Callouts"), as the verbatim
// atom of kind `callout` holds it (syntax/callouts.ts). Pure: no editor here.
//
// parseMarker reads it as Obsidian 1.15.1 does (its Reading view parser, read
// from the installed bundle): `[!`, at least one character up to the first
// `]`, an optional `+` or `-`. The type is what comes before the first `|`
// (a backslash before it doesn't count, as in Obsidian), trimmed, lowercased
// and with whitespace runs made `-`; the metadata is everything after the
// first `|`, as written. test/contract/callout-markers.json is the table, run
// by marker.test.ts here and against real Obsidian in Part 5.
//
// The setters change only their own part of the source and keep every other
// byte, so a menu command's file diff is exactly that part:
// `withFold("[!CARD|Blue]+", "-")` is `[!CARD|Blue]-`. They refuse a value
// that would end the marker early (`]`, a line break), move the `|` (a type
// holding one), or escape the `]` or `|` after it (an odd run of backslashes
// at its end), and a source that isn't a marker.

/** Not foldable (``), open by default (`+`), closed by default (`-`). */
export type Fold = "" | "+" | "-";

export interface Marker {
  /** As Obsidian names it in `data-callout`: trimmed, lowercased, whitespace runs as `-`. */
  type: string;
  /** The type as written, between `[!` and the first `|` or the `]`. */
  typeRaw: string;
  /** `metaRaw` lowercased: what the colours compare (`|Blue` is blue); null without a `|`. */
  meta: string | null;
  /** Everything after the first `|`, as written; null without a `|`. */
  metaRaw: string | null;
  fold: Fold;
}

/** The colours FORMAT names for `|meta`, in the order menus show them. */
export const CALLOUT_COLORS = ["blue", "green", "amber", "red", "purple", "gray"] as const;
export type CalloutColor = (typeof CALLOUT_COLORS)[number];

/** A whole marker: Obsidian's `/^\[!([^\]]+)\]([+\-]?)/`, and nothing else. */
const MARKER = /^\[!([^\]\n]+)\]([+-]?)$/;

interface Parts {
  typeRaw: string;
  metaRaw: string | null;
  fold: Fold;
}

function parts(source: string): Parts | null {
  const match = MARKER.exec(source);
  if (!match) return null;
  const [, inner, fold] = match;
  const bar = inner.indexOf("|");
  return {
    typeRaw: bar < 0 ? inner : inner.slice(0, bar),
    metaRaw: bar < 0 ? null : inner.slice(bar + 1),
    fold: fold as Fold,
  };
}

const typeName = (typeRaw: string) => typeRaw.trim().toLowerCase().replace(/\s+/g, "-");

/** What a marker says, or null when `source` isn't one Obsidian reads. */
export function parseMarker(source: string): Marker | null {
  const p = parts(source);
  if (!p) return null;
  return { type: typeName(p.typeRaw), typeRaw: p.typeRaw, meta: p.metaRaw?.toLowerCase() ?? null, metaRaw: p.metaRaw, fold: p.fold };
}

/** The attributes Obsidian's names give a callout's quote (index.ts has the contract). */
export function calloutAttributes(marker: Marker): Record<string, string> {
  const attrs: Record<string, string> = { "data-callout": marker.type };
  if (marker.metaRaw) attrs["data-callout-metadata"] = marker.metaRaw;
  if (marker.fold) attrs["data-callout-fold"] = marker.fold;
  return attrs;
}

const compose = ({ typeRaw, metaRaw, fold }: Parts) => `[!${typeRaw}${metaRaw === null ? "" : `|${metaRaw}`}]${fold}`;

function partsOf(source: string): Parts {
  const p = parts(source);
  if (!p) throw new Error(`not a callout marker: ${JSON.stringify(source)}`);
  return p;
}

/** Whether `value` can stand in a marker without ending it, or, right before
 * its `]`, escaping that `]` (an odd run of backslashes at its end). */
function checkValue(what: string, value: string, beforeEnd: boolean) {
  if (/[\]\n\r]/.test(value) || (beforeEnd && /(^|[^\\])(\\\\)*\\$/.test(value))) {
    throw new Error(`a callout ${what} can't hold ${JSON.stringify(value)}`);
  }
}

/** The marker with another sign: `+` open by default, `-` closed, `` not foldable. */
export function withFold(source: string, fold: Fold): string {
  const p = partsOf(source);
  if (fold !== "" && fold !== "+" && fold !== "-") throw new Error(`not a fold sign: ${JSON.stringify(fold)}`);
  return compose({ ...p, fold });
}

/** The marker with other metadata (a colour), or none (`null` drops the `|`). */
export function withMeta(source: string, meta: string | null): string {
  const p = partsOf(source);
  if (meta !== null) checkValue("colour", meta, true);
  return compose({ ...p, metaRaw: meta });
}

/** The marker with another type, written as given. */
export function withType(source: string, type: string): string {
  const p = partsOf(source);
  checkValue("type", type, p.metaRaw === null);
  if (type.includes("|") || type.trim() === "") throw new Error(`not a callout type: ${JSON.stringify(type)}`);
  return compose({ ...p, typeRaw: type });
}
