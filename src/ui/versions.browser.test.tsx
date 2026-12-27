// The earlier versions of a page in the whole app (docs/history.md): found from
// the row's menu or the File menu, looked at, and taken back, with the mouse
// and with the keyboard alone. When one is kept, and what taking back does to
// the file, is in src/editor/pageVersions.browser.test.ts.

import { emit } from "@tauri-apps/api/event";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App, { MENU_EVENT } from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = "# Brief\n\nThe budget is 120.\n\nOne more line.\n\n- [x] call Owen\n- [ ] send photos\n";
const YESTERDAY = "# Brief\n\nCouples who plan a wedding.\n\nThe budget is 100.\n\n- [ ] call Owen\n- [ ] send photos\n";
const OLDER = "# Brief\n\nJust begun.\n";

const two = (n: number) => String(n).padStart(2, "0");
/** A version's file, kept `days` ago at `time`. */
function kept(page: string, days: number, time: string, why: string): string {
  const day = new Date(Date.now() - days * 86_400_000);
  const offset = -day.getTimezoneOffset();
  const zone = `${offset < 0 ? "-" : "+"}${two(Math.floor(Math.abs(offset) / 60))}${two(Math.abs(offset) % 60)}`;
  return `.notebook-app/history/${page}/${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())} ${time} ${zone} ${why}.md`;
}
const FILES = {
  "Brief.md": NOW,
  "Home.md": "Home.\n",
  [kept("Brief.md", 1, "18.04.00", "before Claude Code changed it")]: YESTERDAY,
  [kept("Brief.md", 2, "09.12.00", "before editing")]: OLDER,
};

/** A save waits for the disk, which other tests may keep busy. */
const SAVED = { timeout: 5000 };

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

async function start(files: Record<string, string> = FILES) {
  ws = await createTestWorkspace(files);
  host = document.createElement("div");
  host.style.height = "860px";
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
}

beforeEach(() => start());

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === label);
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const moments = () => Array.from(host.querySelectorAll('.version-list [role="option"]')).map((el) => el.textContent);
const picked = () => host.querySelector('.version-list [aria-selected="true"]')?.textContent;
const summary = () => host.querySelector(".version-summary")?.textContent;
const parts = () =>
  Array.from(host.querySelectorAll<HTMLElement>(".version-part")).map((part) => `${part.getAttribute("aria-label")}: ${Array.from(part.querySelectorAll(".ProseMirror, pre.version-properties")).map((el) => el.textContent).join(" / ")}`);
const said = () => host.querySelector(".version-said")?.textContent;
const pageText = () => host.querySelector(".editor-host .ProseMirror")?.textContent ?? "";

const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === name)!;
async function openRow(name: string, text: string) {
  await userEvent.click(row(name).querySelector(".row-title")!);
  await expect.poll(pageText).toContain(text);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
async function versionsOf(name: string) {
  await userEvent.hover(row(name));
  await userEvent.click(row(name).querySelector(".row-menu")!);
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((b) => b.textContent === "Earlier versions…")!);
  await expect.poll(summary, SAVED).toBeTruthy();
}

/** (an outside reviewer's finding, 2026-12-26: after the no they were kept all the same.) */
test("after a no to the hidden folder nothing is in it, their window says so, and one can change one's mind", async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
  await start({ "Brief.md": "The budget is 120.\n", "Home.md": "Home.\n" });
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
  const ours = async () => (await ws.everything()).filter((entry) => entry.startsWith(".notebook-app"));
  await expect.poll(() => button("No, don't ask again")).toBeTruthy();
  await userEvent.click(button("No, don't ask again")!);
  await openRow("Brief", "120");
  await userEvent.click(host.querySelector(".ProseMirror p")!);
  await userEvent.keyboard("{End}!");
  await openRow("Home", "Home.");
  await expect.poll(() => ws.read("Brief.md"), SAVED).toContain("!");
  await openRow("Brief", "120");
  expect(await ours()).toEqual([]);

  await userEvent.hover(row("Brief"));
  await userEvent.click(row("Brief").querySelector(".row-menu")!);
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((b) => b.textContent === "Earlier versions…")!);
  await expect.poll(() => dialog()?.textContent).toContain("Earlier versions aren't kept in this notebook");
  expect(dialog()?.textContent).not.toContain("One is kept before you first change the page");
  await userEvent.click(button("Keep them from now on")!);
  await expect.poll(ours).toEqual([".notebook-app/format.json"]);
  await expect.poll(() => dialog()?.textContent).toContain("There is no earlier version of this page yet");
  expect(ws.formatDeclined()).toBe(false);
});

