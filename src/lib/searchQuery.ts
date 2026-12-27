// How what is typed in the search panel is read: which words are conditions
// ("changed last week", "з фото", "у Клієнтах", "Клієнти/"), and what is left
// to look for in the names and the text. A fixed vocabulary in Ukrainian and in
// English, mixed freely; no network and nothing guessed. The phrases it is held
// to are test/contract/search-queries.json: add a new one there first.
//
// Three rules, for whoever adds to it:
// - Every word typed is either in a condition the panel shows, or looked for as
//   text. Nothing is dropped as a filler. A few words like "pages" or "що я" are
//   part of a condition when they stand right beside it.
// - A word that is also an everyday word is a condition only where it can hardly
//   be anything else. "Yesterday" always; "in November" and "5 листопада" after
//   "changed" or "created", or when no other words are asked for; "for this
//   week" and "на сьогодні" never. And the words are looked for as words too
//   (`literalQuery`), so a page that says "вчора" is found either way.
// - A folder or a page is a condition only if the notebook has it.
// - What the panel can't ask for stays words, whole: "without photos", "not in
//   Projects", "yesterday or with photos". Read without its "not" it would find
//   the opposite.
//
// That a query is read in passes, the surest first, and what is left is its
// text, that an everyday word needs a word before it to be a date, and that the
// words are always looked for as a name too, is how Strata Files does it
// (QueryInterpreter.swift and NaturalQuery.swift, github.com/cristipufu/
// strata-files, MIT, © 2026 Cristian Pufu; docs/licenses/strata-files.txt). The
// code is our own.

import { sameNoun, stemOf } from "./nounForms";
import type { Thing } from "./pageFacts";
import type { PageNode } from "./pageTree";
import { fold } from "./searchText";

/** From the first moment up to but not with the second, in ms; null: open. */
export interface Span {
  from: number | null;
  to: number | null;
}

/** A page or folder with something inside it. */
export interface Place {
  title: string;
  /** Its folder, workspace-relative. */
  folder: string;
  node: PageNode;
}

interface Asked {
  /** The words it was read from, as [start, end] in what was typed. */
  at: [number, number];
  /** What is taken out of what was typed when the condition goes, if not that:
   * of "з фото і таблицею" the "з" stays for the other one. */
  goes?: [number, number];
}

export type Condition = Asked &
  (
    /** In one of `spans` ("вчора або сьогодні"). */
    | { kind: "changed" | "created"; spans: readonly Span[]; when: string }
    | { kind: "has"; thing: Thing }
    /** `path`: typed as a path (`Клієнти/`), not said in words. */
    | { kind: "in"; places: readonly Place[]; path: boolean }
    | { kind: "links"; pages: readonly { path: string; title: string }[] }
  );

export interface Reading {
  typed: string;
  /** What is looked for in the names and the text. */
  text: string;
  /** In the order they were typed. */
  conditions: readonly Condition[];
}

// ---------------------------------------------------------------------------
// The notebook's names

export interface Named {
  title: string;
  folded: string;
  words: readonly string[];
  node: PageNode;
  depth: number;
  /** The nodes above it, the top one first. */
  above: readonly PageNode[];
}

export interface Places {
  /** What has something inside. */
  places: readonly Named[];
  pages: readonly Named[];
}

const WORDS = /[\p{Alphabetic}\p{N}]+(?:'[\p{Alphabetic}\p{N}]+)*/gu;
const wordsOf = (folded: string): string[] => folded.match(WORDS) ?? [];

/** The sidebar's rows as conditions name them. */
export function placesOf(tree: readonly PageNode[]): Places {
  const places: Named[] = [];
  const pages: Named[] = [];
  const walk = (nodes: readonly PageNode[], above: readonly PageNode[]) => {
    for (const node of nodes) {
      const folded = fold(node.title.trim());
      const named = { title: node.title, folded, words: wordsOf(folded), node, depth: above.length, above };
      if (node.pagePath !== null) pages.push(named);
      if (node.children.length > 0) places.push(named);
      walk(node.children, [...above, node]);
    }
  };
  walk(tree, []);
  return { places, pages };
}

/** A `/` in a title, where a path is typed: it looks the same, and ends no part. */
const SLASH = "\u2215";
const inPath = (title: string) => title.replaceAll("/", SLASH);

/** What the field says to list what is in a place: `Клієнти/Бриф/`. */
export const pathTo = ({ above, node }: Named): string => [...above, node].map(({ title }) => `${inPath(title.trim())}/`).join("");

const pageOf = ({ node }: Named) => ({ path: node.pagePath!, title: node.title });
const placeOf = ({ node }: Named): Place => ({ title: node.title, folder: node.folderPath ?? node.id, node });

// ---------------------------------------------------------------------------
// The words of a query

interface Token {
  start: number;
  end: number;
  /** Folded, without the punctuation around it; "" when nothing is left. */
  word: string;
  /** What is in quotes, folded, or null. */
  quoted: string | null;
}

const PIECES = /"[^"]*"?|«[^»]*»?|„[^“”]*[“”]?|“[^”]*”?|[^\s"«„“]\S*/g;
const AROUND = /^[([{.,;:!?…]+|[)\]}.,;:!?…]+$/g;

const tokensOf = (typed: string): Token[] =>
  Array.from(typed.matchAll(PIECES), ({ 0: piece, index }) => {
    const quoted = /^["«„“]/.test(piece) ? fold(piece.replace(/["«»„“”]/g, " ").trim()) : null;
    return { start: index, end: index + piece.length, quoted, word: quoted === null ? fold(piece.replace(AROUND, "")) : "" };
  });

/** Whether a word is one of `forms` (a pattern, written unfolded). */
const is = (forms: string) => {
  const pattern = new RegExp(`^(?:${fold(forms)})$`);
  return (token: Token | undefined) => token !== undefined && token.word !== "" && pattern.test(token.word);
};

// ---------------------------------------------------------------------------
// The vocabulary

/** The endings of an adjective or a participle. */
const ADJ = "(?:ий|а|е|і|о|ого|ої|ому|ій|у|им|ою|их|ими)";

