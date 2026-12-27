// Dragging a sidebar row among its siblings (FORMAT "Frontmatter keys",
// `order`; src/ui/rowDrag.ts) in the whole app, with the real mouse, in WebKit.
// The Rust side is the TypeScript copy of its commands on real files.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const FILES = {
  "Alpha.md": "Alpha.\n",
  "Beta.md": "Beta.\n",
  "Gamma.md": "Gamma.\n",
  "Holder.md": '---\n# keep me\ntags: [a,  b]\nnote: "x"\n---\nHolder body.\n',
  "Holder/One.md": "One.\n",
  "Holder/Three.md": "Three.\n",
  "Holder/Two.md": "Two.\n",
  "Loose/In A.md": "In A.\n",
  "Loose/In B.md": "In B.\n",
};
const ROOT_ROWS = ["Alpha", "Beta", "Gamma", "Holder", "Loose"];
const ROOT_ORDER = ".notebook-root.md";

async function start(files: Record<string, string>) {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => rowTitles().length).toBeGreaterThan(0);
}

beforeEach(() => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const rowTitles = () => Array.from(host.querySelectorAll(".row-title")).map((el) => el.textContent);
const dropLine = () => host.querySelector<HTMLElement>(".drop-line");
const dialogText = () => host.querySelector('[role="dialog"]')?.textContent ?? "";
const changes = () => ws.calls.filter((c) => ["write_page", "move_pages", "create_page", "restore_pages", "move_to_trash"].includes(c.cmd));

function row(title: string): HTMLElement {
  const el = Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === title);
  if (!el) throw new Error(`no row ${title}; rows: ${rowTitles().join(", ")}`);
  return el;
}

const titleOf = (title: string) => row(title).querySelector<HTMLElement>(".row-title")!;

async function expand(title: string) {
  await userEvent.click(row(title).querySelector<HTMLElement>(".disclosure")!);
  await expect.poll(() => row(title).querySelector(".disclosure")?.getAttribute("aria-label")).toBe("Collapse");
}

/** A point in a row: its upper or lower quarter. */
function pointIn(title: string, part: "upper" | "lower" | "middle" = "middle") {
  const box = titleOf(title).getBoundingClientRect();
  const y = part === "upper" ? box.top + box.height * 0.25 : part === "lower" ? box.top + box.height * 0.75 : box.top + box.height / 2;
  return { x: box.left + box.width / 2, y };
}

const moveTo = (p: { x: number; y: number }) => commands.mouse("move", p.x, p.y);

async function press(title: string) {
  await moveTo(pointIn(title));
  await commands.mouse("down");
}

/** Lets React draw what the last mouse event did. */
const settle = () => act(async () => {});

async function dragTo(from: string, to: string, part: "upper" | "lower") {
  await press(from);
  await moveTo(pointIn(to, part));
  await settle();
}

async function dropOn(from: string, to: string, part: "upper" | "lower") {
  await dragTo(from, to, part);
  await commands.mouse("up");
  await settle();
}

const expectNothingChanged = async () => {
  // Longer than an operation takes.
  await new Promise((r) => setTimeout(r, 300));
  expect(changes()).toEqual([]);
  expect((await ws.tree()).filter((f) => f === ROOT_ORDER)).toEqual([]);
};

