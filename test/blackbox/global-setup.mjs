// Runs once around the whole black-box suite: the owner's mouse rule
// (a sound and a spoken warning, 10 seconds before anything can move the
// mouse; a spoken "done" at the end) and the driver build.
import { rmSync } from "node:fs";
import { warn, done } from "../e2e/hands-off.mjs";
import { buildDriver } from "./lib/driver.mjs";
import { INTERRUPTED } from "./lib/story.mjs";
import { cleanUpTestLeftovers } from "./lib/cleanup.mjs";

export async function setup() {
  buildDriver();
  // What an earlier run cut short may have left in the real Library.
  cleanUpTestLeftovers();
  // A new run, after a new warning: an earlier interruption is over.
  rmSync(INTERRUPTED, { force: true });
  if (process.env.BLACKBOX_NO_WARN) console.log("BLACKBOX_NO_WARN is set: no spoken warning and no \"done\"; nothing may move the mouse by hand.");
  else await warn();
}

export async function teardown() {
  // What macOS keeps in the real Library whatever HOME says: the test copy's
  // own preferences and folders (WebKit data, caches), by exact path
  // (lib/cleanup.mjs). Nothing else is touched.
  cleanUpTestLeftovers();
  if (!process.env.BLACKBOX_NO_WARN) done();
}