const CHANGED = is(
  `(?:змінен|змінюван|(?:від)?редагован|оновлен|виправлен|написан)${ADJ}|(?:зміню|(?:від)?редагу)ва(?:в|ла|ли|ло)(?:ся|сь)?|(?:зміни|онови|виправи)(?:в|ла|ли|ло)(?:ся|сь)?|(?:на)?писа(?:в|ла|ли)|роби(?:в|ла|ли)|працюва(?:в|ла|ли)|changed|modified|edited|updated|touched|written|wrote|did`,
);
const CREATED = is(`створен${ADJ}|створи(?:в|ла|ли)|створюва(?:в|ла|ли)|додан${ADJ}|дода(?:в|ла|ли)|created|added|made`);
const NEW = is("нов(?:а|і|е|их|у)|new");
const RECENTLY = is(`нещодавно|недавно|нещодавн${ADJ}|недавн${ADJ}|recent|recently|lately`);
const LATEST_ONES = is("останн(?:і|іх)|latest");
const NOT = is("не|not");

const OPEN = is(`незакрит${ADJ}|відкрит${ADJ}|(?:не(?:виконан|зроблен|завершен|вирішен|дороблен))${ADJ}|open|unfinished|undone|incomplete|unchecked|outstanding`);
const TASKS = is("задач(?:а|і|у|ею|ами|ах)?|завдан(?:ня|нями|нях|ням|ь)|тудушк(?:а|и|ами)|tasks?|checkboxes|checkbox|to-?dos?");
const TODOS = is("тудушк(?:а|и|ами)|to-?dos?");
const PICTURES = is(
  "фото|фотк(?:а|и|ами|ою)|фотограф(?:ія|ії|іями|ією)|картинк(?:а|и|ами|ою)|зображення(?:м|ми)?|малюнк(?:и|ами|ом)|малюнок|світлин(?:а|и|ами|ою)|скріншот(?:и|ами|ом)?|скрін(?:и|ами|ом)?|pictures?|photos?|images?|pics?|screenshots?",
);
const TABLE = is("таблиц(?:я|і|ею|ями|ю)|tables?");
const WITH = is("з|із|зі|зо|with|having|has|have|containing|contains?");
const ARTICLE = is("a|an|any|some|the");
const AND = is("і|й|та|and|&|плюс");
const OR = is("або|чи|or");
const NO = is("не|ні|без|крім|окрім|not|no|without|except");

const IN = is("в|у|во|уві|під|всередині|усередині|in|inside|within|under");
const FROM = is("з|із|зі|from");
const INSTRUMENTAL = /(?:ами|ями|ими|ою|ею|ом|ем|им)$/;
const FOLDER = is("папк(?:а|у|и|ою|ах)|папці|тек(?:а|и|у|ою)|теці|розділ(?:і|у|ом)?|сторінц(?:і|ю)|сторінк(?:и|ою|у)|folder|page|section");

const LINK = is("посилан(?:ня|ням|нями|ь)|links?|linking");
const LEADS = is("посила(?:ється|ються)|вед(?:е|уть)|веду|вказу(?:є|ють)|links?|linking|points?|pointing");
const TO = is("на|to");

/** Words that say "pages", and those that lead up to a condition. */
const PAGES = is("сторінк(?:а|и|у|ах|ами)|сторінок|нотатк(?:а|и|у|ах)|нотаток|запис(?:и|ів)?|pages?|notes?|files?");
const LEADING = is(
  "всі|усі|все|усе|мої|моя|мою|знайди|знайти|покажи|показати|над|чим|що|які|яка|яке|який|котрі|я|ми|був|була|було|були|є|the|all|any|every|my|find|show|me|list|that|which|what|i|we|was|were|is|are|have|has|been|і|та|and",
);

const TODAY = is("сьогодні|today");
const YESTERDAY = is("вчора|учора|yesterday");
const BEFORE_YESTERDAY = is("позавчора");
const TODAYS = is(`сьогоднішн(?:ій|я|є|і|іх|ього|ю)|today's`);
const YESTERDAYS = is(`в?чорашн(?:ій|я|є|і|іх|ього|ю)|yesterday's`);
const LAST_YEAR = is("торік");
const THIS = is("цей|цього|цьому|цю|цієї|цій|this|current");
const LAST = is("минул(?:ий|ого|ому|а|у|ої|ій)|попередн(?:ій|ього|ьому)|last|previous");
const LATEST = is("останн(?:і|іх|ій|ього|ю|я|є)|last|past|previous");
const PAST = is("past");
const AGO = is("тому|ago");
const OLDER = is("старіш(?:і|а|е|ий)|старш(?:і|а|е|ий)|older");
const NEWER = is("новіш(?:і|а|е|ий)|newer|younger");
const THAN = is("за|ніж|від|than");
const LOCATIVE = is("минулому|цьому|попередньому|минулій|цій");

const UNITS = [
  ["hour", is("годин(?:а|и|у|і)?|hours?|h")],
  ["day", is("день|дня|дні|днів|добу|доби|доба|days?")],
  ["week", is("тиждень|тижн(?:я|і|ів|ю)|weeks?|week's")],
  ["month", is("місяц(?:ь|я|і|ів|ю)|months?|month's")],
  ["year", is("рік|року|роки|років|році|years?|year's")],
] as const;
type Unit = (typeof UNITS)[number][0];

const NUMBERS: [number, (token: Token | undefined) => boolean][] = [
  [1, is("один|одну|одна|a|an|one")],
  [2, is("два|дві|двох|пару|пара|two|couple")],
  [3, is("три|трьох|кілька|декілька|three|few")],
  [4, is("чотири|чотирьох|four")],
  [5, is("п'ять|п'яти|five")],
  [6, is("шість|шести|six")],
  [7, is("сім|семи|seven")],
  [8, is("вісім|восьми|eight")],
  [9, is("дев'ять|дев'яти|nine")],
  [10, is("десять|десяти|ten")],
  [11, is("одинадцять|eleven")],
  [12, is("дванадцять|twelve")],
  [15, is("п'ятнадцять|fifteen")],
  [20, is("двадцять|twenty")],
  [30, is("тридцять|thirty")],
  [60, is("шістдесят|sixty")],
  [90, is("дев'яносто|ninety")],
  [100, is("сто|hundred")],
];
const HALF = is("пів|half");
/** One of a unit, when no number is said: "тиждень тому", not "багато років тому". */
const ONE = is("день|добу|тиждень|місяць|рік|годину|day|week|month|year|hour");

