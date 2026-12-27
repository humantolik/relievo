// Links the person types or pastes in the real editor (WebKit): into Crepe's
// link tooltip (opened from the toolbar, or with the pencil of a link) and
// into the link field of an empty image. A path into the workspace is stored
// the way the app writes links (relative to the page, %20, "./" before a
// first segment with ':'; gap 11), a URL as typed.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { mockConvertFileSrc } from "@tauri-apps/api/mocks";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { toggleLinkCommand } from "@milkdown/kit/component/link-tooltip";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { typedHref } from "../lib/links";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { createCrepe, serializeBody } from "./editorSetup";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({
    "Projects.md": "See the brief.\n",
    "Projects/Client A/Brief.md": "The brief.\n",
    "Projects/Client A.md": "Notes.\n",
    // Finder stores a "/" typed in a name as ":".
    "Q1:Q2.md": "The plan.\n",
    "Linked.md": "See [the brief](https://example.com/brief), [the plan](Q1:Q2.md) and [the mail](message:abc).\n",
    "Vault.md": "See [the vault](obsidian://open?vault=Notes&file=Brief) here.\n",
    "Empty.md": "",
  });
  mockConvertFileSrc("macos");
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const linkField = () => container.querySelector<HTMLInputElement>(".milkdown-link-edit input")!;

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

/** What closing the open page saves into `path`. */
async function saved(path: string): Promise<string> {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read(path);
}

/** Selects `text` on the open page and opens the link tooltip with the
 * toolbar's Link button; the tooltip's field then has the focus. */
async function linkText(text: string) {
  const view = manager.session!.view!;
  let from = -1;
  view.state.doc.descendants((node, pos) => {
    if (from === -1 && node.isText && node.text!.includes(text)) from = pos + node.text!.indexOf(text);
  });
  view.focus();
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + text.length)));
  const button = () => container.querySelector<HTMLElement>('.milkdown-toolbar [aria-label="Link"]');
  await expect.poll(button).toBeTruthy();
  await userEvent.click(button()!);
  await expect.poll(() => document.activeElement === linkField()).toBe(true);
}

/** Opens the tooltip of the link whose text is `text` with its pencil. */
async function editLink(text: string) {
  const link = Array.from(editor().querySelectorAll("a")).find((a) => a.textContent === text)!;
  // The preview shows only while the editor has the focus.
  manager.session!.view!.focus();
  await userEvent.hover(link);
  const pencil = () => container.querySelector<HTMLElement>(".milkdown-link-preview[data-show='true'] .link-edit-button");
  await expect.poll(pencil).toBeTruthy();
  await userEvent.click(pencil()!);
  await expect.poll(() => document.activeElement === linkField()).toBe(true);
}

