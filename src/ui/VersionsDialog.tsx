// The earlier versions of the open page (docs/history.md): the moments on the
// left, what differs from the page now on the right, and taking back all of a
// version, one part of it, or its properties. Looking changes nothing.

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PageManager } from "../editor/pageManager";
import type { VersionDifference } from "../editor/pageSession";
import { blocksOfPart, textOf, type Around, type VersionPart, type VersionRow } from "../editor/versionParts";
import { drawBlocks, drawPart, type PictureUrl } from "../editor/versionView";
import { describeError, isFsError, pageHistory, readVersion, type PageHistory, type PageVersion } from "../lib/api";
import { yamlOf } from "../lib/properties";
import { textToday } from "../lib/versionText";
import { Dialog } from "./Dialogs";
import { versionTime } from "./versionTime";
import "./versions.css";

interface VersionsDialogProps {
  manager: PageManager;
  /** The page's display title. */
  title: string;
  /** There when none is kept, at the person's own no: keeps them from now on. */
  onKeep?: () => Promise<unknown>;
  onClose: () => void;
  /** All of a version was taken back: says so on the page. */
  onTakenBack: (note: string) => void;
}

/** What is said of a part, and what its button does with it. */
const KINDS = {
  gone: { label: "Deleted since then", button: "Bring back" },
  new: { label: "Added since then", button: "Take out" },
  changed: { label: "Changed since then", button: "Change back" },
} as const;
/** Nothing, or the empty lines that deleting a paragraph's text leaves. */
const isNothing = (blocks: VersionPart["was"]) => blocks.every((block) => block.isTextblock && block.childCount === 0);
const kindOf = ({ was, is }: VersionPart): keyof typeof KINDS => {
  if (was.length > 0 && isNothing(is)) return "gone";
  return is.length > 0 && isNothing(was) ? "new" : "changed";
};

/** The version shown first: the last one that isn't the page itself. */
const first = ({ versions }: PageHistory) => versions.find((v) => !v.same)?.id ?? null;

/** An option's id: one word, or VoiceOver finds nothing by it. */
const optionId = (list: string, version: PageVersion) => `${list}-${version.id.replace(/\s/g, "_")}`;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Holds an element made outside React. */
function Drawn({ element, className }: { element: HTMLElement; className: string }) {
  const host = useRef<HTMLDivElement>(null);
  // (Before it is painted, or every other moment picked would blink.)
  useLayoutEffect(() => host.current?.replaceChildren(element), [element]);
  return (
    // The page's own classes: its styles are the versions' styles.
    <div className={`milkdown version-page ${className}`}>
      <div className="ProseMirror" ref={host} />
    </div>
  );
}

