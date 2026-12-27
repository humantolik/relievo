// Debug builds only (see src-tauri/src/e2e.rs): when an outside driver runs
// the real app window, open the requested page and keep reporting where the
// blocks and the block handle are, so the driver can use the real mouse.

import { invoke } from "@tauri-apps/api/core";
import type { PageManager } from "./editor/pageManager";

interface E2eConfig {
  open: string | null;
}

const rect = (el: Element | null) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
};

const textOf = (el: Element | null | undefined) => el?.textContent?.trim() ?? "";

const control = (el: HTMLElement) => ({
  label: textOf(el) || el.getAttribute("aria-label") || "",
  rect: rect(el),
  disabled: (el as HTMLButtonElement).disabled === true,
});

/** What a driver needs to find and check on screen (test/e2e/pages.mjs). */
function screen(manager: PageManager, mouse: { x: number; y: number } | null) {
  const snapshot = manager.getSnapshot();
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  const menu = document.querySelector('[role="menu"]');
  const input = dialog?.querySelector<HTMLInputElement>("input") ?? null;
  const under = mouse ? document.elementFromPoint(mouse.x, mouse.y) : null;
  // Whether the dialog really is on top at its centre and near its corners.
  const onTop = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const points = [[0.5, 0.5], [0.05, 0.1], [0.95, 0.1], [0.05, 0.9], [0.95, 0.9]];
    return points.every(([x, y]) => el.contains(document.elementFromPoint(r.x + r.width * x, r.y + r.height * y)));
  };
  const disclosure = document.querySelector<HTMLElement>(".disclosure:not(.empty)");
  const arrow = disclosure ? getComputedStyle(disclosure) : null;
  return {
    page: snapshot.path,
    pageTitle: textOf(document.querySelector(".page-title")),
    status: snapshot.status?.state ?? null,
    href: location.href,
    viewport: { width: innerWidth, height: innerHeight },
    rows: Array.from(document.querySelectorAll<HTMLElement>(".tree-row")).map((row) => {
      const toggle = row.querySelector<HTMLElement>(".disclosure");
      return {
        title: textOf(row.querySelector(".row-title")),
        active: row.classList.contains("active"),
        dragged: row.classList.contains("dragged"),
        takes: row.classList.contains("drop-inside"),
        rect: rect(row.querySelector(".row-title")),
        menu: rect(row.querySelector(".row-menu")),
        toggle: rect(toggle),
        toggleLabel: toggle?.getAttribute("aria-label") ?? null,
      };
    }),
    tree: rect(document.querySelector(".tree")),
    treeTakes: document.querySelector(".tree")?.classList.contains("drop-top") ?? false,
    dropLine: rect(document.querySelector(".drop-line")),
    properties: document.querySelector(".properties :is(dl, pre)")?.textContent ?? null,
    arrowIcon: rect(disclosure?.querySelector("svg") ?? null),
    arrow: arrow && { width: arrow.width, height: arrow.height, fontSize: arrow.fontSize, color: arrow.color, opacity: arrow.opacity, visibility: arrow.visibility },
    dialog: dialog && {
      title: textOf(dialog.querySelector(".dialog-title")),
      text: textOf(dialog),
      rect: rect(dialog),
      onTop: onTop(dialog),
      buttons: Array.from(dialog.querySelectorAll<HTMLElement>("button")).map(control),
      options: Array.from(dialog.querySelectorAll<HTMLElement>('[role="option"], [role="treeitem"], li button')).map(control),
      input: input && { value: input.value, focused: document.activeElement === input },
      // The Trash dialog's rows, each with its own Restore.
      trash: Array.from(dialog.querySelectorAll<HTMLElement>(".trash-item")).map((li) => {
        const restore = li.querySelector<HTMLElement>(":scope > button");
        return { name: textOf(li.querySelector(".trash-name")), restore: restore && control(restore) };
      }),
    },
    dialogs: document.querySelectorAll('[role="dialog"]').length,
    search: document.querySelector(".search-panel") !== null,
    find: document.querySelector(".find-bar") !== null,
    sidebar: rect(document.querySelector("nav.sidebar")),
    note: textOf(document.querySelector(".ops-note")) || null,
    titleEdited: !!document.activeElement?.closest(".page-title"),
    textSize: parseFloat(getComputedStyle(document.querySelector(".ProseMirror p") ?? document.body).fontSize),
    photoSelected: ((manager.session?.view?.state.selection as { node?: { attrs: { src?: string } } } | undefined)?.node?.attrs.src) ?? null,
    menu: menu && { title: menu.getAttribute("aria-label"), rect: rect(menu), items: Array.from(menu.querySelectorAll<HTMLElement>("button")).map(control) },
    links: Array.from(document.querySelectorAll<HTMLElement>('.ProseMirror a, .ProseMirror [data-type="wikilink"]')).map((el) => ({
      text: textOf(el),
      href: el.getAttribute("href"),
      block: el.closest("td, th, li, blockquote, h1, h2, h3, p")?.tagName ?? null,
      rect: rect(el),
    })),
    cards: Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror .subpage-card")).map((el) => {
      const actions = el.nextElementSibling?.classList.contains("subpage-card-actions") ? el.nextElementSibling : null;
      return {
        title: textOf(el),
        line: el.dataset.cardLine ?? null,
        icon: el.dataset.cardIcon ?? null,
        image: el.style.getPropertyValue("--card-image") || null,
        missing: el.classList.contains("subpage-card-missing"),
        rect: rect(el),
        buttons: Array.from(actions?.querySelectorAll<HTMLElement>("button") ?? []).map(control),
      };
    }),
    headings: Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror h1, .ProseMirror h2, .ProseMirror h3")).map((el) => ({
      text: textOf(el),
      rect: rect(el),
    })),
    slash: document.querySelector('.milkdown-slash-menu[data-show="true"]')
      ? {
          items: Array.from(document.querySelectorAll<HTMLElement>(".milkdown-slash-menu .menu-group li")).map((el) => ({
            label: textOf(el),
            rect: rect(el),
          })),
        }
      : null,
    // The caret's line on screen (ProseMirror's coordsAtPos of the
    // selection's head, as the WebKit tests measure it), or null.
    caret: (() => {
      const view = manager.session?.view;
      if (!view) return null;
      try {
        const { left, top, bottom } = view.coordsAtPos(view.state.selection.head);
        return { left, top, bottom };
      } catch {
        return null;
      }
    })(),
    // The `[[` page picker (src/editor/pagePicker.ts), while it shows.
    picker: (() => {
      const list = document.querySelector<HTMLElement>('.page-picker[role="listbox"]:not([hidden])');
      if (!list) return null;
      return {
        rect: rect(list),
        empty: textOf(list.querySelector(".page-picker-empty")) || null,
        activeDescendant: document.querySelector(".ProseMirror")?.getAttribute("aria-activedescendant") ?? null,
        options: Array.from(list.querySelectorAll<HTMLElement>('[role="option"]')).map((el) => ({
          id: el.id,
          title: textOf(el.querySelector(".page-picker-title")),
          path: el.dataset.path ?? null,
          active: el.getAttribute("aria-selected") === "true",
          rect: rect(el),
        })),
      };
    })(),
    nav: Array.from(document.querySelectorAll<HTMLElement>(".page-nav button")).map(control),
    newPage: rect(document.querySelector('.sidebar-header [aria-label="New page"]')),
    footer: Array.from(document.querySelectorAll<HTMLElement>(".sidebar-footer button")).map(control),
    banners: Array.from(document.querySelectorAll<HTMLElement>(".banner, .banner-note")).filter((el) => el.getClientRects().length > 0).map((el) => ({
      text: textOf(el),
      buttons: Array.from(el.querySelectorAll<HTMLElement>("button")).map(control),
    })),
    photos: Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror .layout-photo")).map((el) => {
      const img = el.querySelector("img");
      return { src: img?.getAttribute("src") ?? null, rect: rect(img) };
    }),
    photoMark: rect(document.querySelector(".photo-drop-mark:not([hidden])")),
    boxes: Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror .label-wrapper")).map((el) => ({ text: textOf(el.nextElementSibling), rect: rect(el) })),
    look: { background: getComputedStyle(document.body).backgroundColor, dark: matchMedia("(prefers-color-scheme: dark)").matches },
    editor: textOf(document.querySelector(".ProseMirror")),
    editorRect: rect(document.querySelector(".ProseMirror")),
    editorFocused: !!document.activeElement?.closest(".ProseMirror"),
    paneScroll: document.querySelector(".editor-pane")?.scrollTop ?? 0,
    blocks: Array.from(document.querySelector(".ProseMirror")?.children ?? []).map((el) => ({ text: textOf(el), rect: rect(el) })),
    handleShown: document.querySelector(".milkdown-block-handle")?.getAttribute("data-show") === "true",
    grip: rect(document.querySelector(".milkdown-block-handle")?.querySelectorAll(".operation-item")[1] ?? null),
    editable: document.querySelector(".ProseMirror")?.getAttribute("contenteditable") ?? null,
    code: rect(document.querySelector(".ProseMirror .cm-content .cm-line")),
    codeText: document.querySelector(".ProseMirror .cm-content")?.textContent ?? null,
    codeFocused: !!document.activeElement?.closest(".cm-editor"),
    tooltipEdit: rect(document.querySelector('.milkdown-link-preview:not([data-show="false"]) .link-edit-button')),
    linkField: rect(document.querySelector('.milkdown-link-edit:not([data-show="false"]) input')),
    underMouse: under && { cursor: getComputedStyle(under).cursor, tag: under.tagName },
  };
}

