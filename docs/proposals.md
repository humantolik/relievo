# Proposals: what an agent asks for, and what the person decides

A change an AI agent proposes waits here until a person accepts or rejects it. This is for whoever builds a window that shows proposals (Relievo's own, or another program's): what is kept, the calls in order, what must be on screen, every refusal and its words. How such a window looks is the design's to say (`docs/look.md`), not this document's.

Written by `src-tauri/src/proposals.rs`; what accepting one would do is worked out by `src/lib/proposalView.ts`; the words are in `src/lib/proposalWords.ts` and `src/lib/api.ts`.

**The one promise:** a person who presses Accept gets exactly what they were shown: nothing hidden from them, nothing more and nothing less.

## What a window does, in order

1. **List** them: `listProposals(store)`. Each has a `state` (below), who and why. `unreadable` names files that aren't proposals this app can read: say how many.
2. **Save the page first** when it is open with unsaved edits.
3. **Show** one: `showProposal(store, id)` gives a `ProposalView`. It changes nothing.
4. The person **takes or refuses pieces**, or answers a question: call `showProposal(store, id, answers, choice)` again and draw what comes back. Never work out by yourself what a choice does.
5. **Accept**: `acceptProposal(store, view)`, with the very view that is on screen; **reject**: `rejectProposal(store, id)`.
6. **Read the page again** after an accept, and every page in `view.others` that is open.

Relievo's own window is `src/ui/proposals/`: `ProposalsPane.tsx` (the list, and going from one to the next), `OneProposal.tsx` (one, with its answers), `ChangedPage.tsx` (the change in its page, as plain elements), `decisions.ts` (the only place that calls the accept). `src/lib/proposalPage.ts` works out what is drawn: every changed character is there, or said in words. `proposals.browser.test.tsx` has a test for each point below.

`choice` is `{ taken: number[], place: boolean }`: the numbers of the pieces in `view.pieces` that are taken, and whether the page gets its new name and place. Left out, it is all of it. `answers` is what the person said to a question of the planner's.

## What the window must show or do

The list the window is built from: what the code can't protect a yes from. From the attack on the accept (2026-12-23), kept as the code is now; whoever builds a window checks it off, point by point.

1. **Unsaved typing.** Save the page, and every open page in `view.others`, before an accept, or don't offer it. `proposal_accept` knows nothing of the editor. Read them again after.
2. **Accept only the view on screen.** `acceptProposal` sends whatever view it is given. After any click on a piece or on the place, show again, and keep Accept off until the new view is drawn. A view kept from before does no harm (it is refused or true); a view that isn't the one drawn does. Accept can be pressed only while `view.plan` isn't null.
3. **Never move the target under the hand.** A list that reorders, or a newer proposal sliding in where Accept was, makes a yes land on something else. Nothing in the engine sees that.
4. **Every line of `view.difference`, with what doesn't show.** `\r`, spaces at a line's end, a last line without its end (`unended`), `alike` pairs said in words instead of drawn as two equal lines. A change of the last line's end shows in nothing else. Long stretches that stay may be folded, with how many lines they are; a line that changes never is. `spans` says which part of a line changed. When `view.refusal` says there is too much to look through, draw a first part and how many lines there are.
5. **The pieces.** Each of `view.pieces` to take or refuse, and `view.place`, the new name or place, as one more. A new page is one piece.
6. **What moves along.** Everything under the page goes with it, deleted pages in `.trash/` too. `saidOf` counts both; `view.moves` has the page and its folder.
7. **Other pages by name** (`view.others`), `.notebook-root.md` (the order of the top-level pages) and deleted ones among them, their lines a click away.
8. **All of `saidOf(view)`**, in words, each beside what it is about and not behind a click: `at: "name"`, a line's number, `"top"`, `"who"`, with the agent's name and reason, or `"accept"`, beside the button (`warns`: what may deceive the eye or leads out of the notebook). It names each line with hidden or turning characters, letters of two alphabets that look alike, a name that looks like another page's, every new site by the name a browser would ask, what Relievo itself asks a site for and what only other apps do, links that open nothing, and what isn't taken.
9. **The agent's name, reason and text are its own words**: plain text, marked as the agent's, never as something the app says, and never drawn live. `proposal.client` is the name the person gave the connection (`start:…` when they gave none); nothing proves which program it was. Drawn as a page, the text goes only through `inertText` (`src/lib/addresses.ts`): a picture from outside is the name of its site, a link goes nowhere, HTML is text, and the page's settings are left out (they are in the lines; the app shows a `cover:` from the web as soon as the page is opened, `saidOf` says so, and a proposal's is never given to the page's head).
10. **Line numbers of two kinds.** A piece's lines are numbered in the agent's text. With a new name that adds `title:`, the page's lines as they would be are numbered up to three higher.
11. **A view that can't be worked out** has the refusal `failed` or `tooSlow`, with who, why and which page: draw it, and still offer Reject. `showProposal` itself rejects only when the proposal or the notebook can't be read: say so.
12. **Every refusal that carries `view`** is drawn anew. `unfinished` and `halfDone` lead to the note about a stopped operation.
13. **The way back**: `saidOf` says beside Accept (`at: "accept"`) that the page as it is now is kept first, among its earlier versions, as "before … changed it" with the agent's name, and how a new name or place is undone. Were `view.wayBack` false, it would say that there is none. After the accept, "Take back" beside the result has the page's text from that very version (`decisions.ts`, `takeBack`), and is there only when it was found. What the page says by then is kept as a version first; a page that isn't open is left as it is when that can't be done.
14. **Never offer an accept to an agent**: no command line, no tool, no message that leads to one. Only a person in a window.

