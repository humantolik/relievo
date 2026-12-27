import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { pressed, shortcutName } from "../lib/shortcuts";
import type { Hue } from "../lib/iconHue";
import type { PageIcon } from "../lib/pagePreview";
import { joinablePages, type PageNode } from "../lib/pageTree";
import { toldApart } from "../lib/twins";
import { Folder, Plus, Refresh, RowArrow, Search, SidebarIcon, Sliders, Trash } from "./icons";
import { keepFocus } from "./keepFocus";
import { PageIconView } from "./PageIconView";
import { useRowDrag, type RowDragging, type RowLevel } from "./rowDrag";
import { SidebarEdge } from "./SidebarEdge";
import { ProposalsSign, waitingAt } from "./proposals/ProposalsSign";
import { useSlow } from "./useSlow";

/** What a row's "⋯" menu offers. A page: new subpage, rename, icon, duplicate,
 * move, its earlier versions, delete; a folder without a page: new page inside, join with a page next to
 * it that has no folder (gap 45), delete. */
export type RowAction = "newSubpage" | "rename" | "icon" | "duplicate" | "move" | "versions" | "join" | "delete";

export interface SidebarHandle {
  /** The keyboard goes to the open page's row, or where it was last; in "This
   * page", to the heading the page is at; in "Tasks", to the first. */
  focus(): void;
}

/** The heading the page is at, else the first row, else the list that waits for its rows. */
const focusContents = (panel: HTMLElement | null) =>
  (panel?.querySelector<HTMLElement>('[aria-current="location"]') ?? panel?.querySelector<HTMLElement>(".contents-row") ?? panel?.querySelector<HTMLElement>(".contents[tabindex]"))?.focus();

/** What the sidebar shows: the notebook's pages, what the open page holds, or the
 * notebook's open tasks. */
export type SidebarViewName = "pages" | "contents" | "tasks";

interface SidebarProps {
  ref?: Ref<SidebarHandle>;
  /** On screen, and over the page (a narrow window). */
  shown: boolean;
  over: boolean;
  onHide: () => void;
  view: SidebarViewName;
  onView: (view: SidebarViewName) => void;
  /** "This page" (SidebarContents.tsx); null with no page open. */
  contents: React.ReactNode | null;
  /** "Tasks" (SidebarTasks.tsx). */
  tasks: React.ReactNode;
  width: number | null;
  onWidth: (width: number | null) => void;
  workspaceName: string;
  tree: PageNode[];
  /** `tree` is the folder's: false until its first listing has answered. */
  listed: boolean;
  error: string | null;
  /** A one-off message about the last page operation. */
  note?: string | null;
  /** What stays true of the notebook until the person changes it: lines in
   * `.notebookignore` that do nothing (lib/ignoreNote.ts). */
  standing?: readonly string[];
  /** A page operation is under way with no dialog to say so. */
  working: boolean;
  activePath: string | null;
  expanded: ReadonlySet<string>;
  /** The workspace can't be changed (FORMAT "Version"): no page actions. */
  readOnly: boolean;
  onToggle: (id: string) => void;
  /** The pages' icons, by path. */
  icons: ReadonlyMap<string, PageIcon>;
  /** The hue of each section (a top-level row), by its id: its icon's. */
  hues: ReadonlyMap<string, Hue>;
  /** Opens a page; false when the open one has edits that can't be saved.
   * `toText`: the keyboard goes to its text. */
  onOpen: (pagePath: string, toText: boolean) => Promise<boolean>;
  /** Escape: the keyboard goes back to the page. */
  onLeave: () => void;
  /** A row to bring into view, once it is drawn. */
  show: string | null;
  onShown: () => void;
  onRefresh: () => void;
  /** Opens the search panel (⌘K). */
  onSearch: () => void;
  onChangeWorkspace: () => void;
  /** "+": a new top-level page. */
  onNewPage: () => void;
  /** `siblings`: the rows of the row's level. */
  onAction: (action: RowAction, node: PageNode, siblings: readonly PageNode[]) => void;
  /** A row was dragged to right before `before`, or last when that is null,
   * among the children of `parent` (the top level when that is null). */
  onReorder: (parent: PageNode | null, moved: PageNode, before: PageNode | null) => void;
  /** A page was dragged onto `target`, to go inside it (the top level: null). */
  onMoveInto: (moved: PageNode, target: PageNode | null) => void;
  onTrash: () => void;
  onSettings: () => void;
  /** What agents propose and waits for the person: how many, on which pages (with how
   * many each), and the way there. */
  waiting?: { count: number; pages: ReadonlyMap<string, readonly unknown[]>; onOpen: () => void };
}

