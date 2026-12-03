/*
 * The phone checks (epic #178, spec "Every route checked", design D8/D9).
 *
 * Every route in `routes.ts` is opened in the real app at 360×800, with every
 * `/api/*` call answered from `fixtures/api.ts`, and checked three ways — each
 * its own test, named `<route> — <check>`, so a failure names the route:
 *
 *   1. fits: the page does not scroll sideways, and nothing in it sticks out
 *      past the right edge unless it sits in a box that scrolls on its own;
 *   2. accessibility: axe finds no WCAG 2.1 A/AA violation;
 *   3. touch targets: every visible control is at least 44 by 44 pixels.
 *
 * The shell checks below then assert the other phone scenarios: the one-row
 * nav, bars that sit above it, the runs list as a sheet, and Shape's
 * conversations, image removal and keyboard behaviour.
 */
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { answerFor, IDS } from "./fixtures/api.js";
import { ROUTES } from "./routes.js";

const PHONE = { width: 360, height: 800 };
const TARGET = 44;
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/**
 * Answer every API call from the recorded answers. A call with no recorded
 * answer gets a 404 and is listed in the test's annotations, so a missing
 * fixture is visible in the report rather than silent.
 */
async function answerApi(page: Page) {
  const missing = new Set<string>();
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== "GET") return route.fulfill({ json: { ok: true } });
    const body = answerFor(url);
    if (body !== undefined) return route.fulfill({ json: body });
    if (!missing.has(url.pathname + url.search)) {
      missing.add(url.pathname + url.search);
      test.info().annotations.push({ type: "no recorded answer", description: `${req.method()} ${url.pathname}${url.search}` });
    }
    return route.fulfill({ status: 404, json: { error: "no recorded answer" } });
  });
}

async function open(page: Page, url: string, ready: string | RegExp) {
  await answerApi(page);
  await page.goto(url);
  // The nav holds hidden copies of some page names; wait for a visible one.
  await expect(page.getByText(ready).filter({ visible: true }).first()).toBeVisible();
  // Let late queries (badges, counts) land before measuring.
  await page.waitForLoadState("networkidle");
}

/** Elements past the right edge of the screen that no sideways-scrolling box holds. */
async function cutOff(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const found: string[] = [];
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const rc = el.getBoundingClientRect();
      if (rc.width === 0 || rc.height === 0 || rc.right <= vw + 1) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.position === "fixed" && rc.left >= vw) continue;
      let a = el.parentElement;
      let held = false;
      while (a && a !== document.body) {
        const ox = getComputedStyle(a).overflowX;
        if (ox === "auto" || ox === "scroll") {
          held = true;
          break;
        }
        a = a.parentElement;
      }
      if (!held) {
        const cls = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).join(".")}` : "";
        found.push(`${el.tagName.toLowerCase()}${cls} ends at ${Math.round(rc.right)}px`);
      }
    }
    return found;
  });
}

/** Visible controls smaller than the touch target. */
async function smallTargets(page: Page, min: number): Promise<string[]> {
  return page.evaluate((min) => {
    const sel = [
      "button",
      "a.button",
      "select",
      "summary",
      "[role=button]",
      "input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file])",
      "textarea",
      "label:has(> input[type=checkbox])",
      "label:has(> input[type=radio])",
    ].join(", ");
    const small: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      // A link-styled button inside a sentence stays text-sized (WCAG 2.5.8's
      // inline exception; the same rule styles.css applies).
      if (el.matches("p button.link, li button.link")) continue;
      const rc = el.getBoundingClientRect();
      if (rc.width === 0 || rc.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      // Off screen (a closed drawer) is not a control the person can touch.
      if (rc.bottom <= 0 || rc.right <= 0 || rc.left >= window.innerWidth) continue;
      if (rc.width + 0.5 >= min && rc.height + 0.5 >= min) continue;
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? el.getAttribute("placeholder") ?? "").trim().slice(0, 40);
      small.push(`${el.tagName.toLowerCase()} "${name}" is ${Math.round(rc.width)}×${Math.round(rc.height)}`);
    }
    return small;
  }, min);
}

test.describe("every route at 360px", () => {
  test.use({ viewport: PHONE });

  for (const route of ROUTES) {
    test(`${route.path} — fits the screen`, async ({ page }) => {
      await open(page, route.url, route.ready);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${route.path} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(1);
      expect(await cutOff(page), `${route.path} has content past the right edge`).toEqual([]);
    });

    test(`${route.path} — accessibility`, async ({ page }) => {
      await open(page, route.url, route.ready);
      const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      const found = results.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`);
      expect(found, `${route.path} has accessibility violations`).toEqual([]);
    });

    test(`${route.path} — touch targets`, async ({ page }) => {
      await open(page, route.url, route.ready);
      expect(await smallTargets(page, TARGET), `${route.path} has controls under ${TARGET}×${TARGET}px`).toEqual([]);
    });
  }
});

