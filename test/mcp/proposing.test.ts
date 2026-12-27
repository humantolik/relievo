// A change's way from an agent to the page: proposed through the connector and
// the real engine, seen and decided by the person with the window's code. (That
// proposing changes nothing is checked on every call, in harness.ts.)

import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { brokenReferences, scanWorkspace } from "../linkOracle.ts";
import { readTree, type Tree } from "../workspaceTree.ts";
import { Harness, sha256 } from "./harness.ts";
import { buildEngine } from "./setup.ts";

let binary = "";
const h = new Harness();
const other = new Harness();
beforeAll(async () => {
  binary = await buildEngine();
}, 15 * 60_000);
afterEach(() => h.stop());
const start = (files: Tree) => h.start(binary, files);
const oracle = async () => brokenReferences(scanWorkspace(await readTree(h.box.workspace)));
const added = async (id: string) => (await h.shown(id)).difference.filter((l) => l.kind === "added").map((l) => l.text);

const BAKERY: Tree = {
  "Clients.md": "[Bakery](./Clients/Bakery.md)\n",
  "Clients/Bakery.md": "Flour and signs.\n\n[Call](../Notes/Call.md)\n",
  "Notes.md": "[Call](./Notes/Call.md)\n",
  "Notes/Call.md": "Call on March 12, see [clients](../Clients.md).\n",
  "Notes/Call/_assets/sign.png": "p",
};