describe("the top level", () => {
  beforeEach(() => start(FILES));

  test("a row dragged above another lands there, and .notebook-root.md is made with every row", async () => {
    expect(rowTitles()).toEqual(ROOT_ROWS);
    await dropOn("Gamma", "Alpha", "upper");
    await expect.poll(rowTitles).toEqual(["Gamma", "Alpha", "Beta", "Holder", "Loose"]);
    expect(await ws.read(ROOT_ORDER)).toBe('---\norder:\n  - "Gamma"\n  - "Alpha"\n  - "Beta"\n  - "Holder"\n  - "Loose"\n---\n');
    // Written once, as a new file, through the one checked command.
    expect(changes().map((c) => [c.cmd, c.args.moves, (c.args.writes as { path: string; expectedHash: string }[])[0]?.expectedHash])).toEqual([["move_pages", [], ""]]);
    // Nothing else was touched.
    expect(await ws.read("Holder.md")).toBe(FILES["Holder.md"]);
    expect((await ws.tree()).sort()).toEqual([...Object.keys(FILES), ROOT_ORDER].sort());
  });

  test("the second time, it is written over the version read, and survives a new listing", async () => {
    await dropOn("Gamma", "Alpha", "upper");
    await expect.poll(rowTitles).toEqual(["Gamma", "Alpha", "Beta", "Holder", "Loose"]);
    await dropOn("Alpha", "Holder", "lower");
    await expect.poll(rowTitles).toEqual(["Gamma", "Beta", "Holder", "Alpha", "Loose"]);
    expect(await ws.read(ROOT_ORDER)).toBe('---\norder:\n  - "Gamma"\n  - "Beta"\n  - "Holder"\n  - "Alpha"\n  - "Loose"\n---\n');
    await userEvent.click(host.querySelector<HTMLElement>('button[aria-label="Refresh"]')!);
    await new Promise((r) => setTimeout(r, 100));
    expect(rowTitles()).toEqual(["Gamma", "Beta", "Holder", "Alpha", "Loose"]);
  });

  test("while dragging, a line shows where it lands and the dragged row is marked; nothing changes until it is let go", async () => {
    const alphaTop = row("Alpha").getBoundingClientRect().top;
    await press("Gamma");
    // Below the threshold it isn't a drag yet.
    const start = pointIn("Gamma");
    await moveTo({ x: start.x, y: start.y - 2 });
    await settle();
    expect(row("Gamma").classList.contains("dragged")).toBe(false);
    expect(document.documentElement.classList.contains("row-dragging")).toBe(false);

    await moveTo(pointIn("Alpha", "upper"));
    await settle();
    expect(row("Gamma").classList.contains("dragged")).toBe(true);
    expect(document.documentElement.classList.contains("row-dragging")).toBe(true);
    const line = dropLine()!.getBoundingClientRect();
    expect(Math.abs(line.top - row("Alpha").getBoundingClientRect().top)).toBeLessThan(3);
    expect(line.height).toBeGreaterThanOrEqual(2);
    // The line takes no room: nothing moved under the pointer.
    expect(dropLine()!.style.left).toBe("8px");
    expect(row("Alpha").getBoundingClientRect().top).toBe(alphaTop);

    await moveTo(pointIn("Alpha", "lower"));
    await settle();
    expect(Math.abs(dropLine()!.getBoundingClientRect().top - row("Beta").getBoundingClientRect().top)).toBeLessThan(3);
    expect(rowTitles()).toEqual(ROOT_ROWS);
    expect(changes()).toEqual([]);

    await commands.mouse("up");
    await settle();
    expect(dropLine()).toBeNull();
    expect(document.documentElement.classList.contains("row-dragging")).toBe(false);
    await expect.poll(rowTitles).toEqual(["Alpha", "Gamma", "Beta", "Holder", "Loose"]);
  });

  test("below every row it lands last, with the line under the last row", async () => {
    await press("Alpha");
    const last = pointIn("Loose");
    await moveTo({ x: last.x, y: last.y + 120 });
    await settle();
    expect(Math.abs(dropLine()!.getBoundingClientRect().top - row("Loose").getBoundingClientRect().bottom)).toBeLessThan(3);
    await commands.mouse("up");
    await expect.poll(rowTitles).toEqual(["Beta", "Gamma", "Holder", "Loose", "Alpha"]);
  });

  test("a folder without a page moves too, listed by its name", async () => {
    await dropOn("Loose", "Beta", "upper");
    await expect.poll(rowTitles).toEqual(["Alpha", "Loose", "Beta", "Gamma", "Holder"]);
    expect(await ws.read(ROOT_ORDER)).toContain('- "Loose"');
  });

  test("the tree's edge beside or above the rows is no place to land", async () => {
    const tree = host.querySelector(".tree")!.getBoundingClientRect();
    const beta = row("Beta").getBoundingClientRect();
    await press("Gamma");
    for (const point of [
      { x: tree.left + 2, y: beta.top + beta.height / 2 },
      { x: beta.left + beta.width / 2, y: tree.top + 1 },
    ]) {
      await moveTo(point);
      await settle();
      expect(row("Gamma").classList.contains("dragged")).toBe(true);
      expect(dropLine()).toBeNull();
    }
    await commands.mouse("up");
    await expectNothingChanged();
  });

  test("let go where it already is, nothing is written and no file is made", async () => {
    for (const [to, part] of [["Gamma", "upper"], ["Gamma", "lower"], ["Beta", "lower"], ["Holder", "upper"]] as const) {
      await dragTo("Gamma", to, part);
      expect(dropLine(), `${to} ${part}`).toBeNull();
      await commands.mouse("up");
      await settle();
    }
    await expectNothingChanged();
    expect(rowTitles()).toEqual(ROOT_ROWS);
  });

  test("a click still opens the page; a drag let go on its own row doesn't", async () => {
    await userEvent.click(titleOf("Beta"));
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Beta");

    await press("Gamma");
    const here = pointIn("Gamma");
    await moveTo({ x: here.x, y: here.y + 6 });
    await moveTo(here);
    await settle();
    expect(row("Gamma").classList.contains("dragged")).toBe(true);
    await commands.mouse("up");
    await settle();
    await new Promise((r) => setTimeout(r, 100));
    expect(host.querySelector(".page-title")?.textContent).toBe("Beta");
    await expectNothingChanged();

    // The swallowed click was the last: the next click works.
    await userEvent.click(titleOf("Gamma"));
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Gamma");
  });

  test("Escape calls it off: nothing lands, and the click of the release doesn't open the page", async () => {
    await dragTo("Gamma", "Alpha", "upper");
    expect(dropLine()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await settle();
    expect(dropLine()).toBeNull();
    expect(row("Gamma").classList.contains("dragged")).toBe(false);
    expect(document.documentElement.classList.contains("row-dragging")).toBe(false);
    await moveTo(pointIn("Gamma"));
    await settle();
    expect(dropLine()).toBeNull();
    await commands.mouse("up");
    await settle();
    await new Promise((r) => setTimeout(r, 100));
    expect(host.querySelector(".page-title")).toBeNull();
    await expectNothingChanged();
  });

  test("the window losing focus calls it off", async () => {
    await dragTo("Gamma", "Alpha", "upper");
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(dropLine()).toBeNull();
    await commands.mouse("up");
    await expectNothingChanged();
  });

  test("a release that never reached the page: the next move ends it, and nothing lands", async () => {
    await dragTo("Gamma", "Alpha", "upper");
    expect(dropLine()).not.toBeNull();
    const here = pointIn("Alpha", "upper");
    await act(async () => {
      document.dispatchEvent(new MouseEvent("mousemove", { clientX: here.x, clientY: here.y, buttons: 0, bubbles: true }));
    });
    expect(dropLine()).toBeNull();
    expect(row("Gamma").classList.contains("dragged")).toBe(false);
    await commands.mouse("up");
    await expectNothingChanged();
  });

  test("let go over the editor or the footer, nothing happens", async () => {
    await userEvent.click(titleOf("Beta"));
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent).toContain("Beta.");
    await press("Gamma");
    const editor = host.querySelector(".ProseMirror")!.getBoundingClientRect();
    await moveTo({ x: editor.left + 20, y: editor.top + 10 });
    await settle();
    expect(dropLine()).toBeNull();
    await commands.mouse("up");
    await settle();
    const footer = host.querySelector(".sidebar-footer")!.getBoundingClientRect();
    await press("Gamma");
    await moveTo({ x: footer.left + footer.width - 4, y: footer.top + 2 });
    await settle();
    expect(dropLine()).toBeNull();
    await commands.mouse("up");
    await settle();
    await new Promise((r) => setTimeout(r, 200));
    expect(changes()).toEqual([]);
    expect(rowTitles()).toEqual(ROOT_ROWS);
  });
});

