import { describe, expect, it } from "vitest";
import type { PlannerStatus } from "../types.js";
import { WAIT_BANDS, localToday, timeWaiting } from "./planner-wait.js";

/**
 * Time waiting on a Planner row (epic #279, Task 1; design D1–D3): the days,
 * the band and the words, for New items only.
 */
const TODAY = "2026-06-30";

/** The YYYY-MM-DD date `n` days before `today`, counted in calendar days. */
function daysAgo(n: number, today = TODAY): string {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

const wait = (n: number, status: PlannerStatus = "new", today = TODAY) => timeWaiting({ status, reportedOn: daysAgo(n, today) }, today);

describe("time waiting", () => {
  it("shows nothing for today and for six days", () => {
    expect(wait(0)).toBeNull();
    expect(wait(6)).toBeNull();
  });

  it("starts the first band at seven days, in weeks", () => {
    expect(wait(7)).toEqual({ days: 7, band: 1, text: "1 week waiting" });
    expect(wait(13)).toEqual({ days: 13, band: 1, text: "1 week waiting" });
    expect(wait(14)).toEqual({ days: 14, band: 1, text: "2 weeks waiting" });
  });

  it("keeps twenty-nine days in the first band", () => {
    expect(wait(29)).toEqual({ days: 29, band: 1, text: "4 weeks waiting" });
  });

  it("starts the second band at thirty days, still in weeks", () => {
    expect(wait(30)).toEqual({ days: 30, band: 2, text: "4 weeks waiting" });
    expect(wait(89)).toEqual({ days: 89, band: 2, text: "12 weeks waiting" });
  });

  it("starts the third band at ninety days, in months of thirty days", () => {
    expect(wait(90)).toEqual({ days: 90, band: 3, text: "3 months waiting" });
    expect(wait(119)).toEqual({ days: 119, band: 3, text: "3 months waiting" });
    expect(wait(120)).toEqual({ days: 120, band: 3, text: "4 months waiting" });
  });

  it("never shows the wait for any other status", () => {
    const others: PlannerStatus[] = ["shaping", "in_progress", "needs_confirmation", "closed"];
    for (const status of others) expect(wait(120, status)).toBeNull();
    expect(wait(120, "new")).not.toBeNull();
  });

  it("counts a Reported date after today as 0 days", () => {
    expect(timeWaiting({ status: "new", reportedOn: "2026-07-20" }, TODAY)).toBeNull();
  });

  it("shows no wait for a date it cannot read", () => {
    expect(timeWaiting({ status: "new", reportedOn: "not a date" }, TODAY)).toBeNull();
    expect(timeWaiting({ status: "new", reportedOn: "2026-02-30" }, TODAY)).toBeNull();
    expect(timeWaiting({ status: "new", reportedOn: "2026-01-01" }, "bad")).toBeNull();
  });

  it("counts whole days across a summer-time change", () => {
    // Europe and the US move their clocks in late March; seven calendar days is still seven.
    expect(timeWaiting({ status: "new", reportedOn: "2026-03-24" }, "2026-03-31")).toEqual({ days: 7, band: 1, text: "1 week waiting" });
    expect(timeWaiting({ status: "new", reportedOn: "2026-03-05" }, "2026-03-11")).toBeNull();
  });
});

describe("the viewer's date today", () => {
  it("reads the local date, not the UTC date, late in the evening", () => {
    expect(localToday(new Date(2026, 2, 8, 23, 45))).toBe("2026-03-08");
    expect(localToday(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
  });
});

describe("the key's bands", () => {
  it("lists the three bands in order", () => {
    expect(WAIT_BANDS).toEqual([
      { band: 1, label: "1 to 4 weeks" },
      { band: 2, label: "1 to 3 months" },
      { band: 3, label: "Over 3 months" },
    ]);
  });
});