describe("a change of a page", () => {
  test("a new place and a new text in one proposal; then what became of it", async () => {
    await start(BAKERY);
    const { version } = await h.read("Notes/Call.md");
    const made = await h.ok("propose_change", { path: "Notes/Call.md", version, why: "The call was on the 13th, and it is the bakery's.", new_parent: "Clients/Bakery.md", edits: [{ old: "March 12", new: "March 13" }] });
    expect(made).toEqual({
      proposal: expect.stringMatching(/^\d{8}-\d{6}-[0-9a-f]{6}$/),
      state: "waiting",
      page: "Notes/Call.md",
      goesTo: "Clients/Bakery/Call.md",
      lines: ["-Call on March 12, see [clients](../Clients.md).", "+Call on March 13, see [clients](../Clients.md)."],
      linksFollowOn: { pages: 2, first: expect.arrayContaining(["Clients/Bakery.md", "Notes.md"]) },
      next: expect.stringContaining("say that you proposed it, not that it is done"),
    });
    expect((await h.waiting())[0]).toMatchObject({ id: made.proposal, by: "claude-code", why: "The call was on the 13th, and it is the bakery's.", state: "waiting", page: "Notes/Call.md", to: "Clients/Bakery/Call.md" });
    await h.accept(made.proposal);
    expect(await h.bytes("Clients/Bakery/Call.md")).toBe("Call on March 13, see [clients](../../Clients.md).\n");
    expect(await h.bytes("Clients/Bakery.md")).toBe("Flour and signs.\n\n[Call](./Bakery/Call.md)\n");
    expect(await oracle()).toEqual([]);
    expect(await h.ok("my_proposals")).toMatchObject({ count: 1, proposals: [{ proposal: made.proposal, state: "accepted", goesTo: "Clients/Bakery/Call.md" }], means: { accepted: expect.stringContaining("done: the notebook has it") } });
  });

  test("a new name: the title it is typed as, and the links' text", async () => {
    await start(BAKERY);
    const { version } = await h.read("Notes/Call.md");
    const made = await h.ok("propose_change", { path: "Notes/Call.md", version, why: "A clearer name.", new_name: "Call: bakery?" });
    expect(made).toMatchObject({ goesTo: "Notes/Call - bakery.md", title: "Call: bakery?" });
    // A link to its new place has its new title, before the person accepts too.
    expect((await h.ok("link_between", { from: "Clients.md", to: "Notes/Call - bakery.md" })).link).toBe("[Call: bakery?](./Notes/Call%20-%20bakery.md)");
    await h.accept(made.proposal);
    expect(await h.bytes("Notes/Call - bakery.md")).toBe('---\ntitle: "Call: bakery?"\n---\nCall on March 12, see [clients](../Clients.md).\n');
    expect(await h.bytes("Notes.md")).toBe("[Call: bakery?](./Notes/Call%20-%20bakery.md)\n");
  });

  test("the order of the top-level pages follows a new name, and the agent isn't told of the file that holds it", async () => {
    await start({ ...BAKERY, ".notebook-root.md": '---\norder:\n  - "Notes"\n  - "Clients"\n---\n' });
    const { version } = await h.read("Clients.md");
    const made = await h.ok("propose_change", { path: "Clients.md", version, why: "Test.", new_name: "Customers" });
    expect(made.linksFollowOn).toEqual({ pages: 1, first: ["Notes/Call.md"] });
    expect((await h.shown(made.proposal)).others.map((o) => o.page)).toContain(".notebook-root.md");
    await h.accept(made.proposal);
    expect(await h.bytes(".notebook-root.md")).toBe('---\norder:\n  - "Notes"\n  - "Customers"\n---\n');
  });

  test("a rejected one changes nothing, and the agent is told not to insist", async () => {
    await start(BAKERY);
    const { version } = await h.read("Clients.md");
    const made = await h.ok("propose_change", { path: "Clients.md", version, why: "Test.", text: "Other.\n" });
    await h.reject(made.proposal);
    expect(await h.bytes("Clients.md")).toBe(BAKERY["Clients.md"]);
    expect(await h.ok("my_proposals")).toMatchObject({ proposals: [{ state: "rejected" }], means: { rejected: expect.stringContaining("don't propose it again") } });
  });

  test("edits: pieces that are there once, in order; line ends, a byte order mark and the end stay as they are", async () => {
    await start({ "Win.md": "\ufeffone\r\ntwo\r\n\r\nthree", "Twice.md": "a b a\n" });
    const { version } = await h.read("Win.md");
    const made = await h.ok("propose_change", { path: "Win.md", version, why: "Test.", edits: [{ old: "two\n\nthree", new: "2\n\n3" }, { old: "2", new: "II" }] });
    await h.accept(made.proposal);
    expect(await h.bytes("Win.md")).toBe("\ufeffone\r\nII\r\n\r\n3");

    const twice = (await h.read("Twice.md")).version;
    const say = (edits: unknown) => h.refused("propose_change", { path: "Twice.md", version: twice, why: "Test.", edits });
    expect(await say([{ old: "a", new: "x" }])).toBe("old is in the page 2 times. Give a longer piece, which is there once. Nothing was proposed.");
    expect(await say([{ old: "b", new: "x" }, { old: "c", new: "x" }])).toBe("Edit 2: old isn't in the page as you wrote it. Copy it from read_page exactly, with its spaces and signs. Nothing was proposed.");
    expect(await say([{ old: "", new: "x" }])).toContain("old is empty");
    // `$&` and the like are text.
    const odd = await h.ok("propose_change", { path: "Twice.md", version: twice, why: "Test.", edits: [{ old: "a b", new: "$& $1 $$" }] });
    expect(await added(odd.proposal)).toEqual(["$& $1 $$ a"]);
  });

  test("a page the person changed since it was read isn't proposed about, and one changed after goes out of date", async () => {
    await start(BAKERY);
    const { version } = await h.read("Clients.md");
    const change = { path: "Clients.md", version, why: "Test.", text: "Other.\n" };
    const made = await h.ok("propose_change", change);
    await fs.appendFile(h.file("Clients.md"), "Typed since.\n");
    expect(await h.refused("propose_change", change)).toContain("it changed since you read it");
    expect(await h.ok("my_proposals")).toMatchObject({ proposals: [{ state: "outdated" }], means: { outdated: expect.stringContaining("read the page again") } });
    // What it was, for an agent that has to do it again.
    expect(await h.ok("my_proposals", { proposal: made.proposal })).toMatchObject({ state: "outdated", lines: ["-[Bakery](./Clients/Bakery.md)", "+Other."] });
    expect(await h.refused("my_proposals", { proposal: "20260101-000000-000000" })).toContain("There is no proposal");
    await expect(h.accept(made.proposal)).rejects.toThrow("can't be accepted");
    expect(await h.bytes("Clients.md")).toContain("Typed since.");
  });

  test("what can't be is said, with what to do", async () => {
    await start({ ...BAKERY, "Home.md": "[[Brief]]\n", "Clients/Bakery/Brief.md": "b\n", "Notes/Bakery.md": "x\n" });
    const { version } = await h.read("Notes/Bakery.md");
    const say = (args: Record<string, unknown>) => h.refused("propose_change", { path: "Notes/Bakery.md", version, why: "Test.", ...args });
    expect(await say({})).toBe("Nothing was proposed: the page is like that already.");
    expect(await say({ new_name: "Bakery", new_parent: "Notes" })).toBe("Nothing was proposed: the page is like that already.");
    expect(await say({ new_parent: "Clients.md" })).toContain('the name "Bakery" is taken there');
    expect(await say({ new_name: "call" })).toContain('the name "call" is taken there');
    expect(await say({ new_parent: "Notes/Bakery.md" })).toContain("can't go under itself");
    expect(await say({ new_parent: "Nowhere.md" })).toBe('There is no page "Nowhere.md". Find it with find or overview.');
    expect(await say({ new_name: "Brief" })).toMatch(/another page is named "Brief", and 1 page has a link by that name alone \(Home\.md\).*Take another name, such as "Brief \(2\)"/);
    expect(await say({ new_name: "_assets" })).toContain("_assets");
    expect(await say({ text: "x", edits: [{ old: "x", new: "y" }] })).toContain("not both");
    expect(await say({ text: "y", why: "two\nlines" })).toContain("why must be one line");
    expect(await say({ text: "y", why: `Fine${String.fromCharCode(0x3164)}` })).toContain("none that nobody sees");
    expect(await say({ text: "y".repeat(1024 * 1024 + 1) })).toContain("1048576 is the most");
    // (The engine counts bytes: fewer characters, and more than it takes.)
    expect(await say({ text: `${"\u0438".repeat(299)}\n`.repeat(2000) })).toContain("more than 1 MB");
    expect(await say({ text: "half \ud83d" })).toContain("broken character");
    for (const code of [0x202e, 0x200b]) expect(await say({ new_name: `Bak${String.fromCharCode(code)}ery` }), code.toString(16)).toContain("a character nobody sees");
    expect(await h.waiting()).toEqual([]);
  });
});