What neither the window nor the code can protect: a page open and changed in another program, which then saves over the accepted text or asks; a yes given without reading.

## Why it can't be accepted: `view.refusal`

`refusalText(view.refusal, view)` gives these words. Three of them are questions, answered with `showProposal`'s `answers`: `sameName` (`{ sameName: "qualify" | "keep" }`: add the folder to those links, or leave them), `ask` (`{ replaceTitle: true }`) and `unreadable` (`{ despiteUnreadable: true }`). The rest end it: the person can reject, or leave it.

| `kind` | The words |
|---|---|
| `outdated` | The page has changed since this was proposed, or something is where the new page would go, so it can't be accepted. The agent can propose it again. |
| `nothing` | Nothing of it is chosen. Take a change, or reject the proposal. |
| `settings` | The page's settings (its lines between ---) couldn't be read any more with this, so it can't be accepted. Take the changes there together, or refuse them together. |
| `tooBig` | This changes 6,001 lines, more than anyone can look through (5,000 at most), so it can't be accepted. The agent can propose it in smaller parts. |
| `longLine` | Line 3 is 20,027 characters long, more than can be looked through (10,000 at most), so this can't be accepted. |
| `tooOdd` | 300 lines hold characters nobody can see for what they are: it can't be shown as it is, so it can't be accepted. |
| `tooManySites` | It leads to 240 new sites, more than anyone can check (200 at most), so it can't be accepted. The agent can propose it in smaller parts. |
| `tangled` | The text is made so that its links can't be read in reasonable time, so Relievo can't tell what it does, and it can't be accepted. |
| `tooSlow` | Working out what this does took too long, so it can't be shown, and it can't be accepted. |
| `failed` | Relievo couldn't work out what this does, so it can't be shown, and it can't be accepted. That is a mistake of Relievo's. |
| `notAsAsked` | Relievo worked out more than the proposal says. That is a mistake of Relievo's: reject it, or make the change yourself. |
| `keptOut` | Relievo stays out of “Diary.md” (.notebookignore), so this can't be made. |
| `taken` | The name “Brief” is taken there. Reject this, or ask the agent for another name. |
| `reserved` | “_assets” is where a page's pictures and files are: no page can be there. |
| `reservedPlace` | “_assets” is where a page's pictures and files are: no page can be there. |
| `filePlace` | The page would need a folder where the file “Notes” is. |
| `intoItself` | A page can't go under itself. |
| `missing` | “Clients.md” isn't there any more, so this has no place to go. |
| `sameName` | Another page has this name (Old/Brief.md), and links that open it by its name alone would open “Clients/Brief.md”. Say which you want before you accept. |
| `unreadable` | 1 page can't be read, so links on it wouldn't follow: Scan.md. Say whether to go on before you accept. |
| `ask` | The page has a property title: that isn't its title, and the new name needs one of its own. Say whether to replace it before you accept. |
| `title` | The page's properties can't take the new title: the frontmatter can't be read. |
| `notSplit` | This can't be worked out for this page. Reject it, or make the change yourself. |
| `order` | This can't be worked out for this page. Reject it, or make the change yourself. |

