// The planning of the page operations by name, as the worker is asked for it
// (planning.ts). All pure functions of a snapshot: nothing here reads the disk
// or the window.

import { findBacklinks } from "./backlinks";
import { planDuplicate } from "./duplicate";
import { planIcon } from "./pageIconPlan";
import { planCreate, planDelete, planJoin, planMove, planRename, planReorder, planRestore } from "./pageOps";
import { viewOf } from "./proposalView";
import { planCleanUp, unusedFiles } from "./unusedFiles";

export const planners = {
  create: planCreate,
  duplicate: planDuplicate,
  icon: planIcon,
  rename: planRename,
  move: planMove,
  join: planJoin,
  reorder: planReorder,
  delete: planDelete,
  restore: planRestore,
  unused: unusedFiles,
  cleanUp: planCleanUp,
  /** No plan, but it reads as much: "what links here" (ui/useBacklinks.ts). */
  backlinks: findBacklinks,
  proposal: viewOf,
};

export type Planners = typeof planners;

/** What the worker is asked, and what it answers. */
export interface PlanRequest {
  id: number;
  name: keyof Planners;
  args: unknown[];
}
export type PlanAnswer = "ready" | { id: number; value: unknown } | { id: number; error: string };

export const runPlanner = (name: keyof Planners, args: unknown[]): unknown => (planners[name] as (...args: unknown[]) => unknown)(...args);
