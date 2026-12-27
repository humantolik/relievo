// Types for the Node-side commands in test/fs-commands.ts,
// test/oracle-commands.ts and test/browser-proposals.ts.

import type { KeepWhy, Look, NamingPages, OpenPage, PageFile, PageHistory, PageMove, PageRead, PageTasks, PageWrite, TextAsk, TextResults, TrashEvent, UnusedIgnoreLine, WrittenPage } from "../lib/api";
import type { Proposing } from "./proposing";

interface OracleReference {
  source: string;
  kind: string;
  written: string;
  verdict: "ok" | "missing" | "ambiguous" | "outside" | "external";
  target: string | null;
  candidates: string[];
  reach: "relative" | "root" | "shorter" | null;
  hint?: string;
}

type CommandResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

declare module "vitest/browser" {
  interface BrowserCommands {
    mouse: (action: "move" | "down" | "up", x?: number, y?: number) => Promise<void>;
    ipcEnclosingVault: (root: string) => Promise<CommandResult<string | null>>;
    makeWorkspace: (files: Record<string, string>) => Promise<{ root: string; recoveryDir: string }>;
    removeWorkspace: (root: string) => Promise<void>;
    fileSnapshot: (abs: string) => Promise<{ base64: string; mtimeNs: string; ino: string }>;
    readText: (abs: string) => Promise<string>;
    writeText: (abs: string, text: string) => Promise<void>;
    renameFile: (from: string, to: string) => Promise<void>;
    setMode: (abs: string, mode: number) => Promise<void>;
    setTimes: (abs: string, changed: number, made: number) => Promise<void>;
    listDir: (abs: string, options?: { missingOk?: boolean }) => Promise<string[]>;
    workspaceTree: (root: string) => Promise<string[]>;
    ipcLookAtPage: (root: string, rel: string, knownHash: string, waitedMs: number) => Promise<CommandResult<Look>>;
    ipcReadPage: (root: string, rel: string) => Promise<CommandResult<{ text: string; hash: string }>>;
    ipcWritePage: (
      root: string,
      rel: string,
      text: string,
      expectedHash: string,
      keepMine: boolean,
      first: boolean,
    ) => Promise<CommandResult<{ hash: string; trashed?: string; historyFailed?: string }>>;
    ipcPageHistory: (root: string, rel: string) => Promise<CommandResult<PageHistory>>;
    ipcReadVersion: (root: string, rel: string, id: string) => Promise<CommandResult<PageFile>>;
    ipcKeepVersion: (root: string, rel: string, why: KeepWhy) => Promise<CommandResult<string | null>>;
    forgetSeen: (root: string) => Promise<void>;
    ipcListTree: (root: string) => Promise<CommandResult<unknown>>;
    ipcIgnoredFolders: (root: string) => Promise<CommandResult<string[]>>;
    ipcUnusedIgnoreLines: (root: string) => Promise<CommandResult<UnusedIgnoreLine[]>>;
    ipcSearchText: (root: string, ask: TextAsk & { open?: OpenPage | null }) => Promise<CommandResult<TextResults>>;
    ipcOpenTasks: (root: string, first: string | null, open: OpenPage | null) => Promise<CommandResult<PageTasks[]>>;
    ipcPagesLinking: (root: string, names: string[], open: OpenPage | null) => Promise<CommandResult<string[]>>;
    ipcReadFormat: (root: string) => Promise<CommandResult<unknown>>;
    ipcWriteFormat: (root: string, workspace: string) => Promise<CommandResult<unknown>>;
    ipcKeepNone: (root: string, none: boolean) => Promise<CommandResult<undefined>>;
    ipcEnsureAskedFor: (root: string, workspace: string) => Promise<CommandResult<undefined>>;
    ipcEnsureWritable: (root: string) => Promise<CommandResult<undefined>>;
    ipcWriteRecovery: (
      copies: string,
      id: string,
      rel: string,
      text: string,
      baseHash: string,
    ) => Promise<CommandResult<null>>;
    ipcListRecoveries: (root: string, copies: string) => Promise<CommandResult<unknown>>;
    ipcRemoveRecovery: (copies: string, id: string) => Promise<CommandResult<null>>;
    ipcTrashRecovery: (root: string, copies: string, id: string) => Promise<CommandResult<string | null>>;
    ipcTrashEdits: (root: string, copies: string, id: string, rel: string, text: string) => Promise<CommandResult<string>>;
    ipcRestoreRecovery: (root: string, copies: string, id: string) => Promise<CommandResult<unknown>>;
    ipcSaveAttachment: (root: string, page: string, name: string, dataBase64: string) => Promise<CommandResult<string>>;
    ipcCreatePage: (root: string, workspace: string, rel: string, text: string, writes: PageWrite[]) => Promise<CommandResult<string>>;
    ipcPagesNaming: (root: string, name: string, since: string | null) => Promise<CommandResult<NamingPages>>;
    ipcDuplicatePage: (root: string, workspace: string, from: string, to: string, pages: PageWrite[], writes: PageWrite[]) => Promise<CommandResult<string>>;
    ipcMovePages: (root: string, workspace: string, moves: PageMove[], writes: PageWrite[]) => Promise<CommandResult<WrittenPage[]>>;
    ipcRestorePages: (root: string, workspace: string, moves: PageMove[], writes: PageWrite[]) => Promise<CommandResult<WrittenPage[]>>;
    ipcMoveToTrash: (root: string, workspace: string, paths: string[]) => Promise<CommandResult<string>>;
    ipcTrashContents: (root: string) => Promise<CommandResult<{ entries: string[]; each: number[]; pages: number; files: number }>>;
    ipcEmptyTrash: (
      root: string,
      workspace: string,
      entries: string[],
      journal: string | null,
    ) => Promise<CommandResult<{ pages: number; files: number; left: string[] }>>;
    ipcListTrash: (root: string) => Promise<CommandResult<TrashEvent[]>>;
    ipcReadRootOrder: (root: string) => Promise<CommandResult<PageFile | null>>;
    ipcReadPages: (root: string, rels: string[]) => Promise<CommandResult<PageRead[]>>;
    readBase64: (abs: string) => Promise<string>;
    /** One of the window's commands for proposals (`proposals_list`, …) on the
     * workspace at `root`, whose own folder of the app's data is `appData`. */
    ipcProposal: (root: string, appData: string, cmd: string, args: Record<string, unknown>) => Promise<CommandResult<unknown>>;
    /** What the connector leaves of a proposal (docs/proposals.md); gives its id. */
    putProposal: (root: string, appData: string, proposal: Proposing) => Promise<string>;
    /** Another program opens the page at `abs` for writing, or closes it. */
    holdOpen: (abs: string, held: boolean) => Promise<void>;
    /** The link oracle's verdict on every reference in the workspace at
     * `root` (test/linkOracle.ts's Reference, the fields the tests read). */
    linkReferences: (root: string) => Promise<OracleReference[]>;
  }
}

export {};
