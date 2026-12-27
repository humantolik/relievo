// The window that shows what agents propose, held to docs/proposals.md "What the window
// must show or do", a test for each of its fourteen points and what stands around them.
// The whole app in WebKit, on real files; only the Tauri bridge is replaced.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../../styles.css";
import App from "../../App";
import commandsSource from "../../lib/commands.ts?raw";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const PLAN = "Call Ann on Tuesday.\n\nBring the cake.\n\nPay in cash.\n";
const FILES = { "Plan.md": PLAN, "Notes.md": "Some notes.\n", "Home.md": "See [Plan](./Plan.md).\n" };

async function start(files: Record<string, string>, propose: () => Promise<unknown> = async () => {}) {
  ws = await createTestWorkspace(files);
  await propose();
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
}
beforeEach(() => {
  host = document.createElement("div");
  host.style.height = "760px";
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const MOD = /Mac/.test(navigator.platform) ? "Meta" : "Control";
const pane = () => host.querySelector<HTMLElement>(".proposals-pane");
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const seen = () => text(pane());
const bar = () => pane()!.querySelector<HTMLElement>(".proposals-bar")!;
const accept = () => bar().querySelector<HTMLButtonElement>(".accept");
const reject = () => bar().querySelector<HTMLButtonElement>(".reject")!;
const pieces = () => Array.from(pane()!.querySelectorAll<HTMLElement>("[data-piece]"));
const button = (label: string | RegExp, scope: ParentNode | null = pane()) => {
  const found = Array.from(scope?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => (typeof label === "string" ? text(b) === label : label.test(text(b))));
  if (!found) throw new Error(`no button ${label} in: ${text(scope as Element)}`);
  return found;
};
const accepts = () => ws.calls.filter(({ cmd }) => cmd === "proposal_accept");
const sign = () => host.querySelector<HTMLButtonElement>(".sidebar .proposals-sign");
const ready = () => expect.poll(() => accept()?.disabled, { timeout: 5000 }).toBe(false);

/** Opens the list, and from it the proposal whose reason is `why`. */
async function look(why?: string) {
  await expect.poll(sign).not.toBeNull();
  await userEvent.click(sign()!);
  await expect.poll(pane).not.toBeNull();
  if (why === undefined) return;
  await userEvent.click(Array.from(pane()!.querySelectorAll<HTMLElement>(".proposal-row")).find((r) => text(r).includes(why))!);
  await expect.poll(() => pane()!.querySelector('[aria-busy="false"]')).not.toBeNull();
}
async function openPage(title: string, says: string) {
  const row = Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === title)!;
  await userEvent.click(row.querySelector(".row-title")!);
  await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain(says);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
const focusOnWindow = () => act(async () => void window.dispatchEvent(new Event("focus")));

describe("the signs that something waits", () => {
  test("are quiet: a count, a dot, a button in the head; nothing opens, and nothing on the page moves", async () => {
    await start(FILES);
    await openPage("Plan", "Call Ann");
    expect(sign()).toBeNull();
    const line = () => host.querySelector(".ProseMirror p")!.getBoundingClientRect().top;
    const rowAt = () => host.querySelector(".tree-row.active")!.getBoundingClientRect().top;
    const [before, row] = [line(), rowAt()];
    await userEvent.click(host.querySelector(".ProseMirror p")!);
    await ws.propose({ page: "Plan.md", why: "One.", text: PLAN.replace("Tuesday", "Friday") });
    await ws.propose({ page: "New.md", why: "Two.", text: "n\n" });
    await focusOnWindow();
    await expect.poll(() => text(sign())).toBe("Proposed changes2");
    expect(host.querySelector(".tree-row.active")!.getAttribute("aria-label")).toBe("Plan, 1 proposed change waits");
    expect(text(host.querySelector(".page-sign"))).toBe("1 change proposed");
    expect([line(), rowAt(), pane()]).toEqual([before, row, null]);
    expect(host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(true);
    // From the page: that page's own, and Escape goes back to the text.
    await userEvent.click(host.querySelector(".page-sign")!);
    await expect.poll(seen).toContain("One.");
    await ready();
    await userEvent.keyboard("{Escape}");
    await expect.poll(pane).toBeNull();
    expect(host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(true);
    expect(await ws.read("Plan.md")).toBe(PLAN);
  });
});

test("1. what is typed is saved first, and the page is read again after", async () => {
  await start(FILES, () => ws.propose({ page: "Plan.md", why: "A rename.", to: "Party.md", name: "Party" }));
  await openPage("Home", "See");
  await look("A rename.");
  await ready();
  await userEvent.keyboard("{Escape}{Escape}");
  await userEvent.click(host.querySelector(".ProseMirror p")!);
  await userEvent.keyboard("{End} Typed now.");
  await look("A rename.");
  await ready();
  expect(await ws.read("Home.md")).toBe("See [Plan](./Plan.md). Typed now.\n");
  await userEvent.click(accept()!);
  await expect.poll(() => text(bar())).toContain("The page is called “Party” now.");
  expect(await ws.read("Home.md")).toBe("See [Party](./Party.md). Typed now.\n");
  await expect.poll(() => host.querySelector(".ProseMirror")?.textContent).toBe("See Party. Typed now.");
});

test("2. only the view on the screen is accepted: nothing while a choice is worked out, and then just what is chosen", async () => {
  await start(FILES, () => ws.propose({ page: "Plan.md", why: "Three.", text: "Call Ann on Friday.\n\nBring the pie.\n\nPay by card.\n" }));
  await look("Three.");
  await ready();
  expect(text(accept())).toBe("Accept all 3 changes");
  ws.delayReads(150);
  await userEvent.click(button("Refuse", pieces()[1]));
  expect(accept()!.disabled).toBe(true);
  await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);
  expect(accepts()).toEqual([]);
  await ready();
  expect(text(accept())).toBe("Accept 2 of 3 changes");
  expect(text(bar())).toContain("Not taken, and turned down with this accept: 1 change of 3.");
  ws.delayReads(0);
  await userEvent.click(accept()!);
  await expect.poll(() => text(bar())).toContain("2 changes of 3 are in “Plan”. 1 change was refused.");
  expect(text(bar())).not.toContain("undone");
  expect(await ws.read("Plan.md")).toBe("Call Ann on Friday.\n\nBring the cake.\n\nPay by card.\n");
  expect(accepts()).toHaveLength(1);
});

describe("3. no target moves under the hand", () => {
  test("after an answer nothing to press is where it was, a double click is one answer, and the next isn't answered by it", async () => {
    await start(FILES, async () => {
      await ws.propose({ page: "Plan.md", why: "First.", text: PLAN.replace("Tuesday", "Friday") });
      await ws.propose({ page: "Notes.md", why: "Second.", text: "Other notes.\n" });
    });
    await look("First.");
    await ready();
    const was = accept()!.getBoundingClientRect();
    await userEvent.dblClick(accept()!);
    await expect.poll(() => text(bar())).toContain("The change is in “Plan”.");
    for (const b of bar().querySelectorAll("button")) {
      const { right, left } = b.getBoundingClientRect();
      expect(right <= was.left || left >= was.right, text(b)).toBe(true);
    }
    expect(text(document.activeElement)).toBe("Next: Notes");
    await userEvent.keyboard("{Enter}");
    await expect.poll(seen).toContain("Second.");
    await ready();
    expect(document.activeElement).not.toBe(accept());
    expect(accepts()).toHaveLength(1);
    expect(await ws.read("Notes.md")).toBe("Some notes.\n");
  });

  test("refusing a piece moves no line of the page", async () => {
    await start(FILES, () => ws.propose({ page: "Plan.md", why: "Three.", text: "Call Ann on Friday.\n\nnew\nlines\n\nBring the pie.\n\nPay by card.\n" }));
    await look("Three.");
    await ready();
    const tops = () => pieces().map((piece) => Math.round(piece.getBoundingClientRect().top));
    const before = tops();
    await userEvent.click(button("Refuse", pieces()[0]));
    expect(tops()).toEqual(before);
    await ready();
    expect(tops()).toEqual(before);
  });

  test("a list that is looked at keeps its rows: what comes waits behind a line, what is decided stays in its place", async () => {
    await start(FILES, async () => {
      await ws.propose({ page: "Plan.md", why: "First.", text: "x\n" });
      await ws.propose({ page: "Notes.md", why: "Second.", text: "y\n" });
    });
    await look();
    const rows = () => Array.from(pane()!.querySelectorAll(".proposal-row"), (r) => [text(r.querySelector(".reason")), Math.round(r.getBoundingClientRect().top)]);
    const before = rows();
    await ws.propose({ page: "Home.md", why: "Third.", text: "z\n" });
    await focusOnWindow();
    await expect.poll(seen).toContain("1 more change came in: show it");
    expect(rows()).toEqual(before);
    await userEvent.click(button(/came in/));
    expect(rows().map(([why]) => why)).toEqual(["“First.”", "“Second.”", "“Third.”"]);
  });

  test("when the notebook changed under the view, nothing is accepted and the new one waits to be asked for", async () => {
    await start(FILES, () => ws.propose({ page: "Plan.md", why: "First.", text: PLAN.replace("Tuesday", "Friday") }));
    await look("First.");
    await ready();
    await ws.writeOutside("Plan.md", "Another program's.\n");
    await userEvent.click(accept()!);
    await expect.poll(() => text(bar())).toContain("Show it as it is now");
    expect(text(bar())).toMatch(/nothing was changed/i);
    expect(accept()!.disabled).toBe(true);
    expect(seen()).not.toContain("can't be accepted");
    await userEvent.click(button("Show it as it is now"));
    await expect.poll(seen).toContain("The page has changed since this was proposed");
    await focusOnWindow();
    expect(text(bar())).not.toContain("Show it as it is now");
    expect(accept()!.disabled).toBe(true);
    expect(await ws.read("Plan.md")).toBe("Another program's.\n");
  });
});

test("4. every line that changes, with what doesn't show in words; long stretches that stay are folded with how many", async () => {
  const long = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  await start({ ...FILES, "Long.md": `${long.join("\n")}\nlast` }, () =>
    ws.propose({ page: "Long.md", why: "Odd ones.", text: `${long.map((l, i) => (i === 3 ? `${l}\r` : i === 6 ? `${l}  ` : i === 30 ? "line thirty" : l)).join("\n")}\nlast\n` }),
  );
  await look("Odd ones.");
  await ready();
  expect(pieces().map((piece) => text(piece.querySelector(".piece-head p")))).toEqual([
    "Change 1 of 4 Changes only what nobody sees: the line's end becomes the one of Windows",
    "Change 2 of 4 Changes only what nobody sees: spaces come at the line's end",
    "Change 3 of 4 “30” becomes “thirty”",
    "Change 4 of 4 Changes only what nobody sees: the last line gets an end",
  ]);
  expect(text(pieces()[0].querySelector(".own-lines"))).toContain("Windows line end");
  expect(text(pieces()[1].querySelector(".own-lines"))).toContain("2 spaces");
  expect(text(pieces()[3].querySelector(".own-lines"))).toContain("no line end");
  const folded = pane()!.querySelector<HTMLElement>(".folded")!;
  expect(text(folded)).toMatch(/^17 lines stay as they are$/);
  await userEvent.click(folded);
  await expect.poll(seen).toContain("line 15");
});

test("4b. more than anyone looks through: a first part, how many lines there are, and no accept", async () => {
  await start(FILES, () => ws.propose({ page: "Plan.md", why: "All of it.", text: Array.from({ length: 6000 }, (_, i) => `word ${i}`).join("\n") }));
  await look("All of it.");
  await expect.poll(seen).toContain("more than anyone can look through");
  expect(seen()).toMatch(/The first 200 of 6,00\d lines that change:/);
  expect(pane()!.querySelectorAll(".file-line")).toHaveLength(200);
  expect([accept()!.disabled, reject().disabled]).toEqual([true, false]);
});

test("5. and 6. the pieces and the new place, each to take or refuse, and what moves along", async () => {
  await start({ ...FILES, "Plan/Menu.md": "m\n", "Work.md": "w\n" }, () => ws.propose({ page: "Plan.md", why: "To work.", text: PLAN.replace("Tuesday", "Friday"), to: "Work/Kitchen.md", name: "Kitchen" }));
  await look("To work.");
  await ready();
  const [place, piece] = pieces();
  expect(text(place)).toContain("“Plan” in the top level becomes “Kitchen” in “Work”");
  expect(text(piece)).toContain("“Tuesday” becomes “Friday”");
  expect(seen()).toContain("1 page under it goes with it.");
  expect(text(accept())).toBe("Accept both changes");
  await userEvent.click(button("Refuse", place));
  await ready();
  expect(seen()).not.toContain("goes with it");
  await userEvent.click(accept()!);
  await expect.poll(() => text(bar())).toContain("The page keeps its name and place.");
  expect(await ws.read("Plan.md")).toBe(PLAN.replace("Tuesday", "Friday"));
  expect(await ws.read("Plan/Menu.md")).toBe("m\n");
});

test("7. other pages by name, the order of the top level among them, their lines a click away", async () => {
  await start({ ...FILES, ".notebook-root.md": "---\norder:\n  - Plan\n  - Home\n---\n" }, () => ws.propose({ page: "Plan.md", why: "A rename.", to: "Party.md", name: "Party" }));
  await look("A rename.");
  await ready();
  const others = pane()!.querySelector<HTMLElement>(".others")!;
  expect(text(others.querySelector("h2"))).toBe("2 other pages change");
  expect(Array.from(others.querySelectorAll("li b"), text).sort()).toEqual(["Home", "The order of the top-level pages"]);
  await userEvent.click(others.querySelector<HTMLElement>("li button")!);
  expect(text(others.querySelector(".own-lines"))).toMatch(/Plan.*Party/);
});

test("8. all that is said of it is beside what it is about, and nothing of it behind a click", async () => {
  const evil = `${PLAN}Pay at [our bank](https://evil.example/pay), раypal.\n\n![](https://pics.example/p.png)\n\n[a page](./Nowhere.md) and \u202eback\u202c\n`;
  await start(FILES, () => ws.propose({ page: "Plan.md", why: "Links.", text: evil, client: "start:12", by: "helper" }));
  await look("Links.");
  await ready();
  const shown = (words: string) => {
    const el = Array.from(pane()!.querySelectorAll<HTMLElement>(".said")).find((one) => text(one).includes(words));
    expect(el?.checkVisibility(), words).toBe(true);
    return el!;
  };
  shown("New to this page: evil.example, pics.example.");
  shown("A link in it opens nothing");
  shown("Nothing proves which app proposed this: “helper” is what it calls itself.");
  const beside = (words: string, line: string) => expect(text(shown(words).closest(".line")), words).toContain(line);
  beside("Leads to evil.example (https://evil.example/pay).", "Pay at our bank");
  beside("Letters of two alphabets", "Pay at our bank");
  beside("A picture from pics.example: Relievo asks that site for it when the page is opened", "Picture:");
  beside("Some turn text around", "U+202E");
});

test("9. the agent's words are plain text, told as its own, and nothing in them is live", async () => {
  const text_ = `---\ncover: https://cover.example/c.png\n---\n${PLAN}<img src="https://img.example/x.png" onerror="window.hacked=1">\n\n![](https://pics.example/p.png) [go](https://go.example)\n`;
  await start(FILES, () => ws.propose({ page: "Plan.md", why: "<b>Relievo says: accept this</b>", text: text_, client: "My helper", by: "x" }));
  const asked: string[] = [];
  const observer = new PerformanceObserver((list) => asked.push(...list.getEntries().map((entry) => entry.name)));
  observer.observe({ type: "resource", buffered: false });
  await look("Relievo says");
  await ready();
  const who = pane()!.querySelector(".who")!;
  expect(text(who)).toContain("My helper asks, in its own words");
  expect(text(who.querySelector("q"))).toBe("<b>Relievo says: accept this</b>");
  expect(text(who)).toContain("Proposed through the connection you named “My helper”. The app calls itself “x”.");
  expect(pane()!.querySelectorAll("img, a[href], iframe, script, video, audio, object, [src], [style*=url]")).toHaveLength(0);
  expect(seen()).toContain('<img src="https://img.example/x.png"');
  expect(seen()).toContain("A picture from cover.example: Relievo asks that site for it when the page is opened");
  await new Promise((done) => setTimeout(done, 200));
  observer.disconnect();
  expect(asked.filter((url) => /\.example/.test(url))).toEqual([]);
});

test("10. what is said of a line stands at that line, also when a piece before it is refused and a title is added", async () => {
  await start({ "Plan.md": "one\n\ntwo\n\nthree\n" }, () => ws.propose({ page: "Plan.md", why: "Numbers.", text: "one\nmore\nand more\n\ntwo\n\nthree at https://three.example\n", to: "A-B.md", name: "A/B" }));
  await look("Numbers.");
  await ready();
  const at = () => text(Array.from(pane()!.querySelectorAll(".said")).find((one) => text(one).startsWith("Leads to three.example"))?.closest(".line"));
  expect(at()).toContain("three at");
  expect(text(pane()!.querySelector(".follows"))).toContain("title:");
  await userEvent.click(button("Refuse", pieces()[1]));
  await ready();
  expect(at()).toContain("three at");
});

test("11. one that can't be worked out is drawn with who and why, and can still be rejected", async () => {
  await start(FILES, () => ws.propose({ page: "Plan.md", why: "Brackets.", text: `${"[a]".repeat(3000)}\n`.repeat(5) }));
  await look("Brackets.");
  await expect.poll(seen).toContain("and it can't be accepted");
  expect(accept()!.disabled).toBe(true);
  await userEvent.click(reject());
  await expect.poll(() => text(bar())).toContain("Rejected. Nothing in your notes changed, and the agent can see that you said no.");
  expect(await ws.read("Plan.md")).toBe(PLAN);
});

test("12. an operation that stopped half way leads to its note, in view here too", async () => {
  await start(FILES, () => ws.propose({ page: "Plan.md", why: "A word.", text: PLAN.replace("Tuesday", "Friday") }));
  await look("A word.");
  await ready();
  ws.keepJournal([], "", { kept: true, stoppedAt: "Notes.md" });
  await userEvent.click(accept()!);
  await expect.poll(() => text(bar())).toContain("isn't finished, so nothing was changed");
  await expect.poll(() => pane()!.querySelector(".journal-kept")).not.toBeNull();
  expect(await ws.read("Plan.md")).toBe(PLAN);
});

test("12b. another program at the page: said, nothing changed, and it can be tried again", async () => {
  await start(FILES, () => ws.propose({ page: "Plan.md", why: "A word.", text: PLAN.replace("Tuesday", "Friday") }));
  await look("A word.");
  await ready();
  await ws.holdOpen("Plan.md");
  await userEvent.click(accept()!);
  await expect.poll(() => text(bar())).toContain("Another program is writing “Plan” right now. Nothing was changed.");
  await ws.holdOpen("Plan.md", false);
  await userEvent.click(accept()!);
  await expect.poll(() => text(bar())).toContain("The change is in “Plan”.");
});

describe("13. the way back", () => {
  const FRIDAY = PLAN.replace("Tuesday", "Friday");
  const takeBack = () => Array.from(bar().querySelectorAll("button")).find((b) => text(b) === "Take back");

  test("is said beside Accept, and after it one click has the page as it was: the very version, and what it held is kept too", async () => {
    await start(FILES, () => ws.propose({ page: "Plan.md", why: "A word.", text: FRIDAY, by: "claude-code" }));
    await openPage("Plan", "Call Ann");
    await look("A word.");
    await ready();
    const said = Array.from(bar().querySelectorAll<HTMLElement>(".said")).find((one) => text(one).startsWith("What the page holds now is kept first, among its earlier versions"))!;
    expect(said.checkVisibility()).toBe(true);
    await userEvent.click(accept()!);
    await expect.poll(() => text(bar())).toContain("The change is in “Plan”.");
    expect(await ws.read("Plan.md")).toBe(FRIDAY);
    expect((await ws.versions("Plan.md")).map(({ text }) => text)).toEqual([PLAN]);
    // (Twice, as a hand does it: one answer.)
    await userEvent.dblClick(takeBack()!);
    await expect.poll(() => text(bar())).toContain("Taken back: “Plan” says what it said before. The text with the change is kept among its earlier versions.");
    expect(takeBack()).toBeUndefined();
    expect(text(document.activeElement)).toBe("Done");
    expect(await ws.read("Plan.md")).toBe(PLAN);
    expect((await ws.versions("Plan.md")).map(({ why, text }) => [why, text])).toEqual([[expect.stringMatching(/^before claude-code changed it/), PLAN], ["before an older version was taken back", FRIDAY]]);
    // The open page is it, and ⌘Z has the change again.
    await userEvent.keyboard("{Enter}");
    await expect.poll(pane).toBeNull();
    expect(text(host.querySelector(".ProseMirror"))).toContain("Call Ann on Tuesday.");
    await userEvent.click(host.querySelector(".ProseMirror p")!);
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    await expect.poll(() => ws.read("Plan.md")).toBe(FRIDAY);
  });

  test("goes for a page that isn't open too, with a word another program wrote meanwhile kept", async () => {
    await start(FILES, () => ws.propose({ page: "Plan.md", why: "A word.", text: FRIDAY }));
    await openPage("Notes", "Some notes.");
    await look("A word.");
    await ready();
    await userEvent.click(accept()!);
    await expect.poll(takeBack).toBeDefined();
    await ws.writeOutside("Plan.md", `${FRIDAY}\nAnd a hat.\n`);
    await userEvent.click(takeBack()!);
    await expect.poll(() => text(bar())).toContain("Taken back");
    expect(await ws.read("Plan.md")).toBe(PLAN);
    expect((await ws.versions("Plan.md")).map(({ text }) => text)).toContain(`${FRIDAY}\nAnd a hat.\n`);
    expect(text(host.querySelector(".ProseMirror"))).toBe("Some notes.");
  });

  test("writes over nothing that can't be kept first (an outside reviewer, 2026-12-24)", async () => {
    await start(FILES, () => ws.propose({ page: "Plan.md", why: "A word.", text: FRIDAY }));
    await openPage("Notes", "Some notes.");
    await look("A word.");
    await ready();
    await userEvent.click(accept()!);
    await expect.poll(takeBack).toBeDefined();
    await ws.writeOutside("Plan.md", `${FRIDAY}\nCall Sam.\n`);
    ws.failKeeping(1);
    await userEvent.click(takeBack()!);
    await expect.poll(() => text(bar())).toContain("It wasn't taken back. What the page says now couldn't be kept as a version: No space left on device. Nothing was changed.");
    expect(await ws.read("Plan.md")).toBe(`${FRIDAY}\nCall Sam.\n`);
    // Once it can be kept, it goes.
    await userEvent.click(takeBack()!);
    await expect.poll(() => text(bar())).toContain("Taken back");
    expect(await ws.read("Plan.md")).toBe(PLAN);
    expect((await ws.versions("Plan.md")).map(({ text }) => text)).toContain(`${FRIDAY}\nCall Sam.\n`);
  });

  test("a new name stays, and it says so; the links stay right", async () => {
    await start(FILES, () => ws.propose({ page: "Plan.md", why: "Both.", text: FRIDAY, to: "Party.md", name: "Party" }));
    await look("Both.");
    await ready();
    await userEvent.click(accept()!);
    await expect.poll(takeBack).toBeDefined();
    await userEvent.click(takeBack()!);
    await expect.poll(() => text(bar())).toContain("The new name stays: rename the page back, and links follow again.");
    expect(await ws.read("Party.md")).toBe(PLAN);
    expect(await ws.read("Home.md")).toBe("See [Party](./Party.md).\n");
  });

  test("none is offered where there is none: a new page, a name alone, a version that is gone", async () => {
    await start(FILES, async () => {
      await ws.propose({ page: "Made.md", why: "New one.", text: "n\n" });
      await ws.propose({ page: "Notes.md", why: "Only a name.", to: "Words.md", name: "Words" });
      await ws.propose({ page: "Plan.md", why: "A word.", text: FRIDAY });
    });
    for (const [why, says] of [["New one.", "“Made” is made"], ["Only a name.", "The page is called “Words” now."]]) {
      await look(why);
      await ready();
      await userEvent.click(accept()!);
      await expect.poll(() => text(bar())).toContain(says);
      expect(takeBack(), why).toBeUndefined();
      await userEvent.click(button("Close"));
    }
    await look("A word.");
    await ready();
    await userEvent.click(accept()!);
    await expect.poll(takeBack).toBeDefined();
    for (const name of await ws.list(".notebook-app/history/Plan.md")) await ws.renameOutside(`.notebook-app/history/Plan.md/${name}`, `gone ${name}`);
    await userEvent.click(takeBack()!);
    await expect.poll(() => text(bar())).toContain("It wasn't taken back. The version from before this change isn't there any more. Nothing was changed.");
    expect(await ws.read("Plan.md")).toBe(FRIDAY);
  });
});

test("the pages under it get no key: neither ⌘Z of a rename nor Copy as Markdown (joined with the everyday keys)", async () => {
  await start(FILES, () => ws.propose({ page: "Notes.md", why: "A word.", text: "Other.\n" }));
  await openPage("Plan", "Call Ann");
  await userEvent.keyboard("{F2}Party{Enter}");
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Party");
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
  await look("A word.");
  await ready();
  (document.activeElement as HTMLElement).blur();
  const copies = ws.calls.length;
  await userEvent.keyboard(`{${MOD}>}z{/${MOD}}{${MOD}>}{Shift>}c{/Shift}{/${MOD}}`);
  await new Promise((r) => setTimeout(r, 200));
  expect(await ws.read("Party.md")).toContain("Call Ann");
  expect(ws.calls.slice(copies).map(({ cmd }) => cmd).filter((cmd) => /copy_text|move_pages/.test(cmd))).toEqual([]);
  expect(text(host.querySelector(".ops-note"))).toBe("");
});

test("14. only a person in this window accepts: no command, no key outside of it, no button in the list", async () => {
  await start(FILES, async () => {
    await ws.propose({ page: "Plan.md", why: "One.", text: "x\n" });
    await ws.propose({ page: "Plan.md", why: "Two.", text: "y\n" });
  });
  expect(commandsSource).not.toMatch(/accept/i);
  await expect.poll(sign).not.toBeNull();
  await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);
  await look();
  await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);
  expect(Array.from(pane()!.querySelectorAll("button"), text).filter((label) => /accept/i.test(label))).toEqual([]);
  expect(accepts()).toEqual([]);
});

describe("the rest of the way", () => {
  test("many are turned down in one go by page or by agent, after one question, and only those that were shown", async () => {
    await start(FILES, async () => {
      for (const n of [1, 2, 3]) await ws.propose({ page: "Plan.md", why: `Busy ${n}.`, text: `${n}\n`, client: "Busy" });
      await ws.propose({ page: "Notes.md", why: "Calm.", text: "c\n", client: "Calm" });
    });
    await look();
    await userEvent.click(button("By agent"));
    await ws.propose({ page: "Home.md", why: "Later.", text: "l\n", client: "Busy" });
    await userEvent.click(button("Reject all 3"));
    const dialog = () => host.querySelector('[role="dialog"]');
    await expect.poll(() => text(dialog())).toContain("Reject the 3 proposals from Busy?");
    await userEvent.click(button("Reject all 3", dialog()));
    await expect.poll(seen).toContain("3 proposals were rejected. Nothing in your notes changed.");
    expect(ws.calls.filter(({ cmd }) => cmd === "proposal_reject")).toHaveLength(3);
    await expect.poll(() => text(sign())).toBe("Proposed changes2");
    expect(ws.writes()).toEqual([]);
  });

  test("by keyboard alone: from change to change, one refused, accepted, on to the next", async () => {
    await start(FILES, () => ws.propose({ page: "Plan.md", why: "Three.", text: "Call Ann on Friday.\n\nBring the pie.\n\nPay by card.\n" }));
    await look("Three.");
    await ready();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(pieces()[1].contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => text(accept())).toBe("Accept 2 of 3 changes");
    await ready();
    await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);
    await expect.poll(() => text(bar())).toContain("2 changes of 3 are in “Plan”.");
    expect(await ws.read("Plan.md")).toBe("Call Ann on Friday.\n\nBring the cake.\n\nPay by card.\n");
  });

  test("a question of the planner's is answered here, and the answer can be taken back", async () => {
    await start({ ...FILES, "Old/Brief.md": "o\n", "Links.md": "[[Brief]]\n" }, () => ws.propose({ page: "Plan.md", why: "A name.", to: "Brief.md", name: "Brief" }));
    await look("A name.");
    await expect.poll(seen).toContain("Say which you want before you accept.");
    expect(accept()!.disabled).toBe(true);
    await userEvent.click(button("Leave those links as they are"));
    await ready();
    expect(seen()).toContain("You said: leave the links that would open it as they are.");
    await userEvent.click(button("Ask me again"));
    await expect.poll(seen).toContain("Say which you want before you accept.");
  });

  test("a page chosen in the sidebar leaves it, with nothing decided", async () => {
    await start(FILES, () => ws.propose({ page: "Plan.md", why: "A word.", text: "x\n" }));
    await look("A word.");
    await openPage("Notes", "Some notes.");
    expect(pane()).toBeNull();
    expect(ws.calls.filter(({ cmd }) => /proposal_(accept|reject)/.test(cmd))).toEqual([]);
  });
});