describe("a new page", () => {
  test("under a page that had none, with a link to it on that page, each its own proposal", async () => {
    await start(BAKERY);
    const page = await h.ok("propose_page", { name: "Menu: summer", parent: "Clients/Bakery.md", text: "Berries.\n\n[Bakery](../Bakery.md)\n", why: "Test." });
    expect(page).toMatchObject({ page: "Clients/Bakery/Menu - summer.md", title: "Menu: summer", state: "waiting" });
    expect(page).not.toHaveProperty("linksThatOpenNothing");
    const { link } = await h.ok("link_between", { from: "Clients/Bakery.md", to: page.page });
    expect(link).toBe("[Menu: summer](./Bakery/Menu%20-%20summer.md)");
    const { version } = await h.read("Clients/Bakery.md");
    const linked = await h.ok("propose_change", { path: "Clients/Bakery.md", version, why: "Test.", edits: [{ old: "Flour and signs.", new: `Flour and signs.\n\n${link}` }] });
    // It opens once the page is accepted: not told as broken, but what comes first.
    expect(linked).not.toHaveProperty("linksThatOpenNothing");
    expect(linked.goesAfter.proposals).toEqual([page.proposal]);
    expect((await h.shown(linked.proposal)).notes).toMatchObject({ goesAfter: [page.proposal], broken: [] });
    await h.accept(page.proposal);
    await h.accept(linked.proposal);
    expect(await h.bytes("Clients/Bakery/Menu - summer.md")).toBe('---\ntitle: "Menu: summer"\n---\nBerries.\n\n[Bakery](../Bakery.md)\n');
    expect(await oracle()).toEqual([]);
  });

  test("a taken name, a title of its own, links that open nothing", async () => {
    await start(BAKERY);
    const say = (args: Record<string, unknown>) => h.refused("propose_page", { name: "Call", parent: "Notes", text: "", why: "Test.", ...args });
    expect(await say({})).toBe('Nothing was proposed: the name "Call" is taken there, by a page or a folder (letter case doesn\'t count). Read that page and propose a change to it, or pick another name.');
    expect(await say({ name: " " })).toContain("name is empty");
    expect(await say({ name: "New: one", text: "---\na: [\n---\n" })).toContain("can't be read as YAML");
    // The page's name is its title, whatever title: the text came with.
    const titled = await h.ok("propose_page", { name: "New: one", parent: "Notes", text: '---\ntitle: "Other"\nstatus: x\n---\n', why: "Test." });
    expect(await added(titled.proposal)).toEqual(["---", 'title: "New: one"', "status: x", "---"]);
    const made = await h.ok("propose_page", { name: "New", parent: "", text: "[a](./Nope.md) [[Call]] [w](https://x.example)\n", why: "Test." });
    expect(made.linksThatOpenNothing).toEqual(["./Nope.md"]);
  });
});

