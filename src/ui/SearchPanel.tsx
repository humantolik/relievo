// The search panel (⌘K): one field, and under it the pages, by name first, then
// by their text, each with the line that answers, the heading it stands under
// and the words marked. With nothing typed, the page before this one, those used
// most and those opened or changed last.
//
// What is typed may say more than words (lib/searchQuery.ts): "changed last
// week", "з фото", "у Клієнтах". The panel always shows how it was read, under
// the field: each condition goes with a click, or with ⌥⌫ after its words, and
// its words go with it. Nothing else holds what is asked for: what is in the
// field is the whole of it. The words are looked for as words too, so a page
// that says "вчора" is found below what the condition finds. When no page
// answers all of it, that is said, and under it is what comes closest: the pages
// that have all of it as words, then what is found without a part of it, under
// what was left out (`Instead` in lib/searchPlan.ts).
//
// `Клієнти/` lists what is in a page or folder, without opening it; Tab or →
// goes into the chosen row. The app's commands are found by name here as well
// (lib/commands.ts).
//
// Names come from the sidebar's listing and show at once (lib/pageSearch.ts);
// the text is searched in Rust (src-tauri/src/search.rs), one search at a time,
// the latest typed next (what each asks: lib/searchPlan.ts). What is typed with
// the other keyboard layout on is understood when it finds nothing as typed;
// then a word's other forms, its middle and a slip of a letter are tried, and it
// is said that they were.
//
// Whether it saw everything is always said: how many pages were searched, and
// how many couldn't be. "Nothing found" is said only once the text was searched
// for what is typed now, and Enter waits for that too, so it never opens an
// answer to something typed before.
//
// Keyboard and VoiceOver: the field is a combobox and keeps the focus; the
// results are its listbox, the chosen one its active descendant; the last line
// is a live region, and says how the words were read.