describe("a link typed into the link tooltip", () => {
  test("a path with spaces is stored relative to the page, with %20", async () => {
    await openPage("Projects.md");
    await linkText("brief");
    await userEvent.keyboard("Projects/Client A/Brief.md{Enter}");
    expect(await saved("Projects.md")).toBe("See the [brief](./Projects/Client%20A/Brief.md).\n");
  });

  test("a path from a subpage, typed as it is from there", async () => {
    await openPage("Projects/Client A.md");
    await linkText("Notes");
    await userEvent.keyboard("Client A/Brief.md#Next steps{Enter}");
    expect(await saved("Projects/Client A.md")).toBe("[Notes](./Client%20A/Brief.md#Next%20steps).\n");
  });

  test("a page whose name has ':' gets './' (Crepe would otherwise drop it as an unknown URL scheme)", async () => {
    await openPage("Projects.md");
    await linkText("brief");
    await userEvent.keyboard("Q1:Q2.md{Enter}");
    expect(await saved("Projects.md")).toBe("See the [brief](./Q1:Q2.md).\n");
  });

  test("a URL is kept as typed", async () => {
    await openPage("Projects.md");
    await linkText("brief");
    await userEvent.keyboard("https://example.com/a b?x=1&y=2{Enter}");
    expect(await saved("Projects.md")).toBe("See the [brief](<https://example.com/a b?x=1&y=2>).\n");
  });

  test("a pasted path, confirmed with the button, is stored the same way", async () => {
    await openPage("Projects.md");
    await linkText("brief");
    await userEvent.fill(linkField(), "Projects/Client A/Brief.md");
    await userEvent.click(container.querySelector<HTMLElement>(".milkdown-link-edit .confirm")!);
    expect(await saved("Projects.md")).toBe("See the [brief](./Projects/Client%20A/Brief.md).\n");
  });

  test("a link changed with its pencil is stored the same way", async () => {
    await openPage("Linked.md");
    await editLink("the brief");
    await userEvent.fill(linkField(), "Projects/Client A/Brief.md");
    await userEvent.keyboard("{Enter}");
    expect(await saved("Linked.md")).toBe(
      "See [the brief](./Projects/Client%20A/Brief.md), [the plan](Q1:Q2.md) and [the mail](message:abc).\n",
    );
  });

  // Crepe would rewrite the last two: it drops a scheme it doesn't allow, so
  // `Q1:` and `message:` would become `[the plan]()`.
  test.each([
    ["the brief", "https://example.com/brief"],
    ["the plan", "Q1:Q2.md"],
    ["the mail", "message:abc"],
  ])("a link confirmed unchanged with its pencil (%s) is left as it is", async (text, href) => {
    await openPage("Linked.md");
    await editLink(text);
    expect(linkField().value).toBe(href);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => container.querySelector(".milkdown-link-edit")?.getAttribute("data-show")).toBe("false");
    expect(await saved("Linked.md")).toBe(
      "See [the brief](https://example.com/brief), [the plan](Q1:Q2.md) and [the mail](message:abc).\n",
    );
    expect(ws.writes()).toEqual([]);
  });

  test("so is one confirmed unchanged with the button", async () => {
    await openPage("Linked.md");
    await editLink("the plan");
    await userEvent.click(container.querySelector<HTMLElement>(".milkdown-link-edit .confirm")!);
    await expect.poll(() => container.querySelector(".milkdown-link-edit")?.getAttribute("data-show")).toBe("false");
    expect(await saved("Linked.md")).toBe(
      "See [the brief](https://example.com/brief), [the plan](Q1:Q2.md) and [the mail](message:abc).\n",
    );
    expect(ws.writes()).toEqual([]);
  });

  test("Escape leaves the page as it was", async () => {
    await openPage("Projects.md");
    await linkText("brief");
    await userEvent.keyboard("Projects/Client A/Brief.md{Escape}");
    expect(await saved("Projects.md")).toBe("See the brief.\n");
    expect(ws.writes()).toEqual([]);
  });
});

// Crepe keeps only http, https, mailto, tel and ftp links, and stores any
// other scheme as an empty link, `[brief]()`.
describe("a link with a scheme Crepe doesn't keep", () => {
  const tooltipShown = () => container.querySelector(".milkdown-link-edit")?.getAttribute("data-show");

  test.each([
    ["obsidian://open?vault=Notes&file=Brief", "See the [brief](obsidian://open?vault=Notes&file=Brief).\n"],
    ["obsidian:open", "See the [brief](obsidian:open).\n"],
    ["file:///Users/me/Notes/Brief.md", "See the [brief](file:///Users/me/Notes/Brief.md).\n"],
    ["data:text/plain,hi", "See the [brief](data:text/plain,hi).\n"],
    // Not a path in the workspace either: kept as typed.
    ["C:\\Users\\me\\Brief.md", "See the [brief](C:\\Users\\me\\Brief.md).\n"],
  ])("%s, typed, is stored as typed", async (href, file) => {
    await openPage("Projects.md");
    await linkText("brief");
    await userEvent.fill(linkField(), href);
    await userEvent.keyboard("{Enter}");
    await expect.poll(tooltipShown).toBe("false");
    expect(await saved("Projects.md")).toBe(file);
  });

  test("so is one confirmed with the button", async () => {
    await openPage("Projects.md");
    await linkText("brief");
    await userEvent.fill(linkField(), " obsidian://open?vault=Notes&file=Brief ");
    await userEvent.click(container.querySelector<HTMLElement>(".milkdown-link-edit .confirm")!);
    await expect.poll(tooltipShown).toBe("false");
    expect(await saved("Projects.md")).toBe("See the [brief](obsidian://open?vault=Notes&file=Brief).\n");
  });

  test("an obsidian:// link changed with its pencil keeps its new link", async () => {
    await openPage("Vault.md");
    await editLink("the vault");
    await userEvent.fill(linkField(), "obsidian://open?vault=Notes&file=Other");
    await userEvent.keyboard("{Enter}");
    await expect.poll(tooltipShown).toBe("false");
    expect(await saved("Vault.md")).toBe("See [the vault](obsidian://open?vault=Notes&file=Other) here.\n");
  });

  test("an obsidian:// link changed into a page path gets the page's link", async () => {
    await openPage("Vault.md");
    await editLink("the vault");
    await userEvent.fill(linkField(), "Projects/Client A/Brief.md");
    await userEvent.keyboard("{Enter}");
    expect(await saved("Vault.md")).toBe("See [the vault](./Projects/Client%20A/Brief.md) here.\n");
  });

  // No button opens the tooltip without a selection today (the toolbar needs
  // one), but the command behind the toolbar's Link button does, and Crepe's
  // confirm then inserts the link with itself as the text.
  test("confirmed with nothing selected, it is inserted with itself as the text", async () => {
    const root = document.createElement("div");
    container.appendChild(root);
    const crepe = createCrepe({
      root,
      markdown: "See the brief.\n",
      links: { typed: (href) => typedHref("Projects.md", href) },
    });
    await crepe.create();
    try {
      const view = crepe.editor.action((ctx) => ctx.get(editorViewCtx));
      const end = view.state.doc.firstChild!.nodeSize - 1;
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
      crepe.editor.action((ctx) => ctx.get(commandsCtx).call(toggleLinkCommand.key));
      const field = () => root.querySelector<HTMLInputElement>(".milkdown-link-edit input");
      await expect.poll(() => document.activeElement === field()).toBe(true);
      await userEvent.keyboard("obsidian://open{Enter}");
      // A link whose text is its URL is written as an autolink.
      expect(serializeBody(crepe)).toBe("See the brief.<obsidian://open>\n");
    } finally {
      // Crepe's drop indicator hides itself on a timer that throws once the
      // editor is gone.
      await new Promise((resolve) => setTimeout(resolve, 100));
      await crepe.destroy();
      root.remove();
    }
  });
});