describe("the top level with a .notebook-root.md", () => {
  test("names with no page stay, and every row gets its place", async () => {
    await start({ ...FILES, [ROOT_ORDER]: "---\norder:\n  - Holder\n  - Gone\n  - 'Alpha'\n---\n" });
    expect(rowTitles()).toEqual(["Holder", "Alpha", "Beta", "Gamma", "Loose"]);
    await dropOn("Gamma", "Alpha", "upper");
    await expect.poll(rowTitles).toEqual(["Holder", "Gamma", "Alpha", "Beta", "Loose"]);
    expect(await ws.read(ROOT_ORDER)).toBe("---\norder:\n  - Holder\n  - Gone\n  - \"Gamma\"\n  - 'Alpha'\n  - \"Beta\"\n  - \"Loose\"\n---\n");
  });

  test("YAML that can't be read: the person is told, and the file stays", async () => {
    const broken = "---\norder: [a\n---\n";
    await start({ ...FILES, [ROOT_ORDER]: broken });
    expect(rowTitles()).toEqual(ROOT_ROWS);
    await dropOn("Gamma", "Alpha", "upper");
    await expect.poll(dialogText).toContain("can't be reordered");
    expect(dialogText()).toContain(ROOT_ORDER);
    expect(await ws.read(ROOT_ORDER)).toBe(broken);
    expect(changes()).toEqual([]);
    expect(rowTitles()).toEqual(ROOT_ROWS);
  });

  test("a file that can't be read at all: the person is told", async () => {
    ws = await createTestWorkspace({ ...FILES, [ROOT_ORDER]: "---\norder:\n  - Beta\n---\n" });
    await ws.setMode(ROOT_ORDER, 0o000);
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(() => rowTitles().length).toBeGreaterThan(0);
    await dropOn("Gamma", "Alpha", "upper");
    await expect.poll(dialogText).toContain("can't be reordered");
    expect(changes()).toEqual([]);
  });
});