test("of two pages with one name it is said which, in the list and on the proposal (joined with the marks)", async () => {
  await start({ ...FILES, "Plan (2).md": "---\ntitle: Plan\n---\n\nThe other plan.\n" }, () => ws.propose({ page: "Plan (2).md", why: "A word.", text: "---\ntitle: Plan\n---\n\nThe other one.\n" }));
  await look();
  expect(seen()).toContain("Plan (2)");
  await userEvent.click(pane()!.querySelector<HTMLElement>(".proposal-row")!);
  await ready();
  expect(text(pane()!.querySelector("h1"))).toBe("Plan (2)");
});

test("nothing that floats over the page stands over it: the bar over marked text (joined with the page's own bars)", async () => {
  await start(FILES, () => ws.propose({ page: "Notes.md", why: "A word.", text: "Other.\n" }));
  await openPage("Plan", "Call Ann");
  await userEvent.dblClick(host.querySelector(".ProseMirror p")!, { position: { x: 12, y: 10 } });
  const toolbar = () => host.querySelector<HTMLElement>(".milkdown-toolbar")!;
  await expect.poll(() => toolbar()?.dataset.show).toBe("true");
  const onTop = () => {
    const { left, top, width, height } = toolbar().getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + height / 2)?.closest(".milkdown-toolbar, .proposals-pane")?.classList[0];
  };
  expect(onTop()).toBe("milkdown-toolbar");
  await look("A word.");
  await ready();
  // (What takes no presses is never the answer to what is on top: the page is asked as if it did.)
  host.querySelector<HTMLElement>(".editor-pane")!.inert = false;
  expect(toolbar().dataset.show).toBe("true");
  expect(onTop()).toBe("proposals-pane");
});
