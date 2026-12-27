// Runs the contract table in fs-contract.json against the TypeScript copy of
// the Rust file code that the WebKit tests use (test/fs-commands.ts).
// src-tauri/src/contract_tests.rs runs the same table against the Rust code,
// so the copy can't drift from the app unnoticed. The table's "about" field
// describes its format.

import { promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { KeepWhy } from "../../src/lib/api.ts";
import { sumOf } from "../../src/lib/planCheck.ts";
import type { AcceptPart } from "../../src/lib/proposals.ts";
import { fsOps, toResult, type TrashKind } from "../fs-commands.ts";
import { clock, momentIn } from "../history.ts";
import { proposalOps } from "../proposal-commands.ts";
import { compareTree, matches, readTree, resolve, unlockTree, writeTree, type Node, type Tree } from "../workspaceTree.ts";

interface Case {
  name: string;
  op: string;
  args: Record<string, unknown>;
  each?: Record<string, unknown>[];
  before: Tree | null;
  outside?: Tree;
  appData?: Tree;
  result?: unknown;
  error?: Record<string, unknown>;
  after: Tree | "unchanged" | null;
  outsideAfter?: Tree | "unchanged";
  appDataAfter?: Tree | "unchanged";
  batch3?: string[];
}

const CASE_KEYS = [
  "name",
  "note",
  "batch3",
  "op",
  "args",
  "each",
  "before",
  "outside",
  "appData",
  "result",
  "error",
  "after",
  "outsideAfter",
  "appDataAfter",
];

/** The workspace's folder for recovery copies, inside the app data folder
 * of a case (the app uses a hash of the workspace's path instead). */
const COPIES = "recovery/this-workspace";
/** The workspace's journal of a rename or move a crash stopped, in the same
 * app data folder (the app uses `journal/<key>.json`). */
const JOURNAL = "journal/this-workspace.json";

/** The workspace's proposals, there too (the app uses `proposals/<key>`). */
const PROPOSALS = "proposals/this-workspace";

const table = JSON.parse(readFileSync(new URL("./fs-contract.json", import.meta.url), "utf8")) as {
  batch3: { tags: Record<string, string> };
  cases: Case[];
};
// More cases, in the same format: earlier versions of pages.
table.cases.push(...(JSON.parse(readFileSync(new URL("./history.json", import.meta.url), "utf8")) as { cases: Case[] }).cases);

/** Calls the copy of each command the way the WebKit tests' bridge does. */
function runOp(root: string, copies: string, op: string, args: Record<string, unknown>): Promise<unknown> {
  const text = (key: string): string => {
    if (typeof args[key] !== "string") throw new Error(`${op} needs a string ${key}`);
    return args[key];
  };
  const flag = (key: string): boolean => {
    if (typeof args[key] !== "boolean") throw new Error(`${op} needs a boolean ${key}`);
    return args[key];
  };
  const texts = (key: string): string[] => {
    const items = args[key];
    if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) {
      throw new Error(`${op} needs a list of strings ${key}`);
    }
    return items;
  };
  /** A list of objects, each with these string fields (moves, writes). */
  const records = <K extends string>(key: string, fields: readonly K[]): Record<K, string>[] => {
    const items = args[key];
    if (!Array.isArray(items) || !items.every((item) => isObject(item) && fields.every((f) => typeof item[f] === "string"))) {
      throw new Error(`${op} needs a list of {${fields.join(", ")}} ${key}`);
    }
    return items as Record<K, string>[];
  };
  const moves = () => records("moves", ["from", "to"]);
  const writes = () => records("writes", ["path", "text", "expectedHash"]);
  /** The folder a page operation was planned on; left out, the workspace. */
  const plannedOn = () => path.join(root, typeof args.workspace === "string" ? args.workspace : ".");
  // The case's app data folder holds `recovery/this-workspace`.
  const appData = path.join(copies, "..", "..");
  const proposals = { folder: path.join(appData, PROPOSALS), journal: path.join(appData, JOURNAL) };
  switch (op) {
    case "proposals_list":
      return proposalOps.list(root, proposals);
    case "proposal_show":
      return proposalOps.show(root, proposals, text("id"));
    case "proposal_accept":
      // (Without a `notebook`: shown this very moment.)
      return (typeof args.notebook === "string" ? Promise.resolve(args.notebook) : proposalOps.show(root, proposals, text("id")).then((shown) => shown.notebook ?? "", () => "")).then(async (notebook) => {
        // (Without `ends`: as a window says that makes no mistake.)
        const said = args.ends as { page: string; holds: string }[] | undefined;
        const ends = said ? said.map(({ page, holds }) => ({ page, sum: sumOf(holds) })) : await proposalOps.endsOf(root, proposals, text("id"), writes());
        return proposalOps.accept(root, plannedOn(), proposals, text("id"), text("seen"), notebook, moves(), writes(), ends, args.part as AcceptPart | undefined, text("at"));
      });
    case "proposal_reject":
      return proposalOps.reject(root, plannedOn(), proposals, text("id"), text("at"));
    case "save_keeping":
      return fsOps.writePage(root, text("path"), text("text"), text("expectedHash"), flag("keepMine"), text("stamp"), flag("first"));
    case "keep_text":
      return fsOps.keep(root, text("path"), text("text"), text("why") as KeepWhy, args.by === undefined ? null : text("by"));
    case "keep_version":
      return fsOps.keepPage(root, text("path"), text("why") as KeepWhy);
    case "page_history":
      return fsOps.pageHistory(root, text("path"));
    case "read_version":
      return fsOps.readVersion(root, text("path"), text("id"));
    case "follow_page":
      return fsOps.followOutside(root, [[text("from"), text("to")]]);
    case "clean_history":
      return fsOps.cleanAll(root);
    case "read_page":
      return fsOps.readPage(root, text("path"));
    case "write_page":
      return fsOps.writePage(root, text("path"), text("text"), text("expectedHash"), flag("keepMine"), text("stamp"));
    case "save_attachment":
      return fsOps.saveAttachment(root, text("page"), text("name"), text("dataBase64"));
    case "save_to_trash":
      return fsOps.saveToTrash(root, text("path"), text("what") as TrashKind, text("stamp"), Buffer.from(text("text"), "utf8"));
    case "move_to_trash":
      return fsOps.moveToTrash(root, plannedOn(), texts("paths"), text("stamp"));
    case "list_tree":
      return fsOps.listTree(root);
    case "ignored_folders":
      return fsOps.ignoredFolders(root);
    case "unused_ignore_lines":
      return fsOps.unusedIgnoreLines(root);
    case "search_text":
      return fsOps.searchText(root, args as unknown as Parameters<typeof fsOps.searchText>[1]);
    case "open_tasks":
      return fsOps.openTasksOf(root, args.first === undefined ? null : text("first"), args.open as { path: string; text: string } | undefined);
    case "pages_linking":
      return fsOps.pagesLinking(root, texts("names"), args.open as { path: string; text: string } | undefined);
    case "create_page":
      return fsOps.createPage(root, plannedOn(), text("path"), text("text"), args.writes === undefined ? [] : writes());
    case "pages_naming":
      // (Each copy says in its own way whether something changed.)
      return fsOps.pagesNaming(root, text("name")).then(({ version: _, ...said }) => said);
    case "duplicate_page":
      return fsOps.duplicatePage(root, plannedOn(), text("from"), text("to"), args.pages as never, writes());
    case "move_pages":
      return fsOps.movePages(root, plannedOn(), moves(), writes());
    case "restore_pages":
      return fsOps.restorePages(root, plannedOn(), moves(), writes());
    case "list_trash":
      return fsOps.listTrash(root);
    case "trash_contents":
      return fsOps.trashContents(root);
    case "empty_trash":
      return fsOps.emptyTrash(root, plannedOn(), texts("entries"), path.join(appData, JOURNAL));
    case "read_root_order":
      return fsOps.readRootOrder(root);
    case "read_pages":
      return fsOps.readPages(root, texts("paths"));
    case "read_trash_page":
      return fsOps.readTrashPage(root, text("path"));
    case "read_format":
      return fsOps.readFormat(root);
    case "write_format":
      return fsOps.writeFormat(root, path.join(root, text("workspace")));
    case "enclosing_vault":
      return vaultFromTheFolderAbove(root, text("workspace"));
    case "write_recovery":
      return fsOps.writeRecovery(copies, text("id"), text("path"), text("text"), text("baseHash"));
    case "list_recoveries":
      return fsOps.listRecoveries(root, copies);
    case "remove_recovery":
      return fsOps.removeRecovery(copies, text("id"));
    case "trash_recovery":
      return fsOps.trashRecovery(root, copies, text("id"), text("stamp"));
    case "trash_edits":
      return fsOps.trashEdits(root, copies, text("id"), text("path"), text("text"), text("stamp"));
    case "restore_recovery":
      return fsOps.restoreRecovery(root, copies, text("id"), text("stamp"));
    default:
      throw new Error(`unknown op ${op}`);
  }
}

