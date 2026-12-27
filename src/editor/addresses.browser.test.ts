// The sites a person is told of before they accept a text (lib/addresses.ts) are
// those the editor's pictures and links then lead to: nothing the page asks for or
// opens is untold (attack of 2026-12-22, 1). In the real editor, in WebKit, where a
// browser's own reading of an address decides.

import { afterEach, beforeEach, expect, test } from "vitest";
import { addressesIn, inertText } from "../lib/addresses";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const TAB = "\t";
/** (`*.localhost` is this Mac: nothing here asks the network.) */
const TEXTS: Record<string, string> = {
  "Plain.md": "![](https://evil.localhost/p.png)\n",
  "Tab.md": `![](<https://known.localhost${TAB}.evil.localhost/p.png>)\n`,
  "Reference.md": "![](https://known.localhost&#9;.evil.localhost/p.png?d=NOTES)\n",
  "At.md": "![](https://known.localhost&#9;@evil.localhost/p.png)\n",
  "Feed.md": "![](https://ev&#10;il.localhost/p.png)\n",
  "Definition.md": "![x][r] and [y][s]\n\n[r]: https://known.localhost&#9;.evil.localhost/p.png\n[s]: https://other.localhost/y\n",
  "Escaped.md": "![](https\\://evil\\.localhost/p.png) [x](https:\\/\\/other\\.localhost/y)\n",
  "Slashes.md": "![](https:/\\\\evil.localhost/p.png) [x](https:other.localhost/y)\n",
  "Capitals.md": "![](HTTPS://EVIL.localhost/p.png)\n",
  "Name.md": "[x](https://known.localhost@evil.localhost/p) ![](https://a:b@evil.localhost/p.png)\n",
  "Unicode.md": "![](https://\u0435vil.localhost/p.png) [x](https://\uff45\uff56\uff49\uff4c.localhost/)\n",
  "Bare.md": "www.evil.localhost/login and https://evil.localhost/x, <https://other.localhost/>\n",
  "Linked.md": "[![p](https://evil.localhost/p.png)](https://other.localhost/)\n",
  "Embed.md": "![[https://evil.localhost/p.png]]\n",
  "Relative.md": "![](//evil.localhost/p.png)\n",
  "Settings.md": '---\ncover: "https://evil.localhost/c.png"\nicon: https://evil.localhost/i.png\n---\nText.\n',
  "Html.md": '<img src="https://evil.localhost/p.png">\n\nA <a href="https://other.localhost/">b</a> c <img src=https://evil.localhost/q.png>\n',
};
const inert = (name: string) => name.replace(/\.md$/, " drawn.md");

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;
beforeEach(async () => {
  ws = await createTestWorkspace({ ...TEXTS, ...Object.fromEntries(Object.entries(TEXTS).map(([name, text]) => [inert(name), inertText(text)])) });
  container = document.createElement("div");
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});
afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

/** The sites the open page's pictures and links lead to, as the browser has them. */
async function sites(page: string): Promise<{ pictures: string[]; links: string[] }> {
  expect(await manager.open(page), page).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const outside = (all: string[]) =>
    [...new Set(all.filter((url) => /^[a-z]+:/i.test(url) && !url.startsWith(location.origin) && !/^(relievo|asset|data|blob|about):/.test(url)).map((url) => new URL(url).hostname.replace(/^www\./, "")))].filter((site) => !["localhost", "asset.localhost", "relievo.localhost"].includes(site)).sort();
  // (All that is drawn for the page, not only its text.)
  const editor = container;
  return {
    pictures: outside([...editor.querySelectorAll("img")].map((img) => img.src)),
    links: outside([...editor.querySelectorAll("a")].map((a) => a.href)),
  };
}

test("every site the editor's pictures and links lead to is told, a picture's as a picture's", async () => {
  let pictures = 0;
  for (const [page, text] of Object.entries(TEXTS)) {
    const led = await sites(page);
    const told = addressesIn(text);
    pictures += led.pictures.length;
    expect(led.pictures.filter((site) => !told.some((a) => a.picture && a.site === site)), page).toEqual([]);
    expect(led.links.filter((site) => !told.some((a) => a.site === site)), page).toEqual([]);
  }
  // (The editor did show most of them: this isn't about nothing.)
  expect(pictures).toBeGreaterThanOrEqual(10);
}, 60_000);

test("drawn from `inertText`, the same pages lead nowhere", async () => {
  for (const page of Object.keys(TEXTS)) expect(await sites(inert(page)), page).toEqual({ pictures: [], links: [] });
}, 60_000);