describe("looking", () => {
  test("from a page's menu, not open yet: the moments in plain words, and what differs from now", async () => {
    const before = await ws.snapshot("Brief.md");
    const tree = await ws.tree();
    await versionsOf("Brief");
    expect(dialog()?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(dialog()?.querySelector(".dialog-title")?.textContent).toBe("Earlier versions of “Brief”");
    expect(moments()).toHaveLength(2);
    expect(moments()[0]).toMatch(/^Yesterday 6:04\sPM, before Claude Code changed it$/);
    expect(moments()[1]).toMatch(/9:12\sAM, before editing$/);
    expect(picked()).toBe(moments()[0]);
    expect(summary()).toBe("4 places differ from the page as it is now.");
    expect(parts()).toEqual([
      "Deleted since then: Couples who plan a wedding.",
      "Changed since then: The budget is 100120.",
      "Added since then: One more line.",
      "Changed since then: call Owen / call Owen",
    ]);
    expect(host.querySelector(".version-part del")?.textContent).toBe("100");
    expect(host.querySelector(".version-part ins")?.textContent).toBe("120");
    expect(Array.from(host.querySelectorAll('.version-part [role="img"]')).map((el) => el.getAttribute("aria-label"))).toEqual(["Not done", "Done"]);
    // The item that didn't change is there for its place, once.
    expect(Array.from(host.querySelectorAll(".version-page.same")).map((el) => el.textContent)).toEqual(["Brief", "send photos"]);
    await userEvent.click(button("Done")!);
    await expect.poll(dialog).toBeNull();
    expect(await ws.snapshot("Brief.md")).toEqual(before);
    expect(await ws.tree()).toEqual(tree);
    expect(ws.writes()).toEqual([]);
    expect(await ws.versions("Brief.md")).toHaveLength(2);
  });

  test("a page without versions says when one is kept, and gets no folder", async () => {
    await userEvent.hover(row("Home"));
    await userEvent.click(row("Home").querySelector(".row-menu")!);
    await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((b) => b.textContent === "Earlier versions…")!);
    await expect.poll(() => dialog()?.textContent).toContain("There is no earlier version of this page yet.");
    expect(button("Take back this version")).toBeUndefined();
    expect(await ws.versions("Home.md")).toEqual([]);
  });

  test("from the File menu: the open page's, or that one has to be open", async () => {
    await act(async () => emit(MENU_EVENT, "page-versions"));
    await expect.poll(() => dialog()?.textContent).toContain("Open a page first");
    await userEvent.keyboard("{Escape}");
    await openRow("Brief", "The budget is 120.");
    await act(async () => emit(MENU_EVENT, "page-versions"));
    await expect.poll(summary, SAVED).toContain("4 places differ");
  });

  test("what was typed a moment ago is part of the page it is compared with", async () => {
    await openRow("Brief", "The budget is 120.");
    const line = Array.from(host.querySelectorAll<HTMLElement>(".editor-host .ProseMirror p")).find((p) => p.textContent === "One more line.")!;
    await userEvent.click(line, { position: { x: line.getBoundingClientRect().width - 2, y: 10 } });
    await userEvent.keyboard(" Typed.");
    await act(async () => emit(MENU_EVENT, "page-versions"));
    // The page before it is a moment of its own now, and differs by just that.
    await expect.poll(parts, SAVED).toEqual(["Changed since then: One more line. Typed."]);
    expect(moments()).toHaveLength(3);
    expect(moments()[0]).toMatch(/^Today .*, before editing$/);
  });

  test("from ⌘K by its name", async () => {
    await openRow("Brief", "The budget is 120.");
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await expect.poll(() => host.querySelector('[role="dialog"] input, .search-panel input') !== null, SAVED).toBe(true);
    await userEvent.keyboard("попередні версії");
    await expect.poll(() => host.textContent, SAVED).toContain("Earlier Versions of “Brief”…");
    await userEvent.keyboard("{Enter}");
    await expect.poll(summary, SAVED).toContain("4 places");
  });

  test("a paragraph deleted by mistake, another page, and back: it is there to bring back (tester 4)", async () => {
    await openRow("Brief", "The budget is 120.");
    await userEvent.tripleClick(Array.from(host.querySelectorAll<HTMLElement>(".editor-host .ProseMirror p")).find((p) => p.textContent === "The budget is 120.")!);
    await userEvent.keyboard("{Backspace}{Backspace}");
    await openRow("Home", "Home.");
    expect(await ws.read("Brief.md")).toBe(NOW.replace("The budget is 120.\n\n", ""));
    await versionsOf("Brief");
    await expect.poll(parts, SAVED).toEqual(["Deleted since then: The budget is 120."]);
    await userEvent.click(button("Bring back")!);
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(NOW);
  });
});

