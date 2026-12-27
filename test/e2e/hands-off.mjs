// The owner's rule for everything that moves the mouse (CLAUDE.md, "How we work"):
// warn out loud with a sound, wait 10 seconds, say when it's over, and say so if
// the mouse moved by hand. `pages.mjs` imports it; shell scripts run
//
//   node test/e2e/hands-off.mjs warn | done | interrupted

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const SOUND = "/System/Library/Sounds/Glass.aiff";
const say = (text) => execFileSync("say", [text]);

export async function warn() {
  console.log("Hands off the mouse for 10 seconds…");
  execFileSync("afplay", [SOUND]);
  say("Hands off the mouse for 10 seconds");
  await sleep(10_000);
}

export function done() {
  say("Done, you can use the mouse");
  console.log("Done, you can use the mouse.");
}

export function interrupted() {
  console.log("The mouse moved by hand: this run stopped. It doesn't count as an app failure.");
  say("The mouse moved by hand, so I stopped this run");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = { warn, done, interrupted }[process.argv[2]];
  if (!action) throw new Error("usage: hands-off.mjs warn | done | interrupted");
  await action();
}
