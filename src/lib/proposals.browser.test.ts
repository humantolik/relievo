// What an agent proposes, worked out where the app does it: in the worker, in WebKit,
// over the window's own calls (docs/proposals.md). The rest is tested in Node
// (test/proposals.test.ts), where there is no worker.

import { afterEach, expect, test } from "vitest";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { tauriProposalStore } from "./api";
import { loadSnapshot } from "./pageOps";
import { planProposal } from "./planning";
import { acceptProposal, listProposals, rejectProposal, showProposal } from "./proposals";

let ws: TestWorkspace;
afterEach(() => ws.dispose());

const PAGE = "---\ntags: [a]\n---\n> [!card|blue]- Plan\n> *   one\n\nSee [Team](../Team.md) and [own](./Own.md).\n\nLast\n";

test("a proposal is worked out in the worker, taken in part, and the lines not taken stay to the byte", async () => {
  ws = await createTestWorkspace({ "Notes/Plan.md": PAGE, "Notes/Own.md": "o\n", "Team.md": "t\n", "Work.md": "w\n", "Home.md": "[Plan](./Notes/Plan.md) [[Plan]]\n" });
  const store = tauriProposalStore(ws.root);
  const id = await ws.propose({ page: "Notes/Plan.md", why: "Shorter, and with its team.", text: PAGE.replace("one", "ONE").replace("Last", "LAST"), to: "Work/Kitchen.md", name: "Kitchen" });
  const [shown, snapshot] = [await store.proposalShow(id), await loadSnapshot(store)];
  expect((await planProposal("proposal", snapshot, shown, [], {}, undefined)).away).toBe(true);

  const whole = await showProposal(store, id);
  expect(whole.refusal).toBeNull();
  expect(whole.pieces).toHaveLength(2);
  expect(whole.others.map(({ page }) => page)).toEqual(["Home.md"]);
  const view = await showProposal(store, id, {}, { taken: [1], place: true });
  const { page } = await acceptProposal(store, view);
  expect(page).toBe("Work/Kitchen.md");
  expect(await ws.read("Work/Kitchen.md")).toBe(PAGE.replace("./Own.md", "../Notes/Own.md").replace("Last", "LAST"));
  expect(await ws.read("Home.md")).toBe("[Kitchen](./Work/Kitchen.md) [[Kitchen]]\n");
  expect((await listProposals(store)).proposals).toMatchObject([{ id, state: "accepted", refused: { of: 2, pieces: [[4, 5, 4, 5]], place: false } }]);
});

test("one turned down changes nothing, and a new page is made as proposed", async () => {
  ws = await createTestWorkspace({ "Home.md": "h\n" });
  const store = tauriProposalStore(ws.root);
  const [no, yes] = [await ws.propose({ page: "Home.md", why: "No.", text: "x\n" }), await ws.propose({ page: "New.md", why: "Yes.", text: "# n\n" })];
  await rejectProposal(store, no);
  await acceptProposal(store, await showProposal(store, yes));
  expect(await ws.read("Home.md")).toBe("h\n");
  expect(await ws.read("New.md")).toBe("# n\n");
  expect((await listProposals(store)).proposals.map(({ state }) => state)).toEqual(["rejected", "accepted"]);
});