interface MenuItem {
  action: RowAction;
  label: string;
  /** Its shortcut in the sidebar. */
  keys?: string;
}
const TRASH_KEYS = shortcutName("trash");

function menuItems(node: PageNode, siblings: readonly PageNode[]): MenuItem[] {
  if (node.pagePath === null) {
    return [
      { action: "newSubpage", label: "New page inside" },
      ...(joinablePages(siblings).length > 0 ? [{ action: "join" as const, label: "Join with a page…" }] : []),
      { action: "delete", label: "Move to Trash", keys: TRASH_KEYS },
    ];
  }
  return [
    { action: "newSubpage", label: "New subpage" },
    { action: "rename", label: "Rename…", keys: shortcutName("rename") },
    { action: "icon", label: "Icon…" },
    { action: "duplicate", label: "Duplicate", keys: shortcutName("duplicate") },
    { action: "move", label: "Move to…" },
    { action: "versions", label: "Earlier versions…" },
    { action: "delete", label: "Move to Trash", keys: TRASH_KEYS },
  ];
}

/** A row that shows, and the rows of its level. */
interface ShownRow {
  node: PageNode;
  parent: PageNode | null;
  siblings: readonly PageNode[];
}

/** The rows that show, from the top. */
function shownRows(nodes: readonly PageNode[], expanded: ReadonlySet<string>, parent: PageNode | null = null): ShownRow[] {
  return nodes.flatMap((node) => [{ node, parent, siblings: nodes }, ...(expanded.has(node.id) ? shownRows(node.children, expanded, node) : [])]);
}

interface MenuState {
  node: PageNode;
  /** The "⋯" button it opened from. */
  anchor: HTMLElement;
  /** What gets the focus back: the page, when the person was writing in it,
   * else the "⋯". */
  before: HTMLElement;
  /** The rows of its level. */
  siblings: readonly PageNode[];
}

