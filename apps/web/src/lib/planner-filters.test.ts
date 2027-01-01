import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS, anyFilter, isCalendarDate, isFiltering, plannerListPath, readFilters, withFilter, writeFilters } from "./planner-filters.js";

/**
 * The Planner's page address (epic #252, Task 5; design D8): read and written
 * both ways, unknown values dropped on read, page 1 after any filter change.
 */
describe("planner filters in the page address", () => {
  it("reads repeated keys, the date range, the term, the area and the page", () => {
    const f = readFilters(
      new URLSearchParams("project=p1&area=Main&status=new&status=closed&kind=bug&priority=high&priority=urgent&by=Ravi%2C+K&by=Uability&from=2026-12-01&to=2026-12-31&q=+crm+&page=3"),
    );
    expect(f).toEqual({
      project: "p1",
      area: "Main",
      page: 3,
      status: ["new", "closed"],
      kind: ["bug"],
      priority: ["high", "urgent"],
      by: ["Ravi, K", "Uability"],
      from: "2026-12-01",
      to: "2026-12-31",
      q: "crm",
    });
  });

  it("drops values the list would refuse, so a hand-edited address still loads", () => {
    const f = readFilters(new URLSearchParams("status=done&status=new&kind=task&priority=meh&from=2026-02-30&to=yesterday&page=0&by="));
    expect(f).toEqual({ ...EMPTY_FILTERS, status: ["new"] });
    expect(readFilters(new URLSearchParams(`q=${"x".repeat(201)}`)).q).toBe("");
  });

  it("keeps an empty area as No area and a missing one as All", () => {
    expect(readFilters(new URLSearchParams("area=")).area).toBe("");
    expect(readFilters(new URLSearchParams("")).area).toBeNull();
  });

  it("writes what it reads, in a fixed order, and leaves page 1 out", () => {
    const address = "area=Main&status=new&status=closed&kind=bug&by=Ravi%2C+K&from=2026-12-01&q=crm&page=2";
    expect(writeFilters(readFilters(new URLSearchParams(address))).toString()).toBe(address);
    expect(writeFilters({ ...EMPTY_FILTERS }).toString()).toBe("");
  });

  it("returns to page 1 on any filter, term or tab change", () => {
    const on3 = { ...EMPTY_FILTERS, page: 3 };
    expect(withFilter(on3, { status: ["closed"] }).page).toBe(1);
    expect(withFilter(on3, { q: "crm" }).page).toBe(1);
    expect(withFilter(on3, { area: "Main" }).page).toBe(1);
    expect(writeFilters(withFilter(on3, { kind: ["idea"] })).has("page")).toBe(false);
  });

  it("asks the list for exactly the address's filters, page first", () => {
    const f = readFilters(new URLSearchParams("status=new&status=closed&area=Main&page=2"));
    expect(plannerListPath(f)).toBe("/api/planner?page=2&area=Main&status=new&status=closed");
    expect(plannerListPath(EMPTY_FILTERS)).toBe("/api/planner?page=1");
  });

  it("knows which headers are filtering", () => {
    const f = { ...EMPTY_FILTERS, status: ["closed" as const], to: "2026-12-31" };
    expect(isFiltering(f, "status")).toBe(true);
    expect(isFiltering(f, "reported")).toBe(true);
    expect(isFiltering(f, "kind")).toBe(false);
    expect(anyFilter(f)).toBe(true);
    expect(anyFilter({ ...EMPTY_FILTERS, area: "Main", page: 2 })).toBe(false);
    expect(anyFilter({ ...EMPTY_FILTERS, q: "crm" })).toBe(true);
  });

  it("reads calendar dates without a time zone", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(isCalendarDate("2026-1-01")).toBe(false);
  });
});
