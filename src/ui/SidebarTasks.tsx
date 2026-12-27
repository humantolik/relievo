import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NO_CONTENTS, stillOpen, type PageContents } from "../editor/pageContents";
import type { PageManager } from "../editor/pageManager";
import { describeError, openTasks, type AllTasks } from "../lib/api";
import type { OpenTask } from "../lib/pageFacts";
import { fileNameOf } from "../lib/pageTitle";
import { pageNode, type PageNode } from "../lib/pageTree";
import { pressed } from "../lib/shortcuts";
import { listKeys } from "./listKeys";
import "./SidebarContents.css";

/** The most tasks listed. */
const MOST_TASKS = 200;
/** A click on the same box sooner than this is the second of a double one. */
const DOUBLE_MS = 500;

/** A task as it is listed. */
interface Row {
  /** Its place: in the document of the open page, else the line of the file. */
  at: number;
  text: string;
  mark: string;
}
interface Group {
  path: string;
  /** Of the text its tasks were read from. Null: it is the open page, and they are the
   * editor's. */
  hash: string | null;
  tasks: readonly Row[];
}
/** The list as it was when a box in it was clicked: it stays so until the person leaves
 * it, so nothing moves under the pointer. */
interface Held {
  page: string | null;
  groups: readonly Group[];
  /** What the open page held after the last click, and the document that was: other
   * contents since are news. */
  contents: PageContents;
  doc: ProseNode | null;
  /** What is in the boxes that were clicked, by `keyOf`. */
  marks: ReadonlyMap<string, string>;
}

const keyOf = (group: Group, row: Row) => `${row.at} ${group.path}`;
const nobody = () => () => {};
const nothing = () => NO_CONTENTS;

interface SidebarTasksProps {
  manager: PageManager;
  tree: PageNode[];
  /** Whether the sidebar is seen. */
  shown: boolean;
  /** The open page, and whether all of it is saved. */
  page: string | null;
  saved: boolean;
  readOnly: boolean;
  /** How many times the notebook was listed. */
  listings: number;
  onOpen: (page: string) => void;
  /** To a task on a page, the `nth` listed of it: `go` goes there on the open one. */
  onTask: (page: string, task: OpenTask, nth: number, go: (() => void) | null) => void;
  /** Nothing was ticked: the page has changed since, or `why`. */
  onRefused: (page: string, why: string | null) => void;
  /** Escape. */
  onLeave: () => void;
}

/** The sidebar's "Tasks": every open task of the notebook under its page, the open
 * page's first, then those of the pages changed last; a click goes there. The open
 * page's are those of the editor. The others are asked for when it is shown, when the
 * open page is saved and when the notebook is listed. */