export function Sidebar(props: SidebarProps) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  /** `sentAway`: with the mouse, or by leaving the window. The page gets the
   * focus back then too, but not the "⋯", where Space would open the menu again. */
  const closeMenu = useCallback((sentAway = false) => {
    const back = menu?.before.isConnected ? menu.before : menu?.anchor;
    if (!sentAway || back !== menu?.anchor) back?.focus({ preventScroll: true });
    setMenu(null);
  }, [menu]);
  const toggleMenu = (node: PageNode, anchor: HTMLElement, siblings: readonly PageNode[]) => {
    if (menu?.node.id === node.id) return closeMenu(true);
    const had = document.activeElement;
    setMenu({ node, anchor, siblings, before: had instanceof HTMLElement && had.closest(".editor-host") ? had : anchor });
  };
  const { readOnly, onReorder, onMoveInto, tree, expanded, activePath } = props;
  const treeElement = useRef<HTMLDivElement>(null);
  const dragging = useRowDrag(treeElement, tree, (level, moved, to) => {
    if ("before" in to) onReorder(level.parent, moved, to.before);
    else onMoveInto(moved, to.inside);
  });
  const { cancel: cancelDrag } = dragging;
  const slowListing = useSlow(!props.listed);
  // A workspace that turns read-only takes its menu and a drag under way away too.
  useEffect(() => {
    if (!readOnly) return;
    setMenu(null);
    cancelDrag();
  }, [readOnly, cancelDrag]);

  // The keyboard in the tree, as in any tree: one row has it, the arrows go from
  // row to row. The rows' buttons are for the mouse, and for VoiceOver.
  const rows = useMemo(() => shownRows(tree, expanded), [tree, expanded]);
  /** The row the keyboard is at, or was last. */
  const [at, setAt] = useState<string | null>(null);
  const has = (id: string | null) => id !== null && rows.some(({ node }) => node.id === id);
  const current = has(at) ? at : has(activePath) ? activePath : (rows[0]?.node.id ?? null);
  const rowElement = useCallback((id: string) => treeElement.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`) ?? null, []);
  const goTo = useCallback((id: string) => {
    const element = rowElement(id);
    // (All of the row, not only its first letters' edge.)
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest" });
  }, [rowElement]);
  const contentsElement = useRef<HTMLDivElement>(null);
  /** In the tree's place. ("This page" is of no page while none is open.) */
  const panel = props.view === "tasks" ? { name: "Tasks", shows: props.tasks } : props.view === "contents" && props.contents !== null ? { name: "This page", shows: props.contents } : null;
  useImperativeHandle(props.ref, () => ({ focus: () => panel ? focusContents(contentsElement.current) : (has(activePath) ? goTo(activePath!) : current !== null && goTo(current)) }));

  // The row an operation or a link leads to comes into view once it is drawn.
  const { show, onShown } = props;
  useLayoutEffect(() => {
    if (show === null) return;
    const element = rowElement(show);
    if (!element) return;
    element.scrollIntoView({ block: "nearest" });
    onShown();
  }, [show, rows, onShown, rowElement]);

  /** A row sent to the Trash by keyboard, and the one the keyboard goes to when
   * it is gone: the next, or the one before the last. */
  const leaving = useRef<{ id: string; next: string | null } | null>(null);
  useEffect(() => {
    const gone = leaving.current;
    if (!gone || has(gone.id) || document.activeElement !== document.body) return;
    leaving.current = null;
    if (gone.next !== null && has(gone.next)) goTo(gone.next);
  });

  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const id = target.closest<HTMLElement>("[data-row-id]")?.dataset.rowId;
    leaving.current = null;
    const index = rows.findIndex(({ node }) => node.id === id);
    if (index === -1 || e.nativeEvent.isComposing) return;
    const { node, parent, siblings } = rows[index];
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const run = (action: RowAction) => props.onAction(action, node, siblings);
    const go = (row: ShownRow | undefined) => row && goTo(row.node.id);
    const isOpen = expanded.has(node.id);
    let done = true;
    if (plain && e.key === "ArrowDown") go(rows[index + 1]);
    else if (plain && e.key === "ArrowUp") go(rows[index - 1]);
    else if (plain && e.key === "Home") go(rows[0]);
    else if (plain && e.key === "End") go(rows.at(-1));
    else if (plain && e.key === "ArrowRight") {
      if (node.children.length === 0) return e.preventDefault();
      if (isOpen) go(rows[index + 1]);
      else props.onToggle(node.id);
    } else if (plain && e.key === "ArrowLeft") {
      if (isOpen && node.children.length > 0) props.onToggle(node.id);
      else if (parent) goTo(parent.id);
    } else if (plain && e.key === "Escape") props.onLeave();
    else if (pressed(e.nativeEvent, "rename")) {
      if (node.pagePath !== null) run("rename");
    } else if (pressed(e.nativeEvent, "duplicate")) {
      if (node.pagePath !== null && !e.repeat) run("duplicate");
    } else if (pressed(e.nativeEvent, "trash")) {
      if (e.repeat) return e.preventDefault();
      const last = shownRows([node], expanded).length;
      leaving.current = { id: node.id, next: (rows[index + last] ?? rows[index - 1])?.node.id ?? null };
      run("delete");
    } else if (pressed(e.nativeEvent, "row-menu")) {
      const anchor = rowElement(node.id)?.querySelector<HTMLElement>(".row-menu");
      if (anchor) setMenu({ node, anchor, siblings, before: rowElement(node.id)! });
    } else if (target.dataset.rowId === undefined) return; // (Enter and Space on one of its buttons press that.)
    else if (plain && e.key === "Enter") {
      if (node.pagePath === null) props.onToggle(node.id);
      else void props.onOpen(node.pagePath, true);
    } else if (plain && e.key === " ") {
      if (node.pagePath === null) props.onToggle(node.id);
      else void props.onOpen(node.pagePath, false);
    } else done = false;
    if (!done) return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
    {/* (Hidden, it keeps its rows and how far they are scrolled.) */}
    <nav className={`sidebar${props.over ? " over" : ""}`} aria-label="Pages" hidden={!props.shown} onMouseDown={keepFocus}>
      <div className="sidebar-header">
        {/* Right where the page's own button was, which it covers. */}
        {props.over && (
          <button type="button" className="icon-button" aria-label="Hide sidebar" title={`Hide sidebar (${shortcutName("sidebar")})`} onClick={props.onHide}>
            <SidebarIcon />
          </button>
        )}
        <span className="workspace-name" title={props.workspaceName}>
          {props.workspaceName}
        </span>
        <button
          type="button"
          className="icon-button search-button"
          // The page keeps its caret, for Escape to go back to.
          onMouseDown={(e) => e.preventDefault()}
          onClick={props.onSearch}
          title={`Search (${shortcutName("search")})`}
          aria-label="Search"
        >
          <Search />
        </button>
        {!readOnly && (
          <button type="button" className="icon-button" onClick={props.onNewPage} title="New page" aria-label="New page">
            <Plus />
          </button>
        )}
        <button type="button" className="icon-button" onClick={props.onRefresh} title="Refresh" aria-label="Refresh">
          <Refresh />
        </button>
      </div>
      <div className="sidebar-views" role="group" aria-label="What the sidebar shows">
        <button type="button" aria-pressed={!panel} title={`The notebook's pages (${shortcutName("pages")})`} onClick={() => props.onView("pages")}>
          Pages
        </button>
        <button
          type="button"
          aria-pressed={panel?.name === "This page"}
          disabled={props.contents === null}
          title={`Headings, subpages and open tasks of this page (${shortcutName("contents")})`}
          onClick={() => props.onView("contents")}
        >
          This page
        </button>
        <button type="button" aria-pressed={panel?.name === "Tasks"} title={`The notebook's open tasks (${shortcutName("tasks")})`} onClick={() => props.onView("tasks")}>
          Tasks
        </button>
      </div>
      {/* Outside what scrolls, so it is seen wherever the rows are. */}
      <ErrorNote error={props.error} />
      <div
        className={`tree${dragging.drag?.to && "inside" in dragging.drag.to && dragging.drag.to.inside === null ? " drop-top" : ""}`}
        role="tree"
        hidden={panel !== null}
        aria-label="Pages"
        ref={treeElement}
        onKeyDown={onTreeKeyDown}
        onFocus={(e) => {
          const id = (e.target as HTMLElement).closest<HTMLElement>("[data-row-id]")?.dataset.rowId;
          if (id) setAt(id);
        }}
      >
        {!props.listed && slowListing && (
          <p className="sidebar-note" role="status">
            Looking for pages…
          </p>
        )}
        {props.tree.map((node) => (
          <TreeRow
            key={node.id}
            node={node}
            depth={0}
            level={{ parent: null, rows: props.tree }}
            dragging={dragging}
            menuFor={menu?.node.id ?? null}
            onMenu={toggleMenu}
            current={current}
            {...props}
          />
        ))}
      </div>
      {panel && (
        <div key={panel.name} ref={contentsElement} className="contents-panel" role="region" aria-label={panel.name}>
          {panel.shows}
        </div>
      )}
      {!props.error && props.standing && props.standing.length > 0 && (
        <div className="standing-notes" role="note">
          {props.standing.map((note) => (
            <p key={note} className="sidebar-note">
              {note}
            </p>
          ))}
        </div>
      )}
      <OperationNotes working={props.working} note={props.note} />
      {/* (Below what scrolls: no row moves when it comes.) */}
      {props.waiting && props.waiting.count > 0 && <ProposalsSign count={props.waiting.count} onOpen={props.waiting.onOpen} />}
      <div className="sidebar-footer">
        <div>
          <button type="button" className="link-button" onClick={props.onChangeWorkspace}>
            <Folder />
            Change folder…
          </button>
          {!readOnly && (
            <button type="button" className="link-button" onClick={props.onTrash}>
              <Trash />
              Trash…
            </button>
          )}
          <button type="button" className="icon-button" aria-label="Settings" title={`Settings (${shortcutName("settings")})`} onClick={props.onSettings}>
            <Sliders />
          </button>
        </div>
      </div>
      {menu && !readOnly && (
        <RowMenu
          node={menu.node}
          siblings={menu.siblings}
          anchor={menu.anchor}
          onClose={closeMenu}
          onLeft={() => setMenu(null)}
          onChoose={(action) => {
            // Before the action: a dialog it opens gives the focus back to what has it now.
            closeMenu();
            props.onAction(action, menu.node, menu.siblings);
          }}
        />
      )}
    </nav>
    {props.shown && !props.over && <SidebarEdge width={props.width} onWidth={props.onWidth} />}
    </>
  );
}