describe("what the whole app keeps", () => {
  const typeInBrief = async () => {
    await openRow("Brief", "The budget is 120.");
    const line = Array.from(host.querySelectorAll<HTMLElement>(".editor-host .ProseMirror p")).find((p) => p.textContent === "One more line.")!;
    await userEvent.click(line, { position: { x: line.getBoundingClientRect().width - 2, y: 10 } });
    await userEvent.keyboard(" Typed.");
  };
  const order = () => ws.calls.map((c) => c.cmd).filter((cmd) => ["write_page", "keep_version", "exit_app", "plugin:window|destroy"].includes(cmd));

  test.each([
    ["the app's Quit", "relievo://quit-requested", { system: false }, "exit_app"],
    ["a logout", "relievo://quit-requested", { system: true }, "exit_app"],
    ["closing the window", "tauri://close-requested", null, "plugin:window|destroy"],
  ])("%s: the text the person leaves is kept before the app ends", async (_name, event, payload, end) => {
    await typeInBrief();
    await act(async () => emit(event, payload));
    await expect.poll(order).toEqual(["write_page", "keep_version", end]);
    expect((await ws.versions("Brief.md")).at(-1)).toEqual({ why: "after editing", text: NOW.replace("One more line.", "One more line. Typed.") });
  });

  test("a disk that doesn't answer stops no quit", async () => {
    await typeInBrief();
    ws.delayKeeping(60_000);
    await act(async () => emit("relievo://quit-requested", { system: false }));
    await expect.poll(order, { timeout: 5000 }).toEqual(["write_page", "keep_version", "exit_app"]);
  });

  test("a page that was only looked at, rewritten by an agent while another is open", async () => {
    await openRow("Home", "Home.");
    await openRow("Brief", "The budget is 120.");
    await ws.writeOutside("Home.md", "Nothing of it is left.\n");
    // The person comes back from the other program.
    await act(async () => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => ws.versions("Home.md"), { timeout: 4000 }).toEqual([{ why: "before it was changed outside", text: "Home.\n" }]);
    await versionsOf("Home");
    expect(parts()).toEqual(["Changed since then: Home. / Nothing of it is left."]);
  });

  test("a page renamed outside keeps its versions", async () => {
    await openRow("Home", "Home.");
    await openRow("Brief", "The budget is 120.");
    await ws.writeOutside(kept("Home.md", 1, "10.00.00", "before editing"), "Old home.\n");
    await ws.renameOutside("Home.md", "House.md");
    await act(async () => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => ws.versions("House.md"), { timeout: 4000 }).toHaveLength(1);
    expect(await ws.versions("Home.md")).toEqual([]);
  });
});

describe("with the keyboard alone", () => {
  test("down the moments, to a part, bring it back, undo it, and out again to where the person was", async () => {
    await openRow("Brief", "The budget is 120.");
    host.querySelector<HTMLElement>(".editor-host .ProseMirror")!.focus();
    await act(async () => emit(MENU_EVENT, "page-versions"));
    await expect.poll(summary, SAVED).toContain("4 places");
    expect(document.activeElement?.getAttribute("role")).toBe("listbox");
    const active = () => document.getElementById(document.activeElement?.getAttribute("aria-activedescendant") ?? "")?.textContent;
    expect(active()).toBe(moments()[0]);
    // One id, as VoiceOver reads it: a space would make two of it.
    expect(document.activeElement?.getAttribute("aria-activedescendant")).toMatch(/^\S+$/);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(parts, SAVED).toEqual([expect.stringMatching(/^Changed since then: Just begun\. \/ The budget is 120\./)]);
    expect(active()).toBe(moments()[1]);
    await userEvent.keyboard("{Home}");
    await expect.poll(summary, SAVED).toContain("4 places");
    await userEvent.keyboard("{Tab}{Tab}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Bring back: Couples who plan a wedding.");
    await userEvent.keyboard("{Enter}");
    await expect.poll(said, SAVED).toBe("Brought back.Undo");
    expect(summary()).toBe("3 places differ from the page as it is now.");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(NOW.replace("The budget", "Couples who plan a wedding.\n\nThe budget"));
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await expect.poll(said, SAVED).toBe("Undone.");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(NOW);
    await expect.poll(summary, SAVED).toContain("4 places");
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    expect(host.querySelector(".editor-host .ProseMirror")!.contains(document.activeElement)).toBe(true);
  });
});

