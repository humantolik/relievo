// What a save makes of what was typed after HTML the file never closed (writable.ts).
import { expect, test } from "vitest";
import type { MdNode } from "./inline";
import type { StringifyState } from "./types";
import { writable } from "./writable";

const text = (value: string): MdNode => ({ type: "text", value });
const saved = (...typed: MdNode[]) => {
  const page: MdNode = { type: "root", children: [{ type: "paragraph", children: [{ type: "html", value: "<!-- see" }, ...typed] }] };
  writable.prepare!(page, {} as StringifyState);
  return page.children![0].children;
};
const html = (value: string) => [{ type: "html", value }];

test("where a link leads and what a picture shows are in it, as they are written", () => {
  expect(saved(text(" "), { type: "link", url: "./Plan.md", children: [text("Plan")] }, text(" too"))).toEqual(html("<!-- see [Plan](./Plan.md) too"));
  expect(saved(text(" "), { type: "link", url: "https://x.y/a", title: "Ann's", children: [text("a "), { type: "strong", children: [text("site")] }] })).toEqual(html('<!-- see [a site](https://x.y/a "Ann\'s")'));
  expect(saved(text(" "), { type: "image", url: "My lake.jpg", alt: "Lake" })).toEqual(html("<!-- see ![Lake](<My lake.jpg>)"));
});

test("an address that is its own text is that text", () => {
  expect(saved(text(" "), { type: "link", literal: true, url: "https://x.y", children: [text("https://x.y")] })).toEqual(html("<!-- see https://x.y"));
  expect(saved(text(" "), { type: "link", literal: true, url: "http://www.x.y", children: [text("www.x.y")] })).toEqual(html("<!-- see www.x.y"));
  expect(saved(text(" "), { type: "link", literal: true, url: "mailto:a@b.c", children: [text("a@b.c")] })).toEqual(html("<!-- see a@b.c"));
});
