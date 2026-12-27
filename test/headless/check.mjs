// Proves the headless app by using it as a tester does, only through
// app.mjs, and by reading what is on disk: `node test/headless/check.mjs`
// (one or two minutes; no part of `pnpm test`). Run it after changing anything
// here, src-tauri/src/lib.rs's commands or test/fs-commands.ts.

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brokenReferences, scanWorkspace } from "../linkOracle.ts";
import { readTree } from "../workspaceTree.ts";
import { createBridge } from "./bridge.mjs";
import { contents } from "./folders.mjs";
import { folderOf, readSession } from "./sessions.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const notebook = path.join(here, "notebook");
const pictures = path.join(notebook, "Контент/_assets/відстань.png");
let failed = 0;

function check(what, actual, wanted) {
  const [a, w] = [actual, wanted].map((v) => (typeof v === "string" ? v : JSON.stringify(v, null, 1)));
  if (a !== w) failed++;
  console.log(a === w ? `ok    ${what}` : `WRONG ${what}\n--- wanted\n${w}\n--- is\n${a}`);
}

const app = (name) => {
  const run = (...args) =>
    new Promise((resolve, reject) => {
      execFile(process.execPath, [path.join(here, "app.mjs"), name, ...args], (error, stdout, stderr) => (error ? reject(new Error(`${name} ${args.join(" ")}: ${stderr || error}`)) : resolve(stdout)));
    });
  return { run, all: async (steps) => { for (const step of steps) await run(...step); } };
};
const text = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");
const listens = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
const runs = (pid) => {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).includes("server.mjs");
  } catch {
    return false;
  }
};
/** The earlier versions of a page the app kept, the oldest first: why, and the text. */
const versions = (root, rel) => {
  const dir = path.join(root, ".notebook-app/history", rel);
  return fs.readdirSync(dir).sort().map((name) => [name.slice(26, -3), text(dir, name)]);
};
/** What is different from the start, but for the earlier versions of pages. */
const changes = (root) => {
  const now = new Map([...contents(root)].filter(([name]) => !name.startsWith(".notebook-app/history/")));
  const out = {};
  for (const [name, { hash }] of now) if (source.get(name)?.hash !== hash) out[name] = source.has(name) ? "changed" : "new";
  for (const name of source.keys()) if (!now.has(name)) out[name] = "gone";
  return out;
};
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

const source = contents(notebook);