## Why an accept or a rejection is refused

Nothing was changed, each time but the last. The error is an `FsError`; `describeError` gives the words. When what the person saw isn't so any more, the error carries `view`, the proposal as it stands now: draw that, and let them decide again. (When what changed makes no difference to what was shown, another page typed in, say, `acceptProposal` goes on by itself.)

| `kind: "proposal"`, `why` | The words |
|---|---|
| `decided` | You accepted or rejected this already. Nothing was changed now. |
| `replaced` | The agent has proposed another change in place of this one. Nothing was changed: look at the new one. |
| `notAsShown` | This isn't the proposal you were shown any more. Nothing was changed: look at it again. |
| `changed` | The notebook changed after you were shown this. Nothing was changed: look at it again. |
| `plan` | Nothing was changed: Relievo worked out more than the proposal says. That is a mistake of Relievo's; reject the proposal, or make the change yourself. |
| `busy` | Another copy of Relievo, or an agent, is at the proposals right now. Nothing was changed: try again in a moment. |
| `nothing` | Nothing of it was chosen, so nothing was changed. To turn all of it down, reject it. |

| Other `kind` | |
|---|---|
| `conflict` | The page, or another it writes, was changed or deleted since. |
| `notFound`, `alreadyExists` | The proposal or a page is gone; something is where the page would go. |
| `busy` | Another program has a page open for writing that the accept would write (`path`: which). |
| `inUse` | Another copy of Relievo is at a page operation in this notebook, and still was after 10 s. |
| `readOnly`, `workspaceChanged` | The notebook has a newer format; another one was opened meanwhile. |
| `unfinished` | An earlier rename or accept that stopped half way comes first: finish it, or leave it (as for any rename). |
| `halfDone` | **It stopped half way and couldn't be put back.** `describeError` says what moved and what was written. Its state is `unfinished` until it is finished or left. |

## What the engine holds an accept to

The window plans, since the planner is the one every rename uses, and Rust doesn't take its word (`accept`, `plan_check.rs`):

