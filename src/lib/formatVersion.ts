// FORMAT.md "Version": the workspace's format version, `{"format": "0.9"}`
// in .notebook-app/format.json. The Rust side (src-tauri/src/version.rs) reads
// and writes the file; this is the TypeScript side of its rules, used by the
// UI and by the copy of the file code the WebKit tests run on
// (test/fs-commands.ts). test/contract/format-versions.json is run against
// both.

import { FORMAT_FILE, SIDECAR_DIR } from "./workspaceLayout.ts";

/** The format version this app reads and writes (version::FORMAT_VERSION). */
export const FORMAT_VERSION = "0.9";

/** Numbers separated by dots, ASCII digits only ("0.3", "0.10", "1"). */
export const isFormatVersion = (text: string) => /^[0-9]+(?:\.[0-9]+)*$/.test(text);

/** Compares two format versions as numbers, part by part: "0.10" is newer
 * than "0.9", "0.3" is "0.3.0", leading zeros don't count, and a number can
 * be any length. Null when either isn't a version (version::compare). */
export function compareFormatVersions(a: string, b: string): -1 | 0 | 1 | null {
  if (!isFormatVersion(a) || !isFormatVersion(b)) return null;
  const [x, y] = [a.split("."), b.split(".")];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const [p, q] = [(x[i] ?? "").replace(/^0+/, ""), (y[i] ?? "").replace(/^0+/, "")];
    // Without leading zeros, the longer number is the bigger one.
    if (p.length !== q.length) return p.length < q.length ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** What the person is told about a workspace with a newer format, which the
 * app opens read-only. */
export const readOnlyMessage = (format: string) =>
  `This notebook was made with a newer Relievo (format ${format}). It's open read-only so nothing in it gets changed.`;

/** What the person is told when a change is refused because the open
 * workspace has a newer format now: another device marked it meanwhile. */
export const markedNewerMessage = (format: string) =>
  `Another device marked this notebook with a newer format (${format}), so nothing in it can be changed here.`;

/** The same, for the open page whose save was refused. */
export const pageMarkedNewerMessage = (format: string) =>
  `Another device marked this notebook with a newer format (${format}), so this page can't be saved here.`;

/** What the person is told about a workspace whose version file is there
 * but can't be read: it may name a newer format, so the app opens it
 * read-only until the file can be read. */
export const inaccessibleMessage = `This notebook's version file (${SIDECAR_DIR}/${FORMAT_FILE}) can't be read, so it's open read-only for now. Choose the folder again (Change folder…) once the file can be read.`;
