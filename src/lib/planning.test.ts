// Planning away from the window (planning.ts) with a stand-in for the worker:
// what happens when it can't start, fails or stops. The real one runs in
// src/ui/bigPage.browser.test.tsx.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { snapshotOf, type Snapshot } from "./pageOps";
import { isBig, isHuge, oneAtATime, planHere, planningIn, TOO_SLOW } from "./planning";
import { runPlanner, type PlanAnswer, type Planners, type PlanRequest } from "./planners";

/** A notebook with one page of `size` characters. */
const notebook = (size: number): Snapshot =>
  snapshotOf(
    ["Big.md", "A.md"].map((name) => ({ name, path: name, kind: "file" })),
    new Map([
      ["Big.md", { text: "x".repeat(size), hash: "big" }],
      ["A.md", { text: "a\n", hash: "a" }],
    ]),
  );
const BIG = notebook(400_000);
const renamed = { value: { kind: "move", path: "B.md" } };

/** A worker that answers as planWorker.ts does, or as `answer` says. */
class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage: ((message: { data: PlanAnswer }) => void) | null = null;
  onerror: ((e: { message: string; preventDefault(): void }) => void) | null = null;
  terminated = false;
  constructor(
    readonly starts: "ready" | "fails" | "hangs" = "ready",
    readonly answer: (request: PlanRequest) => PlanAnswer | null = ({ id, name, args }) => ({ id, value: runPlanner(name, args) }),
  ) {
    FakeWorker.made.push(this);
    queueMicrotask(() => {
      if (starts === "ready") this.onmessage?.({ data: "ready" });
      if (starts === "fails") this.fail("blocked");
    });
  }
  fail(message: string) {
    this.onerror?.({ message, preventDefault: () => {} });
  }
  postMessage(request: PlanRequest) {
    const answer = this.answer(structuredClone(request));
    if (answer) queueMicrotask(() => this.onmessage?.({ data: structuredClone(answer) }));
  }
  terminate() {
    this.terminated = true;
  }
}
const planningWith = (make: () => FakeWorker) => planningIn(make as unknown as () => Worker);

beforeEach(() => void (FakeWorker.made = []));
afterEach(() => void vi.useRealTimers());

test("a big notebook is planned in the worker, the next one in the same worker", async () => {
  const planning = planningWith(() => new FakeWorker());
  expect(await planning("rename", BIG, "A.md", "B")).toMatchObject({ ...renamed, away: true });
  expect(await planning("unused", BIG)).toEqual({ value: [], away: true });
  expect(FakeWorker.made).toHaveLength(1);
});

// (The folders the app stays out of and the shortcuts came from another branch
// than the worker: docs/joining.md.)
test("the worker knows the folders the app stays out of and the shortcuts, as the window does", async () => {
  const file = (text: string) => ({ text, hash: text });
  const entry = (path: string, more: object = {}) => ({ name: path.split("/").pop()!, path, kind: "file" as const, ...more });
  const snapshot = snapshotOf(
    [
      { name: "Projects", path: "Projects", kind: "dir", children: [entry("Projects/Plan.md"), entry("Projects/Short.md", { shortcut: "Big.md" }), entry("Projects/Out.md", { shortcut: null })] },
      entry("Big.md"),
    ],
    new Map([
      ["Big.md", file("x".repeat(400_000))],
      ["Projects/Plan.md", file("[a](Code/app.md) [b](../Code/app.md) [c](./Short.md)\n")],
    ]),
    null,
    new Map(),
    {},
    ["Code"],
  );
  const planning = planningWith(() => new FakeWorker());
  for (const page of ["Projects/Plan.md", "Projects/Short.md", "Projects/Out.md"]) {
    const { value, away } = await planning("move", snapshot, page, "top", {});
    expect(away).toBe(true);
    expect(value, page).toEqual((await planHere("move", snapshot, page, "top", {})).value);
    if (page === "Projects/Plan.md") expect(value).toMatchObject({ kind: "move", writes: [{ text: "[a](Code/app.md) [b](./Code/app.md) [c](./Projects/Short.md)\n" }] });
  }
});