import { Fragment, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { describeError, type TextHit, type TextResults } from "../lib/api";
import { findCommands, type Command, type CommandId } from "../lib/commands";
import { markedTitle, similarPages, type PickablePage } from "../lib/pageSearch";
import { fileNameOf } from "../lib/pageTitle";
import type { PageNode } from "../lib/pageTree";
import { excerpt, plainHeading } from "../lib/searchExcerpt";
import { momentText, planSearch, type PanelAsk, type Plan } from "../lib/searchPlan";
import { describeCondition, pathTo, placesOf, withoutCondition, type Condition, type Reading } from "../lib/searchQuery";
import { findWord, fold, queryWords, type TextPart } from "../lib/searchText";
import { usedLast, usedOften, usedScores, type UsedPages } from "../lib/usedPages";
import { toldApart } from "../lib/twins";
import { ChevronRight, Close, Search } from "./icons";
import "./SearchPanel.css";

/** What the person chose. */
export interface FoundPage {
  path: string;
  /** The line it was found at, as its file has it; null for a page found by its
   * name. */
  hit: TextHit | null;
  /** The words that found it, to mark. */
  query: string;
}

export interface SearchPanelHandle {
  /** The shortcut again: the field, all of it selected. */
  focus(): void;
}

interface SearchPanelProps {
  /** The sidebar's pages (PageManager.pages). */
  pages: readonly PickablePage[];
  /** The sidebar's rows, for what is in what. */
  tree: readonly PageNode[];
  /** The pages opened, the last one first. */
  recent: readonly string[];
  /** Which pages are opened how often (lib/usedPages.ts). */
  used: UsedPages;
  /** The open page: no use going to it when nothing is typed. */
  openPath: string | null;
  openTitle: string | null;
  /** What the app can do now. */
  commands: readonly CommandId[];
  /** Searches the pages (search_text). `wanted`: nothing else was typed since. */
  search: (ask: PanelAsk, wanted: () => boolean) => Promise<TextResults>;
  onOpen: (found: FoundPage) => void;
  onCommand: (command: Command) => void;
  /** Escape, or a click beside it. */
  onClose: () => void;
  ref?: Ref<SearchPanelHandle>;
}

/** How many results show at first, and how many more each "Show more" gives. */
const NAMES = 6;
const TEXTS = 20;
const MORE = 50;
const RECENT = 8;
const OFTEN = 5;
const LISTED = 50;
const COMMANDS = 4;
const FOLDERS = 3;
const SIMILAR = "Similar names";
/** How long a search may take before the panel says it is still looking. */
const PATIENCE_MS = 250;

/** `sure`: it answers what is typed now, whether or not the text has. */
type Row =
  | { kind: "page"; page: PickablePage; parts: TextPart[]; query: string; sure: boolean; /** Under its place's name. */ listed?: true }
  /** A folder without a page of its own: it is gone into. */
  | { kind: "folder"; node: PageNode; parts: TextPart[]; sure: boolean }
  | { kind: "text"; hit: TextHit; title: string; mark?: string; folder: string; parts: TextPart[]; query: string; sure: false }
  | { kind: "command"; command: Command; sure: boolean }
  | { kind: "more"; of: "names" | "texts"; left: number; sure: boolean };

const isMore = (row: Row) => row.kind === "more";

/** What the panel shows. */
interface Found {
  sections: Section[];
  /** How many pages by name, and folders. */
  byName: number;
  folders: number;
  /** Other forms of the words were found. */
  usesLooser: boolean;
  /** No page answers all of what is typed: what is found without a part of it,
   * as the status line counts it. Null while one does, or without conditions. */
  closest: string[] | null;
}
const NOTHING: Found = { sections: [], byName: 0, folders: 0, usesLooser: false, closest: null };

interface Section {
  title: string;
  rows: Row[];
}

/** What the text search answered, and to what. */
interface Answer {
  plan: Plan;
  asked: number;
  results: TextResults | null;
  error: string | null;
}

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const shownPath = (path: string) => path.split("/").filter(Boolean).join(" › ");
const unmarked = (text: string): TextPart[] => [{ text, marked: false }];

/** Runs one search at a time and always the latest asked for. */
function useTextSearch(search: SearchPanelProps["search"]) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const next = useRef<{ plan: Plan; asked: number; limit: number } | null>(null);
  const running = useRef(false);
  const alive = useRef(true);
  const searcher = useRef(search);
  useEffect(() => {
    searcher.current = search;
  });
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const ask = useCallback((plan: Plan, asked: number, limit: number) => {
    next.current = { plan, asked, limit };
    if (running.current) return;
    running.current = true;
    void (async () => {
      while (next.current && alive.current) {
        const { plan, asked, limit } = next.current;
        next.current = null;
        let results: TextResults | null = null;
        let error: string | null = null;
        try {
          results = await searcher.current({ ...plan.ask, limit }, () => alive.current && next.current === null);
        } catch (e) {
          error = describeError(e);
        }
        // Something else was typed meanwhile: its answer is on the way.
        if (alive.current && !next.current) setAnswer({ plan, asked, results, error });
      }
      running.current = false;
    })();
  }, []);
  return [answer, ask] as const;
}

function Marked({ parts }: { parts: readonly TextPart[] }) {
  return parts.map((part, i) => (part.marked ? <mark key={i}>{part.text}</mark> : <Fragment key={i}>{part.text}</Fragment>));
}

const plain = (parts: readonly TextPart[]) => parts.map((part) => part.text).join("");