const MONTHS = [
  is("січ(?:ень|ня|ні|нем)|january|jan"),
  is("лют(?:ий|ого|ому|им)|february|feb"),
  is("берез(?:ень|ня|ні|нем)|march|mar"),
  is("квіт(?:ень|ня|ні|нем)|april|apr"),
  is("трав(?:ень|ня|ні|нем)|may"),
  is("черв(?:ень|ня|ні|нем)|june|jun"),
  is("лип(?:ень|ня|ні|нем)|july|jul"),
  is("серп(?:ень|ня|ні|нем)|august|aug"),
  is("верес(?:ень|ня|ні|нем)|september|sept|sep"),
  is("жовт(?:ень|ня|ні|нем)|october|oct"),
  is("листопад(?:|а|і|у|ом)|november|nov"),
  is("груд(?:ень|ня|ні|нем)|december|dec"),
];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** From Sunday, as Date counts them. */
const WEEKDAYS = [
  is("неділ(?:я|ю|і)|sunday"),
  is("понеділ(?:ок|ка|ку)|monday"),
  is("вівтор(?:ок|ка|ку)|tuesday"),
  is("серед(?:а|у|и)|середі|wednesday"),
  is("четвер(?:|га|гу|зі)|thursday"),
  is("п'ятниц(?:я|ю|і)|friday"),
  is("субот(?:а|у|и|і)|saturday"),
];

/** What a word before a date makes of it. */
const PREPOSITIONS: ["in" | "since" | "before" | "after" | "between", (token: Token | undefined) => boolean][] = [
  ["in", is("в|у|на|за|протягом|упродовж|in|on|during|within|over|from|of")],
  ["since", is("з|із|зі|від|since")],
  ["before", is("до|before|until|till")],
  ["after", is("після|after")],
  ["between", is("між|between")],
];
/** "On today", "про вчора": these aren't when a page was changed. */
const NOT_BEFORE_A_DATE = is("на|про|for|about");
const FOR = is("за");
const ON = is("на");
/** The end of a range: "від … до …", "between … and …". */
const UP_TO = is("до|по|to|and|і|та|until|till");

// ---------------------------------------------------------------------------
// Dates, where the person is

interface Days {
  span: Span;
  /** As the panel says it. */
  name: string;
}

class Calendar {
  readonly now: Date;
  constructor(now: Date) {
    this.now = now;
  }

  day(year: number, month: number, day: number): number {
    return new Date(year, month, day).getTime();
  }

  /** `n` days (or months) before today, at its start. */
  daysAgo(n: number): number {
    const { now } = this;
    return this.day(now.getFullYear(), now.getMonth(), now.getDate() - n);
  }

  monthsAgo(n: number): number {
    const { now } = this;
    const last = new Date(now.getFullYear(), now.getMonth() - n + 1, 0).getDate();
    return this.day(now.getFullYear(), now.getMonth() - n, Math.min(now.getDate(), last));
  }

  ago(n: number, unit: Unit): number {
    if (unit === "hour") return this.now.getTime() - n * 3_600_000;
    if (unit === "day") return this.daysAgo(n);
    if (unit === "week") return this.daysAgo(7 * n);
    return this.monthsAgo(unit === "month" ? n : 12 * n);
  }

  /** The whole day, week (from Monday), month or year that `at` is in. */
  whole(at: number, unit: Unit): Span {
    const d = new Date(at);
    const [year, month, day] = [d.getFullYear(), d.getMonth(), d.getDate()];
    if (unit === "week") {
      const monday = day - ((d.getDay() + 6) % 7);
      return { from: this.day(year, month, monday), to: this.day(year, month, monday + 7) };
    }
    if (unit === "month") return { from: this.day(year, month, 1), to: this.day(year, month + 1, 1) };
    if (unit === "year") return { from: this.day(year, 0, 1), to: this.day(year + 1, 0, 1) };
    return { from: this.day(year, month, day), to: this.day(year, month, day + 1) };
  }

  date(at: number): string {
    const d = new Date(at);
    return `${MONTH_NAMES[d.getMonth()]} ${d.getDate()}${d.getFullYear() === this.now.getFullYear() ? "" : `, ${d.getFullYear()}`}`;
  }

  /** The days a span is, in words: "Dec 21", "Dec 14–20". */
  days({ from, to }: Span): string {
    if (from === null) return `before ${this.date(to!)}`;
    if (to === null) return `since ${this.date(from)}`;
    const [first, last] = [new Date(from), new Date(to - 1)];
    if (first.toDateString() === last.toDateString()) return this.date(from);
    if (first.getFullYear() !== last.getFullYear()) return `${this.date(from)} – ${this.date(to - 1)}`;
    const year = first.getFullYear() === this.now.getFullYear() ? "" : `, ${first.getFullYear()}`;
    const end = first.getMonth() === last.getMonth() ? `${last.getDate()}` : `${MONTH_NAMES[last.getMonth()]} ${last.getDate()}`;
    return `${MONTH_NAMES[first.getMonth()]} ${first.getDate()}${end.includes(" ") ? " – " : "–"}${end}${year}`;
  }
}

/** How sure it is that the words of a date ask when a page was changed. */
type Sure =
  /** Whatever stands beside it: "yesterday", "last week". */
  | "always"
  /** When no other words are asked for: "in November". */
  | "alone"
  /** Only after "changed" or "created": "on Monday", "за тиждень". */
  | "asked";

interface DateWords extends Days {
  end: number;
  sure: Sure;
}

// ---------------------------------------------------------------------------
// Reading

class Reader {
  readonly tokens: readonly Token[];
  readonly places: Places;
  readonly calendar: Calendar;

