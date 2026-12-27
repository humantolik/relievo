// What the app's page weighs, checked after every build (`pnpm build`): the whole of
// it is in the app, and what comes first is read before anything shows. A limit is what
// it weighed when it was last measured, and a little; when something new is worth its
// weight, raise it here and say so.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../../dist", import.meta.url));
const KB = 1024;
// (2,762 KB on 2026-12-25: find and replace, the list of tasks, the / menus' Ukrainian names.)
const LIMITS = { first: 2780 * KB, all: 4800 * KB };

const assets = path.join(dist, "assets");
const files = readdirSync(assets).map((name) => ({ name, size: statSync(path.join(assets, name)).size }));
const first = [...readFileSync(path.join(dist, "index.html"), "utf8").matchAll(/assets\/([^"]+)"/g)].map((m) => files.find((f) => f.name === m[1]));
const sum = (list) => list.reduce((n, f) => n + f.size, 0);
const said = (n) => `${Math.round(n / KB).toLocaleString("en")} KB`;

const wrong = [];
if (sum(first) > LIMITS.first) wrong.push(`what the window reads before anything shows is ${said(sum(first))}, the limit ${said(LIMITS.first)}`);
if (sum(files) > LIMITS.all) wrong.push(`the page is ${said(sum(files))}, the limit ${said(LIMITS.all)}`);
const old = files.filter((f) => /\.(ttf|woff|map)$/.test(f.name));
if (old.length > 0) wrong.push(`${old.length} files no webview of the app reads: ${old.slice(0, 3).map((f) => f.name).join(", ")}`);

console.log(`The page: ${said(sum(files))}, of it ${said(sum(first))} before anything shows.`);
for (const what of wrong) console.error(`TOO HEAVY: ${what}. (test/perf/size.mjs)`);
process.exitCode = wrong.length ? 1 : 0;