export function SidebarTasks({ manager, tree, shown, page, saved, readOnly, listings, onOpen, onTask, onRefused, onLeave }: SidebarTasksProps) {
  /** null: not known yet. */
  const [found, setFound] = useState<(AllTasks & { problem: string | null }) | null>(null);
  const contents = useSyncExternalStore(shown ? manager.subscribeContents : nobody, shown ? manager.getContents : nothing);
  const [kept, setHeld] = useState<Held | null>(null);
  const held = kept && shown && kept.page === page ? kept : null;
  /** Whether the open page is as it was then; if it isn't, its rows are what it has now. */
  const isSame = held !== null && held.contents === contents;
  // (Another page was opened: it isn't held again when this one is.)
  useEffect(() => setHeld((held) => (held?.page === page ? held : null)), [page]);
  const list = useRef<HTMLDivElement>(null);
  const rows = () => Array.from(list.current?.querySelectorAll<HTMLElement>('button:not([role="checkbox"])') ?? []);

  // The person has left the list: it is as it is now, once what they clicked is written
  // and the list has been asked for since.
  const isLeft = useRef(false);
  /** How many ticks wait to be written. */
  const waiting = useRef(0);
  const asking = useRef({ busy: false, again: false });
  const letGo = useCallback(() => {
    if (isLeft.current && waiting.current === 0 && !asking.current.busy) setHeld(null);
  }, []);
  // One at a time, so no late answer replaces a newer one.
  const look = useCallback(async () => {
    const now = asking.current;
    now.again = now.busy;
    if (now.busy) return;
    now.busy = true;
    do {
      now.again = false;
      // (Also those asked for before this list was shown again.)
      await manager.ticksWritten();
      const answer = await openTasks(manager.getSnapshot().path, manager.unsavedPage()).then(
        (all) => ({ ...all, problem: null }),
        (e) => ({ pages: [], unread: 0, problem: describeError(e) }),
      );
      setFound(answer);
    } while (now.again);
    now.busy = false;
    letGo();
  }, [manager, letGo]);
  const asked = useRef("");
  useEffect(() => {
    const why = JSON.stringify([page, listings]);
    // (Typed in since: it is asked again when that is saved.)
    if (!shown || (!saved && asked.current === why)) return;
    asked.current = why;
    void look();
  }, [shown, page, saved, listings, look]);

  const here = page !== null && contents.page === page;
  const now: readonly Group[] =
    found === null
      ? []
      : [
          ...(here ? [{ path: page, hash: null, tasks: stillOpen(contents.tasks).map(({ pos, text, mark }) => ({ at: pos, text, mark })) }] : []),
          ...found.pages.filter(({ path }) => !here || path !== page).map(({ path, hash, tasks }) => ({ path, hash, tasks: tasks.map(({ line, text, mark }) => ({ at: line, text, mark })) })),
        ].filter(({ tasks }) => tasks.length > 0);
  const groups = !held ? now : isSame ? held.groups : [...now.filter(({ hash }) => hash === null), ...held.groups.filter(({ hash, path }) => hash !== null && !(here && path === page))];
  const markOf = (group: Group, row: Row) => (held && (isSame || group.hash !== null) ? held.marks.get(keyOf(group, row)) : undefined) ?? row.mark;
  /** The document the open page's rows are places in. */
  const docNow = () => (held && isSame ? held.doc : manager.contentsDoc);

  // ⌘3 gives the list the keyboard before its rows are there, and a row that had it
  // may be gone.
  const had = rows().indexOf(document.activeElement as HTMLElement);
  /** On the way to a task's page: it is to have the keyboard, not the list. */
  const going = useRef(false);
  useLayoutEffect(() => {
    if (going.current) return;
    if (document.activeElement === list.current) list.current?.querySelector<HTMLElement>(".contents-row")?.focus();
    else if (had >= 0 && document.activeElement === document.body) (rows()[had] ?? rows().at(-1) ?? list.current)?.focus();
  });

  /** The pointer or the keyboard left: once neither is here, the list is let go. */
  const left = (focus: Element | null, pointer: boolean) => {
    if (pointer || list.current?.contains(focus)) return;
    isLeft.current = true;
    letGo();
  };
  /** By page, the hashes of its text as it was listed and as the ticks from here left it:
   * they differ in what is in boxes, so a task is on the same line in all of them. */
  const texts = useRef(new Map<string, Set<string>>());
  const refuse = (path: string, why: string | null) => {
    setHeld(null);
    onRefused(path, why);
    void look();
  };
  const last = useRef({ key: "", time: 0 });
  /** A click on a box. It shows at once. */
  const tick = (group: Group, row: Row) => {
    const key = keyOf(group, row);
    if (readOnly || (last.current.key === key && performance.now() - last.current.time < DOUBLE_MS)) return;
    last.current = { key, time: performance.now() };
    const mark = markOf(group, row);
    const to = mark === "x" ? row.mark : "x";
    const doc = docNow();
    const marks = new Map(groups.flatMap((each) => each.tasks.map((its) => [keyOf(each, its), markOf(each, its)])));
    const hold = (now: Pick<Held, "contents" | "doc">) => setHeld({ page, groups, ...now, marks: marks.set(key, to) });
    const { path, hash } = group;
    if (hash === null) {
      const done = doc && manager.markHere(doc, row.at, to);
      if (!done) refuse(path, null);
      // (Its other rows aren't where they were: they are read anew.)
      else if (done.moved) setHeld(held && { ...held, contents: NO_CONTENTS });
      else hold({ contents: manager.getContents(), doc: manager.contentsDoc });
      return;
    }
    hold({ contents, doc });
    let known = texts.current.get(path);
    if (!known?.has(hash)) texts.current.set(path, (known = new Set([hash])));
    waiting.current++;
    let why: string | null = null;
    void manager
      .markTask(path, known, { line: row.at, text: row.text, mark }, to)
      .catch((e) => ((why = describeError(e)), false))
      .then((done) => {
        waiting.current--;
        if (!done) refuse(path, why);
        else if (waiting.current === 0) void look();
      });
  };

  const all = groups.reduce((sum, { tasks }) => sum + tasks.length, 0);
  let room = MOST_TASKS;
  const listed = groups.flatMap((group) => {
    const tasks = group.tasks.slice(0, room);
    room -= tasks.length;
    return tasks.length > 0 ? [{ group, title: pageNode(tree, group.path)?.title ?? fileNameOf(group.path), tasks }] : [];
  });
  return (
    <div
      ref={list}
      className="contents"
      tabIndex={-1}
      onKeyDown={(e) => listKeys(e, list.current, onLeave)}
      onFocus={() => (going.current = isLeft.current = false)}
      onPointerEnter={() => (isLeft.current = false)}
      onPointerLeave={() => left(document.activeElement, false)}
      onBlur={(e) => left(e.relatedTarget, list.current?.matches(":hover") ?? false)}
    >
      {listed.map(({ group, title, tasks }) => (
        <section key={group.path}>
          <h2>
            <button type="button" className="contents-page" title={group.path} onClick={() => onOpen(group.path)}>
              {title}
            </button>
          </h2>
          <ul aria-label={title}>
            {tasks.map((row, nth) => {
              const mark = markOf(group, row);
              return (
                <li key={row.at} className="contents-task">
                  {/* (By the keys it is ⌘↩ on the row, as in the page. The open page's aren't
                      known by their places before it is drawn.) */}
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={mark === "/" ? "mixed" : mark === "x"}
                    aria-label={row.text}
                    tabIndex={-1}
                    disabled={readOnly || (group.path === page && group.hash !== null)}
                    onClick={() => tick(group, row)}
                  />
                  <button
                    type="button"
                    className="contents-row"
                    title={row.text}
                    onClick={() => {
                      going.current = true;
                      const doc = docNow();
                      onTask(group.path, { line: row.at, text: row.text, mark: row.mark }, nth, group.hash === null && doc ? () => manager.goToTask(doc, row.at) : null);
                    }}
                    onKeyDown={(e) => {
                      if (!pressed(e.nativeEvent, "tick")) return;
                      e.preventDefault();
                      e.stopPropagation();
                      // (Held down, it is one press.)
                      if (!e.repeat) tick(group, row);
                    }}
                  >
                    {row.text}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {found && all === 0 && <p className="sidebar-note">{found.problem === null ? "No open tasks" : `The tasks couldn't be listed. ${found.problem}`}</p>}
      {all > MOST_TASKS && <p className="sidebar-note">and {all - MOST_TASKS} more</p>}
      {found !== null && found.unread > 0 && <p className="sidebar-note">{found.unread === 1 ? "1 page" : `${found.unread} pages`} can’t be read</p>}
    </div>
  );
}
