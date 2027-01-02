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

/*
 * Epic #279, design D4 and D6: the Planner's status and time-waiting colours
 * are theme tokens, written in all three token blocks with the spec's values,
 * and every text colour among them keeps 4.5:1 contrast against the grid's
 * backgrounds. A later edit that breaks either fails here.
 */
describe("styles.css Planner colour tokens", () => {
  const DARK: Record<string, string> = {
    "status-new": "#8a98a5",
    "status-shaping": "#a98bd6",
    "status-progress": "#5b9bdc",
    "status-confirm": "#e8c66a",
    "status-confirm-fg": "#e8c66a",
    "status-confirm-bg": "#3a2f16",
    "status-closed": "#5fbf88",
    "wait-1-line": "#6b5443",
    "wait-2-line": "#b8713f",
    "wait-3-line": "#e8743b",
    "wait-1-fg": "#b8a08c",
    "wait-2-fg": "#dba273",
    "wait-3-fg": "#f59a6c",
  };
  const LIGHT: Record<string, string> = {
    "status-new": "#6b7783",
    "status-shaping": "#6f4fa3",
    "status-progress": "#2c6cab",
    "status-confirm": "#6d5108",
    "status-confirm-fg": "#6d5108",
    "status-confirm-bg": "#fbedc4",
    "status-closed": "#1e7a44",
    "wait-1-line": "#dcc3ae",
    "wait-2-line": "#cc8a58",
    "wait-3-line": "#b2481a",
    "wait-1-fg": "#77604d",
    "wait-2-fg": "#8f4d1a",
    "wait-3-fg": "#9c3a0e",
  };

  /** The declarations of the first block opened by `opener` (nested braces allowed). */
  function block(opener: string): string {
    const start = css.indexOf(opener);
    expect(start, `no block ${opener}`).toBeGreaterThanOrEqual(0);
    const open = css.indexOf("{", start);
    let depth = 0;
    let end = open;
    for (; end < css.length; end++) {
      if (css[end] === "{") depth++;
      else if (css[end] === "}" && --depth === 0) break;
    }
    return css.slice(open + 1, end);
  }
  function tokens(body: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim().toLowerCase();
    return out;
  }
  const blocks: [string, Record<string, string>, Record<string, string>][] = [
    ["dark (:root)", tokens(block(":root {")), DARK],
    ['light by choice ([data-theme="light"])', tokens(block(':root[data-theme="light"] {')), LIGHT],
    ["light by the system setting", tokens(block("@media (prefers-color-scheme: light)")), LIGHT],
  ];

  /** WCAG 2 contrast ratio between two #rrggbb colours. */
  function contrast(a: string, b: string): number {
    const lum = (hex: string) => {
      const [r, g, bl] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
    };
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  }

  it.each(blocks)("writes every token with the spec's value in the %s block", (_name, got, want) => {
    for (const [name, value] of Object.entries(want)) expect(got[name], `--${name}`).toBe(value);
  });

  it.each(blocks)("keeps every text colour at 4.5:1 or more in the %s block", (_name, t) => {
    const pairs: [string, string][] = [["status-confirm-fg", "status-confirm-bg"]];
    for (const fg of ["wait-1-fg", "wait-2-fg", "wait-3-fg", "text-dim"]) {
      for (const bg of ["bg", "bg-raised", "bg-panel"]) pairs.push([fg, bg]);
    }
    const low = pairs
      .map(([fg, bg]) => ({ pair: `--${fg} on --${bg}`, ratio: contrast(t[fg]!, t[bg]!) }))
      .filter((p) => p.ratio < 4.5);
    expect(low).toEqual([]);
  });
});

/*
 * Epic #279, Task 3 (QA): jsdom computes no colours, so the Planner grid tests
 * pin the dot's class and this pins what each class paints. Every status dot
 * takes its own theme token (so the look per theme is the token test above),
 * the New word is the contrast-checked dim text, the only fill is the Needs
 * confirmation pair, and no status rule adds vertical padding or a height
 * taller than one line, so rows keep their height.
 */
