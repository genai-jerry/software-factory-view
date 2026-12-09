/*
 * Every route is checked on a phone (epic #178, spec "Every route checked").
 * The phone checks (e2e/phone.spec.ts) open each entry of e2e/routes.ts; this
 * test reads the `<Route path>`s in App.tsx and fails when one has no entry
 * there, so a new screen cannot skip the 360px and accessibility checks.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ROUTES } from "../e2e/routes.js";

const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "App.tsx"), "utf8");
const appPaths = [...app.matchAll(/<Route\b[^>]*?\bpath="([^"]+)"/g)].map((m) => m[1]!);

describe("the phone checks' route list", () => {
  it("finds the routes in App.tsx", () => {
    expect(appPaths.length).toBeGreaterThan(10);
    expect(appPaths).toContain("/settings");
  });

  it("lists every route App.tsx defines", () => {
    const listed = new Set(ROUTES.map((r) => r.path));
    expect(appPaths.filter((p) => !listed.has(p))).toEqual([]);
  });

  it("lists no route App.tsx does not define, and each once", () => {
    expect(ROUTES.map((r) => r.path).filter((p) => !appPaths.includes(p))).toEqual([]);
    expect(new Set(ROUTES.map((r) => r.path)).size).toBe(ROUTES.length);
  });

  it("gives each route a concrete URL that matches its path", () => {
    for (const r of ROUTES) {
      const pattern = new RegExp(`^${r.path.replace(/:[^/]+/g, "[^/]+")}$`);
      // A query string sets the view (an opened group, say) and is not part of the path.
      expect(r.url.split("?")[0], r.path).toMatch(pattern);
    }
  });
});
