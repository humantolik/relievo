// The thread the tools run in (runner.ts): it has the engine, and does one call at a
// time.

import { parentPort } from "node:worker_threads";
import { Engine } from "./engine.ts";
import type { FromWorker, ToWorker, WorkerSetup } from "./runner.ts";
import { notebookTools } from "./tools.ts";

export function serveTools({ engine: options, notebook }: WorkerSetup): void {
  const port = parentPort!;
  const say = (said: FromWorker) => port.postMessage(said);
  const engine = new Engine({ ...options, onStart: (pid) => say({ engine: pid }), onEnd: (pid) => say({ ended: pid }) });
  const tools = new Map(notebookTools(engine.store(), notebook).map((tool) => [tool.name, tool]));
  port.on("message", (asked: ToWorker) => {
    if ("stop" in asked) {
      // (Only this thread can see its engine to its end: a killed one that nobody
      // waits for stays in the list of processes.)
      void engine.kill().then(() => process.exit());
      return;
    }
    const { id, name, args, client } = asked;
    void tools.get(name)!.call(args, client).then((result) => say({ id, result }));
  });
}
