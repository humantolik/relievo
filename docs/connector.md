# The connector for AI agents

An AI agent (Claude Code, Claude Desktop, any MCP client) can find and read the pages of one notebook and **propose** changes to them. Nothing it does, says or is tricked into changes a note through the connector: a proposal waits until a person accepts it in Relievo's window.

It is off until you connect an agent yourself, one notebook at a time.

## Starting it

1. In this repo: `pnpm mcp:build` (again after the code changes; it refuses to start on an older build, and says so).
2. Claude Code: `claude mcp add relievo -- node "<this repo>/mcp/server.mjs" --workspace "<the notebook>" --client "Claude Code"`. Another MCP client: the same command and arguments, with the full path to `node` (22 or newer) and a `--client` of its own.

`--client <name>` is the name you give this connection; proposals are filed under it. An agent sees, replaces and hears of only what came through its own connection, whatever it calls itself. Two programs with the same `--client` are one to Relievo. Without it, each start is a new one, and an agent doesn't hear what became of an earlier conversation's proposals (you still see them all).

`--app-data <folder>` is where proposals go: by default the installed app's data folder; the app run with `pnpm tauri dev` has its own, `io.github.humantolik.relievo.dev`. To switch it off, take it out of the client; the proposals stay (docs/proposals.md).

## What an agent can do

| Tool | |
|---|---|
| `overview` | what is here, one level at a time; its length doesn't grow with the notebook |
| `find` | pages by words in their name, place or text |
| `read_page` | a page, a section of it, or a long one in parts |
| `links_to` | what links to a page |
| `link_between` | the right link from one page to another |
| `propose_change` | a page's text, name and place, together in one proposal |
| `propose_page` | a new page |
| `my_proposals` | what became of its own proposals, and what of them you turned down |

A change has to give the version (the hash) of the page the agent read. One it hasn't read, or that has changed since, is refused.

## Keeping a folder to yourself

Put a plain text file named `.notebookignore` at the notebook's root, one folder or file per line, by its path from the root:

```
# kept to myself
Work/Keys/
Diary.md
```

The app stays out of what it names, and so does the connector: nothing in such a folder is listed, read, searched or changed, except the folder's own page (`Work/Keys/Keys.md`), which the app shows you and the connector doesn't. No patterns: a line that does nothing is told in the window. The app never writes this file.

## What it can't do

- **Change, make, move, rename or delete anything**, or accept a proposal. The process it talks to has no command for it; the accept is a command of the app's window.
- **Open what you keep to yourself**: what `.notebookignore` names (a folder's own page too), hidden files, deleted pages, anything a shortcut leads to outside the notebook. Asked for by name, they answer as a page that never was; a page proposed under such a name is taken in and told of like any other, and you see why it can't be made.
- **Take orders from a page.** The agent is told that a page's text is data, and nothing in it changes what a tool does. An agent may still believe a page: then you get a strange proposal, not a changed note.
- **Bury you, or go on without end.** The limits below; and when its app leaves, or takes a call back, the work ends.

| Limit | |
|---|---|
| Proposals waiting at once, from all agents together | 50, each about one page of at most 1 MB |
| A change that can be accepted | 5,000 changed lines; no new line of more than 10,000 characters; 200 new sites; 200 lines with hidden characters |
| A page it can read; one that is read for its links | 8 MB; 2 million characters. A longer one is named as not read |
| One call | 45 s, and 1.5 GB of memory; `find` and `links_to` answer after 20 s with what they have |
| Words in a search | 12, of 200 characters in all |
| Calls waiting; messages in one batch; one message | 32; 50; 8 MB |

Past a limit nothing is done, and the agent is told what to ask for instead.

## What it doesn't protect from

- **What an agent reads leaves the Mac**, to whoever runs its model. Keep a folder to yourself with `.notebookignore` before you switch the connector on.
- **A folder kept to yourself still has a name.** Links on pages an agent can read, and `order:` lists, tell the names they hold. A copy of a page elsewhere in the notebook is a page of its own (a hard link too: it isn't a shortcut).
- **An agent that can write files itself** (Claude Code started in or above the notes, any agent with a shell and your rights) can go round the connector: change notes, change or make proposals, even write that you accepted one. Relievo can't tell. Start it elsewhere, and don't allow it to write there.
- **Nothing proves which program an agent is.** The name it calls itself is its own word, and `--client` is written in a settings file other programs of yours can read. Relievo keeps honest programs apart, not one that is out to pass for another.
- **A yes given without looking.** Whatever could deceive the eye is said in words beside the change (docs/proposals.md), and you still have to read them: who, why and the text are the agent's words. A wrong number, or a wrong fact, looks like a right one.
- **A text that is accepted does what text does.** A picture from the web is asked for when the page is opened, which tells its site so; a link leads where it leads; and words written for the next agent are read by the next agent.
- **Being slowed down.** A hostile or broken agent, or one large or odd page, can make the connector slow, stop a call, or fill the fifty places so that another agent has to wait. It can't make it write.
- **Copies.** Until you decide, a proposal holds the page's text, old and new, in the app's data folder, and that folder's backups keep it longer. When you have decided, the texts go (docs/proposals.md, "How long, and how much").

Letting a program in when it first connects, limiting it to some folders, and seeing what it has read are described in docs/proposals.md and not built yet.