function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="sidebar-note error" role="alert">
      {error}
    </p>
  );
}

/** What the page operations say. */
function OperationNotes({ working, note }: { working: boolean; note?: string | null }) {
  const slow = useSlow(working);
  return (
    <>
      {working && slow && (
        <p className="sidebar-note working-note" role="status">
          Working…
        </p>
      )}
      {note && (
        <p className="sidebar-note ops-note" role="status">
          {note}
        </p>
      )}
    </>
  );
}

/** What the sidebar would say while it isn't on screen, in the window's corner:
 * a rename that failed mustn't fail in silence. (What stays true of the notebook,
 * `standing`, waits until the sidebar is back.) */
export function NotesWithoutSidebar({ error, note, working, onDismiss }: Pick<SidebarProps, "error" | "note" | "working"> & { onDismiss: () => void }) {
  return (
    <div className="corner-notes" onMouseDown={keepFocus}>
      <ErrorNote error={error} />
      <OperationNotes working={working} note={note} />
      {note && (
        <button type="button" className="icon-button" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
          ×
        </button>
      )}
    </div>
  );
}

interface TreeRowProps extends SidebarProps {
  node: PageNode;
  depth: number;
  /** The rows it can be dragged among. */
  level: RowLevel;
  dragging: RowDragging;
  /** The row whose menu is open. */
  menuFor: string | null;
  /** The row Tab stops at. */
  current: string | null;
  onMenu: (node: PageNode, anchor: HTMLElement, siblings: readonly PageNode[]) => void;
}

