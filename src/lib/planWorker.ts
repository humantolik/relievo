// The worker the page operations are planned in (planning.ts), so that a page of
// megabytes, which takes seconds to read, never keeps the window from answering.

import { runPlanner, type PlanAnswer, type PlanRequest } from "./planners";

const port = self as unknown as { postMessage(answer: PlanAnswer): void; onmessage: ((message: MessageEvent<PlanRequest>) => void) | null };

port.onmessage = ({ data: { id, name, args } }) => {
  try {
    port.postMessage({ id, value: runPlanner(name, args) });
  } catch (e) {
    port.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
port.postMessage("ready");
