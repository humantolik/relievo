// What a person sees in a workspace, computed from FORMAT.md alone: which
// files are pages, what title each shows, and what name a typed name becomes.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { splitFrontmatter, parseFrontmatter } from "./meaning.mjs";

const hidden = (seg) => seg.startsWith(".");

// FORMAT "File names", applied to a typed name.
export function sanitizeName(typed) {
  let s = typed.replace(/\.md$/, "");
  s = s.replace(/[/\\|]/g, "-").replace(/:/g, " -").replace(/"/g, "'").replace(/[*?<>]/g, "");
  s = s.replace(/\[/g, "(").replace(/\]/g, ")").replace(/[#^]/g, "");
  s = s.replace(/[\t\r\n]/g, " ").replace(/[\u0000-\u001f\u007f]/g, "");
  s = s.normalize("NFC");
  for (let i = 0; i < 3; i++) s = s.trim().replace(/^\.+/, "").replace(/\.+$/, "");
  if (s === "") s = "Untitled";
  const m = /^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])( *)(\.|$)/i.exec(s);
  if (m) s = m[1] + "_" + s.slice(m[1].length);
  return s;
}

export function readText(abs) {
  try {
    return readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

export function frontTitle(text) {
  if (text === null) return null;
  const { fm } = splitFrontmatter(text);
  const p = parseFrontmatter(fm);
  const t = p.ok && p.value && typeof p.value === "object" ? p.value.title : undefined;
  return typeof t === "string" ? t : null;
}

// FORMAT "Reading": title: is shown only when the file name is what the
// rules make of it, with or without a " (n)" suffix.
export function displayTitle(ws, rel) {
  const name = basename(rel, ".md");
  const t = frontTitle(readText(join(ws, rel)));
  if (t !== null) {
    const s = sanitizeName(t);
    if (s === name || new RegExp(`^${escapeRe(s)} \\(\\d+\\)$`).test(name)) return t.replace(/[\t\r\n]/g, " ");
  }
  return name;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isPage(rel) {
  return rel.endsWith(".md") && !rel.split("/").some(hidden);
}

// Every page and every folder a person sees, with the titles on the way
// down to it (what the sidebar shows level by level).
export function listItems(ws) {
  const out = [];
  const walk = (rel) => {
    const abs = rel ? join(ws, rel) : ws;
    let names = [];
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }
    for (const n of names) {
      if (hidden(n)) continue;
      const r = rel ? `${rel}/${n}` : n;
      let st;
      try {
        st = statSync(join(ws, r));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (n.toLowerCase() === "_assets") continue;
        if (!existsSync(join(ws, r + ".md"))) out.push({ rel: r, kind: "folder" });
        walk(r);
      } else if (n.endsWith(".md")) out.push({ rel: r, kind: "page" });
    }
  };
  walk("");
  return out;
}

export function titlesFor(ws, rel) {
  const parts = rel.replace(/\.md$/, "").split("/");
  const titles = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts.slice(0, i + 1).join("/");
    if (existsSync(join(ws, p + ".md"))) titles.push(displayTitle(ws, p + ".md"));
    else titles.push(parts[i]);
  }
  return titles;
}

// The page's own folder (same name next to it), if any.
export function folderOf(ws, rel) {
  const f = rel.replace(/\.md$/, "");
  return existsSync(join(ws, f)) && statSync(join(ws, f)).isDirectory() ? f : null;
}

export function parentOf(rel) {
  const d = dirname(rel);
  return d === "." ? "" : d;
}

// Names taken in a folder (FORMAT: NFC, ignoring letter case).
export function takenNames(ws, dirRel, except = []) {
  const abs = dirRel ? join(ws, dirRel) : ws;
  const out = new Set();
  let names = [];
  try {
    names = readdirSync(abs);
  } catch {}
  for (const n of names) {
    const r = dirRel ? `${dirRel}/${n}` : n;
    if (except.includes(r)) continue;
    out.add(n.replace(/\.md$/, "").normalize("NFC").toLowerCase());
  }
  return out;
}

// FORMAT "order": the children of a folder as the sidebar must list them:
// the order: list first (entries matched by NFC name, then ignoring letter
// case; names with no page skipped), then the rest alphabetically.
export function formatOrder(ws, dirRel) {
  const abs = dirRel ? join(ws, dirRel) : ws;
  const names = new Set();
  for (const n of readdirSync(abs)) {
    if (n.startsWith(".") || n.toLowerCase() === "_assets") continue;
    if (n.endsWith(".md")) names.add(n.slice(0, -3).normalize("NFC"));
    else if (statSync(join(abs, n)).isDirectory()) names.add(n.normalize("NFC"));
  }
  const holder = dirRel ? join(ws, dirRel + ".md") : join(ws, ".notebook-root.md");
  let list = [];
  if (existsSync(holder)) {
    const p = parseFrontmatter(splitFrontmatter(readFileSync(holder, "utf8")).fm);
    if (p.ok && Array.isArray(p.value?.order)) list = p.value.order.map((x) => String(x).normalize("NFC"));
  }
  const out = [];
  for (const e of list) {
    const hit = names.has(e) ? e : [...names].find((n) => n.toLowerCase() === e.toLowerCase());
    if (hit && !out.includes(hit)) out.push(hit);
  }
  const rest = [...names].filter((n) => !out.includes(n)).sort((a, b) => a.localeCompare(b));
  return [...out, ...rest];
}

// FORMAT "Links", encoding: letters in any script, digits and
// - . _ ~ ! $ & ' * + , ; = : @ stay bare; everything else (a space, % " < >
// [ ] \ ^ ` { | }, control characters, and ( ) for Markdown's sake) is
// %-encoded, byte by byte in UTF-8. (An & that would read as a character
// reference is %-encoded too; not needed for the names the tests make.)
/** What a sidebar reorder may change, for the Checker: the order FORMAT
 * keeps for those pages and nothing else. The top level's goes into
 * `.notebook-root.md` (parentPage null); a page's children's into the
 * `order:` key of that page only. */
export const reorderExpect = (parentPage) => (parentPage ? { ownedKeys: ["order"], ownedIn: new Set([parentPage]) } : { order: true });

export const encodeSegment = (seg) =>
  [...seg]
    .map((ch) => (/[\p{L}\p{N}\-._~!$&'*+,;=:@]/u.test(ch) ? ch : [...Buffer.from(ch)].map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join("")))
    .join("");

/** A link from a page at the top level to `rel` below it, as FORMAT writes it. */
export const linkBelow = (rel) => "./" + rel.split("/").map(encodeSegment).join("/");