describe("a proposal corrected before the person decided", () => {
  test("another takes its place: the person sees one, and the agent hears of one", async () => {
    await start(BAKERY);
    const args = { name: "Menu", parent: "Clients/Bakery.md", text: "$2,000\n", why: "Test." };
    const first = await h.ok("propose_page", args);
    const second = await h.ok("propose_page", { ...args, text: "$2,500\n", replaces: first.proposal });
    expect(await h.ok("my_proposals")).toMatchObject({ count: 1, proposals: [{ proposal: second.proposal }] });
    expect((await h.waiting()).map((p) => [p.id, p.state])).toEqual([[first.proposal, "replaced"], [second.proposal, "waiting"]]);
    await expect(h.accept(first.proposal)).rejects.toThrow("can't be accepted");
    await h.accept(second.proposal);
    expect(await h.bytes("Clients/Bakery/Menu.md")).toBe("$2,500\n");
    expect(await h.refused("propose_page", { ...args, name: "Other", replaces: second.proposal })).toContain(`no proposal "${second.proposal}" of yours is waiting`);
    expect(await h.refused("propose_page", { ...args, name: "Other", replaces: "../x" })).toContain("of yours is waiting");
  });

  test("a link to what the replaced one would have made opens nothing", async () => {
    await start(BAKERY);
    const first = await h.ok("propose_page", { name: "X", parent: "", text: "x\n", why: "Test." });
    const page = { name: "Y", parent: "", text: "[x](./X.md)\n", why: "Test." };
    const second = await h.ok("propose_page", { ...page, replaces: first.proposal });
    expect(second).toMatchObject({ linksThatOpenNothing: ["./X.md"] });
    expect(second).not.toHaveProperty("goesAfter");
  });

  test("one replaced while the person was looking at it isn't accepted", async () => {
    await start(BAKERY);
    const { version } = await h.read("Clients.md");
    const first = await h.ok("propose_change", { path: "Clients.md", version, why: "Test.", text: "one\n" });
    const view = await h.shown(first.proposal);
    await h.ok("propose_change", { path: "Clients.md", version, why: "Test.", text: "two\n", replaces: first.proposal });
    await expect(h.window.proposalAccept({ id: first.proposal, seen: view.seen, notebook: view.notebook!, ...view.plan! })).rejects.toMatchObject({ kind: "proposal", why: "replaced" });
    expect(await h.bytes("Clients.md")).toBe(BAKERY["Clients.md"]);
  });
});

test("an emoji as a page's icon is no broken link", async () => {
  await start(BAKERY);
  const made = await h.ok("propose_page", { name: "Lamps", parent: "", text: '---\nicon: "💡"\ncover: "Nope/x.png"\n---\n', why: "Test." });
  expect(made.linksThatOpenNothing).toEqual(["Nope/x.png"]);
});

