// The Tauri side of the headless app: what src-tauri/src/lib.rs does with
// each command the page sends, over the TypeScript copy of the file code
// (test/fs-commands.ts) on real files. check.mjs fails when lib.rs has a
// command this table doesn't, and `pnpm typecheck` reads this file too, for a
// call the copy no longer takes that way.
//
// Not here: the journal of a rename or move a crash stopped (the copy has
// none), so its commands answer that there is nothing to finish.

import { promises as fs, watch } from "node:fs";
import path from "node:path";
import { proposalOps } from "../appCode.mjs";
import { fsCommands, fsOps, toResult } from "../fs-commands.ts";
import { Seen } from "../history.ts";
import { sha256 } from "../workspaceTree.ts";

const two = (n) => String(n).padStart(2, "0");

/** lib.rs's stamp(): the local time, as trash events are named. */
function stamp() {
  const t = new Date();
  return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}.${two(t.getMinutes())}.${two(t.getSeconds())}`;
}

/** lib.rs's utc_now(). */
const utcNow = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

const fail = (error) => Promise.reject(error);
const io = (message) => ({ kind: "io", message });

/** What capabilities/default.json lets the page open. */
const OPENABLE = /^(https?:\/\/|mailto:)/i;

/** panels::read_picked. */
async function readPicked(file) {
  const name = path.basename(file);
  const stat = await fs.stat(file).catch((e) => fail(io(`${name}: ${e.message}`)));
  if (!stat.isFile()) throw io(`${name}: not a file`);
  const bytes = await fs.readFile(file).catch((e) => fail(io(`${name}: ${e.message}`)));
  return { name, dataBase64: bytes.toString("base64"), lastModified: Math.floor(stat.mtimeMs) };
}

const TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  heic: "image/heic",
};

/** media::workspace_file: a file of the open folder for the page to show,
 * never a hidden one, one outside, or one the app stays out of (links included). */
export async function workspaceFile(root, uriPath) {
  const rel = decodeURIComponent(uriPath.replace(/^\/+/, ""));
  const real = await fsOps.shownFile(root, rel);
  const ext = path.extname(rel).slice(1).toLowerCase();
  return { body: await fs.readFile(real), contentType: TYPES[ext] ?? "application/octet-stream" };
}

/**
 * `appData`: where the app would keep its own files (recovery copies).
 * `host`: what the commands do outside the folder (server.mjs): `panel(ask)`
 * shows a native panel and resolves to the paths picked, or null; `openUrl`,
 * `setTitle`, `copied(text)`, `setAppearance(appearance)` (null: as macOS has it), `exit`, `quitAnswered(cancelled)`,
 * `unknown(cmd)`, `pageTouched(page)`: something happened to the open page's file.
 */
export function createBridge({ appData, host }) {
  let open = null;
  const declined = new Set();
  const dismissed = new Set();
  /** settings.rs's look, for every folder. */
  let look = null;
  /** Where the person left each folder (place.rs), by its real path. */
  const places = new Map();
  const used = new Map();
  /** Which toggles and cards were left open or closed, the same way. */
  const folds = new Map();
  let appearance = null;
  let textSize = null;
  let pageWidth = null;
  /** The open page's folder, watched (watch.rs). */
  let watching = null;
  let inFlight = 0;
  const failures = [];

  const workspace = () => open ?? fail({ kind: "noWorkspace" });
  const real = (p) => fs.realpath(p).catch(() => p);
  const askedFor = async (root, folder) => {
    const answer = await fsCommands.ipcEnsureAskedFor(/** @type {any} */ (undefined), root, folder);
    if (!answer.ok) throw answer.error;
  };

  /** lib.rs's page_lock: one command that moves or writes pages at a time. */
  let lock = Promise.resolve();
  const locked = (run) => async (args) => {
    const mine = lock.then(() => run(args));
    lock = mine.catch(() => undefined);
    return mine;
  };

  /** AppState::open, without finishing a journal and without removing the
   * recovery copies whose page holds them already (they aren't listed). */
  async function openFolder(root) {
    const key = sha256(await real(root)).slice(0, 32);
    const proposals = { folder: path.join(appData, "proposals", key), journal: path.join(appData, "journal", `${key}.json`) };
    // (`seen`: what the app remembers of its pages, for their earlier versions.)
    open = { root, recovery: path.join(appData, "recovery", key), proposals, seen: new Seen(root) };
  }

  const fromAndTo = (moves) => moves.map(({ from, to }) => [from, to]);
  /** A page operation: what it writes and moves is the app's own (AppState::operate). */
  const operated = async (moves, work) => (await workspace()).seen.operate(moves, work);

  const noJournal = async ({ workspace: folder }) => {
    await askedFor((await workspace()).root, folder);
    return null;
  };

  const commands = {
    get_workspace: async () => open?.root ?? null,
    choose_workspace: async () => {
      const picked = await host.panel({ kind: "folder" });
      if (picked === null) return null;
      await openFolder(picked[0]);
      return picked[0];
    },
    pick_files: async ({ multiple, filter }) => {
      const picked = await host.panel({ kind: "file", multiple, filter });
      return picked === null ? null : Promise.all(picked.map(readPicked));
    },
    list_tree: async () => {
      const { root, seen } = await workspace();
      const entries = await fsOps.listTree(root);
      // (On the side, as in the app: AppState::look_around.)
      void locked(() => seen.lookAround())().catch(() => undefined);
      return entries;
    },
    ignored_folders: async () => fsOps.ignoredFolders((await workspace()).root),
    unused_ignore_lines: async () => fsOps.unusedIgnoreLines((await workspace()).root),
    search_text: async (a) => fsOps.searchText((await workspace()).root, a),
    pages_naming: async (a) => fsOps.pagesNaming((await workspace()).root, a.name, a.since),
    open_tasks: async (a) => fsOps.openTasksOf((await workspace()).root, a.first, a.open),
    pages_linking: async (a) => fsOps.pagesLinking((await workspace()).root, a.names, a.open),
    used_pages: async () => used.get(await real((await workspace()).root)) ?? null,
    keep_used_pages: async (a) => {
      const { root } = await workspace();
      await askedFor(root, a.workspace);
      used.set(await real(root), a.text);
    },
    kept_folds: async () => folds.get(await real((await workspace()).root)) ?? null,
    keep_folds: async (a) => {
      const { root } = await workspace();
      await askedFor(root, a.workspace);
      folds.set(await real(root), a.text);
    },
    chosen_appearance: async () => appearance,
    choose_appearance: async (a) => {
      appearance = a.appearance;
      await host.setAppearance(appearance);
    },
    read_page: async (a) => {
      const { root, seen } = await workspace();
      const page = await fsOps.readPage(root, a.path);
      await locked(() => seen.read(a.path, page.text))();
      return page;
    },
    look_at_page: async (a) => {
      const { root, seen } = await workspace();
      const look = await fsOps.lookAtPage(root, a.path, a.knownHash, a.waitedMs);
      if (look.kind === "changed") await locked(() => seen.lookAgain(a.path))();
      return look;
    },
    watch_page: async (a) => {
      watching?.close();
      watching = null;
      if (a.page === null) return;
      const { root } = await workspace();
      const name = path.basename(a.page).normalize("NFC");
      // (The folder, not the file: another one may take its place.)
      watching = watch(path.dirname(path.join(root, a.page)), (_, changed) => {
        if (changed === null || String(changed).normalize("NFC") === name) host.pageTouched?.(a.page);
      });
      watching.on("error", () => undefined);
    },
    page_history: async (a) => fsOps.pageHistory((await workspace()).root, a.path),
    read_version: async (a) => fsOps.readVersion((await workspace()).root, a.path, a.id),
    keep_version: locked(async (a) => (await workspace()).seen.keep(a.path, a.why)),
    read_pages: async (a) => fsOps.readPages((await workspace()).root, a.paths),
    read_format: async () => fsOps.readFormat((await workspace()).root),
    write_format: async (a) => {
      const { root } = await workspace();
      const written = await fsOps.writeFormat(root, a.workspace);
      declined.delete(await real(root));
      await fsCommands.ipcKeepNone(/** @type {any} */ (undefined), root, false);
      return written;
    },
    format_declined: async () => declined.has(await real((await workspace()).root)),
    decline_format: async (a) => {
      const { root } = await workspace();
      await askedFor(root, a.workspace);
      declined.add(await real(root));
      await fsCommands.ipcKeepNone(/** @type {any} */ (undefined), root, true);
    },
    vault_warning: async () => {
      const { root } = await workspace();
      return dismissed.has(await real(root)) ? null : fsOps.enclosingVault(root);
    },
    dismiss_vault_warning: async (a) => {
      const { root } = await workspace();
      await askedFor(root, a.workspace);
      dismissed.add(await real(root));
    },
    reduces_transparency: async () => false,
    // (No glass without a real window: the choice isn't offered here.)
    glass_there: async () => ["painted"],
    read_glass: async () => "painted",
    write_glass: async () => undefined,
    show_glass: async () => "painted",
    still_picture: async () => null,
    window_colour: async () => undefined,
    read_text_size: async () => textSize,
    write_text_size: async (a) => {
      textSize = a.size;
    },
    read_page_width: async () => pageWidth,
    write_page_width: async (a) => {
      pageWidth = a.width;
    },
    // (No print panel here: `shot --paper` shows what would be on the paper.)
    print_page: async (a) => {
      await host.printed?.(a.title);
      return true;
    },
    copy_text: async (a) => {
      await host.copied(a.text);
      return true;
    },
    read_look: async () => look,
    write_look: async (a) => {
      look = a.look;
    },
    read_place: async () => places.get(await real((await workspace()).root)) ?? null,
    write_place: async (a) => {
      const { root } = await workspace();
      await askedFor(root, a.workspace);
      places.set(await real(root), a.place);
    },
    write_page: locked(async (a) => {
      const { root, seen } = await workspace();
      return seen.write(a.path, a.text, a.keepMine, () => fsOps.writePage(root, a.path, a.text, a.expectedHash, a.keepMine, stamp(), a.first));
    }),
    save_attachment: locked(async (a) => fsOps.saveAttachment((await workspace()).root, a.page, a.name, a.dataBase64)),
    create_page: locked((a) => operated([], async () => fsOps.createPage((await workspace()).root, a.workspace, a.path, a.text, a.writes))),
    duplicate_page: locked((a) => operated([], async () => fsOps.duplicatePage((await workspace()).root, a.workspace, a.from, a.to, a.pages, a.writes))),
    move_pages: locked((a) => operated(fromAndTo(a.moves), async () => fsOps.movePages((await workspace()).root, a.workspace, a.moves, a.writes))),
    restore_pages: locked((a) => operated(fromAndTo(a.moves), async () => fsOps.restorePages((await workspace()).root, a.workspace, a.moves, a.writes))),
    take_journal_note: async () => null,
    // (The settings are in memory here.)
    take_settings_note: async () => null,
    retry_journal: noJournal,
    set_aside_journal: noJournal,
    journal_status: noJournal,
    move_to_trash: locked(async (a) => {
      const { root } = await workspace();
      return operated((event) => a.paths.map((rel) => [rel, `${event}/${rel}`]), () => fsOps.moveToTrash(root, a.workspace, a.paths, stamp()));
    }),
    list_trash: async () => fsOps.listTrash((await workspace()).root),
    trash_contents: async () => fsOps.trashContents((await workspace()).root),
    empty_trash: locked(async (a) => fsOps.emptyTrash((await workspace()).root, a.workspace, a.entries, null)),
    read_root_order: async () => fsOps.readRootOrder((await workspace()).root),
    // (What agents propose: made by the connector's engine, started with this
    // app's data folder as `--app-data`. All four under
    // the lock: Rust asks whose turn it is instead, pageops::turn.)
    proposals_list: locked(async () => {
      const { root, proposals } = await workspace();
      return proposalOps.list(root, proposals);
    }),
    proposal_show: locked(async (a) => {
      const { root, proposals } = await workspace();
      return proposalOps.show(root, proposals, a.id);
    }),
    proposal_accept: locked(async (a) => {
      const { root, proposals } = await workspace();
      return operated(fromAndTo(a.moves), () => proposalOps.accept(root, a.workspace, proposals, a.id, a.seen, a.notebook, a.moves, a.writes, a.ends, a.part ?? undefined, utcNow()));
    }),
    proposal_reject: locked(async (a) => {
      const { root, proposals } = await workspace();
      return proposalOps.reject(root, a.workspace, proposals, a.id, utcNow());
    }),
    write_recovery: async (a) => fsOps.writeRecovery((await workspace()).recovery, a.id, a.path, a.text, a.baseHash),
    list_recoveries: async () => {
      const { root, recovery } = await workspace();
      return fsOps.listRecoveries(root, recovery);
    },
    remove_recovery: async (a) => fsOps.removeRecovery((await workspace()).recovery, a.id),
    trash_recovery: async (a) => {
      const { root, recovery } = await workspace();
      return fsOps.trashRecovery(root, recovery, a.id, stamp());
    },
    trash_edits: async (a) => {
      const { root, recovery } = await workspace();
      return fsOps.trashEdits(root, recovery, a.id, a.path, a.text, stamp());
    },
    restore_recovery: locked(async (a) => {
      const { root, recovery } = await workspace();
      return operated([], () => fsOps.restoreRecovery(root, recovery, a.id, stamp(), true));
    }),
    exit_app: async () => host.exit(),
    cancel_quit: async () => host.quitAnswered(),
    refuse_quit: async () => host.quitAnswered(),
    "plugin:window|set_title": async (a) => host.setTitle(a.value),
    // (The title bar isn't in a picture.)
    "plugin:window|set_background_color": async () => null,
    "plugin:window|destroy": async () => host.exit(),
    "plugin:opener|open_url": async (a) => {
      if (!OPENABLE.test(a.url)) throw `Not allowed to open url ${a.url}`;
      host.openUrl(a.url);
    },
  };

  return {
    commands: Object.keys(commands),
    openFolder,
    root: () => open?.root ?? null,
    busy: () => inFlight > 0,
    /** Commands that answered with an error, oldest first (`console --all`). */
    failures,
    /** The page's invoke: `{ ok, value }`, or `{ ok: false, error }` with
     * what the Rust command would reject with. */
    async invoke(cmd, args) {
      const run = Object.hasOwn(commands, cmd) ? commands[cmd] : null;
      if (!run) {
        host.unknown(cmd);
        return { ok: false, error: `Command ${cmd} not found` };
      }
      // A panel waits for the tester: that isn't the app at work.
      const counts = cmd !== "choose_workspace" && cmd !== "pick_files";
      if (counts) inFlight++;
      try {
        const answer = await toResult(async () => run(args)).catch((error) => {
          // A plain string is how Tauri itself refuses; anything else that
          // isn't an FsError is a bug in the copy of the file code.
          if (typeof error !== "string") host.unknown(`${cmd} (${error?.stack ?? error})`);
          return { ok: false, error: typeof error === "string" ? error : io(String(error)) };
        });
        if (!answer.ok) failures.push(`${cmd}: ${JSON.stringify(answer.error)}`);
        return "value" in answer ? { ok: true, value: answer.value ?? null } : answer;
      } finally {
        if (counts) inFlight--;
      }
    },
  };
}