describe("styles.css Planner status dot", () => {
  /** The declarations of the rule whose selector is exactly `selector`. */
  function rule(selector: string): string {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css);
    expect(m, `no rule ${selector}`).not.toBeNull();
    return m![1]!;
  }

  it.each([
    ["shaping", "color: var(--status-shaping)"],
    ["progress", "color: var(--status-progress)"],
    ["confirm", "color: var(--status-confirm)"],
    ["closed", "color: var(--status-closed)"],
    ["new", "border: 1.5px solid var(--status-new)"],
  ])("paints the %s dot with its status token", (tone, decl) => {
    expect(rule(`.planner-dot-${tone}`)).toContain(decl);
  });

  it("fills the dot with its colour, and leaves the New dot hollow", () => {
    expect(rule(".planner-dot")).toContain("background: currentColor");
    expect(rule(".planner-dot-new")).toContain("background: transparent");
  });

  it("writes the New word in the dim text and fills only Needs confirmation, with its pair", () => {
    expect(rule(".planner-status-is-new")).toContain("color: var(--text-dim)");
    for (const sel of [".planner-status-is-confirm:not(.planner-status-picker)", ".planner-grid .planner-cell-select.planner-status-confirm"]) {
      const body = rule(sel);
      expect(body).toContain("background: var(--status-confirm-bg)");
      expect(body).toContain("color: var(--status-confirm-fg)");
    }
    const fills = [...css.matchAll(/\n([^{}\n]+)\{([^}]*)\}/g)].filter((m) => /background:\s*var\(--status-confirm-bg\)/.test(m[2]!));
    expect(fills.map((m) => m[1]!.trim()).sort()).toEqual([".planner-grid .planner-cell-select.planner-status-confirm", ".planner-status-is-confirm:not(.planner-status-picker)"]);
  });

  it("adds no vertical padding and no height beyond one line to the Status cell", () => {
    for (const m of css.matchAll(/\n(\.planner-(?:status|dot)[^{]*|\.planner-grid \.planner-cell-select\.planner-status-confirm)\{([^}]*)\}/g)) {
      const body = m[2]!;
      expect(body, m[1]).not.toMatch(/padding-(?:top|bottom):\s*[^;0]/);
      const pad = /(?:^|[;\s])padding:\s*([^;]+);/.exec(body);
      // Shorthand: the first value is top (and bottom when there are two or three values).
      if (pad) expect(pad[1]!.trim().split(/\s+/)[0], m[1]).toBe("0");
      const h = /(?:^|[;\s])height:\s*([\d.]+)rem/.exec(body);
      if (h) expect(Number(h[1]), m[1]).toBeLessThan(1);
    }
  });
});

describe("styles.css Planner time waiting", () => {
  /** The declarations of the rule whose selector is exactly `selector`. */
  function rule(selector: string): string {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css);
    expect(m, `no rule ${selector}`).not.toBeNull();
    return m![1]!;
  }

  it.each([1, 2, 3])("gives band %i its own line and text tokens", (band) => {
    const body = rule(`.planner-wait-${band}`);
    expect(body).toContain(`--wait-line: var(--wait-${band}-line)`);
    expect(body).toContain(`--wait-fg: var(--wait-${band}-fg)`);
  });

  it("draws the 3px line as an inset shadow in the first cell, so the row gets no wider (D8)", () => {
    const body = rule(".planner-grid tr.planner-wait > td:first-child");
    expect(body).toContain("box-shadow: inset 3px 0 0 var(--wait-line, transparent)");
    expect(body).not.toMatch(/border/);
  });

  it("sets the words small in the band's colour, and the Reported column takes the width the title gives up (D9, D10)", () => {
    const text = rule(".planner-wait-text");
    expect(text).toContain("font-size: 0.72rem");
    expect(text).toContain("color: var(--wait-fg)");
    expect(rule(".planner-grid .planner-date")).toContain("width: 8rem");
    expect(rule(".planner-grid .planner-issue")).toContain("max-width: 26rem");
  });
});

describe("styles.css Planner waiting line key", () => {
  /** The declarations of the rule whose selector is exactly `selector`, optionally indented. */
  function rule(selector: string, indent = ""): string {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(?:^|\\n)${indent}${esc}\\s*\\{([^}]*)\\}`).exec(css);
    expect(m, `no rule ${selector}`).not.toBeNull();
    return m![1]!;
  }

  it("sits at the right end of the tabs line in the dim text, and may wrap", () => {
    const key = rule(".planner-key");
    expect(key).toContain("margin: 0 0 0 auto");
    expect(key).toContain("flex-wrap: wrap");
    expect(key).toContain("color: var(--text-dim)");
  });

  it("draws each swatch in its band's line colour, the variable the rows use", () => {
    const swatch = rule(".planner-key-swatch");
    expect(swatch).toContain("width: 3px");
    expect(swatch).toContain("background: var(--wait-line)");
  });

  it("wraps the key under the tabs below 1024px (D12)", () => {
    const block = /@media \(max-width: 1023px\) \{[^@]*\.planner-bar \.planner-tabs \{ flex-basis: 100%; \}[^@]*/.exec(css)?.[0] ?? "";
    expect(block).toMatch(/\.planner-key \{ margin-left: 0; flex-basis: 100%; \}/);
  });
});

describe("styles.css Planner screen check (epic #279, Task 5)", () => {
  it("cuts the title and the reporter at a fixed width on a desktop, so Status stays in view", () => {
    const block = /@media \(min-width: 1024px\) \{\n  \.planner-grid \.planner-issue > a[^}]*\}\n[^}]*\}\n\}/.exec(css)?.[0] ?? "";
    expect(block).toMatch(/\.planner-grid \.planner-issue > a, \.planner-grid \.planner-issue \.planner-cell-button \{ display: block; max-width: 18rem; overflow: hidden; text-overflow: ellipsis; \}/);
    expect(block).toMatch(/\.planner-grid \.planner-by \{ display: block; max-width: 10rem; overflow: hidden; text-overflow: ellipsis; \}/);
  });

  it("gives the phone Status column room for a whole word beside the dot", () => {
    expect(css).toContain(".planner-grid th:nth-child(4), .planner-grid .planner-status-cell { width: 7.25rem; }");
  });
});
