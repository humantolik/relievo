// Find on the open page (⌘F), as in Safari: what is typed is found and marked
// at once, Enter or ⌘G goes to the next match, Shift with either to the previous
// one. Escape closes it with the match it was at selected, or, with nothing
// found, back where the person was. What is found and marked: editor/pageFind.ts.
//
// ⌥⌘F, or the button beside the field, adds a second line: what to put there instead
// (editor/pageReplace.ts). Enter replaces the match it is at and goes on, ⌘Enter all of
// them; ⌘Z here takes that back, for the keyboard is still in the bar.

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from "react";
import { isMac, pressed, shortcutName } from "../lib/shortcuts";
import type { PageManager } from "../editor/pageManager";
import type { FindState } from "../editor/pageFind";
import { ChevronDown, ChevronUp, Swap } from "./icons";
import { keepFocus } from "./keepFocus";
import { rememberWhere } from "./whereYouAre";
import "./SearchPanel.css";

export interface FindBarHandle {
  /** ⌘F again: the field, all of it selected. */
  focus(): void;
  /** ⌘G and ⇧⌘G. */
  step(direction: 1 | -1): void;
  /** ⌥⌘F: with what to put there instead. */
  replace(): void;
}

interface FindBarProps {
  manager: PageManager;
  /** The open page's session is ready (a page read again is a new one). */
  ready: boolean;
  /** What was looked for last time: it is there, selected. */
  last: string;
  onTyped: (typed: string) => void;
  /** It opens with the second line, and what was put there last time. */
  replacing?: boolean;
  lastPut?: string;
  onPut?: (text: string) => void;
  /** The page can be changed. */
  canReplace?: boolean;
  onClose: () => void;
  ref?: Ref<FindBarHandle>;
}

const NONE: FindState = { count: 0, current: -1 };

/** The bar's place from the window's top, and what is left between it and what is
 * said about the page. */
const TOP = 10;

/** How far down the bar goes to leave uncovered what is said about the page,
 * which stays at the pane's top while the page is scrolled (EditorPane.tsx). */