/** enclosing_vault's result in the table: relative to the folder the workspace
 * and `../outside` are in. */
async function vaultFromTheFolderAbove(root: string, workspace: string): Promise<string | null> {
  const vault = await fsOps.enclosingVault(path.join(root, workspace));
  return vault === null ? null : path.relative(await fs.realpath(path.dirname(root)), vault);
}

const isDir = (abs: string) =>
  fs.stat(abs).then(
    (s) => s.isDirectory(),
    () => false,
  );

async function runCase(c: Case, args: Record<string, unknown>): Promise<string[]> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-contract-"));
  // "out" is a prefix of "outside": a check that compares path text
  // instead of whole folder names lets the escape cases through.
  const root = path.join(tmp, "out");
  const outside = path.join(tmp, "outside");
  // The app's data folder exists only when the case gives one.
  const appData = path.join(tmp, "app-data");
  let locked = false;
  try {
    if (c.before) locked = await writeTree(root, c.before);
    locked = (await writeTree(outside, c.outside ?? {})) || locked;
    if (c.appData) locked = (await writeTree(appData, c.appData)) || locked;

    const problems: string[] = [];
    // (`heldOpen`: another program has the file open for writing.)
    const held = Object.entries(c.before ?? {}).flatMap(([rel, entry]) => (isObject(entry) && entry.heldOpen === true ? [path.join(root, rel)] : []));
    for (const abs of held) fsOps.holdOpen(abs);
    // What the app would see: the command's value as JSON (undefined fields dropped).
    clock.fixed = typeof args.now === "string" ? momentIn(args.now) : null;
    const outcome = await toResult(() => runOp(root, path.join(appData, COPIES), c.op, args)).finally(() => (clock.fixed = null));
    for (const abs of held) fsOps.holdOpen(abs, false);
    if ((c.result === undefined) === (c.error === undefined)) throw new Error("a case has exactly one of result and error");
    if (outcome.ok) {
      const value = JSON.parse(JSON.stringify(outcome.value ?? null));
      if (c.error) problems.push(`returned ${JSON.stringify(value)}, expected the error ${JSON.stringify(c.error)}`);
      else if (!matches(resolve(c.result), value)) {
        problems.push(`returned ${JSON.stringify(value)}, expected ${JSON.stringify(resolve(c.result))}`);
      }
    } else {
      const error = outcome.error as Record<string, unknown>;
      if (!c.error) problems.push(`failed with ${JSON.stringify(error)}, expected ${JSON.stringify(resolve(c.result))}`);
      else if (!Object.entries(c.error).every(([k, v]) => matches(v, error[k]))) {
        problems.push(`failed with ${JSON.stringify(error)}, expected ${JSON.stringify(c.error)}`);
      }
    }

    const after = c.after === "unchanged" ? c.before : c.after;
    const rootExists = await isDir(root);
    if (after && rootExists) problems.push(...compareTree("after", after, await readTree(root)));
    else if (after) problems.push("after: the workspace folder is gone");
    else if (rootExists) problems.push("after: a workspace folder was created");
    const outsideAfter = !c.outsideAfter || c.outsideAfter === "unchanged" ? (c.outside ?? {}) : c.outsideAfter;
    problems.push(...compareTree("outside", outsideAfter, await readTree(outside)));
    const appDataAfter = !c.appDataAfter || c.appDataAfter === "unchanged" ? c.appData : c.appDataAfter;
    const appDataExists = await fs.stat(appData).then(
      () => true,
      () => false,
    );
    if (appDataAfter && (await isDir(appData))) problems.push(...compareTree("appData", appDataAfter, await readTree(appData)));
    else if (appDataAfter) problems.push("appData: the app's data folder is gone");
    else if (appDataExists) {
      problems.push(`appData: the app's data folder was made: ${JSON.stringify([...(await readTree(appData)).keys()])}`);
    }
    return problems;
  } finally {
    await readTree(tmp).catch(() => undefined); // makes every folder readable again
    if (locked) await unlockTree(tmp);
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

test("the contract table is well formed", () => {
  const names = new Set<string>();
  for (const c of table.cases) {
    expect(names.has(c.name), `two cases are named ${c.name}`).toBe(false);
    names.add(c.name);
    for (const key of Object.keys(c)) expect(CASE_KEYS, `${c.name}: unknown key ${key}`).toContain(key);
    for (const tag of c.batch3 ?? []) expect(Object.keys(table.batch3.tags), `${c.name}: unknown batch3 tag`).toContain(tag);
  }
});

test("a stray file named like an Object key still counts as unexpected", () => {
  const onDisk = new Map<string, Node>([["constructor", { kind: "file", bytes: Buffer.from("x"), mode: 0o644 }]]);
  expect(compareTree("workspace", {}, onDisk)).toEqual([expect.stringContaining('unexpected "constructor"')]);
});

/** Whether the disk the cases run on ignores letter case, as the Mac's does. */
async function diskIgnoresCase(): Promise<boolean> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-case-"));
  try {
    await fs.writeFile(path.join(dir, "Probe"), "");
    return await fs.stat(path.join(dir, "probe")).then(
      () => true,
      () => false,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
const ignoresCase = await diskIgnoresCase();

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Why a case can only run on the Mac, or null. The table is made for the
 * Mac's disk; elsewhere (the Linux machine of Claude Code on the web) these
 * cases are skipped, by name, and HANDOFF.md lists them for the Mac run.
 * contract_tests.rs skips the same ones. */
function needsTheMac(c: Case, args: Record<string, unknown>): string | null {
  const trees = [c.before, c.outside, c.appData].filter((t): t is Tree => isObject(t));
  const setsUp = (wanted: (entry: Record<string, unknown>) => boolean) =>
    trees.some((tree) => Object.values(tree).some((entry) => isObject(entry) && wanted(entry)));
  if (process.platform !== "darwin") {
    if (setsUp((entry) => entry.locked === true)) return "a locked file (chflags uchg)";
    if (setsUp((entry) => entry.deny !== undefined)) return "an access list (chmod +a)";
    if (setsUp((entry) => entry.born !== undefined)) return "a file's creation date";
    if (setsUp((entry) => entry.heldOpen !== undefined)) return "who has a file open";
  }
  // A page path that names a file in `before` only when letter case is
  // ignored, in a case that expects that file to be found (a refusal reads
  // the same on either disk).
  if (c.result === undefined) return null;
  const names = Object.keys(c.before ?? {});
  for (const key of ["path", "page"]) {
    const value = args[key];
    if (typeof value !== "string" || names.includes(value)) continue;
    if (!ignoresCase && names.some((name) => name.toLowerCase() === value.toLowerCase())) return "a disk that ignores letter case";
  }
  return null;
}

describe.each(table.cases)("$name", (c) => {
  const base = resolve(c.args) as Record<string, unknown>;
  for (const variant of c.each ?? [{}]) {
    const args = { ...base, ...(resolve(variant) as Record<string, unknown>) };
    const label = JSON.stringify(variant);
    const reason = needsTheMac(c, args);
    if (reason) {
      test.skip(`${label} (needs the Mac: ${reason})`, () => {});
      continue;
    }
    test(label, async () => {
      // Trees and results may hold `$hash` and `$text` too.
      const problems = await runCase(resolve(c) as Case, args);
      expect(problems.join("\n")).toBe("");
    });
  }
});
