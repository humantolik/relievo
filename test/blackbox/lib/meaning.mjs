// Oracle 2: meaning, judged by a Markdown parser that isn't the app's:
// markdown-it (CommonMark) with GFM tables, strikethrough, autolinks
// (linkify) and task lists. Two files mean the same when they render to the
// same HTML after normalizing whitespace, and, when a page operation is
// allowed to rewrite links, after masking link destinations (where links go is
// judged by real Obsidian instead, oracle 3). Front matter is compared as
// parsed YAML (the `yaml` package), so quoting style alone never counts.

import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import YAML from "yaml";

const md = new MarkdownIt({ html: true, linkify: true, typographer: false }).use(taskLists, { enabled: false });

export function splitFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?\r?\n)?---[ \t]*(\r?\n|$)/.exec(text);
  if (!m) return { fm: null, body: text };
  return { fm: m[1] ?? "", body: text.slice(m[0].length) };
}

export function parseFrontmatter(fm) {
  if (fm === null) return { ok: true, value: null };
  try {
    return { ok: true, value: YAML.parse(fm) ?? {} };
  } catch (e) {
    return { ok: false, raw: fm };
  }
}

function collapse(html) {
  // Keep <pre> blocks exactly; collapse whitespace elsewhere.
  const parts = html.split(/(<pre[\s\S]*?<\/pre>)/);
  return parts
    .map((p, i) => (i % 2 === 1 ? p : p.replace(/\s+/g, " ").replace(/>\s+</g, "><").replace(/\s+</g, "<").replace(/>\s+/g, ">")))
    .join("")
    .trim();
}

export function render(body) {
  return md.render(body);
}

// opts.tokens: strings the test typed or pasted (removed before comparing)
// opts.maskLinks: hide link/image destinations and wikilink paths
// opts.renames: [[oldTitle, newTitle]]: link text equal to the old title may follow
export function canonical(text, opts = {}) {
  const { fm, body } = splitFrontmatter(text);
  let html = render(body);
  for (const t of opts.tokens || []) html = html.split(t).join("");
  if (opts.maskLinks) {
    html = html.replace(/\b(href|src)="[^"]*"/g, '$1="…"');
    html = html.replace(/\[\[[^\]|#^]*([#^|][^\]]*)?\]\]/g, (_, rest) => `[[…${rest || ""}]]`);
  }
  for (const [from, to] of opts.renames || []) {
    html = html.split(`>${escapeHtml(from)}</a>`).join(`>${escapeHtml(to)}</a>`);
  }
  html = html.replace(/<(em|strong|code|del|s)><\/\1>/g, "");
  html = html.replace(/<p>\s*<\/p>/g, "");
  let front = null;
  if (fm !== null) {
    const p = parseFrontmatter(fm);
    front = p.ok ? p.value : { __unparsed: p.raw };
  }
  return { html: collapse(html), front };
}

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Compare two versions of a file; returns null when they mean the same,
// else a short description of the first difference.
// Syntax markdown-it doesn't parse but Obsidian does: inline math, highlights
// and callout header lines. They are compared as raw text.
export function rawSpans(text, opts = {}) {
  let body = splitFrontmatter(text).body;
  for (const t of opts.tokens || []) body = body.split(t).join("");
  const out = [];
  for (const m of body.matchAll(/(?<![\\$])\$(?![\s$])[^$\n]*?[^\s\\]\$(?!\d)/g)) out.push(m[0]);
  for (const m of body.matchAll(/==[^=\n]+==/g)) out.push(m[0]);
  // A callout's header line: its type, fold sign and title. The title is
  // inline Markdown in Obsidian, so it's compared as markdown-it renders it
  // on its own (a trailing "\\" shows there; "<url>" and "url" are alike).
  for (const m of body.matchAll(/^ {0,3}(?:> ?)+(\[![^\]\n]*\][+-]?)([^\n]*)$/gm))
    out.push(m[1] + " " + md.renderInline(m[2].trim()));
  // Links inside them follow a rename or move like any other (2026-12-01:
  // a wikilink inside ==highlight== rewritten by a rename was reported).
  if (opts.maskLinks)
    return out.map((x) =>
      x
        .replace(/\[\[[^\]|#^]*([#^|][^\]]*)?\]\]/g, (_, rest) => `[[…${rest || ""}]]`)
        .replace(/\]\([^)\s]*/g, "](…")
        .replace(/\b(href|src)="[^"]*"/g, '$1="…"'),
    );
  return out;
}

/** The values of `href` and `src` in a page's raw HTML (`<a href>`,
 * `<img src>`: HTML blocks and inline HTML as markdown-it reads them, not
 * text in code), in file order. */
export function htmlLinks(text) {
  const out = [];
  const visit = (tokens) => {
    for (const t of tokens) {
      if (t.type === "html_block" || t.type === "html_inline")
        for (const m of t.content.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) out.push(m[1] ?? m[2] ?? m[3]);
      if (t.children) visit(t.children);
    }
  };
  visit(md.parse(splitFrontmatter(text).body, {}));
  return out;
}

// Takes the test's own tokens (and markup it pasted around them) out of the
// source. Text typed right after an HTML tag or inside a construct can change
// how the line parses, so this is tried when removing them from the HTML
// isn't enough: the app saved what was there plus the token, nothing more.
export function stripTokens(text, tokens = []) {
  let out = text;
  for (const t of tokens) {
    out = out.replace(new RegExp(`(\\*{1,2}|_{1,2}|\`)${t}\\1`, "g"), "");
    out = out.split(t).join("");
  }
  return out;
}

export function compareMeaning(before, after, opts = {}) {
  const r = compareMeaningOnce(before, after, opts);
  if (!r || !(opts.tokens || []).length) return r;
  const again = compareMeaningOnce(stripTokens(before, opts.tokens), stripTokens(after, opts.tokens), { ...opts, tokens: [] });
  return again ? r : null;
}

function compareMeaningOnce(before, after, opts = {}) {
  const a = canonical(before, opts);
  const b = canonical(after, opts);
  if (a.html !== b.html) return { what: "body", ...firstDiff(a.html, b.html) };
  const ra = rawSpans(before, opts).join("\u0000");
  const rb = rawSpans(after, opts).join("\u0000");
  if (ra !== rb) return { what: "math, highlight or callout header", ...firstDiff(ra, rb) };
  const fa = normalizeFront(a.front, opts);
  const fb = normalizeFront(b.front, opts);
  if (JSON.stringify(fa) !== JSON.stringify(fb)) return { what: "frontmatter", before: JSON.stringify(fa), after: JSON.stringify(fb) };
  return null;
}

function normalizeFront(front, opts) {
  if (front === null || typeof front !== "object") return front;
  const out = {};
  for (const [k, v] of Object.entries(front)) {
    if ((opts.ownedKeys || []).includes(k)) continue;
    out[k] = opts.maskLinks ? maskValue(v) : v;
  }
  return Object.keys(out).length ? out : null;
}

function maskValue(v) {
  if (typeof v === "string") return v.replace(/\[\[[^\]|#^]*([#^|][^\]]*)?\]\]/g, (_, rest) => `[[…${rest || ""}]]`);
  if (Array.isArray(v)) return v.map(maskValue);
  return v;
}

function firstDiff(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 80);
  return { at: i, before: a.slice(from, i + 120), after: b.slice(from, i + 120) };
}