function usePlace(bar: RefObject<HTMLElement | null>): number {
  const [top, setTop] = useState(TOP);
  useLayoutEffect(() => {
    const said = document.querySelector(".page-messages");
    const pane = said?.closest(".editor-pane");
    if (!said || !pane) return;
    const place = () => {
      const { top: from, bottom, height } = said.getBoundingClientRect();
      const inTheWay = height > 0 && from < TOP + (bar.current?.offsetHeight ?? 0) + TOP;
      setTop(inTheWay ? Math.max(TOP, bottom + TOP) : TOP);
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(said);
    pane.addEventListener("scroll", place, { passive: true });
    return () => {
      size.disconnect();
      pane.removeEventListener("scroll", place);
    };
  }, [bar]);
  return top;
}

const plural = (n: number, one: string, more: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;

export function FindBar({ manager, ready, last, onTyped, replacing: asked = false, lastPut = "", onPut, canReplace = false, onClose, ref }: FindBarProps) {
  const bar = useRef<HTMLDivElement>(null);
  const top = usePlace(bar);
  const field = useRef<HTMLInputElement>(null);
  const putField = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(last);
  const [state, setState] = useState<FindState>(NONE);
  const [wantsReplace, setReplacing] = useState(asked);
  const replacing = wantsReplace && canReplace;
  const [put, setPut] = useState(lastPut);
  /** What the last press of Replace or All did. */
  const [did, setDid] = useState<{ done: number; left: number; all: boolean } | null>(null);
  /** How many of them ⌘Z here can take back, and ⇧⌘Z bring again. */
  const steps = useRef(0);
  const back = useRef(0);
  const session = manager.session;
  const goBack = useRef<(() => void) | null>(null);

  // Before the field takes the keyboard.
  useEffect(() => {
    goBack.current ??= rememberWhere(manager.session?.view ?? null);
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, [manager]);

  const typedNow = useRef(typed);
  useEffect(() => {
    typedNow.current = typed;
  }, [typed]);
  // What is to be replaced is only what was typed, letter for letter.
  const exactly = useRef(replacing);
  useEffect(() => {
    if (exactly.current === replacing) return;
    exactly.current = replacing;
    if (session && typedNow.current) setState(session.finder.search(typedNow.current, replacing));
  }, [session, replacing]);
  useEffect(() => {
    if (!session || !ready) return;
    const { finder } = session;
    // (The page changed by other hands: what was done here isn't the news any more.)
    finder.onChange((now) => {
      setDid(null);
      setState(now);
    });
    finder.begin();
    setState(typedNow.current ? finder.search(typedNow.current, exactly.current) : NONE);
    return () => {
      finder.onChange(null);
      finder.clear();
    };
  }, [session, ready]);

  const step = useCallback(
    (direction: 1 | -1) => {
      setDid(null);
      if (session) setState(session.finder.step(direction));
    },
    [session],
  );
  const replace = (all: boolean) => {
    const done = typed.trim() === "" ? null : session?.replace(typed, put, all);
    if (!session || !done || done.done + done.left === 0) return;
    if (done.done > 0) [steps.current, back.current] = [steps.current + 1, 0];
    setDid({ ...done, all });
    setState(session.finder.state);
  };
  const takeBack = (way: "undo" | "redo") => {
    if (!session?.[way]()) return;
    const by = way === "undo" ? 1 : -1;
    [steps.current, back.current] = [steps.current - by, back.current + by];
    setDid(null);
    setState(session.finder.search(typed, exactly.current));
  };
  const close = () => {
    const selected = session?.finder.end() ?? false;
    if (!selected) goBack.current?.();
    onClose();
  };

  useImperativeHandle(ref, () => ({
    focus: () => {
      field.current?.focus();
      field.current?.select();
    },
    step,
    replace: () => {
      setReplacing(true);
      field.current?.focus();
      field.current?.select();
    },
  }));

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Enter" && e.target === field.current) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === "Enter" && e.target === putField.current) {
      e.preventDefault();
      replace(e.metaKey || e.ctrlKey);
    } else if (steps.current > 0 && pressed(e.nativeEvent, "undo")) {
      e.preventDefault();
      e.stopPropagation();
      takeBack("undo");
    } else if (back.current > 0 && pressed(e.nativeEvent, "redo")) {
      e.preventDefault();
      e.stopPropagation();
      takeBack("redo");
    }
  };

  const told = typed.trim() === "" ? "" : did?.all && did.done > 0 ? `${did.done.toLocaleString("en-US")} replaced` : state.count === 0 ? "Not found" : `${state.current + 1} of ${state.count.toLocaleString("en-US")}`;
  return (
    <div ref={bar} style={{ top }} className="find-bar" role="search" aria-label="Find on this page" onKeyDown={onKeyDown} onMouseDown={keepFocus}>
      <div className="find-line">
        <input
          ref={field}
          type="text"
          aria-label="Find on this page"
          placeholder="Find on this page"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={typed}
          onChange={(e) => {
            steps.current = back.current = 0;
            setDid(null);
            setTyped(e.target.value);
            onTyped(e.target.value);
            if (session) setState(session.finder.search(e.target.value, replacing));
          }}
        />
        {canReplace && (
          <button type="button" aria-label="Replace" aria-expanded={replacing} title={`Replace… (${shortcutName("replace")})`} onClick={() => setReplacing(!replacing)}>
            <Swap />
          </button>
        )}
        <span className="find-count" role="status">
          {told}
        </span>
        <button type="button" aria-label="Previous match" title={`Previous (${shortcutName("previous")})`} disabled={state.count === 0} onClick={() => step(-1)}>
          <ChevronUp />
        </button>
        <button type="button" aria-label="Next match" title={`Next (${shortcutName("next")})`} disabled={state.count === 0} onClick={() => step(1)}>
          <ChevronDown />
        </button>
        <button type="button" className="find-done" onClick={close}>
          Done
        </button>
      </div>
      {replacing && (
        <div className="find-line">
          <input
            ref={putField}
            type="text"
            aria-label="Replace with"
            placeholder="Replace with"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={put}
            onChange={(e) => {
              steps.current = back.current = 0;
              setPut(e.target.value);
              onPut?.(e.target.value);
            }}
          />
          <button type="button" disabled={state.count === 0} title="Replace this one and go to the next (Enter)" onClick={() => replace(false)}>
            Replace
          </button>
          <button type="button" aria-label="Replace all" disabled={state.count === 0} title={`Replace all of them (${isMac() ? "⌘↩" : "Ctrl+Enter"})`} onClick={() => replace(true)}>
            All
          </button>
        </div>
      )}
      {replacing && did && did.left > 0 && (
        <p className="find-left" role="status">
          {plural(did.left, "is", "are")} left as {did.left === 1 ? "it was" : "they were"}: a link or a page’s name would be lost.
        </p>
      )}
    </div>
  );
}