// Every command lib.rs offers has an answer (the e2e ones are for debug builds).
const lib = fs.readFileSync(path.join(here, "../../src-tauri/src/lib.rs"), "utf8");
const offered = /generate_handler!\[([^\]]*(?:\[[^\]]*\][^\]]*)*)\]\)/.exec(lib)[1].replace(/#\[[^\]]*\]/g, "").split(",").map((c) => c.trim()).filter((c) => c && !c.startsWith("e2e::"));
const answered = createBridge({ appData: "", host: {} }).commands.filter((c) => !c.startsWith("plugin:"));
check("the bridge answers lib.rs's commands, and no others", answered.sort(), offered.sort());

const [a, b] = [`check-a-${process.pid}`, `check-b-${process.pid}`];
const [first, second] = [app(a), app(b)];
try {
  // Two at once, on the same folder.
  await Promise.all([first.run("open", notebook), second.run("open", notebook, "--width", "900", "--height", "700")]);
  const [one, two] = [readSession(a), readSession(b)];
  const root = one.folder;

  // A page written by keyboard, with a picture from the file panel.
  const letter = first.all([
    ["click", "Yes"],
    ["click", "New page"],
    ["type", "Лист до друкарні"],
    ["key", "Enter"],
    ["wait", "Write, or press"],
    ["click", "Write, or press"],
    ["type", "## Що друкуємо\nПлівка на скло, 240 × 60 см. "],
    ["key", "Cmd+B"],
    ["type", "Без курсиву."],
    ["key", "Cmd+B", "Enter"],
    ["type", "- матова\nсіра, не біла"],
    ["key", "Enter", "Enter"],
    ["type", "/image"],
    ["key", "Enter"],
    ["click", "Choose a picture"],
    ["pick", pictures],
    ["wait", "1500"],
  ]);
  const other = second.all([["click", "Yes"], ["click", "Що далі?"], ["click", "відпочити", "--at", "end"], ["type", " (два дні)"], ["wait", "1500"]]);
  await Promise.all([letter, other]);
  check("the page written by keyboard", text(root, "Лист до друкарні.md"), "## Що друкуємо\n\nПлівка на скло, 240 × 60 см. **Без курсиву.**\n\n- матова\n- сіра, не біла\n\n![](./Лист%20до%20друкарні/_assets/відстань.png)\n");
  check("the picture's bytes", contents(root).get("Лист до друкарні/_assets/відстань.png").hash, source.get("Контент/_assets/відстань.png").hash);
  check("nothing else in its folder changed", sorted(changes(root)), { ".notebook-app/format.json": "new", "Лист до друкарні.md": "new", "Лист до друкарні/_assets/відстань.png": "new" });
  check("the other app's folder has only its own edit", sorted(changes(two.folder)), sorted({ ".notebook-app/format.json": "new", "Що далі?.md": "changed" }));
  check("and that edit is the letters typed", text(two.folder, "Що далі?.md"), text(notebook, "Що далі?.md").replace("відпочити", "відпочити (два дні)"));

  // Signs typed inside a list: the letters stay in the order they were typed.
  await second.all([
    ["click", "New page"],
    ["type", "Список"],
    ["key", "Enter"],
    ["wait", "Write, or press"],
    ["click", "Write, or press"],
    ["type", "- матова\n- сіра, не біла"],
    ["key", "Enter", "Enter"],
    ["type", "[ ] спитати Оуена"],
    ["wait", "1500"],
  ]);
  // (`[ ] ` makes a to-do, in the list right above it.)
  check("a list typed with its signs", text(two.folder, "Список.md"), "- матова\n- \\- сіра, не біла\n- [ ] спитати Оуена\n");

  // A paragraph deleted by mistake, another page opened, and back (tester 4, finding 1).
  const page = () => text(two.folder, "Що далі?.md");
  const asItWas = page();
  await second.all([["click", "Що далі?"], ["wait", "(два дні)"], ["triple", "Після запуску пекарні:"], ["key", "Backspace"], ["wait", "900"], ["click", "Список"], ["wait", "матова"]]);
  check("it is gone from the file", page(), asItWas.replace("Після запуску пекарні:", "<br />"));
  await second.all([["click", "Що далі?"], ["wait", "(два дні)"], ["key", "Cmd+Z"], ["wait", "300"]]);
  check("and undo doesn't reach it any more", page().includes("пекарні"), false);
  await second.all([["menu", "earlier versions"], ["wait", "Deleted since then"], ["click", "Bring back"], ["wait", "Brought back."], ["wait", "900"], ["click", "Done"]]);
  check("the earlier versions have it, and it is where it was, to the byte", page(), asItWas);
  check("the version it came from is a plain file beside the notebook's pages", versions(two.folder, "Що далі?.md").some(([, kept]) => kept === asItWas), true);

  // Another folder and back: the same copy, with what was done in it.
  await second.run("click", "Change folder…");
  check("cat gives a file's bytes alone, with a panel open too", await second.run("cat", "Список.md"), text(two.folder, "Список.md"));
  await second.all([["pick", "--new", "Порожня"], ["wait", "Порожня"]]);
  await second.all([["click", "Change folder…"], ["pick", notebook], ["wait", "Список"]]);
  check("a folder picked again is as it was left", sorted(changes(two.folder)), sorted({ ".notebook-app/format.json": "new", "Що далі?.md": "changed", "Список.md": "new" }));
  check("and its answered question isn't asked again", (await second.run("text")).includes("Keep earlier versions of your pages"), false);

  // Delete a page with subpages, a picture and links to it; put it back; delete it for good.
  const whole = [...contents(two.folder)];
  const recipes = whole.filter(([name]) => name.startsWith("Рецепти"));
  const inTrash = () => [...contents(two.folder)].filter(([name]) => name.startsWith(".trash/"));
  const remove = [["click", "Рецепти", "--nth", "1"], ["click", "Actions for Рецепти"], ["click", "Move to Trash"], ["click", "Move to Trash", "--nth", "1"], ["wait", "1000"]];
  await second.all(remove);
  const trashed = inTrash();
  const event = trashed[0]?.[0].split("/")[1] ?? "";
  check("a delete's folder is named by the time and what it was", /^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d deleted$/.test(event), true);
  check("a deleted page went to .trash with all of its own", trashed.filter(([name]) => !name.endsWith(".json")).map(([name, file]) => [name.slice(`.trash/${event}/`.length), file]), recipes);
  await second.all([["click", "Trash…"], ["click", "Restore"], ["wait", "1000"], ["click", "Done"]]);
  check("restored, everything is as before and .trash is empty", [...contents(two.folder)].filter(([name]) => name !== ".trash/"), whole);
  await second.all([...remove, ["menu", "empty trash"], ["wait", "Empty the trash?"], ["click", "Empty Trash"], ["wait", "1000"]]);
  check("emptied, it is gone for good and nothing else is", [...contents(two.folder)].filter(([name]) => name !== ".trash/"), whole.filter((entry) => !recipes.includes(entry)));

  // A page others link to, renamed in the sidebar.
  const broken = async (dir) => brokenReferences(scanWorkspace(await readTree(dir))).map((r) => r.written);
  await first.all([
    ["click", "Клієнти"],
    ["click", "Expand", "--nth", "3"],
    ["hover", "Harbor Ceramics", "--nth", "1"],
    ["click", "Actions for Harbor Ceramics"],
    ["click", "Rename…"],
    ["key", "Cmd+A"],
    ["type", "Harbor Pottery"],
    ["key", "Enter"],
    ["wait", "1500"],
  ]);
  const renamed = (rel) => text(notebook, rel).replaceAll("Harbor Ceramics", "Harbor Pottery").replaceAll("Harbor%20Ceramics", "Harbor%20Pottery");
  check(
    "a renamed page: what moved and what was rewritten",
    sorted(changes(root)),
    sorted({
      ".notebook-app/format.json": "new",
      "Лист до друкарні.md": "new",
      "Лист до друкарні/_assets/відстань.png": "new",
      "Головна.md": "changed",
      "Клієнти.md": "changed",
      "Плани/Квартал 2.md": "changed",
      "Поїздка в Портленд/Що взяти.md": "changed",
      ...Object.fromEntries([".md", "/Kickoff.md", "/Site map.md"].flatMap((end) => [[`Клієнти/Harbor Ceramics${end}`, "gone"], [`Клієнти/Harbor Pottery${end}`, "new"]])),
    }),
  );
  for (const rel of ["Головна.md", "Плани/Квартал 2.md", "Поїздка в Портленд/Що взяти.md"]) check(`its links in ${rel}`, text(root, rel), renamed(rel));
  check("its place in Клієнти.md's order", text(root, "Клієнти.md"), renamed("Клієнти.md").replace("  - Harbor Pottery\n", '  - "Harbor Pottery"\n'));
  check("its own links", text(root, "Клієнти/Harbor Pottery.md"), renamed("Клієнти/Harbor Ceramics.md"));
  check("no link broke", await broken(root), await broken(notebook));

  // Loaded again, the app shows the same and writes nothing.
  const before = contents(root);
  await first.all([["reload"], ["click", "Лист до друкарні"], ["wait", "сіра, не біла"], ["click", "Головна"], ["wait", "Harbor Pottery"]]);
  check("a reload writes nothing", [...contents(root)], [...before]);
  check("the app had no errors", [await first.run("console"), await second.run("console")], ["nothing new\n", "nothing new\n"]);

  await Promise.all([first.run("quit"), second.run("quit")]);
  await new Promise((r) => setTimeout(r, 500));
  check("quit leaves no process, port or folder", [runs(one.pid), runs(two.pid), await listens(one.port), await listens(two.port), fs.existsSync(folderOf(a)), fs.existsSync(folderOf(b))], [false, false, false, false, false, false]);
} catch (e) {
  failed++;
  console.log(`WRONG ${e.message}`);
  for (const name of [a, b]) if (readSession(name)) await app(name).run("quit").catch(() => undefined);
}
check("the notebook itself is as it was", [...contents(notebook)], [...source]);
console.log(failed ? `${failed} wrong` : "all as expected");
process.exitCode = failed ? 1 : 0;