describe("a page's children", () => {
  test("write that page's order:, every other byte staying", async () => {
    await start(FILES);
    await expand("Holder");
    expect(rowTitles().slice(4, 7)).toEqual(["One", "Three", "Two"]);
    await dropOn("Two", "One", "upper");
    await expect.poll(() => rowTitles().slice(4, 7)).toEqual(["Two", "One", "Three"]);
    expect(await ws.read("Holder.md")).toBe('---\n# keep me\ntags: [a,  b]\nnote: "x"\norder:\n  - "Two"\n  - "One"\n  - "Three"\n---\nHolder body.\n');
    expect((await ws.tree()).sort()).toEqual(Object.keys(FILES).sort());
  });

  test("each entry moves with its comments and spelling", async () => {
    const text = "---\norder:\n  # keep me\n  - One\n  - 'Three' # why\n  - Two\n---\nHolder body.\n";
    await start({ ...FILES, "Holder.md": text });
    await expand("Holder");
    expect(rowTitles().slice(4, 7)).toEqual(["One", "Three", "Two"]);
    await dropOn("Two", "One", "upper");
    await expect.poll(() => rowTitles().slice(4, 7)).toEqual(["Two", "One", "Three"]);
    expect(await ws.read("Holder.md")).toBe("---\norder:\n  - Two\n  # keep me\n  - One\n  - 'Three' # why\n---\nHolder body.\n");
  });

  test("a list that can't be reordered without losing a comment: the person is told, and it stays", async () => {
    const text = "---\norder: [One, # keep me\n  Three, Two]\n---\nHolder body.\n";
    await start({ ...FILES, "Holder.md": text });
    await expand("Holder");
    await dropOn("Two", "One", "upper");
    await expect.poll(dialogText).toContain("The order wasn't changed");
    expect(dialogText()).toContain("form the app doesn't edit");
    expect(await ws.read("Holder.md")).toBe(text);
  });

  test("a page open with unsaved edits has them saved first, stays open, and isn't left stale", async () => {
    await start(FILES);
    await expand("Holder");
    await userEvent.click(titleOf("Holder"));
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent).toContain("Holder body.");
    await new Promise((r) => setTimeout(r, 100));
    const paragraph = host.querySelector<HTMLElement>(".ProseMirror p")!;
    await userEvent.click(paragraph);
    await userEvent.keyboard("{End} typed first");
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent).toContain("typed first");

    await dropOn("Two", "One", "upper");
    await expect.poll(() => rowTitles().slice(4, 7)).toEqual(["Two", "One", "Three"]);
    await expect.poll(() => ws.read("Holder.md")).toBe(
      '---\n# keep me\ntags: [a,  b]\nnote: "x"\norder:\n  - "Two"\n  - "One"\n  - "Three"\n---\nHolder body. typed first\n',
    );
    // Open again, with what the file holds now.
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Holder");
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent).toContain("typed first");
    await expect.poll(() => host.querySelector(".properties dl")?.textContent ?? "").toContain("order");

    // Typing on saves over the new version: no conflict, order: kept.
    await new Promise((r) => setTimeout(r, 200));
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await userEvent.keyboard("{End}, then more");
    await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).toContain("typed first, then more");
    expect(await ws.read("Holder.md")).toContain('order:\n  - "Two"');
    expect(host.querySelector(".banner.warning, .banner.error")).toBeNull();
  });

  describe("the open page isn't reset by reordering its subpages", () => {
    const LONG = { ...FILES, "Holder.md": `---\n# keep me\nnote: "x"\n---\n${"Filler line.\n\n".repeat(120)}Near the end.\n\n${"Filler line.\n\n".repeat(20)}` };
    const pane = () => host.querySelector<HTMLElement>(".editor-pane")!;
    const editor = () => host.querySelector<HTMLElement>(".editor-host .ProseMirror")!;
    const text = () => editor().textContent ?? "";
    const ORDER = 'note: "x"\norder:\n  - "Three"\n  - "One"\n  - "Two"\n---\n';

    /** Opens the long page, types near its end and waits for that to be saved. */
    async function typedOnLongPage() {
      await start(LONG);
      await expand("Holder");
      await userEvent.click(titleOf("Holder"));
      await expect.poll(text).toContain("Near the end.");
      await new Promise((r) => setTimeout(r, 200));
      const line = Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "Near the end.")!;
      line.scrollIntoView({ block: "center" });
      await userEvent.click(line);
      await userEvent.keyboard("{End} typed");
      await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).toContain("Near the end. typed");
      expect(pane().scrollTop).toBeGreaterThan(500);
    }

    test("its scroll position, and the caret where it was", async () => {
      await typedOnLongPage();
      const scrolled = pane().scrollTop;
      const session = host.querySelector(".page-editor");
      await dropOn("Three", "One", "upper");
      await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).toContain(ORDER);
      await new Promise((r) => setTimeout(r, 200));
      expect(pane().scrollTop).toBe(scrolled);
      expect(host.querySelector(".page-editor")).toBe(session);
      expect(document.activeElement).toBe(editor());
      await userEvent.keyboard("!");
      await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).toContain("Near the end. typed!");
      expect(await ws.read("Holder.md")).toContain(ORDER);
      expect(host.querySelector(".banner.warning, .banner.error")).toBeNull();
    });

    test("Cmd+Z still undoes what was typed before the drag", async () => {
      await typedOnLongPage();
      await dropOn("Three", "One", "upper");
      await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).toContain(ORDER);
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
      await expect.poll(text).not.toContain("typed");
      await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).not.toContain("typed");
      expect(await ws.read("Holder.md")).toContain(ORDER);
    });

    test("Properties shows the new order at once", async () => {
      await typedOnLongPage();
      await dropOn("Three", "One", "upper");
      await expect.poll(() => host.querySelector(".properties dl")?.textContent ?? "").toContain("order");
    });

    test("what is typed while the operation runs is saved after it, over the new version", async () => {
      await typedOnLongPage();
      ws.delayMoves(300);
      await dropOn("Three", "One", "upper");
      await userEvent.click(Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "Near the end. typed")!);
      await userEvent.keyboard("{End} during");
      await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).toContain("Near the end. typed during");
      expect(await ws.read("Holder.md")).toContain(ORDER);
      expect(host.querySelector(".banner.warning, .banner.error")).toBeNull();
    });

    test("the outside-change check goes on: a change made outside after it is caught, not overwritten", async () => {
      await typedOnLongPage();
      await dropOn("Three", "One", "upper");
      await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).toContain(ORDER);
      await ws.writeOutside("Holder.md", "From outside.\n");
      await userEvent.keyboard("!");
      await expect.poll(() => host.querySelector(".banner.warning")?.textContent ?? "", { timeout: 4000 }).toContain("changed outside");
      expect(await ws.read("Holder.md")).toBe("From outside.\n");
    });

    test("a change made outside before it: the page shows that version, as it does after any operation", async () => {
      await start(LONG);
      await expand("Holder");
      await userEvent.click(titleOf("Holder"));
      await expect.poll(text).toContain("Near the end.");
      await ws.writeOutside("Holder.md", "From outside.\n");
      await dropOn("Three", "One", "upper");
      await expect.poll(text).toBe("From outside.");
      expect(await ws.read("Holder.md")).toBe('---\norder:\n  - "Three"\n  - "One"\n  - "Two"\n---\nFrom outside.\n');
      expect(host.querySelector(".banner.warning, .banner.error")).toBeNull();
    });

    test("a change made outside to its properties alone is kept, and the page stays as it is", async () => {
      await typedOnLongPage();
      const scrolled = pane().scrollTop;
      const before = await ws.read("Holder.md");
      await ws.writeOutside("Holder.md", before.replace('note: "x"', 'note: "changed"'));
      await dropOn("Three", "One", "upper");
      await expect.poll(() => ws.read("Holder.md")).toContain('note: "changed"\norder:\n  - "Three"');
      await expect.poll(() => host.querySelector(".properties dl")?.textContent ?? "").toContain("notechanged");
      expect(pane().scrollTop).toBe(scrolled);
      await userEvent.keyboard("!");
      await expect.poll(() => ws.read("Holder.md"), { timeout: 4000 }).toContain("Near the end. typed!");
      expect(await ws.read("Holder.md")).toContain('note: "changed"\norder:\n  - "Three"');
      expect(host.querySelector(".banner.warning, .banner.error")).toBeNull();
    });

    test("a change made outside between the plan and the write: planned again, and that version shows", async () => {
      await typedOnLongPage();
      ws.delayMoves(300);
      await dropOn("Three", "One", "upper");
      await new Promise((r) => setTimeout(r, 100));
      await ws.writeOutside("Holder.md", "From outside.\n");
      await expect.poll(text, { timeout: 4000 }).toBe("From outside.");
      expect(await ws.read("Holder.md")).toBe('---\norder:\n  - "Three"\n  - "One"\n  - "Two"\n---\nFrom outside.\n');
      expect(host.querySelector(".banner.warning, .banner.error")).toBeNull();
    });
  });

  test("the page dragged may be the one open: it stays open, and nothing is written to it", async () => {
    await start(FILES);
    await expand("Holder");
    await userEvent.click(titleOf("Two"));
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent).toContain("Two.");
    await dropOn("Two", "One", "upper");
    await expect.poll(() => rowTitles().slice(4, 7)).toEqual(["Two", "One", "Three"]);
    expect(host.querySelector(".page-title")?.textContent).toBe("Two");
    expect(await ws.read("Holder/Two.md")).toBe("Two.\n");
  });

  for (const [what, frontmatter] of [
    ["an order: that isn't a list", "---\norder: 3\n---\n"],
    ["YAML that can't be read", "---\norder: [a\n---\n"],
  ] as const) {
    test(`${what}: the person is told, and the page stays as it is`, async () => {
      const files = { ...FILES, "Holder.md": `${frontmatter}Body.\n` };
      await start(files);
      await expand("Holder");
      await dropOn("Two", "One", "upper");
      await expect.poll(dialogText).toContain("can't be reordered");
      expect(dialogText()).toContain("Holder");
      expect(await ws.read("Holder.md")).toBe(files["Holder.md"]);
      expect(changes()).toEqual([]);
      expect(rowTitles().slice(4, 7)).toEqual(["One", "Three", "Two"]);
    });
  }

  test("an expanded row: the lower half lands after its subpages; a row above them lands before it", async () => {
    await start(FILES);
    await expand("Holder");
    await dragTo("Alpha", "Holder", "lower");
    // The line is below Holder's subpages, at Loose's top.
    expect(Math.abs(dropLine()!.getBoundingClientRect().top - row("Loose").getBoundingClientRect().top)).toBeLessThan(3);
    await commands.mouse("up");
    await expect.poll(rowTitles).toEqual(["Beta", "Gamma", "Holder", "One", "Three", "Two", "Alpha", "Loose"]);
  });

  test("the last row of a level, expanded: the line is below its subpages", async () => {
    await start({ ...FILES, [ROOT_ORDER]: "---\norder:\n  - Alpha\n  - Beta\n  - Gamma\n  - Loose\n  - Holder\n---\n" });
    await expand("Holder");
    await dragTo("Alpha", "Holder", "lower");
    expect(Math.abs(dropLine()!.getBoundingClientRect().top - row("Two").getBoundingClientRect().bottom)).toBeLessThan(3);
    // One line, its own level's: not also under the last of Holder's subpages.
    expect(host.querySelectorAll(".drop-line").length).toBe(1);
    expect(dropLine()!.style.left).toBe("8px");
    await commands.mouse("up");
    await expect.poll(rowTitles).toEqual(["Beta", "Gamma", "Loose", "Holder", "One", "Three", "Two", "Alpha"]);
  });
});

