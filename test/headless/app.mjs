// The client: `node test/headless/app.mjs <name> <command> …` (README.md).
// `open` starts a server of its own for <name> (server.mjs), which keeps the
// page alive; every other command is one request to it.

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crashNote, isName, readSession, runningSessions } from "./sessions.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function stop(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

/** Words that can't be an app's name: whoever types one first left the name out. */
const COMMANDS = "open quit shot text tree click dblclick triple hover drag mouse drop type key scroll wait clipboard pick files cat outside-edit leave return menu launch crash reload console".split(" ");

const usage = () => fs.readFileSync(path.join(here, "README.md"), "utf8");

async function open(name, args) {
  if (runningSessions().some((s) => s.name === name)) stop(`An app called ${name} is running already. Choose another name, or end it: app.mjs ${name} quit`);
  fs.rmSync(crashNote(name), { force: true });
  const server = spawn(process.execPath, [path.join(here, "server.mjs"), name, JSON.stringify({ args, cwd: process.cwd() })], {
    cwd: path.join(here, "../.."),
    detached: true,
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let errors = "";
  server.stderr.on("data", (data) => (errors += data));
  const answer = await new Promise((resolve) => {
    server.on("message", resolve);
    server.on("exit", (code) => resolve({ code: code || 1, out: `The app didn't start.\n${errors}` }));
  });
  server.stderr.destroy();
  if (server.connected) server.disconnect();
  server.unref();
  return answer;
}

function send(session, body) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port: session.port, method: "POST", path: "/__command", headers: { "x-token": session.token } }, (response) => {
      const chunks = [];
      response.on("data", (c) => chunks.push(c));
      response.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (e) {
          reject(e);
        }
      });
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

const [name, command, ...args] = process.argv.slice(2);
if (!name || name === "help" || name === "--help") {
  process.stdout.write(usage());
  process.exit(0);
}
if (name === "list") {
  const running = runningSessions();
  process.stdout.write(running.length ? running.map((s) => `${s.name}  ${s.folder ?? "(no folder)"}  since ${s.started}\n`).join("") : "No headless app is running.\n");
  process.exit(0);
}
if (!isName(name) || !command || COMMANDS.includes(name)) stop("Say which app first, then what to do: node test/headless/app.mjs <name> <command> …\n<name> is one you choose (letters, digits, -). `app.mjs help` shows the commands.");

let answer;
if (command === "open") answer = await open(name, args);
else {
  const session = readSession(name);
  const gone = () => {
    runningSessions();
    const note = fs.existsSync(crashNote(name)) ? `\nIt ended by itself:\n${fs.readFileSync(crashNote(name), "utf8")}` : "";
    stop(`No app called ${name} is running (never opened, quit, or idle for too long). Start it: app.mjs ${name} open <folder>${note}`);
  };
  if (!session) gone();
  const stdin = args.includes("--stdin") ? fs.readFileSync(0, "utf8") : undefined;
  answer = await send(session, { command, args, stdin, cwd: process.cwd() }).catch((e) => (e.code === "ECONNREFUSED" || e.code === "ECONNRESET" ? gone() : stop(String(e))));
}
// A file's bytes go out alone; what there is to say goes beside them.
if (answer.raw !== undefined) process.stdout.write(Buffer.from(answer.raw, "base64"));
if (answer.out) (answer.code || answer.raw !== undefined ? process.stderr : process.stdout).write(answer.out.endsWith("\n") ? answer.out : `${answer.out}\n`);
process.exitCode = answer.code ?? 0;
