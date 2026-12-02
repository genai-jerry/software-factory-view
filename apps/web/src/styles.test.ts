import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DESKTOP_MIN, PHONE_MAX } from "./lib/screens.js";

/*
 * Design D1 (epic #178): the stylesheet switches at the three screen sizes
 * only. A media query at any other width brings back the "which phone rule
 * applies here?" problem this epic removed.
 */
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "styles.css"), "utf8");

describe("styles.css screen sizes", () => {
  it("uses only the phone, tablet and desktop widths in media queries", () => {
    const allowed = new Set([
      `max-width: ${PHONE_MAX}px`,
      `min-width: ${PHONE_MAX + 1}px`,
      `max-width: ${DESKTOP_MIN - 1}px`,
      `min-width: ${DESKTOP_MIN}px`,
    ]);
    const used = [...css.matchAll(/@media[^{]*\((m(?:in|ax)-width:\s*\d+px)\)/g)].map((m) => m[1]!.replace(/\s+/g, " "));
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((q) => !allowed.has(q))).toEqual([]);
  });

  it("never lets a phone or tablet grid column grow wider than the screen", () => {
    // A bare 1fr track is minmax(auto, 1fr): its column will not shrink below
    // its longest word or widest pre, so the page grows sideways. Every grid
    // a width query re-lays uses minmax(0, 1fr) instead (design, wrap or scroll rule).
    const bare: string[] = [];
    for (const m of css.matchAll(/@media[^{]*\(m(?:in|ax)-width:\s*\d+px\)[^{]*\{/g)) {
      let depth = 0;
      let end = m.index! + m[0].length - 1;
      for (; end < css.length; end++) {
        if (css[end] === "{") depth++;
        else if (css[end] === "}" && --depth === 0) break;
      }
      const block = css.slice(m.index!, end);
      for (const g of block.matchAll(/grid-template-columns:([^;}]*)/g)) {
        if (/(^|[\s,])1fr\b/.test(g[1]!.replace(/minmax\([^)]*\)/g, ""))) bare.push(g[0].trim());
      }
    }
    expect(bare).toEqual([]);
  });

  it("carries the shared wrap-or-scroll classes and the 44px phone rule", () => {
    expect(css).toMatch(/\.scroll-x\s*\{[^}]*overflow-x:\s*auto/);
    expect(css).toMatch(/\.wrap-anywhere\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/--nav-h:\s*3\.5rem/);
    expect(css).toMatch(/@media \(max-width: 1023px\) \{\s*button,[^{]*\{\s*min-height: var\(--target\);\s*min-width: var\(--target\);/);
  });
});

/* Task 8 of epic #178: typing in Shape with the phone keyboard open. */
describe("styles.css chat with the keyboard open", () => {
  it("makes the remove-image button a 44 by 44 target with a small circle drawn behind it", () => {
    const rule = css.match(/\.shape-thumb button \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/width: var\(--target\)/);
    expect(rule).toMatch(/height: var\(--target\)/);
    expect(rule).toMatch(/background: transparent/);
    expect(css).toMatch(/\.shape-thumb button::before \{[^}]*inset: 12px/);
  });

  it("sizes the phone chat to the visible height and hides the nav while typing", () => {
    expect(css).toMatch(/\.shape-chat \{[^}]*display: flex; flex-direction: column;[^}]*var\(--vv-h, 100dvh\) - var\(--chat-top, 0px\)/);
    expect(css).toMatch(/\.shape-chat > \.shape-messages \{[^}]*flex: 1 1 auto;[^}]*max-height: none/);
    expect(css).toMatch(/\.shell\.keyboard-open \.bottom-nav \{ display: none; \}/);
  });
});

/*
 * Design D3 (epic #178, Task 3): every sticky bar sits on the bottom nav's one
 * height, never on a guess, so a bar and the nav cannot overlap.
 */
describe("styles.css sticky bars sit above the bottom nav", () => {
  /** The declarations of the first rule whose selector list is exactly `selector`. */
  function rule(selector: string): string {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(?:^|\\n|\\})\\s*${esc}\\s*\\{([^}]*)\\}`).exec(css);
    expect(m, `no rule for ${selector}`).not.toBeNull();
    return m![1]!;
  }

  it("lifts the bars by the nav's full height inside the shell under 1024px", () => {
    expect(rule(":root")).toMatch(/--bar-offset:\s*0px;/);
    expect(css).toMatch(
      /@media \(max-width: 1023px\) \{\s*\.shell \{ --bar-offset: calc\(var\(--nav-h\) \+ var\(--safe-bottom\)\); \}/,
    );
    // The nav itself is exactly that tall, so the bars stack flush on it.
    expect(rule(".bottom-nav")).toMatch(/height:\s*calc\(var\(--nav-h\) \+ var\(--safe-bottom\)\)/);
  });

  it.each([".shell .action-bar", ".settings-save", ".thread-composer"])("%s sits at the bar offset", (sel) => {
    expect(rule(sel)).toMatch(/bottom:\s*var\(--bar-offset\)/);
  });

  it("never guesses the nav height or resets a bar to the screen edge", () => {
    expect(css).not.toMatch(/3\.2rem/);
    expect(css).not.toMatch(/\.settings-save\s*\{\s*bottom:\s*0/);
    expect(css).not.toMatch(/\.shell \.action-bar,\s*\.settings-save\s*\{/);
  });

  it("keeps the action bar from adding the safe area the nav already carries", () => {
    expect(rule(".shell .action-bar")).toMatch(/padding-bottom:\s*0\.75rem;/);
  });

  it("draws the save bar as a bar, above the page and below the nav", () => {
    const save = rule(".settings-save");
    expect(save).toMatch(/border-top:\s*1px solid var\(--border\)/);
    expect(save).toMatch(/background:\s*var\(--bg\)/);
    expect(save).toMatch(/margin-top:\s*0\.6rem/);
    const z = Number(/z-index:\s*(\d+)/.exec(save)?.[1]);
    const navZ = Number(/z-index:\s*(\d+)/.exec(rule(".bottom-nav"))?.[1]);
    expect(z).toBeGreaterThan(0);
    expect(z).toBeLessThan(navZ);
  });
});
