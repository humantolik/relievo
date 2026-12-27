// Where the person left a notebook: the app opens there the next time, also
// after a crash. Kept by the app on this device, for each notebook, never in the
// notebook (src-tauri/src/place.rs). It is no record of what was opened: only the
// last page.

import { invoke } from "@tauri-apps/api/core";

/** What of a page is at the top of the window: its block (a top-level one,
 * counted from 0) and how far below the top edge that starts, in CSS pixels
 * (negative: it is cut). A block stays where it is when what is above the text
 * changes, as pixels wouldn't. */
export interface ScrollPlace {
  block: number;
  offset: number;
}

export interface NotebookPlace {
  /** The open page; one that was closed for a moment (a rename) stays. */
  page: string | null;
  /** Null: at its top. */
  scroll: ScrollPlace | null;
  /** The rows of the sidebar that show what is under them (PageNode.id). */
  open: readonly string[];
  /** In CSS pixels; null: as the app has it. */
  sidebarWidth: number | null;
  sidebarHidden: boolean;
}

export const NO_PLACE: NotebookPlace = { page: null, scroll: null, open: [], sidebarWidth: null, sidebarHidden: false };

/** A place as Rust keeps it. */
interface Kept {
  page: string | null;
  block: number | null;
  offset: number;
  open: readonly string[];
  sidebarWidth: number | null;
  sidebarHidden: boolean;
}

/** Where the person left the open notebook. Whatever goes wrong, it opens as the
 * first time. */
export async function readPlace(): Promise<NotebookPlace> {
  const kept = await invoke<Kept | null>("read_place").catch(() => null);
  if (!kept) return NO_PLACE;
  const { page, block, offset, open, sidebarWidth, sidebarHidden } = kept;
  return { page, scroll: block === null ? null : { block, offset }, open, sidebarWidth, sidebarHidden };
}

function writePlace(workspace: string, { page, scroll, open, sidebarWidth, sidebarHidden }: NotebookPlace): Promise<void> {
  const place: Kept = { page, block: scroll?.block ?? null, offset: scroll?.offset ?? 0, open, sidebarWidth, sidebarHidden };
  return invoke<void>("write_place", { workspace, place });
}

/** How long after a change it is written: a crash loses no more than that. */
export const KEEP_MS = 700;

/** Keeps the place of the open notebook up to date on the disk: the changes of a
 * moment together, one write at a time, the newest last. One that fails is only
 * tried again with the next change: nothing depends on it. */
export class PlaceKeeper {
  #workspace: string | null = null;
  #place: NotebookPlace = NO_PLACE;
  #written = "";
  #timer: ReturnType<typeof setTimeout> | null = null;
  #writing: Promise<void> = Promise.resolve();

  /** `place` was read for `workspace`: from here on its changes are kept. */
  start(workspace: string, place: NotebookPlace) {
    this.#workspace = workspace;
    this.#place = place;
    this.#written = JSON.stringify(place);
  }

  /** Another folder is open: what changes now is no notebook's. */
  stop() {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#workspace = null;
  }

  note(change: Partial<NotebookPlace>) {
    if (this.#workspace === null) return;
    this.#place = { ...this.#place, ...change };
    this.#timer ??= setTimeout(() => void this.flush(), KEEP_MS);
  }

  /** Writes what changed now. Never rejects. */
  flush(): Promise<void> {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    const [workspace, place, text] = [this.#workspace, this.#place, JSON.stringify(this.#place)];
    if (workspace !== null && text !== this.#written) {
      this.#written = text;
      this.#writing = this.#writing.then(() => writePlace(workspace, place)).catch(() => {
        if (this.#written === text) this.#written = "";
      });
    }
    return this.#writing;
  }
}
