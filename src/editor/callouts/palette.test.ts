// The callout colours have one source (src/look.css, light and dark): the
// Obsidian snippet (src/obsidian/relievo.css) declares the light ones, and
// takes every colour it uses from them, so a callout is the same colour in both.

import { describe, expect, test } from "vitest";
import { CALLOUT_COLORS } from "./marker";

// Read from disk: in Node, Vitest gives a CSS file's `?raw` import as "".
// `node:fs` by a name TypeScript doesn't follow, so Node's types stay out of
// src's (they would change `setTimeout` for every file there).
const fs: string = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ fs)) as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const look = read("../../look.css");
const palette = read("./palette.css");
const snippet = read("../../obsidian/relievo.css");

const withoutComments = (css: string) => css.replace(/\/\*[^]*?\*\//g, "");

/** Every `--craft-color-…: value` declaration, as [name, value], in order. */
const declarations = (css: string) =>
  [...withoutComments(css).matchAll(/(--craft-color-[\w-]+)\s*:\s*([^;}]+)/g)].map(([, name, value]) => [name, value.trim()]);

/** A colour written out (`#fff`, `rgb(…)`, `oklch(…)`, …) rather than taken from a variable. */
const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;

describe("the palette", () => {
  test("names the six colours of FORMAT, each once in the light look and once in the dark", () => {
    const names = CALLOUT_COLORS.map((color) => `--craft-color-${color}`);
    expect(declarations(look).map(([name]) => name)).toEqual([...names, ...names]);
  });

  test("gives each colour as a colour", () => {
    for (const [name, value] of declarations(look)) expect(value, name).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("colours a callout by its metadata, in any letter case", () => {
    const css = withoutComments(palette);
    for (const color of CALLOUT_COLORS) {
      const rule = new RegExp(`\\.callout\\[data-callout-metadata="${color}" i\\]\\s*\\{\\s*--callout-color:\\s*var\\(--craft-color-${color}\\);\\s*\\}`);
      expect(css, color).toMatch(rule);
    }
  });

  test("is only in look.css", () => {
    expect(declarations(palette)).toEqual([]);
    expect(withoutComments(palette).match(LITERAL)).toBeNull();
  });
});

describe("the Obsidian snippet", () => {
  test("declares the light look's palette", () => {
    expect(declarations(snippet)).toEqual(declarations(look).slice(0, CALLOUT_COLORS.length));
  });

  test("takes every colour it uses from the palette", () => {
    const rest = withoutComments(snippet).replace(/--craft-color-[\w-]+\s*:[^;}]+/g, "");
    expect(rest.match(LITERAL)).toBeNull();
  });
});