  constructor(tokens: readonly Token[], places: Places, now: Date) {
    this.tokens = tokens;
    this.places = places;
    this.calendar = new Calendar(now);
  }

  number(i: number): number | null {
    const word = this.tokens[i]?.word ?? "";
    if (/^\d{1,3}$/.test(word)) return Number(word);
    return NUMBERS.find(([, says]) => says(this.tokens[i]))?.[0] ?? null;
  }

  /** `3 тижні`, `a couple of weeks`, `тиждень`: how many of what, and where it
   * ends. `counted`: a number was said. */
  count(i: number): { n: number; unit: Unit; end: number; counted: boolean } | null {
    if (HALF(this.tokens[i])) {
      const year = is("a")(this.tokens[i + 1]) ? i + 2 : i + 1;
      return is("року|year")(this.tokens[year]) ? { n: 6, unit: "month", end: year + 1, counted: true } : null;
    }
    const said = this.number(i);
    let at = said === null ? i : i + 1;
    if (said === 1 && this.number(at) !== null) return this.count(at); // a couple, a few
    if (said !== null && is("of")(this.tokens[at])) at++;
    const unit = UNITS.find(([, says]) => says(this.tokens[at]))?.[0];
    return unit ? { n: said ?? 1, unit, end: at + 1, counted: said !== null } : null;
  }

  /** A date that begins at `i`, its preposition included. */
  date(i: number): DateWords | null {
    const { tokens, calendar } = this;
    if (i > 0 && NOT_BEFORE_A_DATE(tokens[i - 1])) return null;
    const preposition = PREPOSITIONS.find(([, says]) => says(tokens[i]))?.[0] ?? null;
    const at = preposition === null ? i : i + 1;
    if (preposition === null) return this.bareDate(i, null);
    // "На цей тиждень" is for this week, "на цьому тижні" is in it.
    if (ON(tokens[i]) && !LOCATIVE(tokens[at])) return null;
    const first = this.bareDate(at, tokens[i]);
    if (!first) return null;
    if ((preposition === "between" || preposition === "since" || is("from")(tokens[i])) && UP_TO(tokens[first.end])) {
      const last = this.bareDate(first.end + 1, tokens[first.end]);
      if (last && last.span.to! > first.span.from!) {
        const span = { from: first.span.from, to: last.span.to };
        return { span, name: calendar.days(span), end: last.end, sure: first.sure === "always" ? "always" : "alone" };
      }
    }
    if (preposition === "between") return null;
    if (preposition === "in") return first;
    const { from, to } = first.span;
    const span = preposition === "since" ? { from, to: null } : preposition === "before" ? { from: null, to: from } : { from: to, to: null };
    if (span.from === null && span.to === null) return null;
    return { ...first, span, name: calendar.days(span) };
  }

  /** A date without its preposition (`before`, when there was one). */
  bareDate(i: number, before: Token | null): DateWords | null {
    const { tokens, calendar } = this;
    const the = is("the")(tokens[i]);
    const at = the ? i + 1 : i;
    const token = tokens[at];
    if (!token || token.word === "") return null;
    const whole = (days: number, unit: Unit, name: string, end = at + 1, sure: Sure = "always"): DateWords => {
      const span = calendar.whole(calendar.daysAgo(days), unit);
      return { span, name: `${name}, ${calendar.days(span)}`, end, sure };
    };
    const day = is("день|дня")(tokens[at + 1]) ? 1 : 0;

    if (TODAY(token)) return whole(0, "day", "today");
    if (YESTERDAY(token)) return whole(1, "day", "yesterday");
    if (BEFORE_YESTERDAY(token)) return whole(2, "day", "the day before yesterday");
    if (is("day")(token) && is("before")(tokens[at + 1]) && YESTERDAY(tokens[at + 2])) return whole(2, "day", "the day before yesterday", at + 3);
    if (TODAYS(token)) return whole(0, "day", "today", at + 1 + day, day ? "always" : "asked");
    if (YESTERDAYS(token)) return whole(1, "day", "yesterday", at + 1 + day, day ? "always" : "asked");
    if (LAST_YEAR(token)) return this.period("year", 1, "last year", at + 1);

    // "In the last week" and "past week" are the seven days up to now, "last
    // week" is the one before this.
    const next = this.count(at + 1);
    const rolling = PAST(token) || (the && before !== null && is("in|within|during|over|from")(before)) || !LAST(token);
    if (LATEST(token) && next && (next.counted || rolling || next.unit === "day" || next.unit === "hour")) {
      return this.upToNow(next, "always");
    }
    if (THIS(token) || LAST(token)) {
      const word = THIS(token) ? "this" : "last";
      if (next && !next.counted && next.unit !== "hour" && next.unit !== "day") {
        return this.period(next.unit, word === "last" ? 1 : 0, `${word} ${next.unit}`, next.end);
      }
      const weekday = WEEKDAYS.findIndex((says) => says(tokens[at + 1]));
      if (weekday >= 0) return { ...this.weekday(weekday, word === "last"), end: at + 2, sure: "always" };
      return null;
    }

    // "Twenty five days ago", "half an hour ago": a number that isn't known.
    const more = this.number(at - 1) !== null || HALF(tokens[at - 1]);
    const counted = more ? null : this.count(at);
    if (counted && !counted.counted && !ONE(token)) return this.calendarDate(at, before);
    if (counted && AGO(tokens[counted.end])) {
      const { n, unit } = counted;
      const name = `${n} ${unit}${n === 1 ? "" : "s"} ago`;
      // An hour is no whole one: about then.
      if (unit === "hour") return { span: { from: calendar.ago(n + 1, unit), to: calendar.ago(n - 1, unit) }, name: `about ${name}`, end: counted.end + 1, sure: "always" };
      const span = calendar.whole(calendar.ago(n, unit), unit);
      return { span, name: `${name}, ${calendar.days(span)}`, end: counted.end + 1, sure: "always" };
    }
    // "За тиждень": within a week, or in a week's time.
    if (counted && before && FOR(before)) return this.upToNow(counted, "asked");
    return this.calendarDate(at, before);
  }