export function SearchPanel({ pages, tree, recent, used, openPath, openTitle, commands, search, onOpen, onCommand, onClose, ref }: SearchPanelProps) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState("");
  const [nameLimit, setNameLimit] = useState(0);
  const [textLimit, setTextLimit] = useState(TEXTS);
  const [active, setActive] = useState(0);
  /** Asks again when the window comes back: other programs may have changed pages. */
  const [asked, setAsked] = useState(0);
  const [slow, setSlow] = useState(false);
  const [answer, ask] = useTextSearch(search);
  /** Enter was pressed before the answer to what is typed was there. */
  const enterWaits = useRef(false);
  const blank = typed.trim() === "";

  useImperativeHandle(ref, () => ({
    focus: () => {
      field.current?.focus();
      field.current?.select();
    },
  }));

  const places = useMemo(() => placesOf(tree), [tree]);
  /** What has something inside, by the page or folder it is. */
  const inside = useMemo(() => new Map(places.places.map((place) => [place.node.pagePath ?? place.node.id, place])), [places]);
  // As the panel opened: rows must not change places under the hand.
  const [uses] = useState(() => ({ scores: usedScores(used, Date.now()), often: usedOften(used, Date.now()), last: usedLast(used) }));
  // (`asked`: "yesterday" is another day when the window comes back tomorrow.)
  const plan = useMemo(() => planSearch(typed, { pages, places, uses: uses.scores }, new Date()), [typed, pages, places, uses, asked]);
  useEffect(() => {
    ask(plan, asked, blank ? RECENT + 1 : textLimit);
  }, [ask, plan, asked, blank, textLimit]);
  const fresh = answer !== null && answer.plan.typed === typed && answer.asked === asked;

  useEffect(() => {
    setSlow(false);
    if (fresh) return;
    const timer = setTimeout(() => setSlow(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [fresh, typed]);

  useEffect(() => {
    const again = () => setAsked((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);

  const byPath = useMemo(() => new Map(pages.map((page) => [page.path, page])), [pages]);
  const { sections, byName, folders, usesLooser, closest } = useMemo((): Found => {
    const results = answer?.results ?? null;
    const found: Section[] = [];
    const add = (title: string, rows: Row[]) => {
      if (rows.length > 0) found.push({ title, rows });
    };
    const pageRow = (page: PickablePage, query: string, sure: boolean): Row => ({ kind: "page", page, parts: query === "" ? unmarked(page.title) : markedTitle(page.title, query), query, sure });
    const pagesAt = (paths: readonly string[]) =>
      paths.map((path) => byPath.get(path)).filter((page): page is PickablePage => page !== undefined && !page.leadsOut);
    if (blank) {
      const changed = answer?.plan.typed.trim() === "" ? (results?.hits.map((hit) => hit.path) ?? []) : [];
      // First the page before this one, so Enter goes back and forth between two;
      // after a restart, the one opened last before it.
      const before = pagesAt([...recent, ...uses.last].filter((path) => path !== openPath)).slice(0, 1);
      const often = pagesAt(uses.often.filter((path) => path !== openPath && path !== before[0]?.path)).slice(0, OFTEN);
      const shown = [...(often.length > 0 ? before : []), ...often].map((page) => page.path);
      const last = pagesAt([...new Set([...before.map((page) => page.path), ...recent, ...changed])].filter((path) => path !== openPath && !shown.includes(path)));
      if (often.length > 0) add("Previous page", before.map((page) => pageRow(page, "", true)));
      add("Used most", often.map((page) => pageRow(page, "", true)));
      add("Recent", last.slice(0, RECENT - Math.min(shown.length, 3)).map((page) => pageRow(page, "", true)));
      return { ...NOTHING, sections: found };
    }

    /** The first `limit` of `rows`, and how many more there are. */
    const cut = (rows: Row[], limit: number, sure: boolean): Row[] =>
      rows.length > limit ? [...rows.slice(0, limit), { kind: "more", of: "names", left: rows.length - limit, sure }] : rows;

    const named = findCommands(commands, typed, openTitle);
    // Said whole, in more words than one, and no page is called that: it is what
    // was meant. Else a word of it may be one of the text ("прибрати"): it comes
    // after what the text has, and Enter waits for that. So it does when all of it is
    // a condition ("open tasks"): the search was asked that before there was a command.
    const [reading] = plan.readings;
    const asksOnly = reading.conditions.length > 0 && reading.text === "";
    const first = named.named && !asksOnly && plan.names.pages.length === 0 && /\S\s+\S/.test(typed);
    const commandRows = named.commands.slice(0, COMMANDS).map((command): Row => ({ kind: "command", command, sure: first }));
    if (first) add("Commands", commandRows);

    for (const place of plan.listing) {
      const rows = place.node.children.flatMap((node): Row[] => {
        const page = node.pagePath === null ? undefined : byPath.get(node.pagePath);
        // What leads nowhere from here isn't listed: a shortcut to what isn't the
        // notebook's, and a folder with nothing to show (empty, or one the app stays out of).
        if (page ? page.leadsOut : node.children.length === 0) return [];
        return [page ? ({ ...pageRow(page, "", true), listed: true } as Row) : { kind: "folder", node, parts: unmarked(node.title), sure: true }];
      });
      // (Which place it is, is said above it, unless there are several.)
      add(plan.listing.length > 1 ? `Inside ${shownPath(place.folder)}` : "Inside", cut(rows, LISTED + nameLimit, true));
    }

    // Folders without a page, by their name: any, or after a path those in it.
    const path = plan.readings[0].conditions.find((condition) => condition.kind === "in" && condition.path);
    const below = path?.kind === "in" ? path.places.map(({ node }) => node) : null;
    // (Nothing else can be asked of a folder: when it was changed, say.)
    const wanted = !below ? typed : plan.within.known ? plan.readings[0].text : "";
    const words = queryWords(wanted);
    const folderRows = places.places
      .filter(({ node, folded, above }) => node.pagePath === null && words.length > 0 && words.every((word) => findWord(folded, word) >= 0) && (!below || below.some((place) => above.includes(place))))
      .map(({ node }): Row => ({ kind: "folder", node, parts: markedTitle(node.title, wanted), sure: true }));
    const sure = plan.names.pages.map((page) => pageRow(page, plan.names.used, true));
    // Beside conditions, a name's page is one only if they hold for it.
    let within: Row[] = [];
    if (plan.within.known) within = plan.within.pages.map((page) => pageRow(page, plan.readings[0].text, true));
    else if (results && answer!.plan.within.pages.length > 0) {
      const { text } = answer!.plan.readings[0];
      const asked = new Set(answer!.plan.within.pages.map(({ path }) => path));
      within = pagesAt(results.named?.filter((path) => asked.has(path)) ?? []).map((page) => pageRow(page, text, false));
    }
    // Other forms of the words, when nothing has them as they were typed.
    const looser = answer?.plan.looser;
    const right = (page: PickablePage) => answer?.plan.ask.named === undefined || (results?.named?.includes(page.path) ?? false);
    const byForms = fresh && results !== null ? (looser?.pages.filter(({ page }) => right(page)) ?? []) : [];
    const usesLooser = fresh && results !== null && looser != null && (results.total === 0 ? byForms.length > 0 : results.used === looser.query);
    const others = usesLooser ? byForms.map(({ page, found }) => pageRow(page, found, false)) : [];
    const nameRows = [...sure, ...within, ...others];
    const shownNames = new Set(nameRows.flatMap((row) => (row.kind === "page" ? [row.page.path] : [])));
    add("Pages", cut(nameRows, NAMES + nameLimit, within.length + others.length === 0));
    add("Folders", cut(folderRows, FOLDERS + nameLimit, true));

    // Nothing answers all of it: what does without a part of it.
    const none = results && answer!.plan.typed.trim() !== "" && results.total === 0 && !first && nameRows.length + folderRows.length + plan.listing.length === 0 ? answer!.plan : null;
    const closest = none?.readings[none.insteadOf].conditions.length ? [] as string[] : null;

    // Only once the text has answered, so nothing moves under the person's hand.
    const similar = fresh && nameRows.length === 0 && plan.listing.length === 0 ? similarPages(pages, typed).slice(0, NAMES).map((page) => pageRow(page, "", false)) : [];
    // Before a slip in the text, which is no surer; after what the text has.
    if (results?.loose) add(SIMILAR, similar);

    const answered = answer && answer.plan.typed.trim() !== "" ? answer.plan : null;
    if (results && answered) {
      const now = new Date();
      const textRow = (hit: TextHit, query: string): Row => {
        const page = byPath.get(hit.path);
        const at = hit.created ?? hit.changed;
        const parts = hit.line === "" && at !== undefined ? unmarked(momentText(at, now)) : excerpt(hit, query);
        return { kind: "text", hit, title: page?.title ?? fileNameOf(hit.path), mark: page?.mark, folder: folderOf(hit.path), parts, query, sure: false };
      };
      const more = (total: number, hits: readonly TextHit[]): Row[] => (total > hits.length ? [{ kind: "more", of: "texts", left: total - hits.length, sure: false }] : []);
      const { text } = answered.readings[results.used];
      // A page shown by its name above isn't one more for its date.
      const hits = text === "" ? results.hits.filter((hit) => !shownNames.has(hit.path)) : results.hits;
      const title = text === "" ? "Matching pages" : results.loose === "middle" ? "Inside a word of the text" : results.loose === "slip" ? "Similar words in the text" : "In the text";
      add(title, [...hits.map((hit) => textRow(hit, text)), ...more(results.total, results.hits)]);
      const asWords = new Set(results.also?.hits.map((hit) => hit.path));
      if (results.also && answered.literal !== null) {
        const { total, hits } = results.also;
        add("As words in the text", [...hits.map((hit) => textRow(hit, answered.literal!)), ...more(total, hits)]);
      }
      if (closest) {
        const named = answered.instead.findIndex(({ names }) => names.some(({ page }) => !asWords.has(page.path)));
        const { used = -1, total = 0, hits = [], loose } = results.instead ?? {};
        for (const [i, { title, names, reading }] of answered.instead.entries()) {
          const pages = i === named ? names.filter(({ page }) => !asWords.has(page.path)) : [];
          // (A page by its name says more than any that answers without the words.)
          const byText = i === used && (named < 0 || reading.text !== "") ? hits.filter(({ path }) => !pages.some(({ page }) => page.path === path)) : [];
          const left = byText.length === 0 ? 0 : total - hits.length;
          const n = pages.length + byText.length + left;
          if (n === 0) continue;
          add(`${title}${i === used && loose ? ", similar words" : ""}`, [
            ...pages.slice(0, NAMES + nameLimit).map(({ page, found }) => pageRow(page, found, false)),
            ...(pages.length > NAMES + nameLimit ? [{ kind: "more", of: "names", left: pages.length - NAMES - nameLimit, sure: false } as const] : []),
            ...byText.map((hit) => textRow(hit, reading.text)),
            ...more(left + byText.length, byText),
          ]);
          closest.push(`${count(n, "page")} ${title[0].toLowerCase()}${title.slice(1)}`);
        }
      }
    }
    if (!results?.loose) add(SIMILAR, similar);
    if (!first) add("Commands", commandRows);
    return { sections: found, byName: nameRows.length, folders: folderRows.length, usesLooser, closest };
  }, [answer, blank, byPath, commands, fresh, nameLimit, openPath, openTitle, pages, places, plan, recent, typed, uses]);

  /** How what is typed was read: as the answer says it was used, once it is here. */
  const usedNow = !fresh || !answer.results ? 0 : answer.results.total > 0 ? answer.results.used : closest ? answer.plan.insteadOf : 0;
  const reading: Reading = (fresh && usedNow !== answer.plan.looser?.query ? answer.plan.readings[usedNow] : undefined) ?? plan.readings[0];

  const rows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
  const at = Math.min(active, rows.length - 1);

  const change = useCallback((text: string) => {
    setTyped(text);
    setNameLimit(0);
    setTextLimit(TEXTS);
    setActive(0);
    enterWaits.current = false;
    if (list.current) list.current.scrollTop = 0;
  }, []);

  /** Another text in the field, the caret at its end (or at `caret`). */
  const caret = useRef<number | null>(null);
  const put = (text: string, at = text.length) => {
    caret.current = at;
    change(text);
    field.current?.focus();
  };
  useLayoutEffect(() => {
    if (caret.current === null) return;
    field.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [typed]);
  const takeAway = (condition: Condition) => put(withoutCondition(reading, condition), Math.min(condition.at[0], withoutCondition(reading, condition).length));

  /** What the field says to list what is in a row, or null when it holds nothing. */
  const pathOf = (row: Row | undefined): string | null => {
    if (row?.kind !== "page" && row?.kind !== "folder") return null;
    const place = inside.get(row.kind === "page" ? row.page.path : row.node.id);
    return place ? pathTo(place) : null;
  };

  const choose = useCallback(
    (row: Row) => {
      if (row.kind === "more") {
        if (row.of === "names") setNameLimit((n) => n + MORE);
        else setTextLimit((n) => n + MORE);
      } else if (row.kind === "page") onOpen({ path: row.page.path, hit: null, query: row.query });
      else if (row.kind === "text") onOpen({ path: row.hit.path, hit: row.hit.line === "" ? null : row.hit, query: row.hit.found ?? row.query });
      else if (row.kind === "command") onCommand(row.command);
      else {
        const path = pathOf(row);
        if (path !== null) put(path);
      }
    },
    // (`pathOf` and `put` only read what is here now.)
    [onOpen, onCommand, inside],
  );

  const enter = () => {
    const row = rows[at];
    // A name answers what is typed now; the text's answer may still be to what
    // was typed before.
    if (row && (fresh || row.sure)) choose(row);
    else if (!fresh) enterWaits.current = true;
  };
  useEffect(() => {
    if (!fresh || !enterWaits.current) return;
    enterWaits.current = false;
    if (rows[at]) choose(rows[at]);
  }, [fresh, rows, at, choose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    // An input method is composing: the keys are its own.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    const input = field.current;
    const caretAt = input && input.selectionStart === input.selectionEnd ? input.selectionStart : null;
    const bare = !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Enter") {
      e.preventDefault();
      enter();
    } else if (e.key === "Tab" || (e.key === "ArrowRight" && bare && caretAt === typed.length)) {
      // Into the chosen row. (There is nothing else to go to with Tab: the
      // field keeps the keyboard.)
      const path = e.shiftKey ? null : pathOf(rows[at]);
      if (e.key === "Tab" || path !== null) e.preventDefault();
      if (path !== null) put(path);
    } else if (e.key === "Backspace" && e.altKey && !e.metaKey && !e.ctrlKey && caretAt !== null) {
      // A condition goes as one word would.
      const condition = reading.typed === typed ? reading.conditions.find(({ at }) => at[0] < caretAt && caretAt >= at[1] && typed.slice(at[1], caretAt).trim() === "") : undefined;
      if (condition && !(condition.kind === "in" && condition.path)) {
        e.preventDefault();
        takeAway(condition);
      }
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && bare) {
      e.preventDefault();
      if (rows.length > 0) setActive((at + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
    } else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      setActive(Math.max(0, Math.min(rows.length - 1, at + (e.key === "PageDown" ? 8 : -8))));
    }
  };

  // The chosen row stays in view; the first one with its section's title.
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!box || !row) return;
    const top = at === 0 ? 0 : row.offsetTop - 8;
    const bottom = row.offsetTop + row.offsetHeight + 8;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [at, rows]);

  // A row scrolled under a resting pointer isn't chosen by it: only a real move.
  const pointer = useRef("");
  const onPointerMove = (e: React.PointerEvent) => {
    const place = `${e.clientX},${e.clientY}`;
    const moved = pointer.current !== "" && pointer.current !== place;
    pointer.current = place;
    const row = moved && e.target instanceof Element ? e.target.closest<HTMLElement>('[role="option"]') : null;
    if (row) setActive(Number(row.dataset.index));
  };

  useEffect(() => {
    field.current?.focus();
    // The focus went nowhere (a click on the panel's edge, say): the field
    // takes it back, but not from another window.
    const back = () =>
      setTimeout(() => {
        if (field.current && document.hasFocus() && document.activeElement === document.body) field.current.focus();
      }, 0);
    document.addEventListener("focusout", back);
    return () => document.removeEventListener("focusout", back);
  }, []);

  const results = fresh ? answer.results : null;
  const nothing = !blank && fresh && !answer.error && rows.length === 0;
  const rowsIn = (title: string) => sections.find((section) => section.title === title)?.rows.filter((row) => !isMore(row)).length ?? 0;
  const counted = {
    names: byName,
    listed: plan.listing.reduce((sum, { node }) => sum + node.children.length, 0),
    folders,
    commands: rowsIn("Commands"),
    similar: rowsIn(SIMILAR),
  };
  // Said when it isn't what was typed that was found: what the other keyboard
  // layout would have typed.
  const meant = blank || !results ? typed : results.total > 0 || closest ? answer!.plan.readings[usedNow].typed : plan.names.used || typed;
  let index = -1;

  return (
    <div
      className="search-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="search-panel" role="dialog" aria-modal="true" aria-label="Search" onKeyDown={onKeyDown}>
        <div className="search-field">
          <Search />
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-label="Search pages and text"
            aria-autocomplete="list"
            aria-expanded={rows.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={at >= 0 ? `${id}-${at}` : undefined}
            placeholder="Search"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => change(e.target.value)}
          />
        </div>
        {!blank && reading.conditions.length > 0 && <ReadAs reading={reading} onTakeAway={takeAway} />}
        <div
          className="search-results"
          id={`${id}-list`}
          role="listbox"
          aria-label="Results"
          ref={list}
          // The field keeps the focus through a click here.
          onMouseDown={(e) => e.preventDefault()}
          onPointerMove={onPointerMove}
        >
          {closest && rows.length > 0 && <p className="search-closest">{NOT_ALL} What comes closest:</p>}
          {sections.map((section) => (
            <div key={section.title} role="group" aria-label={section.title} className="search-section">
              <div className="search-section-title" aria-hidden="true">
                {section.title}
              </div>
              {section.rows.map((row) => {
                index++;
                const own = index;
                return (
                  <ResultRow key={keyOf(row)} row={row} id={`${id}-${own}`} index={own} chosen={own === at} holds={pathOf(row) !== null} onChoose={() => choose(row)} />
                );
              })}
            </div>
          ))}
          {nothing && <p className="search-nothing">{nothingSaid(reading, typed)}</p>}
        </div>
        <Status
          answer={answer}
          fresh={fresh}
          slow={slow}
          blank={blank}
          reading={reading}
          counted={counted}
          closest={fresh ? closest : null}
          meant={meant.trim() === typed.trim() ? null : meant.trim()}
          forms={usesLooser}
          hint={blank ? hintOf(places.places.find(({ depth }) => depth === 0)?.title) : null}
        />
      </div>
    </div>
  );
}

const keyOf = (row: Row) =>
  row.kind === "more" ? `more-${row.of}` : row.kind === "page" ? row.page.path : row.kind === "text" ? row.hit.path : row.kind === "folder" ? row.node.id : row.command.id;

const NOT_ALL = "No page answers all of this.";

/** Said when nothing comes close either. */
const nothingSaid = ({ conditions, text }: Reading, typed: string) =>
  conditions.length === 0
    ? `Nothing found for “${typed.trim()}”`
    : text === ""
      ? "No page answers this."
      : `Nothing found for “${text}”, with or without ${conditions.map((condition) => `“${describeCondition(condition)}”`).join(" and ")}`;

const hintOf = (place: string | undefined) => `Try “changed yesterday”, “with photos”, ${place ? `“${place}/”` : "“with open tasks”"} or “new page”`;

/** How what is typed was read. Each condition is a button that takes it away. */
function ReadAs({ reading, onTakeAway }: { reading: Reading; onTakeAway: (condition: Condition) => void }) {
  const { typed, text, conditions } = reading;
  // What a date can mislead about is said where it is asked for (search.rs,
  // `changed_at` and `created_at`).
  const asks = (kind: Condition["kind"]) => conditions.some((condition) => condition.kind === kind);
  const dates = asks("changed")
    ? "the last change only, and copying, syncing and renames count too."
    : asks("created")
      ? "a page that was copied or synced may seem to be as new as its last change."
      : null;
  return (
    <div className="search-reading" role="group" aria-label="Read as">
      {conditions.map((condition) => {
        const said = describeCondition(condition);
        const words = typed.slice(...condition.at).replace(/^[\s,;]+/, "").trim();
        return (
          <button
            key={condition.at.join()}
            type="button"
            className="search-condition"
            aria-label={`${said}. Take this condition away`}
            title={`Read from “${words}”. Click to take it away, or press ⌥⌫ after its words. In quotes, words are only looked for.`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onTakeAway(condition)}
          >
            {said}
            <Close />
          </button>
        );
      })}
      {text !== "" && <span className="search-words">with “{text}”</span>}
      {dates && <p className="search-dates">By the files’ dates: {dates}</p>}
    </div>
  );
}

interface ResultRowProps {
  row: Row;
  id: string;
  index: number;
  chosen: boolean;
  /** It has pages inside. */
  holds: boolean;
  onChoose: () => void;
}

function ResultRow({ row, id, index, chosen, holds, onChoose }: ResultRowProps) {
  const option = { id, role: "option", "aria-selected": chosen, "data-index": index, onClick: onChoose } as const;
  if (row.kind === "more") {
    const label = `Show more (${row.left.toLocaleString("en-US")} left)`;
    return (
      <div {...option} className="search-row search-more" aria-label={`${label}, ${row.of === "names" ? "pages by name" : "pages by their text"}`}>
        {label}
      </div>
    );
  }
  if (row.kind === "command") {
    return (
      <div {...option} className="search-row" aria-label={`${row.command.title}, command`}>
        <div className="search-row-head">
          <span className="search-title">{row.command.title}</span>
        </div>
      </div>
    );
  }
  const path = row.kind === "page" ? row.page.path : row.kind === "text" ? row.hit.path : row.node.id;
  const folder = shownPath(row.kind === "page" ? (row.listed ? "" : row.page.folder) : row.kind === "text" ? row.folder : folderOf(row.node.id));
  const title = row.kind === "page" ? row.page.title : row.kind === "text" ? row.title : row.node.title;
  const mark = row.kind === "page" ? row.page.mark : row.kind === "text" ? row.mark : row.node.mark;
  const named = toldApart({ title, mark });
  const heading = row.kind === "text" && row.hit.heading !== undefined ? plainHeading(row.hit.heading) : "";
  // A page that begins with its own title says nothing with it.
  const under = heading !== "" && fold(heading) !== fold(title) ? heading : null;
  const where = `${under ? `, under ${under}` : ""}${folder && `, in ${folder}`}`;
  return (
    <div
      {...option}
      className={`search-row${row.kind === "text" ? " search-text-row" : ""}`}
      aria-label={row.kind === "text" ? `${named}${where}: ${plain(row.parts)}` : `${named}${where}${row.kind === "folder" ? ", folder" : ""}${holds ? ", has pages inside" : ""}`}
      title={path}
    >
      <div className="search-row-head">
        <span className="search-title">{row.kind === "text" ? title : <Marked parts={row.parts} />}</span>
        {mark && <span className="twin-mark">{mark}</span>}
        {under && <span className="search-heading">{under}</span>}
        {folder && <span className="search-folder">{folder}</span>}
        {holds && <ChevronRight className="search-inside" />}
      </div>
      {row.kind === "text" && (
        <div className="search-line">
          <Marked parts={row.parts} />
        </div>
      )}
    </div>
  );
}

interface StatusProps {
  answer: Answer | null;
  fresh: boolean;
  slow: boolean;
  blank: boolean;
  reading: Reading;
  /** How many pages were found by name, are listed, and have a similar name;
   * and how many folders and commands were found. */
  counted: { names: number; listed: number; similar: number; folders: number; commands: number };
  /** No page answers all of it: what was found without a part of it. */
  closest: readonly string[] | null;
  /** What the other keyboard layout would have typed, when that was searched. */
  meant: string | null;
  /** What was found has other forms of the words. */
  forms: boolean;
  hint: string | null;
}

/** The panel's last line: what was found, and whether everything was searched. */
function Status({ answer, fresh, slow, blank, reading, counted, closest, meant, forms, hint }: StatusProps) {
  const results = answer?.results ?? null;
  let said = "";
  let nothing = false;
  if (!fresh) said = slow ? "Searching…" : "";
  else if (!answer!.error && !blank) {
    const { total: texts, also, loose } = results!;
    const { names, listed, similar, folders, commands } = counted;
    const alone = reading.text === "" && reading.conditions.length > 0;
    const found = [
      listed > 0 && `${listed.toLocaleString("en-US")} inside`,
      names > 0 && `${count(names, "page")} by name`,
      folders > 0 && count(folders, "folder"),
      texts > 0 && (alone ? (names > 0 ? `${texts.toLocaleString("en-US")} matching` : count(texts, "page")) : `${names > 0 ? texts.toLocaleString("en-US") : count(texts, "page")} by ${loose ? "similar " : ""}text`),
      also && also.total > 0 && `${closest ? count(also.total, "page") : also.total.toLocaleString("en-US")} by the words`,
      ...(closest ?? []),
      similar > 0 && count(similar, "similar name"),
      commands > 0 && count(commands, "command"),
    ].filter(Boolean);
    nothing = found.length === 0;
    said = nothing ? "Nothing found" : `${meant ? `Shown for “${meant}”: ` : forms ? "Other forms of the words: " : ""}${found.join(", ")}`;
  }
  // Said as long as it holds, whatever is typed.
  const missed: string[] = [];
  if (results) {
    if (results.inCloud > 0) missed.push(`${count(results.inCloud, "page")} only in iCloud`);
    const unread = [results.unread > 0 && count(results.unread, "page"), results.unreadFolders > 0 && count(results.unreadFolders, "folder")].filter(Boolean);
    if (unread.length > 0) missed.push(`${unread.join(" and ")} that can’t be read`);
  }
  const conditions = fresh && !blank ? reading.conditions.map(describeCondition).join(", ") : "";
  return (
    <div className="search-status">
      {answer?.error && fresh ? (
        <span role="alert" className="search-problem">
          The text wasn’t searched: {answer.error}
        </span>
      ) : (
        <>
          {/* (That nothing was found is written above it, and how it was read
              under the field.) */}
          <span role="status" className={nothing ? "search-unseen" : undefined}>
            {conditions && said && <span className="search-unseen">{`${conditions}: ${closest && !nothing ? `${NOT_ALL} ` : ""}`}</span>}
            {said}
          </span>
          {hint && <span className="search-hint">{hint}</span>}
          {missed.length > 0 && <span className="search-problem">Not searched: {missed.join(", ")}</span>}
          {results && <span className="search-count">{`${count(results.searched, "page")}${blank ? "" : " searched"}`}</span>}
        </>
      )}
    </div>
  );
}