- `seen`: the proposal's file is the one that was shown. `notebook`: one hash of all the plan was made from, taken before anything was read; for a rename that is every page.
- **Nothing another program writes is lost.** A page is written only over the version that was read: the two files change places in one step, and what came out is looked at. When it isn't what was read, it goes back and the accept is refused; if a newer one is there by then, it is kept in `.trash/` as an outside version. A page another program has open for writing is refused. (`fsops::put_over`, the save's own.) Two gaps stay. Where a disk can't exchange files, exFAT or a network share, one of microseconds. And a program that opened a page for writing in the last quarter of a second before the exchange isn't noticed (who has files open is asked once for all pages of an operation, and again after 250 ms); what it writes after the exchange goes into the file that came out, and is lost.
- The plan does what the proposal says and nothing else. On the page: its text, or its chosen pieces. On other pages: links that lead to the same page as before, their text when it was the old title, the page's own `title:` and its name in `order:`.
- **Pieces**: the window sends each as `[from, to, from, to]`, in the lines before and in the proposed ones, counted from 0, `to` not in it any more. Rust checks that everything outside of them is the same in both, builds the text of the taken ones itself, and holds the plan to that. Nothing taken is refused.
- **No page that has to follow is left out.** `view.follows` names the pages that name what moves, in anything that reads like a link; the plan's `ends` say of each what it holds after, written or not. The view says so only once the app's own reader has seen that the links there open what they opened. **Rust holds the writes to what the view said, not to what is right**: that the view is right about a page's links rests on that reader, and about its `title:`, an `order:` list and deleted pages on the planner alone, which every rename uses.
- Two accepts, and an accept and an agent's proposal, wait for each other (10 s, then the refusal `busy` above).
- **One copy of the app at a time** changes pages by a journal (`pageops::turn`, a lock in the app's data folder that the system frees when a program dies). One that opens the notebook during an accept reads everything, leaves the journal alone and says so.
- The decision is written before the notebook is touched, and every accept of more than one step has a journal, so a stop in between is finished or left as any rename's is, and never told as made when it isn't.

### A version before the change

Before the first write, `keep_version_before_accept(root, page, text, by)` in `proposals.rs` keeps the whole text the page holds as an earlier version of it (`history::keep_for_now`, [history.md](history.md)), when the accept writes that page: "before claude-code changed it". When it can't be kept, the accept isn't made; when the accept isn't made, the version is taken back. A new page has nothing before it, and a proposal of a name or place alone changes no text. Other pages, where only links follow, get no version, as in a rename of the person's own.

## What is kept

`<the app's data folder>/proposals/<key>/`, outside the notebook, for this account only. `<key>`: the first 32 hex digits of the SHA-256 of the notebook folder's real path (links resolved, letter case as on disk), as UTF-8. A program that only shows proposals reads these files and writes none. Names starting with `.` are to be ignored.

**`<id>.json`**: what is proposed. Made once by the connector, never changed. `<id>` is `20261222-143005-7f3a9c`: small letters, digits and `-`.

| Field | |
|---|---|
| `format` | `2`. Another number: not to be read. |
| `id`, `made` | as the file's name; UTC, `2026-12-22T14:30:05.120Z` |
| `by`, `why` | the agent's app as it calls itself; one sentence (300 characters at most) |
| `client` | the connection it came through: the name the person gave it, or `start:` and a random number for one start of it |
| `replaces` | (optional) the ids of earlier ones of the same `client`, which this one takes the place of |
| `kind` | `"page"`: a page that is there; `"new"`: one that isn't yet |
| `page` | its path from the notebook's folder; for a new one, where it goes |
| `version` | (`page`) the SHA-256 of the bytes the agent read. Every change has to give it. |
| `text` | the SHA-256 of the new text; missing when it doesn't change |
| `to` | (`page`, optional) where the page goes, when it is moved or renamed |
| `name` | (optional) the new name as a person would type it |

**`<id>.before.md`**, **`<id>.text.md`**: the page as the agent read it, and its whole new text, as they are. A text that doesn't have its hash isn't shown. Links in the new text are as from where the page is now.

**`<id>.decision.json`**: what the person decided. Written by the app only: `format`, `decision` (`"accepted"` or `"rejected"`), `at`, `done`; for an accepted one `page` and `version`, where the page is after it and the SHA-256 of its bytes, and `refused`, what of it wasn't taken (`of`, how many pieces there were; `pieces`; `place`).

| State | |
|---|---|
| `waiting` | for the person |
| `outdated` | the page isn't `version` any more, or something is where the new one goes |
| `replaced` | its client has proposed another in its place |
| `accepted`, `rejected` | decided. An accepted one may have `refused`. |
| `unfinished` | accepted, and stopped half way: its journal is there |
| `partly` | accepted, stopped, and left so by the person, or finished around pages another program had changed (`missed`) |

### How long, and how much

| | |
|---|---|
| Waiting at once, whoever made them | 50 |
| Not decided at all (outdated ones too) | 200, and 64 MB of their texts |
| One text; the reason; a name; a path | 1 MB; 300 characters; 200 characters; 900 bytes |
| The texts of a decided or replaced one | gone at once: after that only the facts are told |
| A proposal about a page `.notebookignore` names by now | gone, whole |
| Out of date | 30 days |
| Decided; replaced | the last 200; the last 20 |
| Anything at all, other notebooks' too | 90 days |

Cleaned when the notebook is opened and after each decision. Until then these files hold texts of pages, and so do the backups of the app's data folder. A notebook that is moved or renamed leaves its proposals behind.

## Not built yet: letting a program in, folders, and what it read

Asked for on 2026-12-22 and left for the next round, since each needs the window. Today whoever starts the connector on a notebook reads all of it but what `.notebookignore` names.

**Letting a program in.** The first time a program connects, the person is asked.
- The connector's start makes `<app data>/clients/<client>/asks.json`: `format`, `client` (from `--client`, required then), `says` (the name it gives itself), `asked` (UTC), `command` (the path of the program that started it, from the system, not from the program) and a `code` of four digits. Until there is a grant, every tool answers: "The person has to let you in first. Ask them to open Relievo, where it says 4821." Nothing of the notebook is in it, not its name either.
- The window shows `says` as the program's words, `command`, the code, and three choices: which folders, read only or read and propose, and No. It writes `<app data>/clients/<client>/grant.json`: `format`, `notebook` (the key above), `folders`, `propose`, `at`. Only the window writes it, as with a decision.
- The engine reads the grant before each request, so taking it back works at once. A grant is for one notebook. No grant, one that can't be read, or one of another format: nothing is told.
- What it can't do: a program with the person's own rights can write that file itself, or read the notes without the connector. It keeps a program from being connected without the person knowing, not one that is out to harm.

**Folders.** `folders` holds paths from the notebook's folder; `[""]` is all of it.
- Held in `agent_view.rs`, where `.notebookignore` is, by the same functions, so for every tool at once: a page outside answers as a page that never was, isn't counted, listed, searched or named in `notRead`, and nothing can be proposed there or moved there.
- A page's folder goes with it: `Clients` is `Clients.md` and all under `Clients/`. `.notebookignore` still counts inside.
- The names in `.notebook-root.md` and `order:` lists have to be cut to what may be seen; links on a visible page still tell the names they hold, as with `.notebookignore`.
- To be tested with the list of names and tools that `.notebookignore` is (`test/mcp/closed.test.ts`), the folder limit in its place.

**What it read.** `<app data>/clients/<client>/read.jsonl`, a line for each page an answer told something of: `at`, `page`, `tool`, and `what` (`all`, `lines 1-40`, `around a word`, `name`).
- Written by the engine when the connector says what is going out, before it goes: when the line can't be written, the answer isn't given. (The engine alone can't tell: `find` reads every page and tells of a few.)
- The last 5,000 lines, 90 days at most. The window shows it by day and page, beside the grant, with a way to end the grant.
- It says what was told to the program, not what the program did with it.

## Learned from

- **Question:** when a person takes some pieces, how is the text made, and what becomes of the rest if the page changed?
- **Answer, in the others' code:** Nimbalyst (MIT, commit 767640da6213, `packages/electron/src/renderer/services/document-model/DocumentModel.ts`) has the agent's text on disk already, edits the editor's tree at each piece and writes the whole tree out as Markdown, only against what the file held when the difference was made; the rest is compared anew. bb (MIT, commit 12ebafd436d0, `plugins/docs/server.ts`) takes a whole text or none against the hash it was made from, and asks for a new proposal when the document changed.
- **What we do differently:** nothing of the agent's is on disk before the yes; the text is made of the file's own lines, never written out from a tree, so what isn't taken stays to the byte; one write for one accept; a changed page refuses all of it and is shown again. No code was taken from either. From bb's way of drawing the change inside the page (`plugins/docs/proposal-diff.ts`) the window took the idea that what goes stands where it was, right before what comes; the drawing is our own, by the lines that are accepted, since theirs compares trees and can show another change than the one that is written.
