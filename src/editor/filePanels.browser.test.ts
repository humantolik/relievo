// The open panel of a file input on the page (the image block's "Upload
// file") is the app's own, a sheet on its window (pick_files, panels.rs),
// not the webview's, which wry shows app-modal, centred on the main display.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { mockConvertFileSrc } from "@tauri-apps/api/mocks";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import pickFilesContract from "../../test/contract/pick-files.json";
import { serializedPageStore, tauriPageStore, type PickedFile } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { routeFilePanels } from "./filePanels";
import { PageManager } from "./pageManager";

// A 1×1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;
/** For each click on a file input that reached the document: whether its
 * default (the webview's own panel) was prevented. */
let prevented: boolean[];
const notePrevented = (e: Event) => {
  if (e.target instanceof HTMLInputElement && e.target.type === "file") prevented.push(e.defaultPrevented);
};

beforeEach(async () => {
  ws = await createTestWorkspace({
    "Projects/Client A.md": "Notes.\n",
  });
  mockConvertFileSrc("macos");
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  prevented = [];
  document.addEventListener("click", notePrevented);
});

afterEach(async () => {
  document.removeEventListener("click", notePrevented);
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const menu = () => container.querySelector(".milkdown-slash-menu") as HTMLElement;
const panelCalls = () => ws.calls.filter((c) => c.cmd === "pick_files");
const uploads = () => ws.calls.filter((c) => c.cmd === "save_attachment");
const shownSources = () =>
  Array.from(editor().querySelectorAll<HTMLImageElement>(".milkdown-image-block img")).map((img) => img.getAttribute("src"));

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

/** "/" → Image at the end of the page; resolves to the block's "Choose a picture". */
async function imageBlock(): Promise<HTMLElement> {
  await userEvent.click(editor().querySelector("p")!);
  await userEvent.keyboard("{End}{Enter}/");
  await expect.poll(() => menu()?.getAttribute("data-show")).toBe("true");
  const item = Array.from(menu().querySelectorAll<HTMLElement>(".menu-group li")).find((li) => li.textContent?.trim() === "Image")!;
  await userEvent.click(item);
  await expect.poll(() => editor().querySelector(".milkdown-image-block label.uploader")).toBeTruthy();
  return editor().querySelector<HTMLElement>(".milkdown-image-block label.uploader")!;
}

describe("Choose a picture in an image block", () => {
  test("opens the app's panel, never the webview's, and the picked file is added to the page", async () => {
    ws.answerFilePanel(() => [{ name: "my photo.png", dataBase64: PNG, lastModified: 1700000000000 }]);
    await openPage("Projects/Client A.md");
    await userEvent.click(await imageBlock());

    await expect.poll(() => panelCalls().length).toBe(1);
    expect(panelCalls()[0].args).toEqual({
      multiple: false,
      filter: { name: "Images", extensions: expect.arrayContaining(["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"]) },
    });
    expect(prevented).toEqual([true]);
    await expect.poll(shownSources).toEqual(["relievo://localhost/Projects%2FClient%20A%2F_assets%2Fmy%20photo.png"]);
    expect(await manager.closeCurrent()).toBe(true);

    expect(await ws.read("Projects/Client A.md")).toBe("Notes.\n\n![](./Client%20A/_assets/my%20photo.png)\n");
    expect(await ws.readBase64("Projects/Client A/_assets/my photo.png")).toBe(PNG);
    expect(panelCalls().length).toBe(1);
  });

  test("cancelled, adds nothing: the block stays empty, waiting for a picture", async () => {
    ws.answerFilePanel(() => null);
    await openPage("Projects/Client A.md");
    const upload = await imageBlock();
    await userEvent.click(upload);
    await expect.poll(() => panelCalls().length).toBe(1);
    await new Promise((r) => setTimeout(r, 200));

    expect(prevented).toEqual([true]);
    expect(uploads()).toEqual([]);
    expect(upload.isConnected).toBe(true);
    expect(shownSources()).toEqual([]);
    expect(manager.getSnapshot().note).toBeNull();
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.list("Projects", { missingOk: true })).toEqual(["Client A.md"]);
  });

  test("a file the panel can't read adds nothing, and the note says why", async () => {
    ws.answerFilePanel(() => {
      throw { kind: "io", message: "my photo.png: Permission denied (os error 13)" };
    });
    await openPage("Projects/Client A.md");
    await userEvent.click(await imageBlock());

    await expect.poll(() => manager.getSnapshot().note).toBe("Couldn't add the file: my photo.png: Permission denied (os error 13)");
    expect(uploads()).toEqual([]);
    expect(shownSources()).toEqual([]);
  });

  test("an answer of the wrong shape (the Rust side's names, not the page's) adds nothing, and the note says so", async () => {
    ws.answerFilePanel(() => [{ name: "my photo.png", data_base64: PNG, last_modified: 1700000000000 }]);
    await openPage("Projects/Client A.md");
    await userEvent.click(await imageBlock());

    await expect.poll(() => manager.getSnapshot().note).toMatch(/^Couldn't add the file: ./);
    expect(uploads()).toEqual([]);
    expect(shownSources()).toEqual([]);
  });

  test("a page closed while the panel is up gets nothing from it", async () => {
    let answer: (files: unknown) => void = () => undefined;
    ws.answerFilePanel(() => new Promise((resolve) => (answer = resolve)));
    await openPage("Projects/Client A.md");
    await userEvent.click(await imageBlock());
    await expect.poll(() => panelCalls().length).toBe(1);

    expect(await manager.closeCurrent()).toBe(true);
    answer([{ name: "late.png", dataBase64: PNG, lastModified: null }]);
    await new Promise((r) => setTimeout(r, 300));

    expect(uploads()).toEqual([]);
    expect(await ws.list("Projects")).toEqual(["Client A.md"]);
  });
});

describe("any file input in the page", () => {
  /** A file input with a label, in a box the panels are routed for. */
  function setUp(attrs: { multiple?: boolean; accept?: string }) {
    const box = document.createElement("div");
    box.innerHTML = `<input type="file" id="any-file" class="hidden"><label for="any-file">Pick</label>`;
    container.appendChild(box);
    const input = box.querySelector("input")!;
    input.multiple = attrs.multiple ?? false;
    if (attrs.accept) input.accept = attrs.accept;
    const events: string[] = [];
    for (const type of ["input", "change", "cancel"]) input.addEventListener(type, () => events.push(type));
    return { box, input, label: box.querySelector("label")!, events };
  }

  test("gets the picked files as the webview would give them, by name, type, bytes and date", async () => {
    const { box, input, label, events } = setUp({ multiple: true, accept: ".pdf, .TXT" });
    const requests: unknown[] = [];
    const stop = routeFilePanels(box, {
      pick: async (request) => {
        requests.push(request);
        return [
          { name: "a.pdf", dataBase64: btoa("%PDF"), lastModified: 1700000000000 },
          { name: "b.txt", dataBase64: btoa("hello"), lastModified: null },
        ];
      },
      onError: (e) => {
        throw e;
      },
    });
    await userEvent.click(label);
    await expect.poll(() => events).toEqual(["input", "change"]);

    expect(requests).toEqual([{ multiple: true, filter: { name: "Files", extensions: ["pdf", "txt"] } }]);
    expect(prevented).toEqual([true]);
    const files = Array.from(input.files!);
    expect(files.map((f) => [f.name, f.type])).toEqual([
      ["a.pdf", "application/pdf"],
      ["b.txt", "text/plain"],
    ]);
    expect(await files[0].text()).toBe("%PDF");
    expect(await files[1].text()).toBe("hello");
    expect(files[0].lastModified).toBe(1700000000000);
    stop();
  });

  test("speaks pick_files' shapes, which cargo test checks on the Rust side (test/contract/pick-files.json)", async () => {
    const { box, input, label, events } = setUp({ multiple: true, accept: pickFilesContract.accept });
    const requests: unknown[] = [];
    const stop = routeFilePanels(box, {
      pick: async (request) => {
        requests.push(request);
        return structuredClone(pickFilesContract.answer);
      },
      onError: (e) => {
        throw e;
      },
    });
    await userEvent.click(label);
    await expect.poll(() => events).toEqual(["input", "change"]);

    expect(requests).toEqual([pickFilesContract.arguments]);
    const files = Array.from(input.files!);
    const bytes = async (f: File) => btoa(String.fromCharCode(...new Uint8Array(await f.arrayBuffer())));
    expect(files.map((f) => [f.name, f.type])).toEqual([
      ["my photo.png", "image/png"],
      ["Скан 2.jpg", "image/jpeg"],
    ]);
    expect(await Promise.all(files.map(bytes))).toEqual(pickFilesContract.answer.map((a) => a.dataBase64));
    expect(files[0].lastModified).toBe(pickFilesContract.answer[0].lastModified);
    expect(files[1].lastModified).toBeGreaterThan(0);
    stop();
  });

  test("an answer it can't turn into files is the page's error to say, never a silent nothing", async () => {
    const { box, input, label, events } = setUp({ accept: "image/*" });
    const errors: unknown[] = [];
    const stop = routeFilePanels(box, {
      pick: async () => [{ name: "a.png", data_base64: btoa("x"), last_modified: null }] as unknown as PickedFile[],
      onError: (e) => errors.push(e),
    });
    await userEvent.click(label);
    await expect.poll(() => errors.length).toBe(1);
    expect(events).toEqual([]);
    expect(input.files?.length ?? 0).toBe(0);
    stop();
  });

  test("an input without `accept` lets every file be picked, and takes one file unless it is `multiple`", async () => {
    const { box, input, label, events } = setUp({});
    const requests: unknown[] = [];
    const stop = routeFilePanels(box, {
      pick: async (request) => {
        requests.push(request);
        return [
          { name: "one.bin", dataBase64: btoa("1"), lastModified: null },
          { name: "two.bin", dataBase64: btoa("2"), lastModified: null },
        ];
      },
      onError: () => undefined,
    });
    await userEvent.click(label);
    await expect.poll(() => events).toEqual(["input", "change"]);
    expect(requests).toEqual([{ multiple: false, filter: null }]);
    expect(Array.from(input.files!).map((f) => [f.name, f.type])).toEqual([["one.bin", ""]]);
    stop();
  });

  test("cancelled, the input gets `cancel` and no file", async () => {
    const { box, input, label, events } = setUp({ accept: "image/*" });
    const stop = routeFilePanels(box, { pick: async () => null, onError: () => undefined });
    await userEvent.click(label);
    await expect.poll(() => events).toEqual(["cancel"]);
    expect(input.files?.length ?? 0).toBe(0);
    stop();
  });

  test("while the panel is up, another click opens no other, and the webview's never opens", async () => {
    const { box, label, events } = setUp({});
    let answer: (files: null) => void = () => undefined;
    let shown = 0;
    const stop = routeFilePanels(box, {
      pick: () => {
        shown++;
        return new Promise((resolve) => (answer = resolve));
      },
      onError: () => undefined,
    });
    await userEvent.click(label);
    await userEvent.click(label);
    expect(shown).toBe(1);
    expect(prevented).toEqual([true, true]);
    answer(null);
    await expect.poll(() => events).toEqual(["cancel"]);
    await userEvent.click(label);
    expect(shown).toBe(2);
    stop();
  });

  test("once stopped, a click is left to the webview", async () => {
    const { box, label } = setUp({});
    let shown = 0;
    const stop = routeFilePanels(box, {
      pick: async () => {
        shown++;
        return null;
      },
      onError: () => undefined,
    });
    stop();
    await userEvent.click(label);
    expect(shown).toBe(0);
    expect(prevented).toEqual([false]);
  });
});
