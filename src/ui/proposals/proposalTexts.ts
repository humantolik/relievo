// What the window says about proposals beyond what proposalWords.ts has: a list's rows,
// what a decision did. The agent's own words are quoted, never mixed in.

import { fileNameOf } from "../../lib/pageTitle";
import { pageDir } from "../../lib/links";
import type { ChangeRefusal, ProposalSummary, ProposalView } from "../../lib/proposalView";

export const count = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;

/** The folder of a page as its pages read: `Work › Clients`; "" at the top level. */
export const placeOf = (page: string) => pageDir(page).split("/").filter(Boolean).join(" › ");
const inPlace = (page: string) => (placeOf(page) === "" ? "the top level" : `“${placeOf(page)}”`);
const sameDir = (a: string, b: string) => pageDir(a).normalize("NFC") === pageDir(b).normalize("NFC");

/** The order of the top-level pages is a file too. */
export const ORDER = ".notebook-root.md";
export const pageName = (page: string) => (page === ORDER ? "The order of the top-level pages" : fileNameOf(page));

/** What a proposal is about, in a list. */
export function whatOf({ kind, page, text, to, name }: Pick<ProposalSummary, "kind" | "page" | "text" | "to" | "name">): string {
  if (kind === "new") return "New page";
  const said = [
    ...(text ? ["Changes the text"] : []),
    ...(name !== undefined || (to !== undefined && fileNameOf(to) !== fileNameOf(page)) ? [`renames it to “${name ?? fileNameOf(to!)}”`] : []),
    ...(to !== undefined && !sameDir(to, page) ? [`moves it to ${inPlace(to)}`] : []),
  ].join(", ");
  return said === "" ? "Changes nothing" : said[0].toUpperCase() + said.slice(1);
}

/** What the new name and place are, said as a change like the others. */
export function placeSays({ from, to, name }: NonNullable<ProposalView["place"]>): string {
  const [was, is] = [fileNameOf(from), name ?? fileNameOf(to)];
  const moves = !sameDir(from, to);
  const renames = was !== is;
  if (moves && renames) return `“${was}” in ${inPlace(from)} becomes “${is}” in ${inPlace(to)}`;
  if (moves) return `The page moves from ${inPlace(from)} to ${inPlace(to)}`;
  return `“${was}” becomes “${is}”`;
}

/** Whether the connection has a name the person gave it. */
export const isNamed = (client: string) => !client.startsWith("start:");
/** Who asks, as a list has it: the connection's name, or, in quotes, the app's own word. */
export const whoOf = ({ client, by }: Pick<ProposalSummary, "client" | "by">) => (isNamed(client) ? client : `“${by}”`);

/** When it was made: the time today, else the day. */
export function whenOf(made: string, now = new Date()): string {
  const at = new Date(made);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return time;
  const day = at.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return `${day}, ${time}`;
}

/** What the button that accepts is called: just what it does. */
export function acceptLabel({ proposal, pieces, place, choice }: ProposalView): string {
  if (proposal.kind === "new") return "Accept the new page";
  const all = pieces.length + (place ? 1 : 0);
  const taken = choice.taken.length + (place && choice.place ? 1 : 0);
  if (all <= 1) return "Accept";
  if (taken === all) return all === 2 ? "Accept both changes" : `Accept all ${all} changes`;
  return `Accept ${taken} of ${all} changes`;
}