describe("Change folder… while a reorder runs", () => {
  const footerButton = (label: string) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>(".sidebar-footer button")).find((b) => b.textContent === label)!;
  const title = () => host.querySelector(".page-title")?.textContent ?? null;
  const editorText = () => host.querySelector(".editor-host .ProseMirror")?.textContent ?? null;

  /** The reorder of the open page's subpages under way, the page closed for it
   * (it was changed outside, so it can't take the order where it is), and the
   * folder panel up as it ends. */
  async function reorderThenChangeFolder() {
    await start(FILES);
    await userEvent.click(titleOf("Holder"));
    await expect.poll(editorText).toContain("Holder body.");
    await expand("Holder");
    await ws.pickOther({ "Elsewhere.md": "Elsewhere.\n" });
    await ws.writeOutside("Holder.md", "Changed outside.\n");
    ws.delayMoves(400);
    ws.delayPicks(900);
    await dropOn("Three", "One", "upper");
    // (Its title and its colour stay meanwhile, so the window doesn't blink.)
    await expect.poll(() => host.querySelector(".page-editor")).toBeNull();
    expect([title(), host.querySelector(".page-title [contenteditable]")]).toEqual(["Holder", null]);
    await userEvent.click(footerButton("Change folder…"));
  }

  test("no page of the old folder is left open, and the new folder's work", async () => {
    await reorderThenChangeFolder();
    await expect.poll(rowTitles, { timeout: 4000 }).toEqual(["Elsewhere"]);
    expect(title()).toBeNull();
    expect(host.querySelector(".empty-state")?.textContent).toBe("Choose a page on the left.");
    expect(host.querySelector(".page-editor")).toBeNull();

    await userEvent.click(titleOf("Elsewhere"));
    await expect.poll(editorText).toBe("Elsewhere.");
    expect(host.querySelector(".editor-host .page-editor")).not.toBeNull();
    await new Promise((r) => setTimeout(r, 200));
    await userEvent.click(host.querySelector(".ProseMirror p")!);
    await userEvent.keyboard("!");
    await expect.poll(() => editorText()).toContain("!");
    await expect.poll(() => ws.calls.filter((c) => c.cmd === "write_page").length, { timeout: 4000 }).toBe(1);
  });

  test("a row clicked while the panel is up opens nothing that outlives it", async () => {
    await start(FILES);
    await ws.pickOther({ "Elsewhere.md": "Elsewhere.\n" });
    ws.delayPicks(500);
    await userEvent.click(footerButton("Change folder…"));
    await userEvent.click(titleOf("Beta"));
    await expect.poll(rowTitles, { timeout: 4000 }).toEqual(["Elsewhere"]);
    await new Promise((r) => setTimeout(r, 200));
    expect(title()).toBeNull();
    expect(host.querySelector(".page-editor")).toBeNull();
  });

  test("the reorder itself was done, in the old folder", async () => {
    await reorderThenChangeFolder();
    await expect.poll(rowTitles, { timeout: 4000 }).toEqual(["Elsewhere"]);
    expect(await ws.read("Holder.md")).toBe('---\norder:\n  - "Three"\n  - "One"\n  - "Two"\n---\nChanged outside.\n');
  });
});