export function VersionsDialog({ manager, title, onKeep, onClose, onTakenBack }: VersionsDialogProps) {
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const { path, readOnly } = snapshot;
  const page = manager.session?.view?.state.doc ?? null;
  const [history, setHistory] = useState<PageHistory | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  /** The picked version's text, with its links and name as they'd be today. */
  const [text, setText] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the last button did; `undo`: it can be taken back here. */
  const [said, setSaid] = useState<{ text: string; undo: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const id = useId();

  // The page moved or closed under it.
  useEffect(() => {
    if (path === null) onClose();
  }, [path, onClose]);

  // Listed again whenever the page changes: that makes versions too.
  useEffect(() => {
    if (path === null) return;
    let current = true;
    void (async () => {
      try {
        // (What is typed is a part of the page now, and saved.)
        await manager.flushAll();
        const found = await pageHistory(path);
        if (!current) return;
        setHistory(found);
        setError(null);
        setPicked((picked) => (found.versions.some((v) => v.id === picked) ? picked : first(found)));
      } catch (e) {
        if (current) setError(describeError(e));
      }
    })();
    return () => {
      current = false;
    };
  }, [manager, path, page]);

  const version = history?.versions.find((v) => v.id === picked) ?? null;
  useEffect(() => {
    if (!version || !history || path === null) return;
    let current = true;
    void readVersion(path, version.id).then(
      ({ text }) => {
        if (!current) return;
        setText({ id: version.id, text: textToday(text, path, version.at, history.moves, manager.index, manager.getSnapshot().frontmatter) });
        setError(null);
      },
      (e) => {
        if (!current) return;
        // Cleaned away, or its file took a newer moment: the list says what is there.
        if (isFsError(e) && e.kind === "notFound") void pageHistory(path).then((found) => current && (setHistory(found), setPicked(first(found))));
        else setError(isFsError(e) && e.kind === "notUtf8" ? "This version isn't text, so it can't be shown." : describeError(e));
      },
    );
    return () => {
      current = false;
    };
    // (By what the version is, not by the list it came with.)
  }, [manager, path, version?.id, history, snapshot.frontmatter]);

  // `page` and the frontmatter: what it is compared with.
  const difference = useMemo(
    () => (text && text.id === picked ? (manager.session?.compareWith(text.text) ?? null) : null),
    [manager, text, picked, page, snapshot.frontmatter],
  );

  // The dialog opens before its moments are known: they get the keyboard then.
  const listed = history !== null;
  useEffect(() => {
    if (listed) list.current?.focus();
  }, [listed]);

  const pick = useCallback((id: string) => {
    setPicked(id);
    setSaid(null);
  }, []);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [picked]);

  const take = async (what: "all" | "properties" | VersionPart, done: string) => {
    if (!difference || !version || busy) return;
    setBusy(true);
    setSaid(null);
    const taken = (await manager.session?.takeBack(difference, what)) ?? null;
    setBusy(false);
    const why = taken?.notKept ? `It couldn't be kept as a version: ${taken.notKept}${/[.!?]$/.test(taken.notKept) ? "" : "."}` : null;
    if (taken && what === "all") {
      const kept = why ? `⌘Z brings back what was here. ${why}` : "⌘Z brings back what was here, and it is kept among the earlier versions too.";
      onTakenBack(`The page is as it was ${lowered(versionTime(version.at))}. ${kept}`);
      onClose();
    } else if (taken) {
      setSaid({ text: why ? `${done} What was here is only in Undo. ${why}` : done, undo: true });
      region.current?.focus();
    } else {
      const asked = manager.getSnapshot().status?.state === "conflict";
      setSaid({ text: asked ? "Nothing was taken back: the page has a question to answer first." : "Nothing was taken back: the page has changed meanwhile. This is what differs now.", undo: false });
    }
  };

  const undo = () => {
    if (manager.session?.undo()) setSaid({ text: "Undone.", undo: false });
  };

  // On the document: the button that had the focus goes with its part.
  const undoes = useRef<(() => void) | null>(null);
  useEffect(() => {
    undoes.current = said?.undo ? undo : null;
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.code !== "KeyZ") return;
      e.preventDefault();
      undoes.current?.();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // One that is what the page holds now isn't offered, unless it is the one
  // looked at: all of it was just taken back, and it doesn't vanish for that.
  const versions = (history?.versions ?? []).filter((v) => !v.same || v.id === picked);
  const onListKey = (e: React.KeyboardEvent) => {
    const at = versions.findIndex((v) => v.id === picked);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: versions.length - 1 }[e.key];
    if (to === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const next = versions[Math.max(0, Math.min(versions.length - 1, to))];
    if (next) pick(next.id);
  };

  const places = difference ? difference.rows.filter((row) => row.kind === "part").length + (difference.properties ? 1 : 0) : 0;
  return (
    <Dialog title={`Earlier versions of “${title}”`} onCancel={onClose} busy={busy} className="versions-dialog">
      <div className="versions">
        {versions.length > 0 && (
          <div
            ref={list}
            className="version-list"
            role="listbox"
            aria-label="Moments"
            tabIndex={0}
            aria-activedescendant={version ? optionId(id, version) : undefined}
            onKeyDown={onListKey}
          >
            {versions.map((v) => (
              <Moment key={v.id} id={optionId(id, v)} version={v} selected={v.id === picked} onPick={pick} />
            ))}
          </div>
        )}
        <div className="version-side">
          {error && (
            <p className="dialog-error" role="alert">
              {error}
            </p>
          )}
          {onKeep && (
            <div className="versions-not-kept">
              <p className="dialog-text">Earlier versions aren't kept in this notebook: you said no to the hidden folder they go into, .notebook-app.</p>
              <button type="button" onClick={() => void onKeep()}>
                Keep them from now on
              </button>
            </div>
          )}
          {history && !onKeep && versions.length === 0 && (
            <p className="dialog-text muted">
              There is no earlier version of this page yet. One is kept before you first change the page, while you write, and before another program's change takes the place of what you see here.
            </p>
          )}
          {difference && version && (
            <>
              <p className="version-summary" role="status">
                {places === 0
                  ? "The page is the same now as it was then."
                  : `${count(places, "place differs", "places differ")} from the page as it is now.`}
              </p>
              <div ref={region} className="version-difference" tabIndex={0} role="region" aria-label={`What differs from ${versionTime(version.at)}`} key={version.id}>
                <Difference difference={difference} pictureUrl={manager.session!.pictureUrl} readOnly={readOnly} busy={busy} onTake={(what, done) => void take(what, done)} />
              </div>
            </>
          )}
        </div>
      </div>
      <div className="dialog-actions versions-actions">
        <p className="version-said" role="status">
          {said?.text}
          {said?.undo && (
            <button type="button" onClick={undo} title="Undo (⌘Z)">
              Undo
            </button>
          )}
        </p>
        <button type="button" onClick={onClose}>
          Done
        </button>
        {!readOnly && places > 0 && (
          <button type="button" className="primary" disabled={busy} onClick={() => void take("all", "")}>
            Take back this version
          </button>
        )}
      </div>
    </Dialog>
  );
}

/** A moment inside a sentence: "today 14:05", but "Monday 09:12". */
const lowered = (time: string) => time.replace(/^(Today|Yesterday)/, (word) => word.toLowerCase()).replace(/^(?=[A-Z\d])/, "on ");

function Moment({ id, version, selected, onPick }: { id: string; version: PageVersion; selected: boolean; onPick: (id: string) => void }) {
  return (
    <div id={id} role="option" aria-selected={selected} className={`version-moment${selected ? " chosen" : ""}`} onClick={() => onPick(version.id)}>
      <span className="version-when">{versionTime(version.at)}</span>
      <span className="unseen">, </span>
      <span className="version-why">{version.why}</span>
    </div>
  );
}

interface DifferenceProps {
  difference: VersionDifference;
  pictureUrl: PictureUrl;
  readOnly: boolean;
  busy: boolean;
  onTake: (what: "properties" | VersionPart, done: string) => void;
}

function Difference({ difference, pictureUrl, readOnly, busy, onTake }: DifferenceProps) {
  const { properties, rows } = difference;
  return (
    <>
      {properties && (
        <Part kind="changed" label="Properties changed since then" what="the properties" readOnly={readOnly} busy={busy} onTake={() => onTake("properties", "The properties are as they were.")}>
          <Side name="Then" kind="gone">
            <pre className="version-properties">{yamlOf(properties.was).trim() || "No properties"}</pre>
          </Side>
          <Side name="Now" kind="new">
            <pre className="version-properties">{yamlOf(properties.is).trim() || "No properties"}</pre>
          </Side>
        </Part>
      )}
      {rows.map((row, i) =>
        row.kind === "same" ? (
          <Same key={i} row={row} first={i === 0} last={i === rows.length - 1} alone={rows.length === 1} pictureUrl={pictureUrl} />
        ) : (
          <PartOfText key={i} row={row} pictureUrl={pictureUrl} readOnly={readOnly} busy={busy} onTake={onTake} />
        ),
      )}
    </>
  );
}

const DONE = { gone: "Brought back.", new: "Taken out.", changed: "Changed back." } as const;

function PartOfText({ row, pictureUrl, readOnly, busy, onTake }: { row: VersionRow & VersionPart } & Omit<DifferenceProps, "difference">) {
  const kind = kindOf(row);
  const drawing = useMemo(() => drawPart(row, row.around, pictureUrl), [row, pictureUrl]);
  // Several blocks: one can be had without the others.
  const shown = kind === "changed" ? row.was.length + row.is.length : kind === "gone" ? row.was.length : row.is.length;
  const each = shown > (kind === "changed" ? 2 : 1) ? blocksOfPart(row) : null;
  const side = (which: "was" | "is", element: HTMLElement | null) => {
    const name = which === "was" ? "gone" : "new";
    if (!each) return element && <Drawn element={element} className={name} />;
    return each
      .filter((block) => block[which].length > 0)
      .map((block, i) => <OneBlock key={i} block={block} around={row.around} first={i === 0} pictureUrl={pictureUrl} readOnly={readOnly} busy={busy} onTake={onTake} />);
  };
  return (
    <Part kind={kind} what={wordsOf(row)} all={each !== null} readOnly={readOnly} busy={busy} onTake={() => onTake(row, DONE[kind])}>
      {"merged" in drawing ? (
        <Drawn element={drawing.merged} className="merged" />
      ) : kind === "changed" ? (
        <>
          <Side name="Then" kind="gone">
            {side("was", drawing.was)}
          </Side>
          <Side name="Now" kind="new">
            {side("is", drawing.is)}
          </Side>
        </>
      ) : (
        side(kind === "gone" ? "was" : "is", kind === "gone" ? drawing.was : drawing.is)
      )}
    </Part>
  );
}

/** What a button's part is about, when it is read out on its own. */
function wordsOf({ was, is }: VersionPart): string {
  const words = (isNothing(was) ? is : was).map(textOf).join(" ").trim();
  return words.length > 60 ? `${words.slice(0, 60)}…` : words || "an empty line or a picture";
}

/** One block of a part of several, with its own button. */
function OneBlock({ block, around, first, pictureUrl, readOnly, busy, onTake }: { block: VersionPart; around: readonly Around[]; first: boolean } & Omit<DifferenceProps, "difference">) {
  const kind = kindOf(block);
  const element = useMemo(() => {
    const inside = first ? around : around.map(({ node }) => ({ node, goesOn: true }));
    return drawBlocks(block.was.length > 0 ? block.was : block.is, inside, pictureUrl);
    // (By its block: a part is made anew each time.)
  }, [block.was[0], block.is[0], around, first, pictureUrl]);
  return (
    <div className={`version-one ${kind}`}>
      <Drawn element={element} className={kind} />
      {!readOnly && (
        <button type="button" disabled={busy} aria-label={`${KINDS[kind].button}: ${wordsOf(block)}`} title={`${KINDS[kind].button} this alone`} onClick={() => onTake(block, DONE[kind])}>
          {KINDS[kind].button}
        </button>
      )}
    </div>
  );
}

function Side({ name, kind, children }: { name: string; kind: "gone" | "new"; children: React.ReactNode }) {
  return (
    <div className={`version-of ${kind}`} role="group" aria-label={name}>
      <span className="version-name" aria-hidden="true">
        {name}
      </span>
      {children}
    </div>
  );
}

interface PartProps {
  kind: keyof typeof KINDS;
  /** What it is called, unless it is a part of the text. */
  label?: string;
  /** Which one, for a button read out on its own. */
  what: string;
  /** Its blocks have buttons of their own. */
  all?: boolean;
  readOnly: boolean;
  busy: boolean;
  onTake: () => void;
  children: React.ReactNode;
}

function Part({ kind, label = KINDS[kind].label, what, all = false, readOnly, busy, onTake, children }: PartProps) {
  const button = all ? `${KINDS[kind].button} all of it` : KINDS[kind].button;
  return (
    <section className={`version-part ${kind}`} aria-label={label}>
      <div className="version-part-top">
        <span className="version-label">{label}</span>
        {!readOnly && (
          <button type="button" disabled={busy} aria-label={`${button}: ${what}`} onClick={onTake}>
            {button}
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

/** A long block would push what differs out of sight. */
const isLong = (row: VersionRow & { kind: "same" }, i: number) => textOf(row.blocks[i]).length > 500 || row.blocks[i].childCount > 6;

/** Blocks both have: those next to what differs, so the place is known, and
 * the rest on request. */
function Same({ row, first, last, alone, pictureUrl }: { row: VersionRow & { kind: "same" }; first: boolean; last: boolean; alone: boolean; pictureUrl: PictureUrl }) {
  const [open, setOpen] = useState(alone);
  const { blocks, around } = row;
  // After what differs one block, and before what differs one.
  let head = first || isLong(row, 0) ? 0 : 1;
  let tail = last || isLong(row, blocks.length - 1) ? 0 : 1;
  let hidden = blocks.length - head - tail;
  // (One short block takes no more room than the button.)
  if (open || hidden <= 0 || (hidden === 1 && !isLong(row, head))) [head, tail, hidden] = [blocks.length, 0, 0];
  const above = useMemo(() => (head > 0 ? drawBlocks(blocks.slice(0, head), around, pictureUrl) : null), [blocks, around, head, pictureUrl]);
  const below = useMemo(() => {
    const goingOn = head > 0 || hidden > 0 ? around.map(({ node }) => ({ node, goesOn: head > 0 })) : around;
    return tail > 0 ? drawBlocks(blocks.slice(blocks.length - tail), goingOn, pictureUrl) : null;
  }, [blocks, around, head, hidden, tail, pictureUrl]);
  return (
    <>
      {above && <Drawn element={above} className="same" />}
      {hidden > 0 && (
        <button type="button" className="version-fold" aria-expanded={false} onClick={() => setOpen(true)}>
          Show {count(hidden, "block that is", "blocks that are")} the same
        </button>
      )}
      {below && <Drawn element={below} className="same" />}
    </>
  );
}