/** What an accept did, said once. `canTakeBack`: a button beside it does that. */
export function acceptedText(view: ProposalView, page: string, canTakeBack: boolean): string {
  const { proposal, pieces, place, choice, others } = view;
  const title = `“${view.title}”`;
  if (proposal.kind === "new") return [`${title} is made, in ${inPlace(page)}.`, ...followed(others.length)].join(" ");
  const said: string[] = [];
  if (choice.taken.length > 0) said.push(choice.taken.length === pieces.length ? `${pieces.length === 1 ? "The change is" : `All ${pieces.length} changes are`} in ${title}.` : `${count(choice.taken.length, "change")} of ${pieces.length} ${choice.taken.length === 1 ? "is" : "are"} in ${title}.`);
  if (place && choice.place) {
    const moves = !sameDir(place.from, page);
    const renames = fileNameOf(place.from) !== fileNameOf(page);
    if (renames) said.push(`The page is called ${title} now${moves ? `, and is in ${inPlace(page)}` : ""}.`);
    else said.push(`The page is in ${inPlace(page)} now.`);
  }
  const refused = pieces.length - choice.taken.length;
  if (refused > 0) said.push(`${count(refused, "change")} ${refused === 1 ? "was" : "were"} refused.`);
  if (place && !choice.place) said.push("The page keeps its name and place.");
  said.push(...followed(others.filter((other) => !other.deleted).length));
  if (choice.taken.length > 0 && !canTakeBack) said.push("This can't be undone: no version of the page from before is kept.");
  return said.join(" ");
}

/** What taking an accept back did, and what of it stays. `notKept`: why what the page held isn't kept. */
export function takenBackText({ title, place, choice }: ProposalView, page: string, notKept: string | null): string {
  const said = [`Taken back: “${title}” says what it said before.`];
  said.push(notKept === null ? "The text with the change is kept among its earlier versions." : `The text with the change couldn't be kept as a version: ${notKept}${/[.!?]$/.test(notKept) ? "" : "."}`);
  if (place && choice.place) {
    const [renamed, moved] = [fileNameOf(place.from) !== fileNameOf(page), !sameDir(place.from, page)];
    const what = [renamed && "name", moved && "place"].filter(Boolean).join(" and ") || "name";
    said.push(`The new ${what} ${renamed && moved ? "stay" : "stays"}: ${[renamed && "rename", moved && "move"].filter(Boolean).join(" or ") || "rename"} the page back, and links follow again.`);
  }
  return said.join(" ");
}
const followed = (others: number) => (others === 0 ? [] : [`${others === 1 ? "1 other page was" : `${others} other pages were`} changed so that links and lists follow.`]);

/** The refusals that are only about the new name or place. */
const OF_PLACE = new Set<ChangeRefusal["kind"]>(["keptOut", "taken", "reserved", "reservedPlace", "filePlace", "intoItself", "missing", "title", "notSplit", "order", "sameName", "ask", "unreadable"]);

/** What the person can do about a proposal that can't be accepted as it is. */
export function nextStep(view: ProposalView): string | null {
  const { refusal, place, choice, pieces } = view;
  if (refusal === null) return null;
  if (OF_PLACE.has(refusal.kind) && place && choice.place && pieces.length > 0) return "Or refuse the new name and place, and take the changes of the text alone.";
  if (refusal.kind === "outdated") return "Your page stays as it is. Reject this, or leave it: it goes by itself after 30 days.";
  if (["tooBig", "longLine", "tooOdd", "tooManySites", "tangled", "tooSlow", "failed"].includes(refusal.kind)) return "Your page stays as it is. Reject it, or leave it where it is.";
  return null;
}

/** What a proposal is by now, when it can't be decided about any more. */
export function overText(state: ProposalSummary["state"]): string | null {
  switch (state) {
    case "accepted":
    case "partly":
      return "This was accepted already.";
    case "rejected":
      return "This was rejected already. Nothing in your notes changed.";
    case "replaced":
      return "The agent has proposed another change in place of this one, so this one can't be accepted any more.";
    case "unfinished":
      return "This was accepted and stopped half way. The note at the top says what's in its way: Try again there, or leave it unfinished.";
    default:
      return null;
  }
}

/** What came of turning down several at once. */
export function rejectedText(rejected: number, gone: number): string {
  if (rejected === 0) return gone === 0 ? "Nothing was rejected." : "There was nothing left to reject.";
  return `${count(rejected, "proposal")} ${rejected === 1 ? "was" : "were"} rejected. Nothing in your notes changed.`;
}