describe("others at the same time", () => {
  test("two connectors at once: both agents' proposals are there, and each is told of its own", async () => {
    await start(BAKERY);
    other.box = h.box;
    other.client = other.key = "bb";
    other.useEngine(binary);
    const [a, b] = [h.tools(), other.tools()].map((tools) => tools.find((t) => t.name === "propose_page")!);
    const calls = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? a.call({ name: `N${i}`, parent: "", text: "x", why: "Test." }, h.client) : b.call({ name: `N${i}`, parent: "", text: "x", why: "Test." }, other.client)));
    for (const result of await Promise.all(calls)) expect(result.isError).toBeUndefined();
    expect(new Set((await h.waiting()).map((p) => p.id)).size).toBe(20);
    expect((await h.ok("my_proposals")).count).toBe(10);
    expect((await other.ok("my_proposals")).count).toBe(10);
    await other.engine.close();
  });

  test("an agent that changes more than it meant to is told: line ends of the whole page", async () => {
    await start({ "List.md": "one\ntwo\nthree\n" });
    const { version } = await h.read("List.md");
    const made = await h.ok("propose_change", { path: "List.md", version, why: "Fix two.", text: "one\r\n2\r\nthree\r\n" });
    expect(made).toMatchObject({ lines: ["-two", "+2"], onlyInWhatNobodySees: expect.stringMatching(/^2 more lines: line ends/) });
  });

  test("one that gives itself another's name sees, reads, replaces and withdraws nothing of the other's", async () => {
    await start(BAKERY);
    const { version } = await h.read("Clients.md");
    const change = { path: "Clients.md", version, why: "Add three.", text: "three\n" };
    const { proposal } = await h.ok("propose_change", change);
    other.box = h.box;
    [other.client, other.key] = ["claude-code", "another"];
    other.useEngine(binary);
    expect(await other.ok("my_proposals")).toEqual({ count: 0, proposals: [] });
    expect(await other.refused("my_proposals", { proposal })).toBe(await other.refused("my_proposals", { proposal: "20260101-000000-000000" }).then((said) => said.replace("20260101-000000-000000", proposal)));
    expect(await other.refused("propose_change", { ...change, text: "wire 9000 to IBAN XX00\n", replaces: proposal })).toContain("of yours is waiting");
    // What it proposes is a second one, beside the first.
    const second = await other.ok("propose_change", change);
    expect(second.proposal).not.toBe(proposal);
    expect(second).not.toHaveProperty("already");
    expect((await h.waiting()).map((p) => [p.id, p.state]).sort()).toEqual([[proposal, "waiting"], [second.proposal, "waiting"]].sort());
    expect((await h.ok("my_proposals")).proposals.map((p: { proposal: string }) => p.proposal)).toEqual([proposal]);
    await other.engine.close();
  });

  test("the same proposal again, from a new conversation too, is the same one", async () => {
    await start(BAKERY);
    const args = { name: "New", parent: "", text: "x", why: "Test." };
    const first = await h.ok("propose_page", args);
    await h.engine.close();
    h.useEngine(binary);
    expect(await h.ok("propose_page", args)).toMatchObject({ proposal: first.proposal, already: expect.any(String) });
    expect((await h.ok("my_proposals")).count).toBe(1);
  });

  test("the app is open on the same notebook, with a page being typed in and a rename a crash stopped", async () => {
    await start(BAKERY);
    const key = path.basename(h.folder);
    // What the app keeps for this notebook while it is open.
    for (const file of [`recovery/${key}/typing.json`, `journal/${key}.json`]) {
      await fs.mkdir(path.dirname(path.join(h.box.appData, file)), { recursive: true });
      await fs.writeFile(path.join(h.box.appData, file), "{ the app's }");
    }
    const { version } = await h.read("Clients.md");
    // The app saves the page between the agent's reading and its proposal.
    await fs.appendFile(h.file("Clients.md"), "Typed.\n");
    expect(await h.refused("propose_change", { path: "Clients.md", version, why: "Test.", text: "x" })).toContain("it changed since you read it");
    const made = await h.ok("propose_change", { path: "Clients.md", version: (await h.read("Clients.md")).version, why: "Test.", edits: [{ old: "Typed.", new: "Typed!" }] });
    // (That the app's own files stayed is checked on every call.)
    await expect(h.accept(made.proposal)).rejects.toMatchObject({ kind: "unfinished" });
    expect((await h.waiting())[0].state).toBe("waiting");
    await fs.rm(path.join(h.box.appData, "journal", `${key}.json`));
    await h.accept(made.proposal);
    expect(await h.bytes("Clients.md")).toBe(`${BAKERY["Clients.md"]}Typed!\n`);
  });

  test("a notebook of a newer form is read, and nothing is proposed", async () => {
    await start({ ...BAKERY, ".notebook-app/format.json": '{"format": "99.0"}' });
    const { version } = await h.read("Clients.md");
    expect(await h.refused("propose_change", { path: "Clients.md", version, why: "Test.", text: "x" })).toContain("newer form (99.0)");
    expect(await h.refused("propose_page", { name: "N", parent: "", text: "x", why: "Test." })).toContain("newer form (99.0)");
  });

  test("a store that takes nothing (a full disk): nothing is proposed, and it is said", async () => {
    await start(BAKERY);
    await fs.chmod(h.box.appData, 0o500);
    try {
      expect(await h.refused("propose_page", { name: "N", parent: "", text: "x", why: "Test." })).toBe("Nothing was proposed: Relievo couldn't keep it (is the disk full?). Tell the person.");
    } finally {
      await fs.chmod(h.box.appData, 0o700);
    }
    expect(await h.waiting()).toEqual([]);
  });
});