describe("taking back", () => {
  test("the whole version: the page is as it was, the note says so, ⌘Z and the versions have what was there", async () => {
    await versionsOf("Brief");
    await userEvent.click(button("Take back this version")!);
    await expect.poll(dialog).toBeNull();
    expect(await ws.read("Brief.md")).toBe(YESTERDAY);
    expect(host.querySelector(".page-note")?.textContent).toMatch(/^The page is as it was yesterday 6:04\sPM\. ⌘Z brings back what was here, and it is kept among the earlier versions too\./);
    expect((await ws.versions("Brief.md")).at(-1)).toEqual({ why: "before an older version was taken back", text: NOW });
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(NOW);
  });

  test("when what was here can't be kept, the note doesn't say it was", async () => {
    await openRow("Brief", "The budget is 120.");
    await ws.setMode(".notebook-app/history/Brief.md", 0o500);
    for (let time = 1; time <= 2; time++) {
      await act(async () => emit(MENU_EVENT, "page-versions"));
      await expect.poll(summary, SAVED).toContain("4 places");
      await userEvent.click(button("Take back this version")!);
      await expect.poll(dialog).toBeNull();
      const note = () => host.querySelector(".page-note")?.textContent;
      await expect.poll(note).toMatch(/⌘Z brings back what was here\. It couldn't be kept as a version: /);
      expect(await ws.read("Brief.md")).toBe(YESTERDAY);
      await userEvent.keyboard("{Meta>}z{/Meta}");
      await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(NOW);
    }
    await ws.setMode(".notebook-app/history/Brief.md", 0o700);
  });

  test("a part that came since is taken out, and one that changed is changed back", async () => {
    await versionsOf("Brief");
    await userEvent.click(button("Take out")!);
    await expect.poll(summary, SAVED).toContain("3 places");
    await userEvent.click(button("Change back")!);
    await expect.poll(summary, SAVED).toContain("2 places");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(NOW.replace("One more line.\n\n", "").replace("120", "100"));
  });

  test("a page an agent wrote anew: one paragraph of the old one, next to the new text", async () => {
    await openRow("Home", "Home.");
    await ws.writeOutside("Brief.md", "# Overview\n\nThis document leverages synergies.\n\nIn conclusion, it is comprehensive.\n");
    await versionsOf("Brief");
    await userEvent.click(host.querySelector('[aria-label="Bring back: Couples who plan a wedding."]')!);
    await expect.poll(said, SAVED).toBe("Brought back.Undo");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe("Couples who plan a wedding.\n\n# Overview\n\nThis document leverages synergies.\n\nIn conclusion, it is comprehensive.\n");
  });

  test("a paragraph whose text was deleted, its empty line left, is deleted, and comes back in that place", async () => {
    await openRow("Brief", "The budget is 120.");
    await userEvent.tripleClick(Array.from(host.querySelectorAll<HTMLElement>(".editor-host .ProseMirror p")).find((p) => p.textContent === "One more line.")!);
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toContain("<br />");
    await act(async () => emit(MENU_EVENT, "page-versions"));
    await expect.poll(parts, SAVED).toEqual(["Deleted since then: One more line."]);
    await userEvent.click(button("Bring back")!);
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(NOW);
    await expect.poll(summary, SAVED).toBe("The page is the same now as it was then.");
    // It stays the one looked at, though the page holds just that now.
    await expect.poll(moments, SAVED).toHaveLength(4);
    expect(picked()).toMatch(/^Today .*, before editing$/);
    expect(summary()).toBe("The page is the same now as it was then.");
  });

  test("a page renamed since, with a picture: the version shows it and brings it back", async () => {
    await act(async () => root.unmount());
    host.remove();
    await ws.dispose();
    await start({ "Brief.md": "Text.\n\n![photo](./Brief/_assets/x.png)\n", "Brief/_assets/x.png": "" });
    await openRow("Brief", "Text.");
    // The picture is taken out, and the page renamed.
    const image = host.querySelector<HTMLElement>(".milkdown-image-block")!;
    await userEvent.click(image);
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe("Text.\n");
    await userEvent.click(row("Brief").querySelector(".row-menu")!);
    await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((b) => b.textContent === "Rename…")!);
    await userEvent.fill(host.querySelector(".dialog-input")!, "Letter");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Letter");
    await versionsOf("Letter");
    await expect.poll(() => host.querySelector<HTMLImageElement>(".version-part img")?.getAttribute("src")).toContain("Letter");
    await userEvent.click(button("Bring back")!);
    await expect.poll(() => ws.read("Letter.md"), SAVED).toBe("Text.\n\n![photo](./Letter/_assets/x.png)\n");
  });

  test("not in a notebook that is open read-only, where they can be looked at", async () => {
    await act(async () => root.unmount());
    host.remove();
    await ws.dispose();
    await start({ ...FILES, ".notebook-app/format.json": '{"format": "99.0"}\n' });
    await openRow("Brief", "The budget is 120.");
    await act(async () => emit(MENU_EVENT, "page-versions"));
    await expect.poll(summary, SAVED).toContain("4 places differ");
    for (const label of ["Take back this version", "Bring back", "Take out", "Change back"]) expect(button(label), label).toBeUndefined();
  });
});