  period(unit: Unit, back: number, name: string, end: number): DateWords {
    const { calendar } = this;
    const { now } = calendar;
    const at =
      unit === "week"
        ? calendar.daysAgo(7 * back)
        : unit === "month"
          ? calendar.day(now.getFullYear(), now.getMonth() - back, 1)
          : calendar.day(now.getFullYear() - back, 0, 1);
    const span = calendar.whole(at, unit);
    return { span, name: `${name}, ${unit === "year" ? new Date(at).getFullYear() : calendar.days(span)}`, end, sure: "always" };
  }

  upToNow({ n, unit, end }: { n: number; unit: Unit; end: number }, sure: Sure): DateWords {
    const { calendar } = this;
    const span = { from: calendar.ago(n, unit), to: null };
    const name = `in the last ${n === 1 ? unit : `${n} ${unit}s`}`;
    return { span, name: unit === "hour" ? name : `${name}, ${calendar.days(span)}`, end, sure };
  }

  weekday(weekday: number, strictlyBefore: boolean): Days {
    const { calendar } = this;
    const back = (calendar.now.getDay() - weekday + 7) % 7 || (strictlyBefore ? 7 : 0);
    const span = calendar.whole(calendar.daysAgo(back), "day");
    return { span, name: `on ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekday]}, ${calendar.days(span)}` };
  }

  /** `листопад 2025`, `5 листопада`, `Nov 5, 2025`, `2026-12-05`, `2025 року`:
   * everyday words and numbers, dates only beside a word that asks for one. */
  calendarDate(at: number, before: Token | null): DateWords | null {
    const { tokens, calendar } = this;
    const today = calendar.now;
    const sure: Sure = before === null ? "asked" : "alone";
    const found = (span: Span, end: number): DateWords => ({ span, name: calendar.days(span), end, sure });
    const yearAt = (i: number) => (/^(?:19|20)\d\d$/.test(tokens[i]?.word ?? "") ? Number(tokens[i].word) : null);
    const afterYear = (i: number) => (is("рік|року|році")(tokens[i]) ? i + 1 : i);
    const monthAt = (i: number) => MONTHS.findIndex((says) => says(tokens[i]));
    const dayAt = (i: number) => {
      const day = /^(\d{1,2})(?:-?го|-?е|st|nd|rd|th)?$/.exec(tokens[i]?.word ?? "");
      return day && Number(day[1]) >= 1 && Number(day[1]) <= 31 ? Number(day[1]) : null;
    };
    const oneDay = (year: number | null, month: number, day: number, end: number) => {
      let y = year ?? today.getFullYear();
      // Without a year, the latest one there was.
      if (year === null && calendar.day(y, month, day) > today.getTime()) y--;
      const made = new Date(calendar.day(y, month, day));
      if (month < 0 || made.getMonth() !== month || made.getDate() !== day) return null; // Feb 31
      return found(calendar.whole(calendar.day(y, month, day), "day"), end);
    };
    const word = tokens[at].word;

    const iso = /^((?:19|20)\d\d)-(\d{1,2})-(\d{1,2})$/.exec(word);
    if (iso) return oneDay(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), at + 1);
    const dotted = /^(\d{1,2})\.(\d{1,2})(?:\.((?:19|20)\d\d))?$/.exec(word);
    if (dotted) return oneDay(dotted[3] ? Number(dotted[3]) : null, Number(dotted[2]) - 1, Number(dotted[1]), at + 1);

    const weekday = WEEKDAYS.findIndex((says) => says(tokens[at]));
    if (weekday >= 0) return { ...this.weekday(weekday, false), end: at + 1, sure: "asked" };