test("an ordinary one is planned in the window, with no worker made", async () => {
  const planning = planningWith(() => new FakeWorker());
  expect(await planning("rename", notebook(1000), "A.md", "B")).toMatchObject({ ...renamed, away: false });
  expect(FakeWorker.made).toHaveLength(0);
});

test("what is planned away, by what the planner has to read", () => {
  /** `count` pages of 1,000 characters. */
  const many = (count: number) => {
    const names = Array.from({ length: count }, (_, i) => `P${i}.md`);
    return snapshotOf(names.map((name) => ({ name, path: name, kind: "file" })), new Map(names.map((name) => [name, { text: "x".repeat(1000), hash: name }])));
  };
  const where = (name: keyof Planners, snapshot: Snapshot) => (isHuge(name, snapshot) ? "always away" : isBig(name, snapshot) ? "away" : "here");
  expect([200_000, 400_000, 600_000].map((size) => where("rename", notebook(size)))).toEqual(["here", "away", "always away"]);
  expect([3000, 5000, 9000].map((count) => where("rename", many(count)))).toEqual(["here", "away", "always away"]);
  // The cleanup reads them all for their links: four times the work.
  expect([900, 1500, 2500].map((count) => where("unused", many(count)))).toEqual(["here", "away", "always away"]);
  expect(where("cleanUp", many(1500))).toBe("away");
  // A reorder reads none.
  expect(where("reorder", many(9000))).toBe("here");
  expect(where("reorder", notebook(2_000_000))).toBe("here");
});

