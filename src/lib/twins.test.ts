import { expect, test } from "vitest";
import { notebookPages } from "./pageSearch";
import { buildPageTree, type PageNode, type TreeEntry } from "./pageTree";
import { toldApart, twinPlaces } from "./twins";

const page = (path: string, title?: string): TreeEntry => ({ name: path.slice(path.lastIndexOf("/") + 1), path, kind: "file", ...(title && { frontmatter: `---\ntitle: "${title}"\n---\n` }) });
const folder = (path: string, children: TreeEntry[]): TreeEntry => ({ name: path.slice(path.lastIndexOf("/") + 1), path, kind: "dir", children });
const names = (nodes: PageNode[]): string[] => nodes.flatMap((node) => [toldApart(node), ...names(node.children)]);

test("only pages that show the same name are marked, by what their files' names add", () => {
  const entries = [page("Day.md"), page("Day (2).md", "Day"), page("Day (3).md", "Day"), page("Night (2).md", "Night"), page("Trip (2).md"), page("Trip.md"), page("What.md", "What?"), page("What (2).md", "What?")];
  expect(names(buildPageTree(entries)).sort()).toEqual(["Day", "Day (2)", "Night", "Trip", "Trip (2)", "What? (2)", "What? What", "Day (3)"].sort());
});

test("each folder for itself, in the sidebar and in the lists of pages; a folder without a page counts", () => {
  const entries = [folder("A", [page("A/Day.md"), page("A/Day (2).md", "Day")]), folder("B", [page("B/Day.md"), folder("B/Плани", []), page("B/Плани (2).md", "Плани")])];
  expect(names(buildPageTree(entries))).toEqual(["A", "Day", "Day (2)", "B", "Day", "Плани", "Плани (2)"]);
  expect(Object.fromEntries(notebookPages(entries).map(({ path, mark }) => [path, mark]))).toEqual({ "A/Day.md": undefined, "A/Day (2).md": "(2)", "B/Day.md": undefined, "B/Плани (2).md": undefined });
});

test("a list without folders gets the folder of pages alike in several", () => {
  const pages = notebookPages([page("Day.md"), page("One.md"), folder("A", [page("A/Day.md"), page("A/Trip.md"), page("A/Trip (2).md", "Trip")])]);
  expect(Object.fromEntries(twinPlaces(pages))).toEqual({ "Day.md": "", "A/Day.md": "A" });
});
