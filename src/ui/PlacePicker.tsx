import { useMemo, useState } from "react";
import { findPages, similarPages, type PickablePage } from "../lib/pageSearch";
import { toldApart } from "../lib/twins";
import { NO_PAGES_IN_ASSETS } from "./usePageOps";

/** Where a page can move to: the top level, a page (into its folder), or a folder without a page. */
export interface PlaceOption extends PickablePage {
  /** A row's id in the sidebar; "" the top level. */
  key: string;
  depth: number;
  /** The page itself, or under it. */
  inside: boolean;
  here: boolean;
  /** A page named `_assets`, which holds no pages. */
  reserved: boolean;
}

/** The last places used are offered this many at a time. */
const LAST = 4;
/** Of what was typed, no more than this: the next letter says which. */
const FOUND = 50;

const whyNot = (place: PlaceOption) => (place.here ? "It is here now" : place.inside ? "A page can't go into itself" : place.reserved ? NO_PAGES_IN_ASSETS : null);

/** What `typed` finds, as the search finds pages by name: parts of words, the other
 * keyboard layout, and a slip of a letter when nothing else is found. */
export function findPlaces(places: readonly PlaceOption[], typed: string, last: readonly string[]): PlaceOption[] {
  // (Of two that fit as well, the one used last.)
  const uses = new Map(last.map((key, i) => [key, last.length - i]));
  const found = findPages(places, typed, new Map(places.flatMap((place) => (uses.has(place.key) ? [[place.path, uses.get(place.key)!] as const] : [])))).pages;
  return (found.length > 0 ? found : similarPages(places, typed)).slice(0, FOUND) as PlaceOption[];
}

interface PlacePickerProps {
  places: readonly PlaceOption[];
  /** The places moved into last, by key, the last one first. */
  last: readonly string[];
  picked: PlaceOption | null;
  busy: boolean;
  onPick: (place: PlaceOption | null) => void;
  onRun: (place: PlaceOption) => void;
}

/** Move to…: a field that finds the place by its name, over the last places used and
 * all of them as the sidebar has them. The keyboard stays in the field: the arrows
 * pick, Enter moves. */
export function PlacePicker({ places, last, picked, busy, onPick, onRun }: PlacePickerProps) {
  const [typed, setTyped] = useState("");
  const searching = typed.trim() !== "";
  const { recent, rest } = useMemo(() => {
    if (searching) return { recent: [], rest: findPlaces(places, typed, last) };
    const byKey = new Map(places.map((place) => [place.key, place]));
    return { recent: last.flatMap((key) => byKey.get(key) ?? []).filter((place) => whyNot(place) === null).slice(0, LAST), rest: places };
  }, [places, typed, searching, last]);
  /** Each row once, by what it is: a place can be in both parts. */
  const rows = [...recent.map((place) => ({ id: `last:${place.key}`, place, flat: true })), ...rest.map((place) => ({ id: `all:${place.key}`, place, flat: searching }))];
  const [at, setAt] = useState<string | null>(null);
  const open = rows.filter(({ place }) => whyNot(place) === null);

  const pick = (row: (typeof rows)[number] | undefined) => {
    setAt(row?.id ?? null);
    onPick(row?.place ?? null);
    if (row) document.getElementById(`place-${row.id}`)?.scrollIntoView({ block: "nearest" });
  };
  const type = (value: string) => {
    setTyped(value);
    // What is found first is what Enter takes; with nothing typed, nothing is.
    // (Not the next one, when the page can't go to the one that was meant.)
    const [best] = value.trim() === "" ? [] : findPlaces(places, value, last);
    const first = best && whyNot(best) === null ? best : undefined;
    setAt(first ? `all:${first.key}` : null);
    onPick(first ?? null);
  };

  const option = ({ id, place, flat }: (typeof rows)[number]) => {
    const why = whyNot(place);
    const isPicked = id === at && picked?.key === place.key;
    return (
      <button
        key={id}
        id={`place-${id}`}
        type="button"
        role="option"
        tabIndex={-1}
        data-key={place.key}
        aria-selected={isPicked}
        className={`move-target${place.key === "" ? " top-level" : ""}${isPicked ? " picked" : ""}`}
        style={{ paddingLeft: 10 + (flat ? 0 : place.depth) * 16 }}
        disabled={why !== null || busy}
        title={why ?? (place.path || undefined)}
        // (The keyboard stays in the field.)
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => pick({ id, place, flat })}
        onDoubleClick={() => onRun(place)}
      >
        {toldApart(place)}
        {flat && place.folder && <span className="move-note"> in {place.folder}</span>}
        {place.here && <span className="move-note"> (here now)</span>}
      </button>
    );
  };

  return (
    <>
      <input
        type="text"
        className="dialog-input"
        role="combobox"
        aria-label="Find a place"
        aria-expanded="true"
        aria-controls="move-places"
        aria-activedescendant={at === null ? undefined : `place-${at}`}
        placeholder="Find a place"
        data-autofocus
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        value={typed}
        disabled={busy}
        onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
          e.preventDefault();
          const now = open.findIndex(({ id }) => id === at);
          const next = open[now === -1 ? (e.key === "ArrowDown" ? 0 : open.length - 1) : now + (e.key === "ArrowDown" ? 1 : -1)];
          if (next) pick(next);
        }}
      />
      <div className="move-targets" role="listbox" id="move-places" aria-label="Places">
        {recent.length > 0 && (
          <div role="group" aria-label="Last used">
            <div className="move-part" aria-hidden="true">
              Last used
            </div>
            {rows.slice(0, recent.length).map(option)}
            <div className="move-part" aria-hidden="true">
              All
            </div>
          </div>
        )}
        {rows.slice(recent.length).map(option)}
        {rows.length === 0 && <p className="move-none">No place is called that.</p>}
      </div>
    </>
  );
}