// The review of the joined app, 2026-12-23, 4.
describe("text whose links take long to find", () => {
  const odd = (text: string) =>
    snapshotOf(
      ["Odd.md", "A.md"].map((name) => ({ name, path: name, kind: "file" })),
      new Map([
        ["Odd.md", { text: `[[A]] ${text}`, hash: "odd" }],
        ["A.md", { text: "a\n", hash: "a" }],
      ]),
    );

  test("is never read in the window, however short it is; ordinary text of that length is", () => {
    for (const text of ["[".repeat(5_000), "[[".repeat(2_500), "![[".repeat(2_500), "]".repeat(5_000), `${"[a] ".repeat(3_000)}`.replace(/ /g, "")]) expect(isHuge("rename", odd(text)), text.slice(0, 6)).toBe(true);
    const plain = ["- [ ] to do\n".repeat(5_000), "[a](./B.md) and *so* on. ".repeat(4_000), "| [[A]] | b |\n".repeat(4_000)];
    for (const text of plain) expect(isBig("rename", odd(text)), text.slice(0, 20)).toBe(false);
  });

  test("a plan that never ends is ended, says which page is to blame, and holds up none after it", async () => {
    vi.useFakeTimers();
    const planning = planningWith(() => new FakeWorker("ready", ({ id, name, args }) => (FakeWorker.made.length === 1 ? null : { id, value: runPlanner(name, args) })));
    const stuck = planning("rename", odd("[".repeat(20_000)), "A.md", "B");
    const said = expect(stuck).rejects.toThrow("This couldn't be worked out (it took too long: the text of “Odd” is made so that its links can't be read). Nothing was changed.");
    await vi.advanceTimersByTimeAsync(19_900);
    expect(FakeWorker.made[0].terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await said;
    expect(FakeWorker.made[0].terminated).toBe(true);
    expect(await planning("rename", BIG, "A.md", "B")).toMatchObject({ ...renamed, away: true });
  });

  test("a very big notebook has more time", async () => {
    vi.useFakeTimers();
    const planning = planningWith(() => new FakeWorker("ready", () => null));
    const stuck = planning("rename", notebook(8_000_000), "A.md", "B");
    const said = expect(stuck).rejects.toThrow(`(${TOO_SLOW}).`);
    await vi.advanceTimersByTimeAsync(55_000);
    expect(FakeWorker.made[0].terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(6_000);
    await said;
  });
});

describe("a worker that can't start leaves the planning to the window, from then on", () => {
  test.each<[string, () => FakeWorker]>([
    ["it can't be made", () => { throw new Error("no workers"); }],
    ["it fails to load", () => new FakeWorker("fails")],
  ])("%s", async (_, make) => {
    const making = vi.fn(make);
    const planning = planningWith(making);
    for (let i = 0; i < 2; i++) expect(await planning("rename", BIG, "A.md", "B")).toMatchObject({ ...renamed, away: false });
    expect(making).toHaveBeenCalledTimes(1);
  });

  test("it never says it is there", async () => {
    vi.useFakeTimers();
    const planning = planningWith(() => new FakeWorker("hangs"));
    const plan = planning("rename", BIG, "A.md", "B");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await plan).toMatchObject({ ...renamed, away: false });
    expect(FakeWorker.made[0].terminated).toBe(true);
  });
});

test("a planner that throws, and a worker that stops in the middle: said, and the next plan is made", async () => {
  const planning = planningWith(() => new FakeWorker("ready", ({ id, name, args }) => (name === "unused" ? { id, error: "Out of memory." } : name === "delete" ? null : { id, value: runPlanner(name, args) })));
  await expect(planning("unused", BIG)).rejects.toThrow("This couldn't be worked out: Out of memory. Nothing was changed.");
  const stopped = planning("delete", BIG, { page: "A.md" });
  await vi.waitFor(() => expect(FakeWorker.made[0].onerror).not.toBeNull());
  await Promise.resolve();
  FakeWorker.made[0].fail("it crashed");
  await expect(stopped).rejects.toThrow("This couldn't be worked out (it crashed). Nothing was changed.");
  expect(FakeWorker.made[0].terminated).toBe(true);
  expect(await planning("rename", BIG, "A.md", "B")).toMatchObject({ ...renamed, away: true });
  expect(FakeWorker.made).toHaveLength(2);
});

test("with nothing to do for a while the worker goes, and its memory; the next plan makes another", async () => {
  vi.useFakeTimers();
  const planning = planningWith(() => new FakeWorker());
  await planning("unused", BIG);
  await vi.advanceTimersByTimeAsync(20_000);
  await planning("unused", BIG);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(FakeWorker.made.map((worker) => worker.terminated)).toEqual([false]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(FakeWorker.made.map((worker) => worker.terminated)).toEqual([true]);
  expect(await planning("unused", BIG)).toMatchObject({ away: true });
  expect(FakeWorker.made).toHaveLength(2);
});

describe("what an agent proposes", () => {
  const small = notebook(10);
  const shown = (id: string) => ({ proposal: { format: 2, id, made: "", by: "a", client: "a", why: "", kind: "new" as const, page: `${id}.md`, text: "x\n" }, state: "waiting" as const, seen: "" });

  test("is worked out away however small the notebook is, and given up after a while; the next has its own time", async () => {
    vi.useFakeTimers();
    const planning = oneAtATime(planningWith(() => new FakeWorker("ready", ({ id, name, args }) => (FakeWorker.made.length === 1 ? null : { id, value: runPlanner(name, args) }))));
    const [stuck, next] = [planning("proposal", small, shown("a-1"), []), planning("proposal", small, shown("a-2"), [])];
    const said = expect(stuck).rejects.toThrow(TOO_SLOW);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(FakeWorker.made.map((worker) => worker.terminated)).toEqual([false]);
    await vi.advanceTimersByTimeAsync(1_500);
    await said;
    expect(await next).toMatchObject({ value: { refusal: null, title: "a-2" }, away: true });
    expect(FakeWorker.made.map((worker) => worker.terminated)).toEqual([true, false]);
  });

  test("has a worker of its own: a stuck one ends no plan of the person's", async () => {
    // (Made as the app makes it, with a script's address.)
    vi.stubGlobal("Worker", class extends FakeWorker {
      constructor() {
        super();
      }
    });
    vi.resetModules();
    const { planAway, planProposal } = await import("./planning");
    await Promise.all([planAway("rename", BIG, "A.md", "B"), planProposal("proposal", BIG, shown("a-1"), [])]);
    expect(FakeWorker.made).toHaveLength(2);
    vi.unstubAllGlobals();
  });
});
