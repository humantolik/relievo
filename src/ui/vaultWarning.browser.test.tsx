// FORMAT "Workspace": a workspace inside an Obsidian vault gets one warning,
// which recommends the vault root. In the whole app, on real files; the bridge
// keeps a dismissal for the test's lifetime, as settings.rs keeps it in the
// app's config folder.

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

const FILES = { "Home.md": "Home text.\n", ".notebook-app/format.json": '{"format": "0.9"}\n' };

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
/** Makes the folder above the workspace a vault. */
const markVaultAbove = (bridge: TestWorkspace) => bridge.writeOutside("../.obsidian/app.json", "{}\n");

async function render() {
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
}

async function start(files: Record<string, string>, setUp?: (ws: TestWorkspace) => Promise<void>) {
  ws = await createTestWorkspace(files);
  await setUp?.(ws);
  await render();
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

const banner = () => host.querySelector<HTMLElement>(".vault-warning");
const dismiss = () => banner()!.querySelector<HTMLElement>("button")!;
const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label)!;
/** Gives an answer that would show time to land. */
const settled = () => new Promise((r) => setTimeout(r, 150));

describe("a workspace inside a vault", () => {
  test("is warned, with the vault named and its root recommended; nothing is written anywhere", async () => {
    await start(FILES, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    const vault = parentOf(ws.root);
    const shown = banner()!.textContent ?? "";
    expect(shown).toContain(`“${vault.slice(vault.lastIndexOf("/") + 1)}”`);
    expect(shown).toContain(vault);
    expect(shown).toContain("vault's own folder");
    expect(shown).toContain("Change folder…");

    expect((await ws.tree()).sort()).toEqual(Object.keys(FILES).sort());
    expect(await commands.listDir(vault)).toEqual([".obsidian", "workspace"]);
    expect(await commands.listDir(`${vault}/.obsidian`)).toEqual(["app.json"]);
    expect(ws.calls.filter((c) => c.cmd === "dismiss_vault_warning")).toEqual([]);
  });

  test("it blocks nothing: pages open and save with it on screen", async () => {
    await start(FILES, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    await userEvent.click(host.querySelector<HTMLElement>(".row-title")!);
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain("Home text.");
    await settled();
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await userEvent.keyboard("{End}!");
    await expect.poll(() => ws.read("Home.md"), { timeout: 4000 }).toBe("Home text.!\n");
    expect(banner()).not.toBeNull();
  });

  test("Dismiss takes it away and it stays away at the next launch; nothing goes into the workspace", async () => {
    await start(FILES, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    const before = await ws.tree();
    await userEvent.click(dismiss());
    await expect.poll(banner).toBeNull();
    await expect.poll(() => ws.vaultWarningDismissed()).toBe(true);
    expect(ws.calls.find((c) => c.cmd === "dismiss_vault_warning")?.args.workspace).toBe(ws.root);
    expect(await ws.tree()).toEqual(before);

    await act(async () => root.unmount());
    await render();
    await settled();
    expect(banner()).toBeNull();
  });

  test("not dismissed, it comes again at the next launch", async () => {
    await start(FILES, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    await act(async () => root.unmount());
    await render();
    await expect.poll(banner).not.toBeNull();
  });

  test("a workspace with its own .obsidian, and one above: warned", async () => {
    await start({ ...FILES, ".obsidian/app.json": "{}\n" }, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
  });

  test("a read-only workspace is warned too", async () => {
    await start({ ...FILES, ".notebook-app/format.json": '{"format": "0.99"}\n' }, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    expect(host.querySelector(".banner.read-only")).not.toBeNull();
    await userEvent.click(dismiss());
    await expect.poll(() => ws.vaultWarningDismissed()).toBe(true);
    await expect.poll(banner).toBeNull();
  });
});

test("no vault above: no warning; a workspace with its own .obsidian and none above neither", async () => {
  await start(FILES);
  await settled();
  expect(ws.calls.some((c) => c.cmd === "vault_warning")).toBe(true);
  expect(banner()).toBeNull();
  await act(async () => root.unmount());
  await ws.dispose();
  await start({ ...FILES, ".obsidian/app.json": "{}\n" });
  await settled();
  expect(ws.calls.some((c) => c.cmd === "vault_warning")).toBe(true);
  expect(banner()).toBeNull();
});

describe("Change folder…", () => {
  test("the warning goes with the folder, and another folder is asked about on its own", async () => {
    await start(FILES, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    await ws.pickOther({ "Other.md": "Other.\n" });
    // Slow, so the old folder's warning can't wait for the new folder's answer.
    ws.delayVaultWarnings(500);
    await userEvent.click(button("Change folder…"));
    await expect.poll(() => host.querySelector(".row-title")?.textContent).toBe("Other");
    expect(banner()).toBeNull();
    ws.delayVaultWarnings(0);
    await new Promise((r) => setTimeout(r, 600));
    expect(banner()).toBeNull();
  });

  test("the same folder again, not dismissed: warned again; dismissed: not", async () => {
    await start(FILES, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    await userEvent.click(button("Change folder…"));
    await expect.poll(banner).not.toBeNull();
    await userEvent.click(dismiss());
    await expect.poll(() => ws.vaultWarningDismissed()).toBe(true);
    await userEvent.click(button("Change folder…"));
    await settled();
    expect(banner()).toBeNull();
  });

  test("an answer for the folder before it doesn't land on the next one", async () => {
    await start(FILES, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    await act(async () => root.unmount());
    // Launches again and changes folder while the warning is being looked up.
    ws.delayVaultWarnings(1200);
    await render();
    await ws.pickOther({ "Other.md": "Other.\n" });
    // The next folder's answer comes first, so the old one would land last.
    ws.delayVaultWarnings(0);
    await userEvent.click(button("Change folder…"));
    await expect.poll(() => host.querySelector(".row-title")?.textContent).toBe("Other");
    await new Promise((r) => setTimeout(r, 1400));
    expect(banner()).toBeNull();
  });

  test("a dismissal sent for the folder before it is refused and remembers nothing", async () => {
    await start(FILES, markVaultAbove);
    await expect.poll(banner).not.toBeNull();
    const first = ws.root;
    ws.delayVaultDismissals(300);
    const other = await ws.pickOther({ "Other.md": "Other.\n" });
    await userEvent.click(dismiss());
    await userEvent.click(button("Change folder…"));
    await expect.poll(() => host.querySelector(".row-title")?.textContent).toBe("Other");
    await new Promise((r) => setTimeout(r, 500));
    expect(ws.vaultWarningDismissed(first)).toBe(false);
    expect(ws.vaultWarningDismissed(other)).toBe(false);
  });
});