/** Where a dragged row would land: a line at this row's top, or below all of it
 * when it is the last of its level. */
function DropLine({ depth }: { depth: number }) {
  return <div className="drop-line" style={{ left: 8 + depth * 14 }} aria-hidden="true" />;
}

function TreeRow({ node, depth, level, dragging, menuFor, onMenu, current, ...props }: TreeRowProps) {
  const row = useRef<HTMLDivElement>(null);
  const hasChildren = node.children.length > 0;
  const isOpen = props.expanded.has(node.id);
  const isActive = node.pagePath !== null && node.pagePath === props.activePath;
  const menuOpen = menuFor === node.id;
  const waits = waitingAt(node, isOpen, props.waiting?.pages);
  const icon = node.pagePath === null ? undefined : props.icons.get(node.pagePath);
  const { drag, press } = dragging;
  const to = drag?.to ?? null;
  const before = to && "before" in to && drag!.parent === (level.parent?.id ?? null) ? to : null;
  const lineBefore = before?.before?.id === node.id;
  const lineAfter = before !== null && before.before === null && level.rows.at(-1)?.id === node.id;
  const takesIt = to !== null && "inside" in to && to.inside?.id === node.id;

  const open = async () => {
    if (node.pagePath === null) return props.onToggle(node.id);
    // The row has the keyboard then, for the arrows; not when the open page
    // stays: it is the one, or has edits that can't be saved.
    const had = document.activeElement;
    if (!isActive) row.current?.focus({ preventScroll: true });
    if (!(await props.onOpen(node.pagePath, false)) && document.activeElement === row.current && had instanceof HTMLElement) had.focus({ preventScroll: true });
  };
  const forTitle = {
    onClick: () => void open(),
    onMouseDown: props.readOnly ? undefined : (e: React.MouseEvent) => press(e, node, level),
  };

  return (
    // A section and what is in it have its hue, whichever page is open.
    <div className={depth === 0 ? "tree-item section" : "tree-item"} role="none" data-hue={depth === 0 ? (props.hues.get(node.id) ?? "none") : undefined}>
      {lineBefore && <DropLine depth={depth} />}
      <div
        ref={row}
        className={`tree-row${isActive ? " active" : ""}${menuOpen ? " menu-open" : ""}${drag?.id === node.id ? " dragged" : ""}${takesIt ? " drop-inside" : ""}`}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={hasChildren ? isOpen : undefined}
        aria-selected={isActive}
        aria-label={waits === null ? toldApart(node) : `${toldApart(node)}, ${waits.said}`}
        tabIndex={current === node.id ? 0 : -1}
        data-row-id={node.id}
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        <button
          type="button"
          className={`disclosure${hasChildren ? "" : " empty"}`}
          onClick={() => hasChildren && props.onToggle(node.id)}
          tabIndex={-1}
          aria-label={hasChildren ? (isOpen ? "Collapse" : "Expand") : undefined}
          aria-hidden={hasChildren ? undefined : true}
        >
          {hasChildren && <RowArrow className={isOpen ? "open" : undefined} />}
        </button>
        {waits && <span className={`row-waits${waits.here ? "" : " inside"}`} title={waits.said} aria-hidden="true" />}
        {depth === 0 && <span className="section-sign" aria-hidden="true" {...forTitle} />}
        {icon && (
          <span className="row-icon" aria-hidden="true" {...forTitle}>
            <PageIconView icon={icon} />
          </span>
        )}
        <button
          type="button"
          className={`row-title${node.pagePath ? "" : " folder"}`}
          tabIndex={-1}
          {...forTitle}
          title={node.pagePath ?? node.folderPath ?? node.title}
        >
          {node.title}
        </button>
        {node.mark && (
          <span className="twin-mark" aria-hidden="true">
            {node.mark}
          </span>
        )}
        {!props.readOnly && (
          <button
            type="button"
            className="row-menu"
            tabIndex={-1}
            aria-label={`Actions for ${toldApart(node)}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={
              node.pagePath
                ? "New subpage, rename, icon, duplicate, move, earlier versions, Trash"
                : joinablePages(level.rows).length > 0
                  ? "New page inside, join with a page, Trash"
                  : "New page inside, Trash"
            }
            onClick={(e) => onMenu(node, e.currentTarget, level.rows)}
          >
            ⋯
          </button>
        )}
      </div>
      {hasChildren && isOpen && (
        <div className="tree-inside" role="none">
          {node.children.map((child) => (
            <TreeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              level={{ parent: node, rows: node.children }}
              dragging={dragging}
              menuFor={menuFor}
              onMenu={onMenu}
              current={current}
              {...props}
            />
          ))}
        </div>
      )}
      {lineAfter && <DropLine depth={depth} />}
    </div>
  );
}

interface RowMenuProps {
  node: PageNode;
  siblings: readonly PageNode[];
  anchor: HTMLElement;
  onClose: (sentAway?: boolean) => void;
  /** The keyboard is elsewhere already, and stays there. */
  onLeft: () => void;
  onChoose: (action: RowAction) => void;
}

/** A row's menu, under its "⋯" button. Arrow keys move, Enter chooses,
 * Escape or a click elsewhere closes it. */
function RowMenu({ node, siblings, anchor, onClose, onLeft, onChoose }: RowMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const items = menuItems(node, siblings);
  const wentElsewhere = useRef(onLeft);
  useEffect(() => {
    wentElsewhere.current = onLeft;
  });

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      // The "⋯" button toggles the menu itself.
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose(true);
    };
    const onBlur = () => onClose(true);
    // The keyboard went on without a click, as to a page the search found. The
    // search itself comes over the menu, and Escape goes back into it.
    const onFocus = ({ target }: FocusEvent) => {
      if (target instanceof Element && !ref.current?.contains(target) && !anchor.contains(target) && !target.closest('[aria-modal="true"]')) wentElsewhere.current();
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [anchor, onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLElement>("button") ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      buttons[(at + step + buttons.length) % buttons.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      buttons[e.key === "Home" ? 0 : buttons.length - 1]?.focus();
    } else if (e.key === "Tab") {
      onClose();
    }
  };

  // Under the button, kept inside the window.
  const box = anchor.getBoundingClientRect();
  const left = Math.max(4, Math.min(box.left, window.innerWidth - 190));
  const top = Math.min(box.bottom + 2, window.innerHeight - (items.length * 30 + 12));

  return (
    <div ref={ref} className="row-menu-popup" role="menu" aria-label={`Actions for ${toldApart(node)}`} style={{ left, top }} onKeyDown={onKeyDown}>
      {items.map((item) => (
        <button
          key={item.action}
          type="button"
          role="menuitem"
          className={item.action === "delete" ? "danger" : undefined}
          aria-label={item.label}
          // Drawn after the name (styles.css).
          data-keys={item.keys}
          onClick={() => onChoose(item.action)}
          // One row is chosen: the pointer takes the keyboard's place.
          onPointerMove={(e) => e.currentTarget !== document.activeElement && e.currentTarget.focus({ preventScroll: true })}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