// Onto another page: inside it, as Move to… does. The oracle judges the links.
describe("onto another page", () => {
  const LINKED = {
    ...FILES,
    "Alpha.md": "Up to [Beta](./Beta.md) and ![a](./Alpha/_assets/a.png).\n",
    "Alpha/_assets/a.png": "a",
    "Alpha/Kid.md": "[up](../Alpha.md)\n",
    "Beta.md": "To [Alpha](./Alpha.md), [[Kid]] and [One](./Holder/One.md).\n",
  };
  const marked = () => Array.from(host.querySelectorAll(".drop-inside .row-title")).map((el) => el.textContent);
  const broken = async () => (await commands.linkReferences(ws.root)).filter((r) => r.verdict !== "ok");

  beforeEach(async () => {
    await start(LINKED);
    await expand("Holder");
  });

  test("a row of its level, let go on its middle, takes it in, with its folder; every link follows", async () => {
    expect(await broken()).toEqual([]);
    await press("Alpha");
    await moveTo(pointIn("Beta"));
    await settle();
    expect(marked()).toEqual(["Beta"]);
    expect(dropLine()).toBeNull();
    // Near the row's edge it is a place among the rows, as before.
    await moveTo(pointIn("Beta", "lower"));
    await settle();
    expect([marked(), dropLine() !== null]).toEqual([[], true]);
    await moveTo(pointIn("Beta"));
    await commands.mouse("up");
    await expect.poll(async () => (await ws.tree()).filter((f) => f.startsWith("Beta"))).toEqual(["Beta.md", "Beta/Alpha.md", "Beta/Alpha/Kid.md", "Beta/Alpha/_assets/a.png"]);
    // It shows where it went.
    await expect.poll(rowTitles).toEqual(["Beta", "Alpha", "Gamma", "Holder", "One", "Three", "Two", "Loose"]);
    expect(await broken()).toEqual([]);
    expect(await ws.read("Beta.md")).toBe("To [Alpha](./Beta/Alpha.md), [[Kid]] and [One](./Holder/One.md).\n");
    expect(marked()).toEqual([]);
  });

  test("a row of another level takes it in wherever on the row it is let go", async () => {
    await dragTo("Two", "Gamma", "upper");
    expect([marked(), dropLine()]).toEqual([["Gamma"], null]);
    await commands.mouse("up");
    await expect.poll(async () => (await ws.tree()).includes("Gamma/Two.md")).toBe(true);
    expect(await broken()).toEqual([]);
  });

  test("a folder without a page takes it in", async () => {
    await press("Gamma");
    await moveTo(pointIn("Loose"));
    await commands.mouse("up");
    await expect.poll(async () => (await ws.tree()).includes("Loose/Gamma.md")).toBe(true);
  });

  test("a subpage let go below every row goes to the top level", async () => {
    await press("One");
    const last = pointIn("Loose");
    await moveTo({ x: last.x, y: last.y + 120 });
    await settle();
    expect(host.querySelector(".tree.drop-top")).not.toBeNull();
    await commands.mouse("up");
    await expect.poll(async () => (await ws.tree()).includes("One.md")).toBe(true);
    expect(host.querySelector(".tree.drop-top")).toBeNull();
    expect(await broken()).toEqual([]);
  });

  test("not onto the page it is in, nor a folder without a page onto anything", async () => {
    for (const [from, to] of [["One", "Holder"], ["Loose", "One"]]) {
      await press(from);
      await moveTo(pointIn(to));
      await settle();
      expect([from, marked(), dropLine()]).toEqual([from, [], null]);
      await commands.mouse("up");
      await settle();
    }
    await expectNothingChanged();
  });

  test("a name that is taken there: the person is told, and nothing changes", async () => {
    await ws.writeOutside("Gamma/Alpha.md", "another\n");
    const before = (await ws.tree()).sort();
    await press("Alpha");
    await moveTo(pointIn("Gamma"));
    await commands.mouse("up");
    await expect.poll(dialogText).toContain("“Alpha” wasn't moved");
    expect(dialogText()).toContain("something there is already named “Alpha”");
    expect((await ws.tree()).sort()).toEqual(before);
  });

  test("a name another page's links go by asks first, as Move to… does; Cancel changes nothing", async () => {
    await ws.writeOutside("Gamma/Deep/Kin.md", "far\n");
    await ws.writeOutside("Loose/Kin.md", "near\n");
    await ws.writeOutside("Holder/One.md", "[[Kin]]\n");
    window.dispatchEvent(new Event("focus"));
    await expect.poll(() => row("Gamma").querySelector(".disclosure.empty")).toBeNull();
    await expand("Gamma");
    await expand("Deep");
    const drop = async () => {
      await press("Kin");
      const last = pointIn("Loose");
      await moveTo({ x: last.x, y: last.y + 120 });
      await commands.mouse("up");
      await expect.poll(dialogText).toContain("[[Kin]]");
    };
    const before = (await ws.tree()).sort();
    await drop();
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialogText).toBe("");
    expect((await ws.tree()).sort()).toEqual(before);
    await drop();
    await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="dialog"] button')).find((b) => b.textContent === "Add the folder to the links")!);
    await expect.poll(async () => (await ws.tree()).includes("Kin.md")).toBe(true);
    // (The links are written after the page has moved.)
    await expect.poll(() => ws.read("Holder/One.md")).toBe("[[Loose/Kin]]\n");
  });
});

