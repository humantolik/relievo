// The pages the attack on saving edits (attack.ts): the fixtures, the CommonMark
// and GFM examples, the Obsidian Help pages when they were downloaded (pnpm
// test:roundtrip-obsidian-help), pages made up from a seed in the notations
// other programs write (`gen/`), and pages of the app's own blocks (`craft/`): cards,
// toggles, colored blocks, columns and photo grids, one in another.
import commonmark from "../../fixtures/spec/commonmark-0.31.2.json";
import gfm from "../../fixtures/spec/gfm-extensions.json";

export interface Page {
  id: string;
  text: string;
}

const globs = {
  ...import.meta.glob("../../fixtures/blocks/*.md", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob("../../fixtures/foreign/*.md", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob("../../fixtures/frontmatter/*.md", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob("../../fixtures/phase1/*.md", { query: "?raw", import: "default", eager: true }),
} as Record<string, string>;
const help = import.meta.glob("../../.cache/obsidian-help/en/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** mulberry32 (.claude/rules/process.md): `random(seed)(n)` is a whole number under `n`. */
export const random = (seed: number) => (n: number) => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
};
export type Rnd = (n: number) => number;
const pick = <T>(rnd: Rnd, list: readonly T[]): T => list[rnd(list.length)];

const WORDS = ["alpha", "beta", "gamma", "delta", "one", "two", "three", "kilo", "lima", "mike", "тест", "слово", "über", "naïve", "x", "y", "z"];
const words = (rnd: Rnd, n: number) => Array.from({ length: n }, () => pick(rnd, WORDS)).join(" ");

const INLINE = [
  (r: Rnd) => words(r, 3),
  (r: Rnd) => `**${words(r, 1)}** and *${words(r, 1)}*`,
  (r: Rnd) => `__${words(r, 1)}__ and _${words(r, 1)}_`,
  (r: Rnd) => `\`${words(r, 1)}\` then ${words(r, 1)}`,
  (r: Rnd) => `[${words(r, 1)}](https://x.example/${words(r, 1)})`,
  (r: Rnd) => `[${words(r, 1)}][ref${r(3)}] more`,
  (r: Rnd) => `see <https://x.example/${r(9)}> ok`,
  (r: Rnd) => `${words(r, 2)}  \n${words(r, 2)}`,
  (r: Rnd) => `${words(r, 2)}\\\n${words(r, 2)}`,
  (r: Rnd) => `${words(r, 2)}\n${words(r, 2)}`,
  (r: Rnd) => `~~${words(r, 1)}~~ ==${words(r, 1)}==`,
  (r: Rnd) => `[[${words(r, 1)}]] and #tag${r(9)}`,
  (r: Rnd) => `${words(r, 1)} &amp; ${words(r, 1)} &copy; 2 * 3 * 4`,
  (r: Rnd) => `![${words(r, 1)}](img${r(3)}.png) ${words(r, 1)}`,
  (r: Rnd) => `${words(r, 1)}[^${r(3)}] ${words(r, 1)}`,
  (r: Rnd) => `a_b_c 1\\. not\\_list \\* star`,
  (r: Rnd) => `$x_${r(9)}$ math and ${words(r, 1)}`,
  (r: Rnd) => `<b>${words(r, 1)}</b> H<sub>2</sub>O<br>${words(r, 1)}`,
];
const inline = (rnd: Rnd) => pick(rnd, INLINE)(rnd);

const bullets = ["-", "*", "+"];
function list(rnd: Rnd, depth = 0): string {
  const ordered = rnd(3) === 0;
  const bullet = pick(rnd, bullets);
  const delim = pick(rnd, [".", ")"]);
  const start = pick(rnd, [1, 1, 1, 3, 0, 9]);
  const same = rnd(5) === 0;
  const loose = rnd(4) === 0;
  const task = !ordered && rnd(4) === 0;
  const n = 1 + rnd(4);
  const items: string[] = [];
  for (let i = 0; i < n; i++) {
    const marker = ordered ? `${same ? start : start + i}${delim}` : bullet;
    const pad = " ".repeat(pick(rnd, [1, 1, 1, 2, 3]));
    const indent = rnd(6) === 0 && depth === 0 ? "\t" : " ".repeat(marker.length + pad.length);
    let body = `${task ? `[${pick(rnd, [" ", "x", "X", "/", "-"])}] ` : ""}${inline(rnd).replace(/\n/g, `\n${indent}`)}`;
    if (rnd(5) === 0) body += `\n\n${indent}${words(rnd, 2)}`;
    if (rnd(6) === 0) body += `\n${indent}\`\`\`\n${indent}code ${i}\n${indent}\`\`\``;
    if (depth < 2 && rnd(4) === 0) body += `\n${list(rnd, depth + 1).replace(/^(?=.)/gm, indent)}`;
    if (rnd(12) === 0) body = "";
    items.push(`${marker}${body ? pad : ""}${body}`);
  }
  return items.join(loose ? "\n\n" : "\n");
}
function table(rnd: Rnd): string {
  const cols = 1 + rnd(3);
  const rows = 1 + rnd(3);
  const style = rnd(4);
  const aligns = Array.from({ length: cols }, () => pick(rnd, ["---", ":--", "--:", ":-:", "-----"]));
  const row = (cells: string[]) => (style === 0 ? `|${cells.join("|")}|` : style === 1 ? cells.join(" | ") : style === 2 ? `| ${cells.map((c) => c.padEnd(8)).join(" | ")} |` : `| ${cells.join(" | ")} |`);
  const cell = () => pick(rnd, [words(rnd, 1), words(rnd, 2), "", `\`a\\|b\``, `**${words(rnd, 1)}**`, `x<br>y`, `1 \\| 2`]);
  const lines = [row(Array.from({ length: cols }, () => words(rnd, 1))), row(style === 2 ? aligns.map((a) => a.padEnd(8, "-")) : aligns)];
  for (let i = 0; i < rows; i++) lines.push(row(Array.from({ length: cols }, cell)));
  if (cols === 1 && style === 1) return lines.map((l) => `| ${l} |`).join("\n");
  return lines.join("\n");
}
const BLOCKS: ((r: Rnd) => string)[] = [
  (r) => inline(r),
  (r) => inline(r),
  (r) => `${inline(r)}\n${inline(r)}`,
  (r) => `${"#".repeat(1 + r(4))} ${words(r, 2)}`,
  (r) => `${"#".repeat(1 + r(3))} ${words(r, 2)} ${"#".repeat(1 + r(3))}`,
  (r) => `${words(r, 2)}\n${pick(r, ["===", "---", "=", "-------", "  ==="])}`,
  (r) => list(r),
  (r) => list(r),
  (r) => list(r),
  (r) => table(r),
  (r) => table(r),
  (r) => pick(r, ["---", "***", "___", "* * *", "- - -", "-----"]),
  (r) => `\`\`\`${pick(r, ["", "js", "ts", "python title=x"])}\n${words(r, 2)}\n\n  indented ${words(r, 1)}\n\`\`\``,
  (r) => `~~~\n${words(r, 2)}\n~~~`,
  (r) => `    ${words(r, 2)}\n    ${words(r, 1)}`,
  (r) => `\tcode with tab\n\t${words(r, 1)}`,
  (r) => `> ${inline(r).replace(/\n/g, "\n> ")}`,
  (r) => `> ${words(r, 2)}\n${words(r, 1)} lazy`,
  (r) => `> ${words(r, 1)}\n>\n> ${list(r, 1).replace(/\n/g, "\n> ")}`,
  (r) => `>${list(r, 1).replace(/\n/g, "\n>")}`,
  (r) => `> [!${pick(r, ["note", "warning", "tip|blue", "card"])}]${pick(r, ["", "+", "-"])} ${words(r, 2)}\n> ${inline(r).replace(/\n/g, "\n> ")}`,
  (r) => `> > nested ${words(r, 1)}\n> back`,
  (r) => `<div align="center">${words(r, 1)}</div>`,
  (r) => `<!-- ${words(r, 2)} -->`,
  (r) => `<details>\n<summary>${words(r, 1)}</summary>\n\n${words(r, 2)}\n\n</details>`,
  (r) => `[ref${r(3)}]: https://ref.example/${r(9)} "Title ${r(9)}"`,
  (r) => `[unused${r(3)}]: <https://u.example/${r(9)}>`,
  (r) => `[^${r(3)}]: footnote ${words(r, 2)}`,
  (r) => `$$\n${words(r, 1)} = ${r(9)}\n$$`,
  (r) => `![${words(r, 1)}](pic${r(3)}.png "t")`,
  (r) => `%% comment ${words(r, 1)} %%`,
  (r) => `- [ ] ${words(r, 2)}\n- [x] ${words(r, 1)}\n    - [/] ${words(r, 1)}`,
  (r) => `1. ${words(r, 1)}\n   - ${words(r, 1)}\n   - ${words(r, 1)}\n2. ${words(r, 1)}`,
  (r) => `Term\n: definition ${words(r, 1)}`,
  (r) => `${words(r, 1)}<br>${words(r, 1)}  \n${words(r, 1)}`,
];

/** A generated page: blocks in many notations, with odd spacing between them. */
export function generate(rnd: Rnd): string {
  const n = 2 + rnd(9);
  let text = rnd(8) === 0 ? "\n".repeat(1 + rnd(2)) : "";
  for (let i = 0; i < n; i++) {
    const block = pick(rnd, BLOCKS)(rnd);
    text += block;
    if (i < n - 1) text += "\n".repeat(pick(rnd, [2, 2, 2, 2, 3, 4, 1]));
  }
  text += pick(rnd, ["\n", "\n", "\n", "", "\n\n", "\n\n\n", "  \n"]);
  return text;
}

const COLOURS = ["", "", "|blue", "|green", "|amber", "|red", "|purple", "|gray", "|a|b"];
const quoted = (text: string) => text.replace(/^(?=.)/gm, "> ").replace(/^$/gm, ">");

/** A callout block (FORMAT "Callouts"), in the forms files have it, with other blocks in it. */
function craft(rnd: Rnd, depth = 0): string {
  const INSIDE: ((r: Rnd) => string)[] = [
    (r) => inline(r),
    (r) => inline(r),
    (r) => list(r, 1),
    (r) => table(r),
    (r) => `${"#".repeat(2 + r(3))} ${words(r, 2)}`,
    (r) => `\`\`\`\n${words(r, 2)}\n\`\`\``,
    (r) => `[${words(r, 1)}](./${pick(r, ["Page", "Other", "Nope"])}.md)`,
    (r) => `![${words(r, 1)}](pic${r(3)}.png)`,
    (r) => pick(r, ["---", "> plain quote", "$$\nx\n$$", "<b>x</b>", "- [ ] to do\n- [/] doing"]),
    ...(depth < 2 ? [(r: Rnd) => craft(r, depth + 1), (r: Rnd) => craft(r, depth + 1)] : []),
  ];
  const body = (n: number) => Array.from({ length: n }, () => pick(rnd, INSIDE)(rnd)).join("\n\n");
  const sign = pick(rnd, ["", "+", "-"]);
  const title = pick(rnd, ["", ` ${words(rnd, 2)}`, ` ${words(rnd, 1)}`, ` ${inline(rnd).split("\n")[0]}`]);
  /** Right below the marker's line, or after an empty one. */
  const below = (text: string) => (text ? (rnd(3) === 0 ? `\n\n${text}` : `\n${text}`) : "");
  const kind = rnd(7);
  if (kind === 0) {
    const cols = Array.from({ length: 1 + rnd(3) }, () => quoted(`[!col]${below(body(rnd(3)))}`));
    return quoted(`[!columns]${sign}${below(cols.join("\n\n"))}`);
  }
  if (kind === 1) {
    const photos = Array.from({ length: rnd(5) }, (_, i) => pick(rnd, [`![](p${i}.png)`, `![${words(rnd, 1)}](p${i}.png)`, `![[p${i}.png]]`, `![|300](p${i}.png)`, words(rnd, 2)]));
    return quoted(`[!gallery]${sign}${below(photos.join(pick(rnd, ["\n", "\n", "\n\n"])))}`);
  }
  if (kind === 2) return quoted(`[!block${pick(rnd, COLOURS)}]${sign}${below(body(1 + rnd(2)))}`);
  const type = kind === 3 ? "toggle" : kind === 4 ? pick(rnd, ["note", "warning", "my-type"]) : "card";
  return quoted(`[!${type}${pick(rnd, COLOURS)}]${sign}${title}${below(body(rnd(3)))}`);
}

/** A page of callout blocks among others. */
export function generateCraft(rnd: Rnd): string {
  const n = 1 + rnd(4);
  const blocks = Array.from({ length: n }, () => (rnd(4) === 0 ? pick(rnd, BLOCKS)(rnd) : craft(rnd)));
  return `${blocks.join(pick(rnd, ["\n\n", "\n\n", "\n\n\n"]))}\n`;
}

/** File-level variants of a page. */
export const VARIANTS = ["asis", "crlf", "nofinal", "bom", "mixed", "padded", "frontmatter", "frontmatter-crlf"] as const;
export const ALL_VARIANTS = [...VARIANTS, "cr"] as const;
export type Variant = (typeof ALL_VARIANTS)[number];
export function variant(text: string, v: Variant): string {
  const lf = text.replace(/\r\n/g, "\n");
  switch (v) {
    case "crlf":
      return lf.replace(/\n/g, "\r\n");
    case "nofinal":
      return text.replace(/[\r\n]+$/, "");
    case "bom":
      return `\uFEFF${text}`;
    case "mixed": {
      let i = 0;
      return lf.replace(/\n/g, () => (i++ % 3 === 1 ? "\r\n" : "\n"));
    }
    case "padded":
      return `\n\n${text.replace(/\n*$/, "")}\n\n\n`;
    case "frontmatter":
      return /^(---|\uFEFF)/.test(text) ? text : `---\ntitle: "T"\ntags: [a, b]\n---\n${text}`;
    case "frontmatter-crlf":
      return /^(---|\uFEFF)/.test(text) ? text : `---\r\ntitle: "T"\r\n---\r\n\r\n${lf.replace(/\n/g, "\r\n")}`;
    case "cr":
      return lf.replace(/\n/g, "\r");
    default:
      return text;
  }
}

const pad = (n: number) => String(n).padStart(4, "0");
export function corpus(generated: number, seed: number): Page[] {
  const pages: Page[] = [];
  for (const [path, text] of Object.entries(globs)) pages.push({ id: `fixtures/${path.split("/fixtures/")[1]}`, text });
  for (const e of commonmark as { example: number; markdown: string }[]) pages.push({ id: `commonmark/${pad(e.example)}`, text: e.markdown });
  for (const e of gfm as { example: number; markdown: string }[]) pages.push({ id: `gfm/${pad(e.example)}`, text: e.markdown });
  for (const [path, text] of Object.entries(help)) pages.push({ id: path.replace("../../.cache/", ""), text });
  for (let i = 0; i < generated; i++) pages.push({ id: `gen/${seed}-${i}`, text: generate(random(seed * 7919 + i)) });
  for (let i = 0; i < generated / 2; i++) pages.push({ id: `craft/${seed}-${i}`, text: generateCraft(random(seed * 104729 + i)) });
  return pages;
}
