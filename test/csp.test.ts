// The window's Content Security Policy (gap check 2026-11-17, item 3): no
// page content can run script today, but Tauri's IPC is open to any script
// in the window, so the CSP is the backstop for any future way file text
// becomes live HTML. The WebKit tests never apply it (they don't run in
// Tauri), and neither does `pnpm tauri dev` (Tauri doesn't apply it to the
// dev server's pages): only a release build does, where it was checked on
// 2026-11-24 (an http image blocked; relievo:// images, styles and IPC fine).
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const conf = JSON.parse(readFileSync(path.join(import.meta.dirname, "../src-tauri/tauri.conf.json"), "utf8"));
const security = conf.app.security as { csp: string | Record<string, string> | null; dangerousDisableAssetCspModification?: boolean | string[] };

function directives(csp: string | Record<string, string> | null): Map<string, string[]> {
  if (csp === null) return new Map();
  const text = typeof csp === "string" ? csp : Object.entries(csp).map(([k, v]) => `${k} ${v}`).join(";");
  return new Map(
    text
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .filter((words) => words[0])
      .map(([name, ...values]) => [name, values]),
  );
}

const csp = directives(security.csp);
const effective = (name: string) => csp.get(name) ?? csp.get("default-src") ?? [];

test("there is a CSP, and scripts come only from the app itself", () => {
  expect(security.csp).not.toBeNull();
  expect(effective("script-src")).toEqual(["'self'"]);
});

test("plugins, frames, base URLs and form posts are off", () => {
  expect(effective("object-src")).toEqual(["'none'"]);
  expect(effective("frame-src")).toEqual(["'none'"]);
  expect(csp.get("base-uri")).toEqual(["'none'"]);
  expect(csp.get("form-action")).toEqual(["'none'"]);
});

test("the app's own channels stay open: Tauri's IPC and the relievo:// images", () => {
  expect(effective("connect-src")).toEqual(expect.arrayContaining(["ipc:", "http://ipc.localhost"]));
  expect(effective("img-src")).toEqual(expect.arrayContaining(["'self'", "relievo:", "http://relievo.localhost", "data:", "blob:"]));
});

// The owner's choice of 2026-11-24, kept for the previews of 2026-12-01
// (docs/DECISIONS.md): a web picture shows as a preview and whole on a click,
// both from its https address. Only https: plain http images stay blocked.
test("web images load over https, and only https", () => {
  expect(effective("img-src")).not.toContain("http:");
  expect(effective("img-src")).toContain("https:");
});

test("inline styles work: Tauri adds no nonce to style-src, which would turn 'unsafe-inline' off", () => {
  expect(effective("style-src")).toEqual(expect.arrayContaining(["'self'", "'unsafe-inline'"]));
  const off = security.dangerousDisableAssetCspModification;
  expect(off === true || (Array.isArray(off) && off.includes("style-src"))).toBe(true);
});