/** Two rectangles share any area. */
function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test.describe("the shell on a phone", () => {
  test.use({ viewport: PHONE });

  test("Nav on a phone: one row of Work, Decisions, Shape, Investigate and More", async ({ page }) => {
    await open(page, "/", "Payment reminders");
    const nav = page.locator("nav.bottom-nav");
    await expect(nav).toBeVisible();
    const items = await nav.evaluate((el) =>
      Array.from(el.children).map((c) => ({
        text: (c.textContent ?? "").replace(/\d+/g, "").trim(),
        top: Math.round(c.getBoundingClientRect().top),
      })),
    );
    expect(items.map((i) => i.text)).toEqual(["Work", "Decisions", "Shape", "Investigate", "More"]);
    expect(new Set(items.map((i) => i.top)).size).toBe(1);
  });

  test("Nav on a phone: More lists Activity", async ({ page }) => {
    await open(page, "/", "Payment reminders");
    await page.locator("nav.bottom-nav").getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("dialog", { name: "More" }).getByRole("link", { name: "Activity" })).toBeVisible();
  });

  test("Settings save bar on a phone: the bar sits above the nav", async ({ page }) => {
    await open(page, "/settings", "Ingestion log");
    // Change a field, so the save bar shows.
    const field = page.locator("main input[type=text], main input:not([type])").first();
    await field.fill("staging-two");
    const bar = page.locator(".settings-save").first();
    await expect(bar).toBeVisible();
    const navBox = (await page.locator("nav.bottom-nav").boundingBox())!;
    const barBox = (await bar.boundingBox())!;
    expect(overlaps(barBox, navBox), "the Settings save bar covers the nav").toBe(false);
  });

  test("an action bar on a gate screen sits above the nav", async ({ page }) => {
    // The design approval (G2) gate tab, where this person may approve: the
    // Approve bar is there, so the check cannot pass by finding no bar.
    await open(page, `/epics/${IDS.gateEpic}?tab=gate`, "Approve");
    const bars = page.locator(".action-bar").filter({ visible: true });
    await expect(bars).not.toHaveCount(0);
    const nav = page.locator("nav.bottom-nav");
    const navHeight = (await nav.boundingBox())!.height;
    for (const bar of await bars.all()) {
      // Where the bar stops when it sticks (design D3): on top of the nav,
      // never under it. This holds even where the bar's card is too short for
      // it to stick on this screen, so a bar moved back to bottom: 0 fails here.
      const stickAt = await bar.evaluate((el) => parseFloat(getComputedStyle(el).bottom));
      expect(stickAt, "an action bar sticks under the nav").toBeGreaterThanOrEqual(navHeight - 1);
      // And on screen, with its card in view, it does not overlap the nav.
      await bar.evaluate((el) => el.parentElement!.scrollIntoView({ block: "start" }));
      expect(overlaps((await bar.boundingBox())!, (await nav.boundingBox())!), "an action bar covers the nav").toBe(false);
    }
  });

  test("Runs popover on a phone: the runs list opens as a sheet inside the screen", async ({ page }) => {
    await open(page, "/", "Payment reminders");
    await page.locator(".runs-badge").first().click();
    const sheet = page.getByRole("dialog").first();
    await expect(sheet).toBeVisible();
    const box = (await sheet.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height + 1);
  });

  test("Finding past conversations: Conversations opens the list", async ({ page }) => {
    await open(page, `/shape/${IDS.shape}`, "Customers in Sydney get reminders at 3am.");
    await page.getByRole("button", { name: /Conversations/ }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText("Reminders in the customer's own time zone").first()).toBeVisible();
  });

  test("Removing an attached image: the remove button is 44×44 and removes it", async ({ page }) => {
    await open(page, `/shape/${IDS.shape}`, "Customers in Sydney get reminders at 3am.");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    await page.locator("input[type=file]").first().setInputFiles({ name: "screen.png", mimeType: "image/png", buffer: png });
    const remove = page.locator(".shape-thumb button").first();
    await expect(remove).toBeVisible();
    const box = (await remove.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(TARGET - 0.5);
    expect(box.height).toBeGreaterThanOrEqual(TARGET - 0.5);
    await remove.click();
    await expect(page.locator(".shape-thumb")).toHaveCount(0);
  });

  test("Typing a message on a phone: with the keyboard open, the composer and the last message stay visible", async ({ page }) => {
    await open(page, `/shape/${IDS.shape}`, "Customers in Sydney get reminders at 3am.");
    const composer = page.locator("textarea").first();
    await composer.focus();
    // A keyboard takes about 300px of the screen.
    await page.setViewportSize({ width: PHONE.width, height: PHONE.height - 300 });
    await expect(composer).toBeInViewport();
    await expect(page.getByText("Send each reminder at 9am", { exact: false }).last()).toBeInViewport();
  });
});