describe("no place to land", () => {
  beforeEach(async () => {
    await start(FILES);
    await expand("Holder");
  });

  test("a row dragged over its own subpages lands nowhere", async () => {
    await dragTo("Holder", "One", "upper");
    expect([dropLine(), host.querySelector(".drop-inside")]).toEqual([null, null]);
    await commands.mouse("up");
    await expectNothingChanged();
  });
});

test("children of a folder without a page stay alphabetical: no place between them, but one can go into another", async () => {
  await start(FILES);
  await userEvent.click(row("Loose").querySelector<HTMLElement>(".disclosure")!);
  await expect.poll(rowTitles).toContain("In A");
  await dragTo("In B", "In A", "upper");
  expect(dropLine()).toBeNull();
  expect(row("In A").classList.contains("drop-inside")).toBe(true);
  await commands.mouse("up");
  await expect.poll(async () => (await ws.tree()).includes("Loose/In A/In B.md")).toBe(true);
});

test("a read-only workspace: rows don't drag", async () => {
  await start({ ...FILES, ".notebook-app/format.json": '{"format": "0.99"}' });
  await dragTo("Gamma", "Alpha", "upper");
  expect(row("Gamma").classList.contains("dragged")).toBe(false);
  expect(dropLine()).toBeNull();
  await commands.mouse("up");
  await expectNothingChanged();
});