/** Once per page load: App calls it for every folder opened, and a second
 * start would open RELIEVO_E2E_OPEN again, in the folder just picked. */
let started = false;

export async function startE2e(manager: PageManager): Promise<void> {
  if (started) return;
  started = true;
  let config: E2eConfig | null;
  try {
    config = await invoke<E2eConfig | null>("e2e_config");
  } catch {
    return; // release build: the command doesn't exist
  }
  if (!config) return;
  if (config.open) await manager.open(config.open);
  // `seq` counts the events, so the driver can tell a new one from one that
  // was already there (WebKit also sends mousemoves of its own, e.g. when the
  // window comes to the front under a resting cursor).
  let lastMouse: { x: number; y: number; type: string; seq: number } | null = null;
  let recentMouse: string[] = [];
  /** What the content-security policy stopped. */
  const refused: string[] = [];
  document.addEventListener("securitypolicyviolation", (e) => refused.push(`${e.violatedDirective} ${e.blockedURI}`));
  let seq = 0;
  for (const type of ["mousemove", "pointerdown", "mousedown", "mouseup", "click", "auxclick", "dragstart", "dragover", "drop", "dragend"]) {
    document.addEventListener(type, (e) => {
      lastMouse = { x: (e as MouseEvent).clientX, y: (e as MouseEvent).clientY, type, seq: ++seq };
      if (type !== "mousemove" || recentMouse.at(-1)?.startsWith("mousemove") !== true) {
        const target = e.target as Element | null;
        const button = (e as MouseEvent).button;
        recentMouse.push(`${type} ${target?.tagName ?? ""}.${String(target?.getAttribute?.("class") ?? "").slice(0, 24)} prevented=${e.defaultPrevented}${e.isTrusted ? "" : " by-script"}${button ? ` button=${button}` : ""}`);
        recentMouse = recentMouse.slice(-14);
      }
    }, true);
  }
  // The last key with Cmd held, as the page gets it: what a layout really sends.
  let lastCommandKey: { key: string; code: string } | null = null;
  // On the window, in its capture phase: the app's Back and Forward stop the event there.
  window.addEventListener("keydown", (e) => {
    if (e.metaKey && e.key !== "Meta") lastCommandKey = { key: e.key, code: e.code };
  }, true);
  setInterval(() => {
    const editor = document.querySelector(".ProseMirror");
    const handle = document.querySelector(".milkdown-block-handle");
    void invoke("e2e_report", {
      report: {
        blocks: Array.from(editor?.children ?? []).map((el) => ({ text: el.textContent, rect: rect(el) })),
        handleShown: handle?.getAttribute("data-show") === "true",
        grip: rect(handle?.querySelectorAll(".operation-item")[1] ?? null),
        status: manager.getSnapshot().status?.state ?? null,
        lastMouse,
        images: Array.from(document.querySelectorAll<HTMLImageElement>(".ProseMirror img")).map((img) => ({
          src: img.getAttribute("src"),
          loaded: img.complete && img.naturalWidth > 0,
        })),
        lastCommandKey,
        refused,
        workers: performance.getEntriesByType("resource").map((e) => e.name).filter((name) => /worker/i.test(name)),
        recentMouse,
        ui: screen(manager, lastMouse),
      },
    });
  }, 150);
}
