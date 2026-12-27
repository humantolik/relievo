// Back and Forward: PageManager's history of the pages opened, the two
// buttons above the page and Mod+[ / Mod+] (matched by key position, so the
// Ukrainian layout works too), pages that are gone skipped, and history
// entries following a rename or move. The editor pane is rendered alone with
// a real PageManager, real Crepe and real files in a temp folder.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { PageManager } from "../editor/pageManager";
import { listTree, serializedPageStore, tauriPageOpsStore, tauriPageStore } from "../lib/api";
import { applyPlan, loadSnapshot, planMove, planRename, type MovePlan } from "../lib/pageOps";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { isMac } from "../lib/shortcuts";
import { EditorPane, navDirection } from "./EditorPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let manager: PageManager;
let host: HTMLDivElement;
let root: Root;

function Pane({ manager }: { manager: PageManager }) {
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  return <EditorPane manager={manager} snapshot={snapshot} head={{ title: snapshot.path, icon: null, cover: null, within: [], hue: null, waiting: false }} onRename={async (page) => ({ problem: null, page })} onCloseKeepingCopy={() => undefined} />;
}

beforeEach(async () => {
  ws = await createTestWorkspace({
    "A.md": "Page A links to [page B](B.md).\n",
    "B.md": "Page B.\n",
    "B/Sub.md": "Sub of B.\n",
    "C.md": "Page C.\n",
    "List.md": "- item one\n- item two\n",
    "Archive.md": "Archive.\n",
    "Code.md": "```js\nlet a = 1;\n```\n",
  });
  host = document.createElement("div");
  host.style.width = "1000px";
  document.body.appendChild(host);
  // Slow autosave: a test that types decides when anything is saved.
  manager = new PageManager(serializedPageStore(tauriPageStore), { autosaveMs: 60_000, retryMs: 60_000 });
  root = createRoot(host);
  await act(async () => root.render(<Pane manager={manager} />));
  await refreshListing();
});