test("a long list scrolls while the pointer stays near its edge, and the drop lands where it shows", async () => {
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`N${String(i).padStart(2, "0")}.md`, "x\n"]));
  await start(many);
  const tree = host.querySelector<HTMLElement>(".tree")!;
  expect(tree.scrollHeight).toBeGreaterThan(tree.clientHeight);
  await press("N00");
  const box = tree.getBoundingClientRect();
  await moveTo({ x: box.left + 40, y: box.bottom - 6 });
  await expect.poll(() => tree.scrollTop).toBeGreaterThan(0);
  // (Rows that pass under the pointer aren't offered to go into.)
  let into = 0;
  const watch = new MutationObserver(() => (into += tree.querySelectorAll(".drop-inside").length));
  watch.observe(tree, { subtree: true, attributes: true, attributeFilter: ["class"] });
  await expect.poll(() => tree.scrollTop, { timeout: 4000 }).toBeGreaterThan(100);
  watch.disconnect();
  expect(into).toBe(0);
  // Once it stands still they are again.
  await moveTo({ x: box.left + 40, y: box.top + box.height / 2 });
  await settle();
  const rowAt = Array.from(tree.querySelectorAll<HTMLElement>("[data-row-id]")).find((r) => r.getBoundingClientRect().bottom > box.top + box.height / 2)!.getBoundingClientRect();
  await moveTo({ x: box.left + 40, y: rowAt.top + rowAt.height / 2 });
  await expect.poll(() => tree.querySelector(".drop-inside")).not.toBeNull();
  const stood = tree.scrollTop;
  await moveTo({ x: box.left + 40, y: box.bottom - 6 });
  await expect.poll(() => tree.scrollTop).toBeGreaterThan(stood + 60);
  await commands.mouse("up");
  await settle();
  // It landed where it was shown, far from the top.
  await expect.poll(rowTitles).not.toEqual(Object.keys(many).map((n) => n.slice(0, -3)));
  expect(rowTitles()[0]).toBe("N01");
  expect(rowTitles().indexOf("N00")).toBeGreaterThan(5);
  expect(await ws.read(ROOT_ORDER)).toContain('- "N00"');
});

test("a list scrolled to its end stands still: the row the pointer is on takes the page in", async () => {
  await start(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`N${String(i).padStart(2, "0")}.md`, "x\n"])));
  const tree = host.querySelector<HTMLElement>(".tree")!;
  // Where the last row's middle is once the list is at its end.
  tree.scrollTop = tree.scrollHeight;
  const end = tree.scrollTop;
  const last = row("N39").getBoundingClientRect();
  tree.scrollTop = 0;
  await press("N00");
  await moveTo({ x: last.left + 40, y: last.top + last.height / 2 });
  await expect.poll(() => tree.scrollTop, { timeout: 8000 }).toBe(end);
  await expect.poll(() => row("N39").classList.contains("drop-inside")).toBe(true);
  await commands.mouse("up");
  await expect.poll(async () => (await ws.tree()).includes("N39/N00.md")).toBe(true);
});
