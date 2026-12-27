// What the person is told about a proposal, in words, next to the change it is about
// (docs/proposals.md): what could deceive the eye, what follows, why it can't be
// accepted. The words are the app's. What the agent says (its name, its reason, its
// text) is never mixed into them unquoted.

import type { ChangeRefusal, ProposalView } from "./proposalView";
import type { Address } from "./addresses";
import { LONGEST_LINE, MOST_LINES, MOST_SITES } from "./showable";

export interface Said {
  /** Where it belongs: beside the name, beside a line of the page as it would be (from
   * 1), above the whole, with who proposes it, or beside the button that accepts it. */
  at: "name" | "top" | "who" | "accept" | number;
  text: string;
  /** It may deceive the eye, or leads out of the notebook: not only for information. */
  warns?: true;
}

const TURNS = new Set(["U+061C", "U+200E", "U+200F", "U+202A", "U+202B", "U+202C", "U+202D", "U+202E", "U+2066", "U+2067", "U+2068", "U+2069"]);
const n = (count: number, one: string, more = `${one}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one : more}`;
const quoted = (text: string) => `“${text}”`;
const some = (list: readonly string[], most: number) => `${list.slice(0, most).join(", ")}${list.length > most ? ` and ${n(list.length - most, "more", "more")}` : ""}`;
/** The most notes of one kind that are told one by one, of those that are about how
 * people write, not about what hides something. */
const MOST = 20;

/** Whether there is a way back from an accept, and which: Rust keeps the page as it
 * is before the accept writes over it (proposals.rs `keep_version_before_accept`),
 * and only that page. Null when nothing that is there changes. */
function wayBackOf(plan: NonNullable<ProposalView["plan"]>, { proposal, wayBack }: ProposalView): string | null {
  if (wayBack === undefined || (plan.writes.length === 0 && plan.moves.length === 0)) return null;
  if (!wayBack) return "This can't be undone yet: Relievo doesn't keep what the page holds now. If you may want it back, copy it first.";
  const says: string[] = [];
  if (proposal.kind === "page" && plan.writes.some(({ path }) => path === proposal.page)) {
    says.push(`What the page holds now is kept first, among its earlier versions (“before ${proposal.by} changed it”), so you can take it back.`);
  }
  if (plan.moves.length > 0) says.push("To undo the new name or place, rename or move the page back: links follow again.");
  return says.length > 0 ? says.join(" ") : null;
}

/** Everything to say of a view, above the change first. */
export function saidOf(view: ProposalView): Said[] {
  const { notes, others, proposal, refusal } = view;
  const top: (string | Said)[] = [];
  const lines: Said[] = [];
  const beware = (text: string): Said => ({ at: "top", text, warns: true });
  const at = (line: number): Said["at"] => (line === 0 ? "name" : line);
  const each = <T extends { line: number }>(list: readonly T[], say: (one: T) => string, rest: (count: number) => string) => {
    for (const one of list.slice(0, MOST)) lines.push({ at: at(one.line), text: say(one), warns: true });
    if (list.length > MOST) top.push(beware(rest(list.length - MOST)));
  };

  if (refusal !== null) top.push(refusalText(refusal, view));
  const back = view.plan === null ? null : wayBackOf(view.plan, view);
  if (back !== null) lines.push({ at: "accept", text: back });
  const { shows, alike } = notes.lines;
  if (alike > 0) top.push(beware(`${n(alike, "line")} change${alike === 1 ? "s" : ""} only in what nobody sees: line ends, spaces or characters that don't show. ${shows === 0 ? "No line changes in what it says." : `${n(shows, "line")} change${shows === 1 ? "s" : ""} in what can be seen.`}`));
  const refused = view.pieces.filter((piece) => !piece.taken).length;
  if (refused > 0 || view.place?.taken === false) {
    lines.push({ at: "accept", text: `Not taken, and turned down with this accept: ${[...(refused > 0 ? [`${n(refused, "change")} of ${view.pieces.length}`] : []), ...(view.place?.taken === false ? ["the new name or place"] : [])].join(", and ")}.` });
  }
  // Every one by its name: a site that is only counted could be the one that matters.
  if (notes.sites.length > 0) top.push(beware(`New to this page: ${notes.sites.join(", ")}.`));
  if (notes.looksLike.length > 0) lines.push({ at: "name", text: `This name looks just like ${some(notes.looksLike.map(quoted), 5)}, ${notes.looksLike.length === 1 ? "a page that is" : "pages that are"} there.`, warns: true });

  for (const { line, characters } of notes.unseen) {
    const turning = characters.some((code) => TURNS.has(code));
    lines.push({ at: at(line), text: `Characters here can't be seen for what they are: ${some(characters, 5)}.${turning ? " Some turn text around: it shows in another order than it is in." : ""}`, warns: true });
  }
  if (notes.spaces > 0) top.push(beware(`${n(notes.spaces, "line")} ${notes.spaces === 1 ? "has a space" : "have spaces"} that ${notes.spaces === 1 ? "isn't" : "aren't"} the ordinary one (one that doesn't break, say).`));
  each(notes.bothWays.map((line) => ({ line })), () => "This is written from right to left and from left to right: it may show in another order than it is in.", (count) => `${n(count, "more line")} are written both ways.`);
  each(notes.mixed, ({ words }) => `Letters of two alphabets, or a letter among digits, that look alike: ${some(words.map(quoted), 5)}.`, (count) => `${n(count, "more line")} hold such words.`);
  lines.push(...addressesSaid(notes.addresses));

  const live = others.filter((other) => !other.deleted).map((other) => other.page);
  const deleted = others.length - live.length;
  if (live.length > 0) top.push(`${n(live.length, "other page")} change${live.length === 1 ? "s" : ""} too, so that links and lists follow: ${some(live, 5)}.`);
  const { along } = notes;
  if (along.pages > 0) top.push(`${n(along.pages, "page")} under it go${along.pages === 1 ? "es" : ""} with it.`);
  if (along.deleted > 0) top.push(`${n(along.deleted, "deleted page")} that ${along.deleted === 1 ? "was" : "were"} under it move${along.deleted === 1 ? "s" : ""} along in .trash, so that a restore puts ${along.deleted === 1 ? "it" : "them"} in the right place.`);
  if (deleted > 0) top.push(`${n(deleted, "deleted page")} in .trash change${deleted === 1 ? "s" : ""} too, so that links work after a restore.`);
  if (notes.broken.length > 0) top.push(`${notes.broken.length === 1 ? "A link in it opens" : "Links in it open"} nothing, or one of several pages: ${some(notes.broken.map((link) => quoted(short(link))), 5)}.`);
  if (notes.notFollowing.length > 0) top.push(`${n(notes.notFollowing.length, "link")} can't follow the new place: ${some(notes.notFollowing.map(({ page, link }) => `${quoted(short(link))} on ${page}`), 5)}.`);
  if (notes.shortcuts.length > 0) top.push(`${n(notes.shortcuts.length, "shortcut")} will lead nowhere: ${some(notes.shortcuts, 5)}.`);
  if (notes.goesAfter.length > 0) top.push(`Accept ${n(notes.goesAfter.length, "other proposal")} first: links in this one open what they make.`);
  if (notes.outdates.length > 0) top.push(`${n(notes.outdates.length, "other proposal")} will be out of date after this one.`);
  if (proposal.client.startsWith("start:")) lines.push({ at: "who", text: `Nothing proves which app proposed this: ${quoted(proposal.by)} is what it calls itself.` });
  else lines.push({ at: "who", text: `Proposed through the connection you named ${quoted(proposal.client)}. The app calls itself ${quoted(proposal.by)}.` });
  return [...top.map((said): Said => (typeof said === "string" ? { at: "top", text: said } : said)), ...lines];
}

/** The new addresses by their sites, each site told: its pictures, then its links, the
 * first beside its line and the lines of the rest. */
function addressesSaid(addresses: readonly Address[]): Said[] {
  const by = new Map<string, Address[]>();
  for (const address of addresses) {
    const key = `${address.elsewhere ? "elsewhere" : address.picture ? "picture" : "link"} ${address.site}`;
    const same = by.get(key);
    if (same) same.push(address);
    else by.set(key, [address]);
  }
  return [...by.values()].map((same): Said => {
    const [{ site, url, line, picture, elsewhere }] = same;
    const lines = same.slice(1).map((one) => String(one.line));
    const more = lines.length === 0 ? "" : ` ${n(lines.length, "more", "more")} ${picture ? "from there" : lines.length === 1 ? "leads there" : "lead there"}, on ${lines.length === 1 ? "line" : "lines"} ${some(lines, 20)}.`;
    const what = elsewhere
      ? `Apps that show this as a page (Obsidian, a browser) ask ${site} for something when it is opened; Relievo doesn't`
      : picture
        ? `A picture from ${site}: Relievo asks that site for it when the page is opened`
        : `Leads to ${site}`;
    return { at: line, text: `${what} (${short(url)}).${more}`, ...(picture || elsewhere ? { warns: true as const } : {}) };
  });
}

const short = (url: string) => (url.length > 200 ? `${url.slice(0, 200)}…` : url);

/** Why a proposal can't be accepted as it is, and what the person can do. For the
 * three that take an answer (`sameName`, `ask`, `unreadable`), the question itself is
 * the window's, as in a rename of the person's own. */
export function refusalText(refusal: ChangeRefusal, view: Pick<ProposalView, "page">): string {
  switch (refusal.kind) {
    case "outdated":
      return "The page has changed since this was proposed, or something is where the new page would go, so it can't be accepted. The agent can propose it again.";
    case "nothing":
      return "Nothing of it is chosen. Take a change, or reject the proposal.";
    case "settings":
      return "The page's settings (its lines between ---) couldn't be read any more with this, so it can't be accepted. Take the changes there together, or refuse them together.";
    case "tooBig":
      return `This changes ${n(refusal.lines, "line")}, more than anyone can look through (${MOST_LINES.toLocaleString("en-US")} at most), so it can't be accepted. The agent can propose it in smaller parts.`;
    case "longLine":
      return `Line ${refusal.line} is ${n(refusal.characters, "character")} long, more than can be looked through (${LONGEST_LINE.toLocaleString("en-US")} at most), so this can't be accepted.`;
    case "tooOdd":
      return `${n(refusal.lines, "line")} hold characters nobody can see for what they are: it can't be shown as it is, so it can't be accepted.`;
    case "tooManySites":
      return `It leads to ${n(refusal.sites, "new site")}, more than anyone can check (${MOST_SITES} at most), so it can't be accepted. The agent can propose it in smaller parts.`;
    case "tangled":
      return "The text is made so that its links can't be read in reasonable time, so Relievo can't tell what it does, and it can't be accepted.";
    case "tooSlow":
      return "Working out what this does took too long, so it can't be shown, and it can't be accepted.";
    case "failed":
      return "Relievo couldn't work out what this does, so it can't be shown, and it can't be accepted. That is a mistake of Relievo's.";
    case "notAsAsked":
      return "Relievo worked out more than the proposal says. That is a mistake of Relievo's: reject it, or make the change yourself.";
    case "keptOut":
      return `Relievo stays out of ${quoted(refusal.path)} (.notebookignore), so this can't be made.`;
    case "taken":
      return `The name ${quoted(refusal.name)} is taken there. Reject this, or ask the agent for another name.`;
    case "reserved":
    case "reservedPlace":
      return "“_assets” is where a page's pictures and files are: no page can be there.";
    case "filePlace":
      return `The page would need a folder where the file ${quoted(refusal.file)} is.`;
    case "intoItself":
      return "A page can't go under itself.";
    case "missing":
      return `${quoted(refusal.path)} isn't there any more, so this has no place to go.`;
    case "sameName":
      return `Another page has this name (${some(refusal.clash.others, 3)}), and links that open it by its name alone would open ${quoted(view.page)}. Say which you want before you accept.`;
    case "unreadable":
      return `${n(refusal.pages.length, "page")} can't be read, so links on ${refusal.pages.length === 1 ? "it" : "them"} wouldn't follow: ${some(refusal.pages, 5)}. Say whether to go on before you accept.`;
    case "ask":
      return "The page has a property title: that isn't its title, and the new name needs one of its own. Say whether to replace it before you accept.";
    case "title":
      return `The page's properties can't take the new title: ${refusal.reason}`;
    case "notSplit":
    case "order":
      return "This can't be worked out for this page. Reject it, or make the change yourself.";
  }
}