afterEach(async () => {
  manager.dispose();
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

/** As App does after every listing. */
async function refreshListing() {
  manager.setListing(await listTree());
}

const where = () => {
  const { path, canGoBack, canGoForward } = manager.getSnapshot();
  return { path, canGoBack, canGoForward };
};

async function visit(...paths: string[]) {
  for (const path of paths) expect(await manager.open(path)).toBe(true);
}

const button = (label: "Back" | "Forward") => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const editor = () => host.querySelector(".ProseMirror") as HTMLElement;
const MOD = isMac() ? "Meta" : "Control";

/** A renamed or moved page, through the planner and the commands, as the
 * sidebar's actions run it; then PageManager is told. */
async function relocate(plan: (snapshot: Awaited<ReturnType<typeof loadSnapshot>>) => unknown) {
  const store = tauriPageOpsStore(ws.root);
  const done = plan(await loadSnapshot(store)) as MovePlan;
  expect(done.kind).toBe("move");
  await applyPlan(store, done);
  await refreshListing();
  await manager.renamed(done.moves);
  return done;
}

describe("a page asked for by its old path while it moves", () => {
  const moveB = async () => {
    const store = tauriPageOpsStore(ws.root);
    const plan = planRename(await loadSnapshot(store), "B.md", "Bee", { sameName: "keep" }) as MovePlan;
    await applyPlan(store, plan);
    return plan.moves;
  };

  test("opened right before it moved, it is opened again where it is, and what is typed is saved there", async () => {
    await visit("A.md", "B.md");
    await manager.renamed(await moveB());
    expect(where()).toEqual({ path: "Bee.md", canGoBack: true, canGoForward: false });
    await expect.poll(() => editor()?.isContentEditable).toBe(true);
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("!");
    expect(await manager.flushAll()).toBe(true);
    expect((await ws.read("Bee.md")).replace("!", "")).toBe("Page B.\n");
    expect(await ws.read("Bee.md")).toContain("!");
    expect((await ws.tree()).filter((path) => /^B/.test(path))).toEqual(["Bee.md", "Bee/Sub.md"]);
  });

  // The review of the joined app, 2026-12-23: typed in at once, it ended as "This page
  // was deleted outside Relievo".
  test("asked for while it is being moved, it opens once that is done, and what is typed at once is saved", async () => {
    const store = tauriPageOpsStore(ws.root);
    const plan = async (page: string, name: string) => planRename(await loadSnapshot(store), page, name, { sameName: "keep" }) as MovePlan;
    await visit("A.md");
    const { moves, ...rest } = await plan("B.md", "Bee");
    let go = () => {};
    const done = new Promise<void>((resolve) => (go = resolve)).then(() => applyPlan(store, { ...rest, moves })).then(() => true);
    manager.moving(moves, done);
    const opening = manager.open("B.md");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(where().path).toBe("A.md");
    go();
    expect(await opening).toBe(true);
    expect(where().path).toBe("Bee.md");
    await expect.poll(() => editor()?.isContentEditable).toBe(true);
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("!");
    await manager.renamed(moves);
    expect(where().path).toBe("Bee.md");
    expect(await manager.flushAll()).toBe(true);
    expect(await ws.read("Bee.md")).toContain("!");
    // One that couldn't be moved is where it was; and one nobody moves doesn't wait.
    manager.moving([{ from: "A.md", to: "Z.md" }], new Promise((resolve) => setTimeout(() => resolve(false), 100)));
    await visit("C.md", "A.md");
    expect(where().path).toBe("A.md");
  });

  test("asked for before the next listing names it anew, it opens where it is; a new page of the old name is itself", async () => {
    await visit("A.md");
    await manager.renamed(await moveB());
    await visit("B.md");
    expect(where().path).toBe("Bee.md");
    await visit("A.md");
    await ws.writeOutside("B.md", "Another.\n");
    await visit("B.md");
    expect(where().path).toBe("B.md");
  });
});

describe("the history", () => {
  test("goes back and forward through the pages opened; a new page drops the forward ones", async () => {
    expect(where()).toEqual({ path: null, canGoBack: false, canGoForward: false });
    await visit("A.md", "B.md", "C.md");
    expect(where()).toEqual({ path: "C.md", canGoBack: true, canGoForward: false });
    expect(await manager.back()).toBe(true);
    expect(await manager.back()).toBe(true);
    expect(where()).toEqual({ path: "A.md", canGoBack: false, canGoForward: true });
    expect(await manager.back()).toBe(false);
    expect(where()).toEqual({ path: "A.md", canGoBack: false, canGoForward: true });
    expect(await manager.forward()).toBe(true);
    expect(where()).toEqual({ path: "B.md", canGoBack: true, canGoForward: true });
    await visit("Archive.md");
    expect(where()).toEqual({ path: "Archive.md", canGoBack: true, canGoForward: false });
    expect(await manager.forward()).toBe(false);
    expect(await manager.back()).toBe(true);
    expect(where().path).toBe("B.md");
    // Going around writes nothing.
    expect(ws.writes()).toEqual([]);
  });

  test("opening the page that is open adds nothing", async () => {
    await visit("A.md", "B.md", "B.md");
    await manager.back();
    expect(where()).toEqual({ path: "A.md", canGoBack: false, canGoForward: true });
  });

  test("a link opened from a page is in it", async () => {
    await visit("A.md");
    await userEvent.click(Array.from(editor().querySelectorAll("a")).find((a) => a.textContent === "page B")!);
    await expect.poll(() => where().path).toBe("B.md");
    await userEvent.click(button("Back"));
    await expect.poll(where).toEqual({ path: "A.md", canGoBack: false, canGoForward: true });
  });

  test("after the page is closed, Back goes to it", async () => {
    await visit("A.md", "B.md");
    expect(await manager.closeCurrent()).toBe(true);
    expect(where()).toEqual({ path: null, canGoBack: true, canGoForward: false });
    await manager.back();
    expect(where()).toEqual({ path: "B.md", canGoBack: true, canGoForward: false });
  });

  test("a page that can't be left (its edits can't be saved) stays, and so does the history", async () => {
    await visit("A.md", "B.md");
    ws.failWrites(10);
    await userEvent.click(editor());
    await userEvent.keyboard("{End} more");
    expect(await manager.back()).toBe(false);
    expect(where()).toEqual({ path: "B.md", canGoBack: true, canGoForward: false });
    expect(manager.getSnapshot().blocked).toBe(true);
  });

  test("a page that no longer exists is skipped, with a note", async () => {
    await visit("A.md", "B.md", "C.md");
    await tauriPageOpsStore(ws.root).moveToTrash(["B.md", "B"]);
    await refreshListing();
    expect(await manager.back()).toBe(true);
    expect(where()).toEqual({ path: "A.md", canGoBack: false, canGoForward: true });
    expect(manager.getSnapshot().note).toBe('"B" no longer exists, so it was skipped.');
    // It's gone from Forward too.
    expect(await manager.forward()).toBe(true);
    expect(where()).toEqual({ path: "C.md", canGoBack: true, canGoForward: false });
  });

  test("a page gone between two visits of the open page: they become one entry, and Back stays put", async () => {
    await visit("A.md", "B.md", "A.md");
    await tauriPageOpsStore(ws.root).moveToTrash(["B.md", "B"]);
    await refreshListing();
    expect(await manager.back()).toBe(false);
    expect(where()).toEqual({ path: "A.md", canGoBack: false, canGoForward: false });
    expect(manager.getSnapshot().note).toBe('"B" no longer exists, so it was skipped.');
  });

  test("when every page that way is gone, nothing opens and the note says so", async () => {
    await visit("A.md", "B.md", "C.md");
    await tauriPageOpsStore(ws.root).moveToTrash(["A.md"]);
    await tauriPageOpsStore(ws.root).moveToTrash(["B.md", "B"]);
    await refreshListing();
    expect(await manager.back()).toBe(false);
    expect(where()).toEqual({ path: "C.md", canGoBack: false, canGoForward: false });
    expect(manager.getSnapshot().note).toBe("These pages no longer exist, so they were skipped: B, A.");
  });

  test("follows a rename of a page that isn't open, and of its subpages", async () => {
    await visit("A.md", "B.md", "B/Sub.md", "C.md");
    await relocate((snapshot) => planRename(snapshot, "B.md", "Bee"));
    expect(await ws.list("")).toContain("Bee.md");
    expect(await manager.back()).toBe(true);
    expect(where().path).toBe("Bee/Sub.md");
    expect(await manager.back()).toBe(true);
    expect(where().path).toBe("Bee.md");
    expect(await manager.back()).toBe(true);
    expect(where()).toEqual({ path: "A.md", canGoBack: false, canGoForward: true });
    expect(manager.getSnapshot().note).toBeNull();
  });

  test("follows a move of the open page: it is closed for it and reopened at its new path", async () => {
    await visit("A.md", "C.md", "B.md");
    expect(await manager.closeCurrent()).toBe(true);
    await relocate((snapshot) => planMove(snapshot, "B.md", { page: "Archive.md" }));
    await visit("Archive/B.md");
    expect(where()).toEqual({ path: "Archive/B.md", canGoBack: true, canGoForward: false });
    expect(await manager.back()).toBe(true);
    expect(where().path).toBe("C.md");
    // Its old path was never in the history to be skipped.
    expect(manager.getSnapshot().note).toBeNull();
    expect(await manager.forward()).toBe(true);
    expect(where()).toEqual({ path: "Archive/B.md", canGoBack: true, canGoForward: false });
  });

  test("forgets everything for another workspace folder", async () => {
    await visit("A.md", "B.md");
    expect(await manager.closeCurrent()).toBe(true);
    await manager.clearHistory();
    expect(where()).toEqual({ path: null, canGoBack: false, canGoForward: false });
  });
});

describe("the Back and Forward buttons", () => {
  test("are shown with a page and enabled when there's somewhere to go", async () => {
    expect(button("Back")).toBeNull();
    await visit("A.md");
    expect(button("Back").disabled).toBe(true);
    expect(button("Forward").disabled).toBe(true);
    await visit("B.md");
    expect(button("Back").disabled).toBe(false);

    await userEvent.click(button("Back"));
    await expect.poll(() => where().path).toBe("A.md");
    expect(button("Back").disabled).toBe(true);
    expect(button("Forward").disabled).toBe(false);

    await userEvent.click(button("Forward"));
    await expect.poll(() => where().path).toBe("B.md");
    expect(button("Forward").disabled).toBe(true);
  });

  test("show the note about a skipped page", async () => {
    await visit("A.md", "B.md", "C.md");
    await tauriPageOpsStore(ws.root).moveToTrash(["B.md", "B"]);
    await refreshListing();
    await userEvent.click(button("Back"));
    await expect.poll(() => host.querySelector(".banner-note")?.textContent).toBe('"B" no longer exists, so it was skipped.');
    expect(where().path).toBe("A.md");
  });
});

describe("Mod+[ and Mod+]", () => {
  test("go back and forward", async () => {
    await visit("A.md", "B.md", "C.md");
    await userEvent.click(editor());
    await userEvent.keyboard(`{${MOD}>}[BracketLeft]{/${MOD}}`);
    await expect.poll(() => where().path).toBe("B.md");
    await userEvent.keyboard(`{${MOD}>}[BracketLeft]{/${MOD}}`);
    await expect.poll(() => where().path).toBe("A.md");
    await userEvent.keyboard(`{${MOD}>}[BracketRight]{/${MOD}}`);
    await expect.poll(() => where().path).toBe("B.md");
    expect(ws.writes()).toEqual([]);
  });

  test("in a list item they navigate instead of lifting the item (Milkdown's own Mod+[)", async () => {
    await visit("A.md", "List.md");
    const item = Array.from(editor().querySelectorAll("li p")).find((p) => p.textContent === "item two")!;
    await userEvent.click(item);
    await userEvent.keyboard(`{${MOD}>}[BracketLeft]{/${MOD}}`);
    await expect.poll(() => where().path).toBe("A.md");
    expect(ws.writes()).toEqual([]);
    expect(await ws.read("List.md")).toBe("- item one\n- item two\n");
  });

  test("with nowhere to go they still don't lift the list item", async () => {
    await visit("List.md");
    const item = Array.from(editor().querySelectorAll("li p")).find((p) => p.textContent === "item two")!;
    await userEvent.click(item);
    await userEvent.keyboard(`{${MOD}>}[BracketLeft]{/${MOD}}`);
    await userEvent.keyboard(`{${MOD}>}[BracketRight]{/${MOD}}`);
    await new Promise((r) => setTimeout(r, 200));
    expect(where().path).toBe("List.md");
    expect(manager.session!.currentMarkdown()).toBe("- item one\n- item two\n");
    expect(manager.session!.isDirty).toBe(false);
  });

  test("match the key's position, so the Ukrainian layout (х, ї) works", async () => {
    await visit("A.md", "B.md");
    // The page's path changes before its editor is there: wait for it.
    const press = async (key: string, code: string, extra: KeyboardEventInit = {}) => {
      await expect.poll(() => editor()).toBeTruthy();
      editor().dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          code,
          bubbles: true,
          cancelable: true,
          metaKey: isMac(),
          ctrlKey: !isMac(),
          ...extra,
        }),
      );
    };
    await press("х", "BracketLeft");
    await expect.poll(() => where().path).toBe("A.md");
    await press("ї", "BracketRight");
    await expect.poll(() => where().path).toBe("B.md");
    // A "[" typed with another key (some other layout) is not the shortcut.
    await press("[", "KeyQ");
    // Nor with Shift or Alt held.
    await press("х", "BracketLeft", { shiftKey: true });
    await press("х", "BracketLeft", { altKey: true });
    await new Promise((r) => setTimeout(r, 200));
    expect(where().path).toBe("B.md");
  });

  test("leave a code block alone (there they outdent and indent)", async () => {
    await visit("A.md", "Code.md");
    await expect.poll(() => host.querySelector(".cm-content")).toBeTruthy();
    const code = host.querySelector<HTMLElement>(".cm-content")!;
    code.dispatchEvent(
      new KeyboardEvent("keydown", { key: "[", code: "BracketLeft", bubbles: true, cancelable: true, metaKey: isMac(), ctrlKey: !isMac() }),
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(where().path).toBe("Code.md");
  });

  test("leave a text field alone", async () => {
    await visit("A.md", "B.md");
    const field = document.createElement("input");
    host.appendChild(field);
    field.focus();
    await userEvent.keyboard(`{${MOD}>}[BracketLeft]{/${MOD}}`);
    await new Promise((r) => setTimeout(r, 200));
    expect(where().path).toBe("B.md");
    field.remove();
  });

  test("do nothing while a dialog is open", async () => {
    await visit("A.md", "B.md");
    await userEvent.click(editor());
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    host.appendChild(dialog);
    await userEvent.keyboard(`{${MOD}>}[BracketLeft]{/${MOD}}`);
    await new Promise((r) => setTimeout(r, 200));
    expect(where().path).toBe("B.md");
    dialog.remove();
  });

  test("navDirection needs the platform's own modifier", () => {
    const event = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
    expect(navDirection(event({ code: "BracketLeft", metaKey: true }), true)).toBe(-1);
    expect(navDirection(event({ code: "BracketRight", metaKey: true }), true)).toBe(1);
    expect(navDirection(event({ code: "BracketLeft", ctrlKey: true }), true)).toBeNull();
    expect(navDirection(event({ code: "BracketLeft", ctrlKey: true }), false)).toBe(-1);
    expect(navDirection(event({ code: "BracketLeft", metaKey: true }), false)).toBeNull();
    expect(navDirection(event({ code: "BracketLeft" }), true)).toBeNull();
  });
});