describe("a link typed into an empty image's link field", () => {
  async function emptyImage() {
    await openPage("Empty.md");
    await userEvent.click(editor());
    await userEvent.keyboard("/");
    const item = () =>
      Array.from(container.querySelectorAll<HTMLElement>(".milkdown-slash-menu .menu-group li")).find(
        (li) => li.textContent?.trim() === "Image",
      );
    await expect.poll(item).toBeTruthy();
    await userEvent.click(item()!);
    const field = () => editor().querySelector<HTMLInputElement>(".milkdown-image-block input.link-input-area");
    await expect.poll(field).toBeTruthy();
    field()!.focus();
    return field()!;
  }

  const shownSources = () =>
    Array.from(editor().querySelectorAll<HTMLImageElement>(".milkdown-image-block img")).map((img) => img.getAttribute("src"));

  test("a path into the workspace is stored as the app writes it, and shown", async () => {
    await emptyImage();
    await userEvent.keyboard("Q1:Q2/_assets/my photo.png{Enter}");
    await expect.poll(shownSources).toEqual(["relievo://localhost/Q1%3AQ2%2F_assets%2Fmy%20photo.png"]);
    expect(await saved("Empty.md")).toBe("![](./Q1:Q2/_assets/my%20photo.png)\n");
  });

  test("a pasted path, confirmed with the button, is stored the same way", async () => {
    const field = await emptyImage();
    await userEvent.fill(field, "Q1:Q2/_assets/my photo.png");
    await userEvent.click(editor().querySelector<HTMLElement>(".milkdown-image-block .image-edit .confirm")!);
    await expect.poll(shownSources).toEqual(["relievo://localhost/Q1%3AQ2%2F_assets%2Fmy%20photo.png"]);
    expect(await saved("Empty.md")).toBe("![](./Q1:Q2/_assets/my%20photo.png)\n");
  });

  test("a path with & is stored bare, as Obsidian needs it, and shown", async () => {
    await emptyImage();
    await userEvent.keyboard("R&D/my photo.png{Enter}");
    await expect.poll(shownSources).toEqual(["relievo://localhost/R%26D%2Fmy%20photo.png"]);
    expect(await saved("Empty.md")).toBe("![](./R&D/my%20photo.png)\n");
  });

  test("a URL is kept as typed", async () => {
    const field = await emptyImage();
    await userEvent.fill(field, "https://example.com/photo.png");
    await userEvent.keyboard("{Enter}");
    await expect.poll(shownSources).toEqual(["https://example.com/photo.png"]);
    expect(await saved("Empty.md")).toBe("![](https://example.com/photo.png)\n");
  });
});