    const day = dayAt(at);
    if (day !== null && monthAt(at + 1) >= 0) {
      const year = yearAt(at + 2);
      // ("March 5" comes below.)
      return oneDay(year, monthAt(at + 1), day, year === null ? at + 2 : afterYear(at + 3));
    }
    const month = monthAt(at);
    if (month >= 0) {
      const dayNext = yearAt(at + 1) === null ? dayAt(at + 1) : null;
      const yearNext = at + (dayNext === null ? 1 : 2);
      const year = yearAt(yearNext);
      const end = year === null ? yearNext : afterYear(yearNext + 1);
      if (dayNext !== null) return oneDay(year, month, dayNext, end);
      // Without a year, the latest one that has begun.
      const y = year ?? (month <= today.getMonth() ? today.getFullYear() : today.getFullYear() - 1);
      const span = calendar.whole(calendar.day(y, month, 1), "month");
      const named = found(span, end);
      return { ...named, name: `in ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][month]}${y === today.getFullYear() ? "" : ` ${y}`}` };
    }
    const year = yearAt(at);
    if (year !== null) return { ...found(calendar.whole(calendar.day(year, 0, 1), "year"), afterYear(at + 1)), name: `in ${year}` };
    return null;
  }

  /** What is asked of a page's dates from `i` on. `sure`: what a date needs
   * when no word before it asks for one. `like`: the date before it, with an
   * "або" between them. */
  dated(i: number, alone: boolean, like: "changed" | "created" | null = null): { kind: "changed" | "created"; days: Days; end: number } | null {
    const { tokens, calendar } = this;
    const verb = (at: number) => (CHANGED(tokens[at]) ? "changed" : CREATED(tokens[at]) ? "created" : null);
    const recently = (): Days => {
      const span = { from: calendar.daysAgo(7), to: null };
      return { span, name: `in the last 7 days, ${calendar.days(span)}` };
    };
    // "Older than 3 months", "не змінювані за останні 2 місяці".
    const older = OLDER(tokens[i]);
    if ((older || NEWER(tokens[i])) && THAN(tokens[i + 1])) {
      const count = this.count(i + 2);
      if (!count) return null;
      const at = calendar.ago(count.n, count.unit);
      const span = older ? { from: null, to: at } : { from: at, to: null };
      return { kind: "changed", days: { span, name: calendar.days(span) }, end: count.end };
    }
    if (NOT(tokens[i]) && verb(i + 1) === "changed") {
      const date = this.date(i + 2);
      // Not changed in a time that goes on till now: changed before it.
      if (!date || date.span.from === null || (date.span.to !== null && date.span.to <= calendar.now.getTime())) return null;
      const span = { from: null, to: date.span.from };
      return { kind: "changed", days: { span, name: calendar.days(span) }, end: date.end };
    }

    const asks = verb(i);
    if (asks !== null) {
      if (RECENTLY(tokens[i + 1])) return { kind: asks, days: recently(), end: i + 2 };
      const date = this.date(i + 1) ?? null;
      return date && { kind: asks, days: date, end: date.end };
    }
    if (NEW(tokens[i])) {
      const date = this.date(PAGES(tokens[i + 1]) ? i + 2 : i + 1);
      return date && { kind: "created", days: date, end: date.end };
    }
    if (RECENTLY(tokens[i])) {
      const next = verb(i + 1);
      if (next !== null) return { kind: next, days: recently(), end: i + 2 };
      return PAGES(tokens[i + 1]) ? { kind: "changed", days: recently(), end: i + 1 } : null;
    }

    if (LATEST_ONES(tokens[i]) && PAGES(tokens[i + 1])) return { kind: "changed", days: recently(), end: i + 1 };

    const date = this.date(i);
    if (!date) return null;
    // "Вчора створені", "що я вчора змінював".
    const after = verb(date.end);
    if (after !== null) return { kind: after, days: date, end: date.end + 1 };
    if (like !== null) return { kind: like, days: date, end: date.end };
    const beside = (TODAYS(tokens[date.end - 1]) || YESTERDAYS(tokens[date.end - 1])) && PAGES(tokens[date.end]);
    return date.sure === "always" || beside || (alone && date.sure === "alone") ? { kind: "changed", days: date, end: date.end } : null;
  }

  /** "З відкритими задачами", "with pictures and a table": each thing asked
   * for, and where its own word begins and ends. */
  things(i: number): { thing: Thing; start: number; end: number }[] {
    const { tokens } = this;
    let at = i;
    let said = false;
    if (WITH(tokens[at])) [at, said] = [at + 1, true];
    else if (is("де|в|у")(tokens[at])) {
      const is_ = is("є");
      if (is("де")(tokens[at]) && is_(tokens[at + 1])) [at, said] = [at + 2, true];
      else if (is("яких")(tokens[at + 1]) && is_(tokens[at + 2])) [at, said] = [at + 3, true];
    }
    const found: { thing: Thing; start: number; end: number }[] = [];
    for (;;) {
      if (said && ARTICLE(tokens[at])) at++;
      const open = OPEN(tokens[at]);
      const noun = open ? at + 1 : at;
      const thing: Thing | null = TASKS(tokens[noun])
        ? open || (said && TODOS(tokens[noun]))
          ? "openTasks"
          : said
            ? "tasks"
            : null
        : open || !said
          ? null
          : PICTURES(tokens[noun])
            ? "pictures"
            : TABLE(tokens[noun])
              ? "table"
              : null;
      // "A table of contents", "pictures of cats".
      if (thing === null || is("of")(tokens[noun + 1])) break;
      // "With photos or tables" can't be asked.
      if (OR(tokens[noun + 1])) return [];
      found.push({ thing, start: at, end: noun + 1 });
      said = true;
      if (!AND(tokens[noun + 1])) break;
      at = noun + 2;
      if (WITH(tokens[at])) at++;
    }
    return found;
  }

  /** The names in `among` that begin at `i`: the ones with the most words, and
   * of those the ones spelled the same. `part`: some of a name's words will do,
   * when it is the only name that has them. */
  named(i: number, among: readonly Named[], part = false): { found: Named[]; end: number } | null {
    const { tokens } = this;
    const quoted = tokens[i]?.quoted;
    if (quoted != null) {
      const found = among.filter((name) => name.folded === quoted);
      if (found.length > 0) return { found, end: i + 1 };
    }
    // Each word typed, and the token it ends. (A name may have quotes in it.)
    const typed: { word: string; end: number; quoted: boolean }[] = [];
    for (let at = i; at < tokens.length && typed.length < 12; at++) {
      const words = wordsOf(tokens[at].quoted ?? tokens[at].word);
      words.forEach((word, n) => typed.push({ word, end: n === words.length - 1 ? at + 1 : -1, quoted: tokens[at].quoted !== null }));
    }
    if (typed.length === 0) return null;
    let best: { found: Named[]; end: number; words: number; exact: number } | null = null;
    const take = (name: Named, from: number, count: number) => {
      const end = typed[count - 1]?.end ?? -1;
      if (end < 0) return;
      // What is in quotes is only looked for, unless the name has some.
      if (typed.slice(0, count).some(({ quoted }) => quoted) && !/["«»„“”]/.test(name.folded)) return;
      let exact = 0;
      for (let n = 0; n < count; n++) {
        if (!sameNoun(typed[n].word, name.words[from + n])) return;
        if (typed[n].word === name.words[from + n]) exact++;
      }
      if (best && (best.words > count || (best.words === count && best.exact > exact))) return;
      if (best && best.words === count && best.exact === exact) best.found.push(name);
      else best = { found: [name], end, words: count, exact };
    };
    for (const name of among) if (name.words.length > 0 && name.words.length <= typed.length) take(name, 0, name.words.length);
    if (best !== null || !part) return best;
    for (const name of among) for (let from = 0; from < name.words.length; from++) take(name, from, 1);
    return best !== null && (best as { found: Named[] }).found.length === 1 ? best : null;
  }

  /** "У Клієнтах", "в папці Клієнти", "з архіву", "in the Projects folder". */
  place(i: number): { places: Place[]; end: number } | null {
    const { tokens } = this;
    const from = !IN(tokens[i]);
    if (from && !FROM(tokens[i])) return null;
    let at = i + 1;
    // ("The" may begin the name.)
    const its = this.named(at, this.places.places);
    if (!its && is("the")(tokens[at])) at++;
    const folder = !its && FOLDER(tokens[at]);
    if (folder) at++;
    const named = its ?? this.named(at, this.places.places, folder);
    // "З клієнтами" is with them, not from where they are.
    if (!named || (from && !folder && INSTRUMENTAL.test(tokens[named.end - 1].word))) return null;
    return { places: named.found.map(placeOf), end: !folder && is("folder|page")(tokens[named.end]) ? named.end + 1 : named.end };
  }

  /** "З посиланням на Бриф", "що посилаються на Бриф", "links to Brief". */
  links(i: number): { pages: { path: string; title: string }[]; end: number } | null {
    const { tokens } = this;
    let at = i;
    if (WITH(tokens[at])) at++;
    if (is("a")(tokens[at])) at++;
    if (!(LINK(tokens[at]) || (at === i && LEADS(tokens[at]))) || !TO(tokens[at + 1])) return null;
    const named = this.named(at + 2, this.places.pages) ?? (is("the")(tokens[at + 2]) ? this.named(at + 3, this.places.pages) : null);
    return named && { pages: named.found.map(pageOf), end: named.end };
  }

  /** Where what can't be asked for ends that begins at `i` ("не з фото"). */
  denied(i: number): number | null {
    if (!NO(this.tokens[i])) return null;
    const at = ARTICLE(this.tokens[i + 1]) ? i + 2 : i + 1;
    return this.links(at)?.end ?? this.things(at).at(-1)?.end ?? this.dated(at, true)?.end ?? this.place(at)?.end ?? null;
  }

  /** The conditions, each with its tokens. `alone`: a date that needs no other
   * words beside it counts. */
  conditions(alone: boolean): { condition: Condition; first: number; end: number }[] {
    const { tokens } = this;
    const found: { condition: Condition; first: number; end: number }[] = [];
    let free = 0;
    for (let i = 0; i < tokens.length; ) {
      const add = (condition: DistributedOmit<Condition, "at">, first: number, end: number) => {
        // The words that lead up to it: "all pages that were …".
        let from = first;
        while (from > free && (LEADING(tokens[from - 1]) || PAGES(tokens[from - 1]))) from--;
        // An "і" belongs to it only between two conditions, or at the start.
        while (from < first && AND(tokens[from]) && from > 0 && from !== free) from++;
        const to = PAGES(tokens[end]) ? end + 1 : end;
        found.push({ condition: { ...condition, at: [0, 0] } as Condition, first: from, end: to });
        free = to;
        i = to;
      };
      const last = found.at(-1);
      /** What it is another one of: "вчора або сьогодні". */
      const other = last && last.end === i - 1 && OR(tokens[i - 1]) ? last : null;
      const before = other?.condition;
      /** It and the one before it are one condition, in either. */
      const join = (condition: Condition, end: number) => {
        [other!.condition, other!.end] = [condition, end];
        [free, i] = [end, end];
      };
      /** Either of two different things can't be asked: words, both. */
      const drop = (end: number) => {
        found.pop();
        [free, i] = [end, end];
      };
      // "У Клієнтах або Рецептах": another name.
      if (before?.kind === "in") {
        const named = this.named(i, this.places.places);
        if (named) {
          join({ ...before, places: [...before.places, ...named.found.map(placeOf)] }, named.end);
          continue;
        }
      }
      if (before?.kind === "links") {
        const named = this.named(i, this.places.pages);
        if (named) {
          join({ ...before, pages: [...before.pages, ...named.found.map(pageOf)] }, named.end);
          continue;
        }
      }
      const links = this.links(i);
      if (links && other) {
        drop(links.end);
        continue;
      }
      if (links) {
        add({ kind: "links", pages: links.pages }, i, links.end);
        continue;
      }
      const things = this.things(i);
      if (things.length > 0 && other) {
        drop(things.at(-1)!.end);
        continue;
      }
      if (things.length > 0) {
        things.forEach(({ thing, end, start }, n) => {
          const next = things[n + 1];
          const goes: [number, number] | undefined =
            next && n === 0 ? [tokens[start].start, tokens[next.start].start] : undefined;
          add({ kind: "has", thing, ...(goes ? { goes } : {}) }, n === 0 ? i : things[n - 1].end, end);
        });
        continue;
      }
      const dated = this.dated(i, alone, before?.kind === "changed" || before?.kind === "created" ? before.kind : null);
      if (dated && before && before.kind === dated.kind) {
        join({ ...before, spans: [...before.spans, dated.days.span], when: `${before.when} or ${dated.days.name}` }, dated.end);
        continue;
      }
      if (dated && other) {
        drop(dated.end);
        continue;
      }
      if (dated) {
        add({ kind: dated.kind, spans: [dated.days.span], when: dated.days.name }, i, dated.end);
        continue;
      }
      const denied = this.denied(i);
      if (denied !== null) {
        i = denied;
        continue;
      }
      const place = this.place(i);
      if (place && before?.kind === "in") {
        join({ ...before, places: [...before.places, ...place.places] }, place.end);
        continue;
      }
      if (place && other) {
        drop(place.end);
        continue;
      }
      if (place) {
        add({ kind: "in", places: place.places, path: false }, i, place.end);
        continue;
      }
      i++;
    }
    return found;
  }
}

type DistributedOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const oneSpace = (text: string) => text.replace(/\s+/g, " ").trim();
/** `typed` without `ranges`. */
const without = (typed: string, ranges: readonly (readonly [number, number])[]) =>
  oneSpace([...ranges].sort((a, b) => b[0] - a[0]).reduce((text, [from, to]) => `${text.slice(0, from)} ${text.slice(to)}`, typed));

/** `Клієнти/Пекарня/`: what the path up to its last slash names, or null. A
 * part names a place by its whole title, or by three letters or more that its
 * title or a word in it begins with (`20/12` is no path into `2025`), below the
 * part before it, however deep. */
function pathIn(typed: string, { places }: Places): { places: Place[]; end: number } | null {
  const slash = typed.lastIndexOf("/");
  if (slash < 0) return null;
  const parts = typed.slice(0, slash).split("/").map((part) => fold(part.trim()));
  if (parts.includes("")) return null;
  let found: readonly Named[] = [];
  for (const [n, part] of parts.entries()) {
    const scored = places
      .filter((place) => n === 0 || found.some((base) => place.above.includes(base.node)))
      .map((place) => {
        const title = inPath(place.folded);
        const at = title.indexOf(part);
        const starts = at >= 0 && (at === 0 || !/[\p{Alphabetic}\p{N}]/u.test(title[at - 1]));
        const fits = title === part ? 3 : part.length < 3 || /^\p{N}+$/u.test(part) || !starts ? 0 : at === 0 ? 2 : 1;
        return { place, fits };
      })
      .filter(({ fits }) => fits > 0);
    if (scored.length === 0) return null;
    const best = Math.max(...scored.map(({ fits }) => fits));
    const fitting = scored.filter(({ fits }) => fits === best).map(({ place }) => place);
    // Below another part, the nearest one.
    const nearest = Math.min(...fitting.map(({ depth }) => depth));
    found = n === 0 ? fitting : fitting.filter(({ depth }) => depth === nearest);
  }
  // The whole way from the top, as going into a place writes it: that one.
  const whole = found.filter(({ above, node }) => parts.length === above.length + 1 && [...above, node].every(({ title }, n) => inPath(fold(title.trim())) === parts[n]));
  if (whole.length > 0) found = whole;
  return { places: [...found].sort((a, b) => a.depth - b.depth).map(placeOf), end: slash + 1 };
}

/** Reads what was typed. `now`: the moment it is asked, for "yesterday". */
export function readQuery(typed: string, places: Places, now: Date): Reading {
  const path = pathIn(typed, places);
  const from = path?.end ?? 0;
  const tokens = tokensOf(typed.slice(from)).map((token) => ({ ...token, start: token.start + from, end: token.end + from }));
  const reader = new Reader(tokens, places, now);
  let found = reader.conditions(false);
  const covered = (conditions: typeof found) => conditions.reduce((sum, { first, end }) => sum + end - first, 0);
  if (covered(found) < tokens.length) {
    // "У листопаді" is when the pages were changed if nothing else is asked for.
    const all = reader.conditions(true);
    if (covered(all) === tokens.length) found = all;
  }
  const conditions = found.map(({ condition, first, end }, n): Condition => {
    // The comma before it is no word of what is left.
    const before = /[,;]\s*$/.exec(typed.slice(0, tokens[first].start));
    const free = n === 0 ? from : tokens[found[n - 1].end - 1].end;
    const start = before && before.index >= free ? before.index : tokens[first].start;
    return { ...condition, at: [start, tokens[end - 1].end] };
  });
  if (path) conditions.unshift({ kind: "in", places: path.places, path: true, at: [0, path.end] });
  return { typed, text: without(typed, conditions.map(({ at }) => at)), conditions };
}

/** What was typed, without `condition` and its words. */
export const withoutCondition = ({ typed }: Reading, condition: Condition): string => without(typed, [condition.goes ?? condition.at]);

/** The same words looked for as words, those of each condition next to each
 * other, so a page that says "вчора" is found too (or "and/or", in a notebook
 * with a folder `Android`: its quote is left open, as it may still be typed);
 * null without a condition, and for a path alone. */
export function literalQuery({ typed, conditions, text }: Reading): string | null {
  const said = conditions.filter((condition) => condition.kind !== "in" || !condition.path);
  if (said.length === 0) return conditions.length === 0 || text === "" ? null : `"${oneSpace(typed.replace(/["«»„“”]/g, " "))}`;
  const phrases = said.map(({ at }) => `"${oneSpace(typed.slice(...at).replace(/["«»„“”,;]/g, " "))}"`);
  return [text, ...phrases].filter(Boolean).join(" ");
}

/** The small words of a sentence, which say nothing of what is looked for. */
const SMALL = is(
  "в|у|на|з|із|зі|до|від|за|по|про|для|над|чим|і|й|та|а|я|ми|ти|мені|мене|нам|мій|моя|моє|мої|мою|де|що|як|який|яка|яке|які|той|те|ці|цей|це|є|був|була|було|були|всі|усі|все|усе|знайди|знайти|покажи|показати|a|an|the|of|to|in|on|at|for|with|from|about|and|or|i|me|my|we|our|is|are|was|were|did|do|does|have|has|had|that|this|which|what|where|when|find|show|write|all|any",
);

/** What is looked for when nothing has `text` as it was typed: without the
 * small words of a sentence ("де я писав про …"), and each word without its
 * ending, so that `вивіску` finds `вивіска`. What is in quotes stays. Null when
 * that is the same, or nothing is left. */
export function looserText(text: string): string | null {
  const tokens = tokensOf(text);
  const kept = tokens.filter((token) => token.quoted !== null || !(token.word === "" || SMALL(token) || PAGES(token) || CHANGED(token)));
  const looser = kept.map((token) => (token.quoted !== null ? text.slice(token.start, token.end) : wordsOf(token.word).map(stemOf).join(" ") || token.word));
  const same = kept.length === tokens.length && kept.every((token, i) => token.quoted !== null || looser[i] === token.word);
  return same || looser.length === 0 ? null : looser.join(" ");
}

const listed = (names: readonly string[]) => (names.length < 3 ? names.join(" or ") : `${names[0]} and ${names.length - 1} more`);

/** A condition as the panel says it. */
export function describeCondition(condition: Condition): string {
  switch (condition.kind) {
    case "changed":
      return `Last changed ${condition.when}`;
    case "created":
      return `Created ${condition.when}`;
    case "has":
      return { openTasks: "With open tasks", tasks: "With tasks", pictures: "With pictures", table: "With a table" }[condition.thing];
    case "in":
      return `In ${listed(condition.places.map(({ title, folder }) => (condition.places.length > 1 ? folder.split("/").join(" › ") : title)))}`;
    case "links":
      return `Links to ${listed(condition.pages.map(({ path, title }) => (condition.pages.length > 1 ? path.replace(/\.md$/i, "").split("/").join(" › ") : title)))}`;
  }
}
