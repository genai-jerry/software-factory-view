/*
 * The Planner colour coding on screen (epic #279, design Task 5): with the
 * status dot, the waiting line and its key all in place, a laptop-size screen
 * with the left menu hidden keeps every row one height, the Status column in
 * view, and the page itself no wider than the screen; a 360px phone does not scroll
 * sideways. The route checks in phone.spec.ts and ux.spec.ts cover the rest.
 *
 * Screenshots of both themes at both sizes are written when PLANNER_SHOTS names
 * a directory, for the pull request; a normal run writes none.
 */
import { expect, test, type Page } from "@playwright/test";
import { answerFor } from "./fixtures/api.js";

async function answerApi(page: Page) {
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    if (req.method() !== "GET") return route.fulfill({ json: { ok: true } });
    const body = answerFor(new URL(req.url()));
    return body === undefined ? route.fulfill({ status: 404, json: { error: "no recorded answer" } }) : route.fulfill({ json: body });
  });
}

async function openPlanner(page: Page, opts: { navHidden?: boolean } = {}) {
  await answerApi(page);
  if (opts.navHidden) await page.addInitScript(() => localStorage.setItem("compass.nav.collapsed", "1"));
  await page.goto("/planner");
  await expect(page.getByText("Reminders go out at 3am for customers in Sydney").filter({ visible: true }).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
}

async function shoot(page: Page, name: string) {
  const dir = process.env.PLANNER_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
}

test.describe("Planner colour coding on a laptop, menu hidden", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const scheme of ["dark", "light"] as const) {
    test(`${scheme}: rows one height, Status in view, the page does not pan`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await openPlanner(page, { navHidden: true });
      await expect(page.getByRole("button", { name: "Show menu" })).toBeVisible();

      // Every status and every band is on screen (older fixture rows have fixed dates, so a band may hold more than one).
      const grid = page.locator("table.planner-grid");
      for (const band of ["1", "2", "3"]) await expect(grid.locator(`tbody tr[data-wait-band="${band}"]`).first()).toBeVisible();
      await expect(grid.locator(".planner-status-is-confirm, .planner-status-confirm")).not.toHaveCount(0);

      // The key sits on the area tabs line, at its right end.
      const key = page.locator(".planner-bar .planner-key");
      await expect(key).toContainText("Not started for");
      const [tabsBox, keyBox] = [await page.locator(".planner-bar .planner-tabs").boundingBox(), await key.boundingBox()];
      expect(keyBox!.y).toBeLessThan(tabsBox!.y + tabsBox!.height);
      expect(keyBox!.x).toBeGreaterThan(tabsBox!.x);

      const m = await page.evaluate(() => {
        const wrap = document.querySelector<HTMLElement>(".planner-grid-wrap")!;
        const rows = [...document.querySelectorAll<HTMLElement>("table.planner-grid tbody tr")];
        const heads = [...document.querySelectorAll<HTMLElement>("table.planner-grid thead th")];
        const status = heads.find((h) => h.textContent?.trim().startsWith("Status"))!;
        return {
          heights: [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))],
          statusRight: status.getBoundingClientRect().right,
          wrapRight: wrap.getBoundingClientRect().right,
          // The title and the reporter are cut with "…" at a fixed width, so a long one cannot push Status out.
          issueWidth: document.querySelector<HTMLElement>("table.planner-grid tbody .planner-issue")!.getBoundingClientRect().width,
          rootPx: parseFloat(getComputedStyle(document.documentElement).fontSize),
          pagePan: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(m.heights).toHaveLength(1);
      expect(m.statusRight).toBeLessThanOrEqual(m.wrapRight);
      expect(m.issueWidth).toBeLessThanOrEqual(19.5 * m.rootPx);
      expect(m.pagePan).toBeLessThanOrEqual(1);
      await shoot(page, `planner-desktop-${scheme}`);
    });
  }
});

test.describe("Planner colour coding on a phone", () => {
  test.use({ viewport: { width: 360, height: 800 } });

  for (const scheme of ["dark", "light"] as const) {
    test(`${scheme}: the key wraps under the tabs and nothing scrolls sideways`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await openPlanner(page);
      const key = page.locator(".planner-bar .planner-key");
      await expect(key).toBeVisible();
      const [tabsBox, keyBox] = [await page.locator(".planner-bar .planner-tabs").boundingBox(), await key.boundingBox()];
      expect(keyBox!.y).toBeGreaterThanOrEqual(tabsBox!.y + tabsBox!.height - 1);
      expect(keyBox!.x + keyBox!.width).toBeLessThanOrEqual(360);
      const pan = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(pan).toBeLessThanOrEqual(1);
      await shoot(page, `planner-phone-${scheme}`);
    });
  }
});
