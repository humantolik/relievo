// Toggles and cards stay as the person left them, open or closed (the owner,
// 2026-12-23). The mark in the file (`[!toggle]-`) says how a block opens the first
// time, and for everybody else; what a person does to it on the screen is theirs, and
// is kept here: by the app on this Mac, in its own data (src-tauri/src/used.rs), never
// in the file, which opening and closing doesn't change.
//
// Only blocks that stand otherwise than their mark says are kept, so one just made as
// `[!toggle]-`, which is open while it is written, stays open. A block is known by its
// type, its title and which of those alike it is: it keeps its state when the page is
// edited around it, here or in another program. (A mark changed since says what was kept.)

/** A block that isn't as its mark says. */
export interface KeptFold {
  type: string;
  title: string;
  /** Which one of those with that type and title, from the page's top. */
  nth: number;
  closed: boolean;
}

type FoldsByPage = Readonly<Record<string, readonly KeptFold[]>>;

/** Past this many pages, the ones left longest ago go. */
const MOST_PAGES = 500;
/** No more of a title is needed to tell it from others. */
export const TITLE_LENGTH = 80;

/** `folds` with the blocks of the page at `path`, as the page left last. */
export function withPage(folds: FoldsByPage, path: string, page: readonly KeptFold[]): FoldsByPage {
  const { [path]: _, ...others } = folds;
  const pages = Object.entries(others);
  if (page.length === 0) return others;
  return Object.fromEntries([...pages.slice(Math.max(0, pages.length + 1 - MOST_PAGES)), [path, page]]);
}

/** `folds` after pages were renamed or moved: `path` says where one is now. What was kept
 * for a page that was there before and is gone goes. */
export function movedPages(folds: FoldsByPage, path: (page: string) => string): FoldsByPage {
  const entries = Object.entries(folds).map(([page, blocks]) => ({ page, now: path(page), blocks }));
  return Object.fromEntries([...entries.filter(({ page, now }) => page === now), ...entries.filter(({ page, now }) => page !== now)].map(({ now, blocks }) => [now, blocks]));
}

const isFold = (kept: unknown): kept is KeptFold => {
  const { type, title, nth, closed } = (kept ?? {}) as Partial<KeptFold>;
  return typeof type === "string" && typeof title === "string" && Number.isInteger(nth) && typeof closed === "boolean";
};

/** What was kept, or nothing when it isn't that. */
export function readFolds(text: string | null): FoldsByPage {
  try {
    const kept: unknown = JSON.parse(text ?? "{}");
    if (typeof kept !== "object" || kept === null || Array.isArray(kept)) return {};
    return Object.fromEntries(Object.entries(kept).flatMap(([page, blocks]) => (Array.isArray(blocks) && blocks.every(isFold) ? [[page, blocks]] : [])));
  } catch {
    return {};
  }
}

/** Keeps them for the open notebook: read when it opens, written at each change, one
 * write at a time, the newest last. One that fails is tried again with the next. */
export class FoldKeeper {
  #workspace: string | null = null;
  #folds: FoldsByPage = {};
  #written = "";
  #writing: Promise<void> = Promise.resolve();

  constructor(private readonly write: (workspace: string, text: string) => Promise<void>) {}

  /** `text` was kept for `workspace`. */
  start(workspace: string, text: string | null) {
    this.#workspace = workspace;
    this.#folds = readFolds(text);
    this.#written = JSON.stringify(this.#folds);
  }

  /** Another folder is open: what changes now is no notebook's. */
  stop() {
    this.#workspace = null;
    this.#folds = {};
  }

  /** The blocks of a page that aren't as their marks say. */
  of(path: string): readonly KeptFold[] {
    return this.#folds[path] ?? [];
  }

  keep(path: string, page: readonly KeptFold[]) {
    if (JSON.stringify(page) !== JSON.stringify(this.of(path))) this.#change(withPage(this.#folds, path, page));
  }

  /** Pages were renamed or moved: `path` says where one is now. */
  moved(path: (page: string) => string) {
    this.#change(movedPages(this.#folds, path));
  }

  #change(folds: FoldsByPage) {
    const workspace = this.#workspace;
    if (workspace === null) return;
    this.#folds = folds;
    const text = JSON.stringify(folds);
    this.#writing = this.#writing.then(async () => {
      // (Only the newest: what came meanwhile is written next.)
      if (text === this.#written || (this.#workspace === workspace && text !== JSON.stringify(this.#folds))) return;
      await this.write(workspace, text).then(
        () => void (this.#written = text),
        () => undefined,
      );
    });
  }

  /** Once all of it is written, or couldn't be. */
  settled(): Promise<void> {
    return this.#writing;
  }
}