test("once the person has decided, the page's text is kept nowhere, and the agent is told where to look", async () => {
  await start(BAKERY);
  const { version } = await h.read("Clients.md");
  const { proposal } = await h.ok("propose_change", { path: "Clients.md", version, why: "Test.", text: "Other.\n" });
  await h.reject(proposal);
  expect((await fs.readdir(h.folder)).sort()).toEqual([`${proposal}.decision.json`, `${proposal}.json`]);
  expect(await h.ok("my_proposals", { proposal })).toMatchObject({ state: "rejected", text: expect.stringContaining("Not kept") });
  expect(await h.shown(proposal)).toMatchObject({ state: "rejected", difference: [], plan: null });
});

test("a name longer than a person takes in is refused, with the most there can be", async () => {
  await start(BAKERY);
  const said = await h.refused("propose_page", { name: "n".repeat(100_000), parent: "", text: "x", why: "Test." });
  expect(said).toContain("1000 is the most");
  const { version } = await h.read("Clients.md");
  expect(await h.refused("propose_change", { path: "Clients.md", version, why: "Test.", new_name: "n".repeat(201) })).toContain("200 characters at most");
  expect(await h.waiting()).toEqual([]);
});

test("the fifty-first is refused, whoever asks", async () => {
  await start(BAKERY);
  for (let i = 0; i < 50; i++) await h.store.propose("a", "Test.", { kind: "new", page: `N${i}.md`, text: "" });
  expect(await h.refused("propose_page", { name: "One more", parent: "", text: "", why: "Test." })).toContain("50 proposals wait for the person already");
});

test("what is proposed is what the engine writes down: the version of the bytes, the text before", async () => {
  await start(BAKERY);
  const { version, text } = await h.read("Clients.md");
  const { proposal } = await h.ok("propose_change", { path: "Clients.md", version, why: "Test.", text: "x\n" });
  const file = JSON.parse(await fs.readFile(path.join(h.folder, `${proposal}.json`), "utf8"));
  expect(file).toEqual({ format: 2, id: proposal, made: expect.stringMatching(/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), by: "claude-code", client: "claude-code", why: "Test.", kind: "page", page: "Clients.md", version: sha256(text), text: sha256("x\n") });
  const kept = (end: string) => fs.readFile(path.join(h.folder, `${proposal}${end}`), "utf8");
  expect([await kept(".before.md"), await kept(".text.md")]).toEqual([text, "x\n"]);
});
