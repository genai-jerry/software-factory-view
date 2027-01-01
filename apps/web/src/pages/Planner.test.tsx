import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlannerComment, PlannerItem, PlannerListPage, PlannerRow } from "../types.js";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() },
}));
const { api, ApiError } = await import("../api.js");
const { PlannerPage } = await import("./Planner.js");
const { commentCellText, formatReportedOn, plannerTabs, selectedTab } = await import("../lib/planner.js");
const { localToday } = await import("../lib/planner-wait.js");

/**
 * Planner page as a grid (epic #252, Task 4). Pinned: one table in the sheet's
 * column order; area tabs with their counts, All only when there is more than
 * one tab, the chosen tab in the address; page controls with the page in the
 * address; the Comments cell for a person's comment, an imported one and none;
 * the No, Reported issue and Comments cells open the side panel; a viewer gets
 * the same grid with no write control.
 *
 * The side panel (epic #210, task 5) keeps its writing controls: hidden from a
 * viewer, shown to a member (without Delete) and to an admin (with Delete). An
 * empty comment never reaches the API; a status change shows its log line.
 */

function item(over: Partial<PlannerItem>): PlannerItem {
  return {
    id: "i1",
    orgId: "o1",
    projects: [{ id: "p1", name: "Beacon" }],
    area: "Main",
    title: "Not Interested prospect being called",
    kind: "bug",
    priority: "high",
    status: "new",
    reportedBy: "Uability",
    reportedOn: "2026-11-16",
    sheetNumber: "21",
    conversation: null,
    issue: null,
    commentCount: 0,
    createdAt: "2026-11-16T10:00:00Z",
    updatedAt: "2026-11-16T10:00:00Z",
    ...over,
  };
}

const open = item({});
const query = item({ id: "i2", title: "Which leads count as booked?", kind: "query", priority: "low", status: "in_progress", area: "Queries", reportedBy: "Internal", reportedOn: "2026-11-18" });
const loose = item({ id: "i3", title: "Dark theme for the leads page", kind: "idea", priority: "medium", projects: [], area: "" });
const closed = item({ id: "i4", title: "Discrepancy in call status marking", status: "closed", reportedBy: "Internal" });

/**
 * The page the API answers (epic #252, Task 1): no status = every status but
 * Closed; `area` absent = every area, "" = No area. The area counts follow
 * every filter but the area (design D3).
 */
function listFor(statuses: string[], role = "member", area: string | null = null): PlannerListPage {
  const all = [open, query, loose, closed];
  const byStatus = all.filter((i) => (statuses.length === 0 ? i.status !== "closed" : statuses.includes(i.status)));
  const shown = area === null ? byStatus : byStatus.filter((i) => i.area === area);
  const rows: PlannerRow[] = shown.map((i) => ({ ...i, commentLines: 0, latestComment: null }));
  const names = [...new Set(all.map((i) => i.area))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
  const areas = names.map((a) => ({ area: a, count: byStatus.filter((i) => i.area === a).length }));
  return { orgs: [{ id: "o1", role }], projects: [{ id: "p1", name: "Beacon", orgId: "o1", canWrite: role !== "viewer" }], noProject: role === "admin" || role === "owner" ? 1 : null, rows, total: rows.length, page: 1, pageSize: 50, areas, reporters: [] };
}

function areaOf(url: URL): string | null {
  return url.searchParams.has("area") ? url.searchParams.get("area") : null;
}

function row(over: Partial<PlannerRow>): PlannerRow {
  return { ...item({}), commentLines: 0, latestComment: null, ...over };
}

/** Serves one list page whatever is asked, and records nothing else. */
function serveList(page: Partial<PlannerListPage>) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    const url = new URL(path, "http://x");
    if (url.pathname === "/api/planner") return { ...listFor([], role), ...page };
    if (url.pathname === "/api/planner/i1") return { item: open, comments: [], role };
    return {};
  });
}

/** Where the router is: a probe route prints the address. */
function Where() {
  const loc = useLocation();
  return <output aria-label="address">{loc.pathname + loc.search}</output>;
}

function grid(): HTMLElement {
  return screen.getByRole("table");
}

/**
 * The visible text of a cell: a picker shows its chosen option (Task 6), an error under it is left out.
 * The time waiting (epic #279, Task 4) is left out too: the fixtures' fixed dates age against the real
 * clock, and the "Planner grid — time waiting" tests pin those words with dates counted from today.
 */
function cellText(c: HTMLElement): string {
  const select = c.querySelector("select");
  if (select) return select.selectedOptions[0]?.textContent ?? "";
  const clone = c.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[role=alert], .planner-wait-text, .sr-only").forEach((e) => e.remove());
  return clone.textContent ?? "";
}

/** The visible text of each body row's cells. */
function bodyRows(): string[][] {
  const [, body] = within(grid()).getAllByRole("rowgroup");
  return within(body!).getAllByRole("row").map((r) => within(r).getAllByRole("cell").map(cellText));
}

/** The body row whose Reported issue cell shows this title. */
function rowOf(title: string): HTMLElement {
  const [, body] = within(grid()).getAllByRole("rowgroup");
  const found = within(body!).getAllByRole("row").find((r) => cellText(within(r).getAllByRole("cell")[1]!) === title);
  if (!found) throw new Error(`no row ${title}`);
  return found;
}

let role = "member";

beforeEach(() => {
  role = "member";
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.patch).mockReset();
  vi.mocked(api.del).mockReset();
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    const url = new URL(path, "http://x");
    if (url.pathname === "/api/planner") return listFor(url.searchParams.getAll("status"), role, areaOf(url));
    if (url.pathname === "/api/planner/i1") return { item: open, comments: [], role };
    if (url.pathname === "/api/work/targets") return { targets: [{ id: "r1", fullName: "acme/beacon-api", projectId: "p1", projectName: "Beacon", factoryEnabled: true }] };
    return {};
  });
});

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/planner" element={<PlannerPage />} />
          <Route path="/planner/:id" element={<PlannerPage />} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Planner page", () => {
  it("shows one grid in the sheet's column order, newest reported first, Closed hidden", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    const heads = within(grid()).getAllByRole("columnheader").map((h) => h.textContent);
    expect(heads).toEqual(["No", "Reported issue", "Work", "Kind", "Reported by", "Reported", "Priority", "Status", "Comments"]);
    expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/planner?page=1");
    const rows = bodyRows();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual(["21", "Not Interested prospect being called", "InvestigateShape", "Bug", "Uability", "16 Nov 2026", "High", "New", ""]);
    expect(rows.map((r) => r[1])).toContain("Which leads count as booked?");
    expect(screen.queryByText("Discrepancy in call status marking")).not.toBeInTheDocument();
    // The grouped list, the status select, the sort tabs and Add item are gone (image 2).
    expect(screen.queryByLabelText("Status filter")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Reported date" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add item" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Beacon" })).not.toBeInTheDocument();
  });

  it("draws All and one tab per area with open counts, and keeps the chosen tab in the address", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    const tabs = within(screen.getByRole("tablist", { name: "Areas" })).getAllByRole("tab").map((t) => t.textContent);
    // Closed items are not counted; No area comes last.
    expect(tabs).toEqual(["All · 3", "Main · 1", "Queries · 1", "No area · 1"]);
    expect(screen.getByRole("tab", { name: "All · 3" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(screen.getByRole("tab", { name: "Queries · 1" }));
    await waitFor(() => expect(bodyRows().map((r) => r[1])).toEqual(["Which leads count as booked?"]));
    expect(screen.getByLabelText("address")).toHaveTextContent("/planner?area=Queries");
    expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/planner?page=1&area=Queries");
    expect(screen.getByRole("tab", { name: "Queries · 1" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(screen.getByRole("tab", { name: "No area · 1" }));
    await waitFor(() => expect(bodyRows().map((r) => r[1])).toEqual(["Dark theme for the leads page"]));
    expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/planner?page=1&area=");

    await userEvent.click(screen.getByRole("tab", { name: "All · 3" }));
    await waitFor(() => expect(bodyRows()).toHaveLength(3));
    expect(screen.getByLabelText("address")).toHaveTextContent(/^\/planner$/);
  });

  it("opens the tab the address names", async () => {
    renderAt("/planner?area=Main");
    await screen.findByRole("table");
    expect(screen.getByRole("tab", { name: "Main · 1" })).toHaveAttribute("aria-selected", "true");
    expect(bodyRows().map((r) => r[1])).toEqual(["Not Interested prospect being called"]);
  });

  it("has no All tab when the organisation uses one area", async () => {
    serveList({ areas: [{ area: "Main", count: 2 }] });
    renderAt("/planner");
    await screen.findByRole("table");
    const tabs = within(screen.getByRole("tablist", { name: "Areas" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Main · 2"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  });

  it("shows the page controls under the grid and keeps the page in the address", async () => {
    const asked: string[] = [];
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname !== "/api/planner") return {};
      asked.push(path);
      const p = Number(url.searchParams.get("page"));
      const rows = Array.from({ length: p < 3 ? 50 : 20 }, (_, i) => row({ id: `r${p}-${i}`, title: `Item ${(p - 1) * 50 + i + 1}`, sheetNumber: null }));
      return { ...listFor([], role), rows, total: 120, page: p, areas: [{ area: "Main", count: 120 }] };
    });
    renderAt("/planner");
    await screen.findByText("Item 1");
    expect(bodyRows()).toHaveLength(50);
    const pager = screen.getByRole("navigation", { name: "Planner pages" });
    expect(pager).toHaveTextContent("Page 1 of 3");
    expect(within(pager).getByRole("button", { name: "‹ Previous" })).toBeDisabled();

    await userEvent.click(within(pager).getByRole("button", { name: "Next ›" }));
    expect(await screen.findByText("Item 51")).toBeInTheDocument();
    expect(screen.getByLabelText("address")).toHaveTextContent("/planner?page=2");
    expect(asked).toContain("/api/planner?page=2");
    expect(screen.getByRole("navigation", { name: "Planner pages" })).toHaveTextContent("Page 2 of 3");

    // A new tab goes back to page 1.
    await userEvent.click(screen.getByRole("tab", { name: "Main · 120" }));
    expect(await screen.findByText("Item 1")).toBeInTheDocument();
    expect(screen.getByLabelText("address")).toHaveTextContent("/planner?area=Main");
  });

  it("steps back to the last page when the address asks for a page past it", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname !== "/api/planner") return {};
      const p = Number(url.searchParams.get("page"));
      const rows = p === 2 ? [row({ id: "last", title: "On the last page" })] : p > 2 ? [] : Array.from({ length: 50 }, (_, i) => row({ id: `x${i}`, title: `X${i}` }));
      return { ...listFor([], role), rows, total: 51, page: p };
    });
    renderAt("/planner?page=7");
    expect(await screen.findByText("On the last page")).toBeInTheDocument();
    expect(screen.getByLabelText("address")).toHaveTextContent("/planner?page=2");
  });

  it("shows the newest comment in the Comments cell: a person's with its date, an imported one alone, and +N", async () => {
    serveList({
      rows: [
        row({ id: "i1", title: "Person comments", commentLines: 3, latestComment: { body: "Seen again on the 18th", author: "Ravi", authorKind: "person", createdAt: "2026-11-18T09:00:00Z" } }),
        row({ id: "i2", title: "Imported comment", commentLines: 1, latestComment: { body: "15-Dec: Seems like a bug in our system.", author: "Sheet import", authorKind: "import", createdAt: "2026-12-30T00:00:00Z" } }),
        row({ id: "i3", title: "No comment" }),
      ],
    });
    renderAt("/planner");
    await screen.findByText("Person comments");
    const [person, imported, none] = bodyRows();
    expect(person![8]).toBe("18 Nov 2026 — Seen again on the 18th+2");
    expect(imported![8]).toBe("15-Dec: Seems like a bug in our system.");
    expect(none![8]).toBe("");
  });

  it("opens the side panel from the Comments cell or the No cell, keeping the tab", async () => {
    serveList({
      rows: [row({ id: "i1", commentLines: 1, latestComment: { body: "Check the CRM", author: "Ravi", authorKind: "person", createdAt: "2026-11-18T09:00:00Z" } })],
    });
    renderAt("/planner?area=Main");
    await screen.findByRole("table");
    const comment = screen.getByRole("link", { name: /Check the CRM/ });
    expect(comment).toHaveAttribute("href", "/planner/i1?area=Main");
    expect(screen.getByRole("link", { name: "Open number 21" })).toHaveAttribute("href", "/planner/i1?area=Main");
    await userEvent.click(comment);
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    expect(within(sheet).getByLabelText("Comment")).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByLabelText("address")).toHaveTextContent("/planner?area=Main"));
  });

  it("shows the added comment as the cell's latest line after it is sent in the panel", async () => {
    let latest: PlannerRow["latestComment"] = null;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") return { ...listFor([], role), rows: [row({ id: "i1", commentLines: latest ? 1 : 0, latestComment: latest })] };
      if (url.pathname === "/api/planner/i1") return { item: open, comments: [], role };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (_p: string, body: unknown) => {
      latest = { body: (body as { body: string }).body, author: "Ravi", authorKind: "person", createdAt: "2026-12-31T08:00:00Z" };
      return { comment: {} };
    });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    await userEvent.type(await within(sheet).findByLabelText("Comment"), "Called the lead back");
    await userEvent.click(within(sheet).getByRole("button", { name: "Add comment" }));
    await waitFor(() => expect(bodyRows()[0]![8]).toBe("31 Dec 2026 — Called the lead back"));
  });

  it("lists an item under its new area's tab after the panel moves it", async () => {
    let moved = false;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") {
        const l = listFor([], role, areaOf(url));
        if (moved) {
          const usability = url.searchParams.get("area") === "Usability";
          l.rows = usability ? [row({ id: "i1", area: "Usability" })] : l.rows.filter((r) => r.id !== "i1");
          l.areas = [{ area: "Main", count: 0 }, { area: "Queries", count: 1 }, { area: "Usability", count: 1 }, { area: "", count: 1 }];
        }
        return l;
      }
      if (url.pathname === "/api/planner/i1") return { item: moved ? { ...open, area: "Usability" } : open, comments: [], role };
      return { targets: [] };
    });
    vi.mocked(api.patch).mockImplementation(async () => {
      moved = true;
      return { item: { ...open, area: "Usability" } };
    });
    renderAt("/planner/i1?area=Main");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    await userEvent.click(await within(sheet).findByRole("button", { name: "Edit" }));
    const areaBox = within(sheet).getByLabelText("Area");
    await userEvent.clear(areaBox);
    await userEvent.type(areaBox, "Usability");
    await userEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(api.patch).toHaveBeenCalledWith("/api/planner/i1", expect.objectContaining({ area: "Usability" }));
    await waitFor(() => expect(screen.queryByRole("cell", { name: "Not Interested prospect being called" })).not.toBeInTheDocument());
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await userEvent.click(await screen.findByRole("tab", { name: "Usability · 1" }));
    await waitFor(() => expect(bodyRows().map((r) => r[1])).toEqual(["Not Interested prospect being called"]));
  });

  it("gives a viewer the same grid with no write control", async () => {
    role = "viewer";
    renderAt("/planner");
    await screen.findByRole("table");
    expect(bodyRows()).toHaveLength(3);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
  });

  it("says when a tab has no open items", async () => {
    serveList({ rows: [], total: 0 });
    renderAt("/planner");
    expect(await screen.findByText(/No open items here/)).toBeInTheDocument();
  });

  it("shows a viewer no write controls, on the list or the item", async () => {
    role = "viewer";
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    expect(await within(sheet).findByText("Uability")).toBeInTheDocument();
    expect(within(sheet).getByText("Beacon")).toBeInTheDocument();
    expect(within(sheet).getByText("No comments yet.")).toBeInTheDocument();
    expect(within(sheet).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close"]);
    expect(screen.queryByRole("button", { name: "Add item" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Item status")).not.toBeInTheDocument();
  });

  it("gives a member edit, comment and status in the panel, but no Delete", async () => {
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    expect(await within(sheet).findByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Item status")).toHaveValue("new");
    // QA (task 5): spec "Manual override" — any of the five statuses can be set by hand.
    const statuses = within(within(sheet).getByLabelText("Item status")).getAllByRole("option").map((o) => (o as HTMLOptionElement).value);
    expect(statuses.sort()).toEqual(["closed", "in_progress", "needs_confirmation", "new", "shaping"]);
    expect(within(sheet).getByLabelText("Comment")).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
  });

  it("edits an item another member reported", async () => {
    vi.mocked(api.patch).mockResolvedValue({ item: open });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    await userEvent.click(await within(sheet).findByRole("button", { name: "Edit" }));
    const title = within(sheet).getByLabelText("Title");
    await userEvent.clear(title);
    await userEvent.type(title, "Not Interested lead called again");
    await userEvent.selectOptions(within(sheet).getByLabelText("Priority"), "urgent");
    await userEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(api.patch).toHaveBeenCalledWith("/api/planner/i1", {
      title: "Not Interested lead called again",
      kind: "bug",
      priority: "urgent",
      area: "Main",
      projectIds: ["p1"],
    });
  });

  it("cannot send an empty comment, and sends a written one", async () => {
    vi.mocked(api.post).mockResolvedValue({ comment: {} });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    const send = await within(sheet).findByRole("button", { name: "Add comment" });
    expect(send).toBeDisabled();
    await userEvent.type(within(sheet).getByLabelText("Comment"), "   ");
    expect(send).toBeDisabled();
    await userEvent.type(within(sheet).getByLabelText("Comment"), "Seen again on 18 Nov");
    expect(send).toBeEnabled();
    await userEvent.click(send);
    expect(api.post).toHaveBeenCalledWith("/api/planner/i1/comments", { body: "Seen again on 18 Nov" });
  });

  it("closes an item by hand and shows the status line in the log", async () => {
    let comments: PlannerComment[] = [];
    let current = open;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") return listFor([], role);
      if (url.pathname === "/api/planner/i1") return { item: current, comments, role };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async () => {
      current = { ...open, status: "closed" };
      comments = [
        { id: "c1", entry: "status", authorKind: "person", author: "Asha", body: "Status: New → Closed", fromStatus: "new", toStatus: "closed", createdAt: "2026-11-20T09:00:00Z" },
      ];
      return { item: current };
    });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    await userEvent.selectOptions(await within(sheet).findByLabelText("Item status"), "closed");
    expect(api.post).toHaveBeenCalledWith("/api/planner/i1/status", { status: "closed" });
    expect(await within(sheet).findByText("Status: New → Closed")).toBeInTheDocument();
    expect(within(sheet).getByText(/Asha · 20 Nov 2026/)).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Item status")).toHaveValue("closed");
  });

  it("lets an admin delete an item after confirming", async () => {
    role = "admin";
    vi.mocked(api.del).mockResolvedValue({ ok: true });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    await userEvent.click(await within(sheet).findByRole("button", { name: "Delete item" }));
    expect(api.del).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole("button", { name: "Yes, delete" }));
    expect(api.del).toHaveBeenCalledWith("/api/planner/i1");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  // QA (task 5): spec "Adding a comment" — the comment appears under the item
  // with the member's name and the date once it is sent.
  it("shows a sent comment in the log with its author and date", async () => {
    let comments: PlannerComment[] = [];
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") return listFor([], role);
      if (url.pathname === "/api/planner/i1") return { item: open, comments, role };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (_path: string, body: unknown) => {
      const c: PlannerComment = { id: "c9", entry: "comment", authorKind: "person", author: "Ravi", body: (body as { body: string }).body, fromStatus: null, toStatus: null, createdAt: "2026-11-21T08:30:00Z" };
      comments = [c];
      return { comment: c };
    });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    expect(await within(sheet).findByText("No comments yet.")).toBeInTheDocument();
    await userEvent.type(within(sheet).getByLabelText("Comment"), "Seen again on 21 Nov");
    await userEvent.click(within(sheet).getByRole("button", { name: "Add comment" }));
    expect(await within(sheet).findByText("Seen again on 21 Nov")).toBeInTheDocument();
    expect(within(sheet).getByText(/Ravi · 21 Nov 2026/)).toBeInTheDocument();
  });

  // QA (task 5): spec "Admin deletes an item" — the item leaves the list.
  it("drops a deleted item from the list", async () => {
    role = "admin";
    let gone = false;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") {
        const l = listFor([], role);
        if (gone) l.rows = l.rows.filter((i) => i.id !== "i1");
        return l;
      }
      if (url.pathname === "/api/planner/i1") return { item: open, comments: [], role };
      return {};
    });
    vi.mocked(api.del).mockImplementation(async () => {
      gone = true;
      return { ok: true };
    });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    await userEvent.click(await within(sheet).findByRole("button", { name: "Delete item" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Yes, delete" }));
    await waitFor(() => expect(screen.queryByText("Not Interested prospect being called")).not.toBeInTheDocument());
    expect(screen.getByText("Which leads count as booked?")).toBeInTheDocument();
  });
});

/**
 * Import screen (task 10, design "Task 10"). Pinned: only admins and owners see
 * the control; the report shows what was added, skipped and read differently;
 * a missing "Reported Issue" column shows the API's message; the list
 * refreshes with the imported items beside the existing ones.
 */
describe("Planner header filters (epic #252, Task 5)", () => {
  function address(): string {
    return screen.getByLabelText("address").textContent ?? "";
  }
  function asked(): string[] {
    return vi.mocked(api.get).mock.calls.map((c) => c[0] as string).filter((p) => p.startsWith("/api/planner?"));
  }

  it("filters by two picked statuses, shows Closed once it is picked, and keeps both in the address and the request", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    expect(screen.queryByText("Discrepancy in call status marking")).not.toBeInTheDocument();
    const status = screen.getByRole("button", { name: "Status" });
    expect(status).toHaveAttribute("aria-haspopup", "dialog");
    expect(status).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(status);
    expect(status).toHaveAttribute("aria-expanded", "true");
    const pop = screen.getByRole("dialog", { name: "Filter by Status" });
    const labels = within(pop).getAllByRole("checkbox").map((c) => c.parentElement?.textContent);
    expect(labels).toEqual(["New", "Shaping or investigating", "In progress", "Needs confirmation", "Closed"]);
    await userEvent.click(within(pop).getByRole("checkbox", { name: "New" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Filter by Status" })).getByRole("checkbox", { name: "Closed" }));
    await waitFor(() => expect(address()).toBe("/planner?status=new&status=closed"));
    expect(asked()).toContain("/api/planner?page=1&status=new&status=closed");
    expect(await screen.findByText("Discrepancy in call status marking")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Status, filtered" })).toBeInTheDocument();
  });

  it("opens a shared address with its filters, and the request carries them", async () => {
    renderAt("/planner?area=Main&status=closed&kind=bug&by=Internal&q=call");
    await screen.findByRole("table");
    expect(asked()).toEqual(["/api/planner?page=1&area=Main&status=closed&kind=bug&by=Internal&q=call"]);
    expect(screen.getByRole("button", { name: "Status, filtered" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kind, filtered" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reported by, filtered" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Priority" })).toBeInTheDocument();
    expect(screen.getByLabelText("Search issues and comments")).toHaveValue("call");
    await userEvent.click(screen.getByRole("button", { name: "Status, filtered" }));
    expect(within(screen.getByRole("dialog", { name: "Filter by Status" })).getByRole("checkbox", { name: "Closed" })).toBeChecked();
  });

  it("lists the organisation's reporters, and a picked name it does not use so it can be unticked", async () => {
    serveList({ reporters: ["Internal", "Uability"] });
    renderAt("/planner?by=Someone+Else");
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "Reported by, filtered" }));
    const pop = screen.getByRole("dialog", { name: "Filter by Reported by" });
    expect(within(pop).getAllByRole("checkbox").map((c) => c.parentElement?.textContent)).toEqual(["Internal", "Uability", "Someone Else"]);
    await userEvent.click(within(pop).getByRole("checkbox", { name: "Someone Else" }));
    await waitFor(() => expect(address()).toBe("/planner"));
  });

  it("returns to page 1 when a filter changes on page 3", async () => {
    serveList({ total: 150 });
    renderAt("/planner?page=3");
    await screen.findByRole("table");
    expect(asked()).toContain("/api/planner?page=3");
    await userEvent.click(screen.getByRole("button", { name: "Kind" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Filter by Kind" })).getByRole("checkbox", { name: "Bug" }));
    await waitFor(() => expect(address()).toBe("/planner?kind=bug"));
    expect(asked()).toContain("/api/planner?page=1&kind=bug");
  });

  it("returns to page 1 when the search term changes", async () => {
    serveList({ total: 150 });
    renderAt("/planner?page=2&area=Main");
    await screen.findByRole("table");
    await userEvent.type(screen.getByLabelText("Search issues and comments"), "crm");
    await waitFor(() => expect(address()).toBe("/planner?area=Main&q=crm"));
    expect(asked()).toContain("/api/planner?page=1&area=Main&q=crm");
    // One request for the whole term, after the typing stops.
    expect(asked().filter((p) => p.includes("q="))).toEqual(["/api/planner?page=1&area=Main&q=crm"]);
  });

  it("filters by a Reported date range, and does not apply a from after the to", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "Reported" }));
    const pop = screen.getByRole("dialog", { name: "Filter by Reported" });
    fireEvent.change(within(pop).getByLabelText("From"), { target: { value: "2026-11-17" } });
    await waitFor(() => expect(address()).toBe("/planner?from=2026-11-17"));
    fireEvent.change(within(screen.getByRole("dialog", { name: "Filter by Reported" })).getByLabelText("To"), { target: { value: "2026-11-30" } });
    await waitFor(() => expect(address()).toBe("/planner?from=2026-11-17&to=2026-11-30"));
    expect(asked()).toContain("/api/planner?page=1&from=2026-11-17&to=2026-11-30");
    expect(screen.getByRole("button", { name: "Reported, filtered" })).toBeInTheDocument();

    fireEvent.change(within(screen.getByRole("dialog", { name: "Filter by Reported" })).getByLabelText("From"), { target: { value: "2026-12-15" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("The from date must be on or before the to date.");
    expect(address()).toBe("/planner?from=2026-11-17&to=2026-11-30");
  });

  it("clears one header's filter, and Clear all filters clears every one and the term", async () => {
    renderAt("/planner?status=closed&kind=bug&q=call&page=2");
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "Status, filtered" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Filter by Status" })).getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(address()).toBe("/planner?kind=bug&q=call"));
    expect(screen.getByRole("button", { name: "Status" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Clear all filters" }));
    await waitFor(() => expect(address()).toBe("/planner"));
    expect(screen.getByLabelText("Search issues and comments")).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Clear all filters" })).not.toBeInTheDocument();
  });

  it("closes the filter panel on Esc and on a click outside it", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "Priority" }));
    expect(screen.getByRole("dialog", { name: "Filter by Priority" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Filter by Priority" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Priority" }));
    await userEvent.click(screen.getByRole("heading", { name: "Planner" }));
    expect(screen.queryByRole("dialog", { name: "Filter by Priority" })).not.toBeInTheDocument();
  });

  it("keeps the headers when no item matches, so the filter can be changed back", async () => {
    serveList({ rows: [], total: 0 });
    renderAt("/planner?priority=urgent");
    expect(await screen.findByText("No items match these filters.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Priority, filtered" })).toBeInTheDocument();
  });

  it("lets a viewer filter and search the grid", async () => {
    role = "viewer";
    renderAt("/planner");
    await screen.findByRole("table");
    expect(screen.getByRole("searchbox", { name: "Search issues and comments" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Kind" }));
    expect(screen.getByRole("dialog", { name: "Filter by Kind" })).toBeInTheDocument();
  });
});

describe("Planner import screen", () => {
  const sheetCsv = "I No,Reported Issue,Reported By,Reported Date,Priority,Status,Comments\n20,Discrepancy in call status marking,Internal,16-Nov-2026,High,Closed,\n";

  async function openImport() {
    renderAt("/planner");
    await userEvent.click(await screen.findByRole("button", { name: "More actions" }));
    await userEvent.click(screen.getByRole("button", { name: "Import from sheet" }));
    return screen.getByRole("dialog", { name: "Import from sheet" });
  }

  async function fillAndImport(sheet: HTMLElement, csv = sheetCsv) {
    await userEvent.upload(within(sheet).getByLabelText("CSV file"), new File([csv], "Main.csv", { type: "text/csv" }));
    // The only project there is comes ticked.
    expect(within(sheet).getByRole("checkbox", { name: "Beacon" })).toBeChecked();
    await userEvent.type(within(sheet).getByLabelText("Area"), "Main");
    await userEvent.selectOptions(within(sheet).getByLabelText("Kind for rows without one"), "bug");
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
  }

  it.each(["member", "viewer"])("is hidden from a %s", async (r) => {
    role = r;
    renderAt("/planner");
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
  });

  it("keeps the import behind the menu, which closes on Escape and a click outside", async () => {
    role = "admin";
    renderAt("/planner");
    const more = await screen.findByRole("button", { name: "More actions" });
    expect(screen.queryByRole("button", { name: "Import from sheet" })).toBeNull();
    await userEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Import from sheet" })).toBeNull();
    expect(more).toHaveFocus();
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("heading", { name: "Planner" }));
    expect(screen.queryByRole("button", { name: "Import from sheet" })).toBeNull();
  });

  it.each(["admin", "owner"])("sends the file, project, area and kind for an %s and shows the report", async (r) => {
    role = r;
    vi.mocked(api.post).mockResolvedValue({
      added: 5,
      skipped: [{ row: 7, reason: "no title" }, { row: 9, reason: 'unreadable date "32-Nov-2026"' }],
      notes: [{ row: 4, note: 'status "Parked" read as New' }],
      summary: ['2 rows with status "Done" were read as Closed'],
    });
    const sheet = await openImport();
    await fillAndImport(sheet);
    expect(api.post).toHaveBeenCalledWith("/api/planner/import", { csv: sheetCsv, area: "Main", kind: "bug", projectIds: ["p1"] });
    expect(await within(sheet).findByText("Added 5 items.")).toBeInTheDocument();
    const skipped = within(sheet).getByRole("list", { name: "Rows skipped" });
    expect(skipped).toHaveTextContent("Row 7: no title");
    expect(skipped).toHaveTextContent('Row 9: unreadable date "32-Nov-2026"');
    expect(within(sheet).getByRole("list", { name: "Rows read differently" })).toHaveTextContent('Row 4: status "Parked" read as New');
    // The whole-file line (epic 252, Done read as Closed) shows once.
    expect(within(sheet).getByRole("list", { name: "Import summary" })).toHaveTextContent('2 rows with status "Done" were read as Closed');
  });

  it("needs a project before it imports", async () => {
    role = "admin";
    vi.mocked(api.post).mockResolvedValue({ added: 1, skipped: [], notes: [] });
    renderAt("/planner");
    await userEvent.click(await screen.findByRole("button", { name: "More actions" }));
    await userEvent.click(screen.getByRole("button", { name: "Import from sheet" }));
    const sheet = screen.getByRole("dialog", { name: "Import from sheet" });
    await userEvent.upload(within(sheet).getByLabelText("CSV file"), new File([sheetCsv], "Main.csv", { type: "text/csv" }));
    await userEvent.type(within(sheet).getByLabelText("Area"), "Queries");
    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Beacon" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
    expect(within(sheet).getByRole("alert")).toHaveTextContent("Pick at least one project.");
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Beacon" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
    expect(api.post).toHaveBeenCalledWith("/api/planner/import", { csv: sheetCsv, area: "Queries", kind: "idea", projectIds: ["p1"] });
    expect(await within(sheet).findByText("Added 1 item.")).toBeInTheDocument();
  });

  it("shows which column is missing when the API refuses the file", async () => {
    role = "admin";
    vi.mocked(api.post).mockRejectedValue(new ApiError(400, 'the file has no "Reported Issue" column'));
    const sheet = await openImport();
    await fillAndImport(sheet, "Title,Status\nX,New\n");
    expect(await within(sheet).findByRole("alert")).toHaveTextContent('The file has no "Reported Issue" column.');
    expect(within(sheet).queryByText(/^Added/)).not.toBeInTheDocument();
  });

  it("asks for a file and an area before calling the API, and refuses a file over 2 MB", async () => {
    role = "admin";
    const sheet = await openImport();
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
    expect(within(sheet).getByRole("alert")).toHaveTextContent("Choose the CSV file first.");
    await userEvent.upload(within(sheet).getByLabelText("CSV file"), new File([sheetCsv], "Main.csv", { type: "text/csv" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
    expect(within(sheet).getByRole("alert")).toHaveTextContent("The area is required.");
    const big = new File(["x".repeat(2 * 1024 * 1024 + 1)], "Big.csv", { type: "text/csv" });
    await userEvent.upload(within(sheet).getByLabelText("CSV file"), big);
    await userEvent.type(within(sheet).getByLabelText("Area"), "Main");
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
    expect(within(sheet).getByRole("alert")).toHaveTextContent("larger than 2 MB");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("refreshes the grid with the imported items, their numbers and comments beside the existing ones", async () => {
    role = "admin";
    const imported = item({ id: "i9", title: "Discrepancy in call status marking", status: "new", reportedBy: "Internal", sheetNumber: "20" });
    let done = false;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") {
        const l = listFor([], role);
        if (done) l.rows.push({ ...imported, commentLines: 2, latestComment: { body: "17-Nov: called again", author: "Sheet import", authorKind: "import", createdAt: "2026-12-31T00:00:00Z" } });
        return l;
      }
      if (url.pathname === "/api/work/targets") return { targets: [{ id: "r1", fullName: "acme/beacon-api", projectId: "p1", projectName: "Beacon", factoryEnabled: true }] };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async () => {
      done = true;
      return { added: 1, skipped: [], notes: [] };
    });
    const sheet = await openImport();
    await fillAndImport(sheet);
    await userEvent.click(await within(sheet).findByRole("button", { name: "Done" }));
    // A member's title cell is the edit-in-place button (Task 6).
    expect(await screen.findByRole("button", { name: "Discrepancy in call status marking" })).toBeInTheDocument();
    const added = bodyRows().find((r) => r[1] === "Discrepancy in call status marking")!;
    expect(added[0]).toBe("20");
    expect(added[5]).toBe("16 Nov 2026");
    expect(added[8]).toBe("17-Nov: called again+1");
    expect(screen.getByRole("button", { name: "Not Interested prospect being called" })).toBeInTheDocument();
  });
});

/**
 * Task 8: "Shape this" and "Investigate this" on every item,
 * for writers only. The repository picker puts the item's project first; a
 * 409 asks before a second conversation takes the link; the item shows who
 * started its conversation and opens it only for that person.
 */
describe("Planner page — Shape this and Investigate this", () => {
  const twoProjects = {
    targets: [
      { id: "r9", fullName: "acme/lens-app", projectId: "p9", projectName: "Lens", factoryEnabled: true },
      { id: "r1", fullName: "acme/beacon-api", projectId: "p1", projectName: "Beacon", factoryEnabled: true },
      { id: "r2", fullName: "acme/beacon-web", projectId: "p1", projectName: "Beacon", factoryEnabled: true },
      { id: "r5", fullName: "acme/loose-tool", projects: [], factoryEnabled: true },
    ],
  };

  function serve(current: PlannerItem) {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") return listFor([], role);
      if (url.pathname === `/api/planner/${current.id}`) return { item: current, comments: [], role };
      if (url.pathname === "/api/work/targets") return twoProjects;
      return {};
    });
  }

  function renderWithShape(path: string) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/planner/:id" element={<PlannerPage />} />
            <Route path="/shape/:id" element={<p>Shape conversation open</p>} />
            <Route path="/investigate/:id" element={<p>Investigation open</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("offers both on every item, Investigate first on a bug and Shape first on an idea or a query", async () => {
    serve(open);
    const { unmount } = renderWithShape("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: open.title });
    const startNames = (s: HTMLElement) => within(s).getAllByRole("button", { name: /this$/ }).map((b) => b.textContent);
    await within(sheet).findByRole("button", { name: "Investigate this" });
    expect(startNames(sheet)).toEqual(["Investigate this", "Shape this"]);
    unmount();

    for (const it of [loose, query]) {
      serve(it);
      const r = renderWithShape(`/planner/${it.id}`);
      const s = await screen.findByRole("dialog", { name: it.title });
      await within(s).findByRole("button", { name: "Shape this" });
      expect(startNames(s)).toEqual(["Shape this", "Investigate this"]);
      r.unmount();
    }
  });

  it("shows a viewer neither button", async () => {
    role = "viewer";
    serve(open);
    renderWithShape("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: open.title });
    await within(sheet).findByText("Uability");
    expect(within(sheet).queryByRole("button", { name: /this$/ })).not.toBeInTheDocument();
  });

  it("lists the item's project first, then starts the investigation and opens it", async () => {
    serve(open);
    vi.mocked(api.post).mockResolvedValue({ id: "c7" });
    renderWithShape("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: open.title });
    await userEvent.click(await within(sheet).findByRole("button", { name: "Investigate this" }));
    const pick = await within(sheet).findByLabelText("Where did it happen");
    const labels = within(pick).getAllByRole("option").map((o) => o.textContent);
    expect(labels).toEqual(["All of Beacon", "beacon-api", "beacon-web", "lens-app", "loose-tool"]);
    expect(labels).not.toContain("Something new (no repository yet)");
    expect(pick).toHaveValue("project:p1");

    await userEvent.selectOptions(pick, "r2");
    await userEvent.click(within(sheet).getByRole("button", { name: "Investigate this" }));
    expect(api.post).toHaveBeenCalledWith("/api/shape", { plannerItemId: "i1", kind: "investigate", repoId: "r2" });
    expect(await screen.findByText("Investigation open")).toBeInTheDocument();
  });

  it("asks before replacing a conversation someone already started, and resends with replace", async () => {
    serve(loose);
    vi.mocked(api.post)
      .mockRejectedValueOnce(new ApiError(409, "Asha already started a conversation on this item", { error: "x", linkedBy: "Asha", conversationTitle: "Dark theme" }))
      .mockResolvedValueOnce({ id: "c8" });
    renderWithShape("/planner/i3");
    const sheet = await screen.findByRole("dialog", { name: loose.title });
    await userEvent.click(await within(sheet).findByRole("button", { name: "Shape this" }));
    await within(sheet).findByLabelText("Which product");
    await userEvent.click(within(sheet).getByRole("button", { name: "Shape this" }));
    expect(await within(sheet).findByText("Asha already started a conversation on this item: Dark theme.")).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith("/api/shape", { plannerItemId: "i3", kind: "shape", repoId: "r9" });

    await userEvent.click(within(sheet).getByRole("button", { name: "Start a new one" }));
    expect(api.post).toHaveBeenLastCalledWith("/api/shape", { plannerItemId: "i3", kind: "shape", repoId: "r9", replace: true });
    expect(await screen.findByText("Shape conversation open")).toBeInTheDocument();
  });

  it("starts either lane from the row itself, whatever the item's kind", async () => {
    vi.mocked(api.post).mockResolvedValue({ id: "c9" });
    serve(open);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/planner"]}>
          <Routes>
            <Route path="/planner" element={<PlannerPage />} />
            <Route path="/shape/:id" element={<p>Shape conversation open</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // A bug, shaped: the kind orders the buttons, it does not decide.
    await userEvent.click(await screen.findByRole("button", { name: `Shape: ${open.title}` }));
    const sheet = await screen.findByRole("dialog", { name: `Shape: ${open.title}` });
    await within(sheet).findByLabelText("Which product");
    await userEvent.click(within(sheet).getByRole("button", { name: "Shape this" }));
    expect(api.post).toHaveBeenCalledWith("/api/shape", { plannerItemId: "i1", kind: "shape", projectId: "p1" });
    expect(await screen.findByText("Shape conversation open")).toBeInTheDocument();
  });

  it("shows who started the conversation and the issue, and opens the conversation for the whole team", async () => {
    const linked = item({ conversation: { id: "c5", kind: "investigate", title: "Why are Not Interested leads called?", startedBy: "Asha", mine: false }, issue: { url: "https://github.com/acme/beacon-api/issues/62", number: 62, repo: "acme/beacon-api" } });
    serve(linked);
    const r = renderWithShape("/planner/i1");
    let sheet = await screen.findByRole("dialog", { name: linked.title });
    expect(await within(sheet).findByText(/Conversation started by Asha/)).toBeInTheDocument();
    expect(within(sheet).getByRole("link", { name: "Why are Not Interested leads called?" })).toHaveAttribute("href", "/investigate/c5");
    expect(within(sheet).getByRole("link", { name: "acme/beacon-api#62" })).toHaveAttribute("href", "https://github.com/acme/beacon-api/issues/62");
    r.unmount();

    serve({ ...linked, conversation: { ...linked.conversation!, mine: true } });
    renderWithShape("/planner/i1");
    sheet = await screen.findByRole("dialog", { name: linked.title });
    expect(await within(sheet).findByRole("link", { name: "Why are Not Interested leads called?" })).toHaveAttribute("href", "/investigate/c5");
  });
});

describe("formatReportedOn", () => {
  it("reads the calendar date without a time zone shift", () => {
    expect(formatReportedOn("2026-11-16")).toBe("16 Nov 2026");
    expect(formatReportedOn("2026-01-01")).toBe("1 Jan 2026");
    expect(formatReportedOn("not a date")).toBe("not a date");
  });
});

describe("Planner grid helpers", () => {
  it("draws All only when there is more than one tab, and sums its count", () => {
    expect(plannerTabs([])).toEqual([]);
    expect(plannerTabs([{ area: "Main", count: 4 }]).map((t) => t.label)).toEqual(["Main"]);
    const tabs = plannerTabs([
      { area: "Main", count: 4 },
      { area: "", count: 2 },
    ]);
    expect(tabs.map((t) => [t.label, t.area, t.count])).toEqual([
      ["All", null, 6],
      ["Main", "Main", 4],
      ["No area", "", 2],
    ]);
    expect(selectedTab(tabs, null)?.label).toBe("All");
    expect(selectedTab(tabs, "")?.label).toBe("No area");
    expect(selectedTab(tabs, "Elsewhere")).toBeUndefined();
  });

  it("writes nothing in the Comments cell for an item with no comment", () => {
    expect(commentCellText({ latestComment: null, commentLines: 0 })).toBeNull();
    expect(
      commentCellText({ commentLines: 1, latestComment: { body: "two\nlines", author: "A", authorKind: "work", createdAt: "2026-12-01T23:00:00Z" } }),
    ).toEqual({ text: "1 Dec 2026 — two lines", more: 0 });
  });
});

/**
 * Edit a cell in place (epic #252, Task 6). Pinned: a member's title saves on
 * Enter, Esc and leaving the field save nothing, a blank title is not sent and
 * says the title is required; Kind and Priority save at once through PATCH,
 * Status through the panel's status route; another member's item is editable;
 * a refused save puts the previous value back with the API's message; a
 * viewer gets plain text in every cell.
 */
describe("Planner grid — editing in place", () => {
  it("saves a title typed in place with Enter, and the cell shows it", async () => {
    vi.mocked(api.patch).mockResolvedValue({ item: { ...open, title: "Not Interested lead called again" } });
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.click(within(rowOf("Not Interested prospect being called")).getByRole("button", { name: "Not Interested prospect being called" }));
    const box = screen.getByRole("textbox", { name: "Reported issue" });
    expect(box).toHaveFocus();
    await userEvent.clear(box);
    await userEvent.type(box, "Not Interested lead called again{Enter}");
    expect(api.patch).toHaveBeenCalledWith("/api/planner/i1", { title: "Not Interested lead called again" });
    await waitFor(() => expect(bodyRows()[0]![1]).toBe("Not Interested lead called again"));
    expect(screen.queryByRole("textbox", { name: "Reported issue" })).not.toBeInTheDocument();
  });

  it("puts the previous title back on Esc and saves nothing", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "Not Interested prospect being called" }));
    const box = screen.getByRole("textbox", { name: "Reported issue" });
    await userEvent.clear(box);
    await userEvent.type(box, "Half typed{Escape}");
    expect(screen.queryByRole("textbox", { name: "Reported issue" })).not.toBeInTheDocument();
    expect(bodyRows()[0]![1]).toBe("Not Interested prospect being called");
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("does not save a cleared title and says the title is required", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "Not Interested prospect being called" }));
    const box = screen.getByRole("textbox", { name: "Reported issue" });
    await userEvent.clear(box);
    await userEvent.type(box, "   {Enter}");
    expect(api.patch).not.toHaveBeenCalled();
    expect(bodyRows()[0]![1]).toBe("Not Interested prospect being called");
    expect(within(rowOf("Not Interested prospect being called")).getByRole("alert")).toHaveTextContent("The title is required.");
  });

  it("does not save when the title field is left without Enter", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "Not Interested prospect being called" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Reported issue" }), " more");
    await userEvent.click(screen.getByRole("heading", { name: "Planner" }));
    expect(screen.queryByRole("textbox", { name: "Reported issue" })).not.toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("saves a priority picked in place at once", async () => {
    vi.mocked(api.patch).mockResolvedValue({ item: { ...open, priority: "urgent" } });
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.selectOptions(within(rowOf("Not Interested prospect being called")).getByRole("combobox", { name: "Priority" }), "urgent");
    expect(api.patch).toHaveBeenCalledWith("/api/planner/i1", { priority: "urgent" });
    await waitFor(() => expect(bodyRows()[0]![6]).toBe("Urgent"));
  });

  it("saves a kind picked in place at once", async () => {
    vi.mocked(api.patch).mockResolvedValue({ item: { ...open, kind: "query" } });
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.selectOptions(within(rowOf("Not Interested prospect being called")).getByRole("combobox", { name: "Kind" }), "query");
    expect(api.patch).toHaveBeenCalledWith("/api/planner/i1", { kind: "query" });
    await waitFor(() => expect(bodyRows()[0]![3]).toBe("Query"));
  });

  it("changes the status in place through the panel's status route, and the panel shows its log line", async () => {
    let comments: PlannerComment[] = [];
    let current = open;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") return listFor([], role);
      if (url.pathname === "/api/planner/i1") return { item: current, comments, role };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async () => {
      current = { ...open, status: "shaping" };
      comments = [
        { id: "c1", entry: "status", authorKind: "person", author: "Asha", body: "Status: New → Shaping", fromStatus: "new", toStatus: "shaping", createdAt: "2026-11-20T09:00:00Z" },
      ];
      return { item: current };
    });
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.selectOptions(within(rowOf("Not Interested prospect being called")).getByRole("combobox", { name: "Status" }), "shaping");
    expect(api.post).toHaveBeenCalledWith("/api/planner/i1/status", { status: "shaping" });
    expect(api.patch).not.toHaveBeenCalled();
    await waitFor(() => expect(bodyRows()[0]![7]).toBe("Shaping"));
    await userEvent.click(within(rowOf("Not Interested prospect being called")).getByRole("link", { name: "Open number 21" }));
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    expect(await within(sheet).findByText("Status: New → Shaping")).toBeInTheDocument();
  });

  it("edits in place an item another member reported", async () => {
    // Uability reported it; the signed-in member is someone else, and the API allows it.
    vi.mocked(api.patch).mockResolvedValue({ item: { ...open, priority: "low" } });
    renderAt("/planner");
    await screen.findByRole("table");
    expect(bodyRows()[0]![4]).toBe("Uability");
    await userEvent.selectOptions(within(rowOf("Not Interested prospect being called")).getByRole("combobox", { name: "Priority" }), "low");
    await waitFor(() => expect(bodyRows()[0]![6]).toBe("Low"));
  });

  it("puts the previous value back and says why when a save is refused", async () => {
    vi.mocked(api.patch).mockRejectedValue(new ApiError(403, "viewers cannot change the planner"));
    renderAt("/planner");
    await screen.findByRole("table");
    const r = rowOf("Not Interested prospect being called");
    await userEvent.selectOptions(within(r).getByRole("combobox", { name: "Priority" }), "urgent");
    expect(await within(r).findByRole("alert")).toHaveTextContent("Viewers cannot change the planner.");
    expect(within(r).getByRole("combobox", { name: "Priority" })).toHaveValue("high");

    await userEvent.click(within(r).getByRole("button", { name: "Not Interested prospect being called" }));
    const box = screen.getByRole("textbox", { name: "Reported issue" });
    await userEvent.clear(box);
    await userEvent.type(box, "Renamed{Enter}");
    const titleCell = within(r).getAllByRole("cell")[1]!;
    await waitFor(() => expect(within(titleCell).getByRole("alert")).toHaveTextContent("Viewers cannot change the planner."));
    expect(bodyRows()[0]![1]).toBe("Not Interested prospect being called");
  });

  it("gives a viewer plain text in every cell", async () => {
    role = "viewer";
    renderAt("/planner");
    await screen.findByRole("table");
    // The header row carries the filter buttons (Task 5); the body cells carry no control.
    const [, body] = within(grid()).getAllByRole("rowgroup");
    expect(within(body!).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(body!).queryByRole("button")).not.toBeInTheDocument();
    expect(within(body!).queryByRole("textbox")).not.toBeInTheDocument();
    expect(bodyRows()[0]).toEqual(["21", "Not Interested prospect being called", "", "Bug", "Uability", "16 Nov 2026", "High", "New", ""]);
  });
});

/**
 * Entry rows (epic #252, Task 7): a blank row above the header and one below
 * the last row, for writers only. Enter with a title creates an Idea in the
 * open tab's area; the new row stays where it was typed until the tab, a
 * filter or the page changes; Esc and an empty Enter send nothing; a refused
 * create keeps the text and says why.
 */
describe("Planner grid — entry rows", () => {
  const typed = item({ id: "n1", title: "Callback reminders for no-shows", kind: "idea", priority: "medium", status: "new", area: "", projects: [], reportedBy: "Asha", reportedOn: "2026-12-31", sheetNumber: "1" });
  const top = () => screen.getByRole("textbox", { name: "New issue at the top" });
  const bottom = () => screen.getByRole("textbox", { name: "New issue at the bottom" });

  /** The list answers the created item too once it exists, as the server would after a reload. */
  function serveWithCreated() {
    let created = false;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") {
        const l = listFor(url.searchParams.getAll("status"), role, areaOf(url));
        if (created && areaOf(url) === null) l.rows.unshift({ ...typed, commentLines: 0, latestComment: null });
        return l;
      }
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (_p: string, body: unknown) => {
      created = true;
      return { item: { ...typed, title: (body as { title: string }).title } };
    });
  }

  it("adds an Idea from the top row on Enter, keeps it at the top and shows a fresh entry row", async () => {
    serveWithCreated();
    renderAt("/planner");
    await screen.findByRole("table");
    const box = top();
    expect(box).toHaveAttribute("placeholder", "Type a new issue and press Enter");
    await userEvent.type(box, "  Callback reminders for no-shows  {Enter}");
    expect(api.post).toHaveBeenCalledWith("/api/planner", { projectIds: ["p1"], title: "Callback reminders for no-shows", kind: "idea", area: "" });
    await waitFor(() => expect(bodyRows()[0]![1]).toBe("Callback reminders for no-shows"));
    expect(bodyRows()[0]).toEqual(["1", "Callback reminders for no-shows", "ShapeInvestigate", "Idea", "Asha", "31 Dec 2026", "Medium", "New", ""]);
    expect(top()).toHaveValue("");
    // The refetched list carries it too; it is shown once, where it was typed.
    await waitFor(() => expect(vi.mocked(api.get).mock.calls.filter((c) => (c[0] as string).startsWith("/api/planner?")).length).toBeGreaterThan(1));
    expect(bodyRows().filter((r) => r[1] === "Callback reminders for no-shows")).toHaveLength(1);
    // The entry row sits above the header row.
    const [head] = within(grid()).getAllByRole("rowgroup");
    const headRows = within(head!).getAllByRole("row");
    expect(within(headRows[0]!).getByRole("textbox")).toBe(top());
    expect(within(headRows[1]!).getAllByRole("columnheader")).toHaveLength(9);
  });

  it("adds from the bottom row and keeps the new row at the bottom", async () => {
    serveWithCreated();
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.type(bottom(), "Callback reminders for no-shows{Enter}");
    await waitFor(() => expect(bodyRows().at(-1)![1]).toBe("Callback reminders for no-shows"));
    await waitFor(() => expect(vi.mocked(api.get).mock.calls.filter((c) => (c[0] as string).startsWith("/api/planner?")).length).toBeGreaterThan(1));
    expect(bodyRows().at(-1)![1]).toBe("Callback reminders for no-shows");
    expect(bodyRows().filter((r) => r[1] === "Callback reminders for no-shows")).toHaveLength(1);
    expect(bottom()).toHaveValue("");
    const [, , foot] = within(grid()).getAllByRole("rowgroup");
    expect(within(foot!).getByRole("textbox")).toBe(bottom());
  });

  it("gives the new item the open area tab", async () => {
    vi.mocked(api.post).mockResolvedValue({ item: { ...typed, area: "Queries" } });
    renderAt("/planner?area=Queries");
    await screen.findByRole("table");
    await userEvent.type(top(), "Callback reminders for no-shows{Enter}");
    expect(api.post).toHaveBeenCalledWith("/api/planner", { projectIds: ["p1"], title: "Callback reminders for no-shows", kind: "idea", area: "Queries" });
  });

  it("lets the new row join the sorted list when the tab changes", async () => {
    vi.mocked(api.post).mockResolvedValue({ item: typed });
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.type(bottom(), "Callback reminders for no-shows{Enter}");
    await waitFor(() => expect(bodyRows().at(-1)![1]).toBe("Callback reminders for no-shows"));
    await userEvent.click(screen.getByRole("tab", { name: "Queries · 1" }));
    await waitFor(() => expect(bodyRows().map((r) => r[1])).toEqual(["Which leads count as booked?"]));
    await userEvent.click(screen.getByRole("tab", { name: "All · 3" }));
    await waitFor(() => expect(bodyRows()).toHaveLength(3));
    expect(bodyRows().map((r) => r[1])).not.toContain("Callback reminders for no-shows");
  });

  it("clears the row on Esc and creates nothing", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.type(top(), "Half an idea{Escape}");
    expect(top()).toHaveValue("");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("creates nothing on Enter with no title", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.type(top(), "{Enter}");
    await userEvent.type(bottom(), "    {Enter}");
    expect(api.post).not.toHaveBeenCalled();
    expect(bodyRows()).toHaveLength(3);
  });

  it("keeps the typed text and says why when the create is refused", async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(403, "viewers can read the planner but not change it"));
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.type(top(), "Callback reminders{Enter}");
    expect(await screen.findByText("Viewers can read the planner but not change it.")).toHaveAttribute("role", "alert");
    expect(top()).toHaveValue("Callback reminders");
    expect(bodyRows()).toHaveLength(3);
  });

  it("shows a viewer no entry row", async () => {
    role = "viewer";
    renderAt("/planner");
    await screen.findByRole("table");
    expect(screen.queryByPlaceholderText("Type a new issue and press Enter")).not.toBeInTheDocument();
    expect(within(grid()).getAllByRole("rowgroup")).toHaveLength(2);
  });
});

/**
 * The phone grid (epic #252, Task 8; spec "Phone grid", design D10). Pinned:
 * under 1024px the grid has four columns as plain text, a tap on a row opens
 * the side panel, there is no entry row and no cell editing, and the filters
 * of the hidden columns are reachable through the Filters sheet. At 1024px and
 * up the grid is unchanged.
 */
describe("Planner grid — under 1024px", () => {
  let original: typeof window.matchMedia;
  let listeners: Array<() => void> = [];
  let width = 360;
  function setWidth(w: number) {
    width = w;
    listeners.forEach((l) => l());
  }
  beforeEach(() => {
    original = window.matchMedia;
    listeners = [];
    width = 360;
    window.matchMedia = vi.fn((q: string) => {
      const m = /max-width: (\d+)px/.exec(q);
      return {
        get matches() {
          return m ? width <= Number(m[1]) : /min-width: (\d+)px/.exec(q) ? width >= Number(/min-width: (\d+)px/.exec(q)![1]) : false;
        },
        addEventListener: (_: string, l: () => void) => listeners.push(l),
        removeEventListener: (_: string, l: () => void) => (listeners = listeners.filter((x) => x !== l)),
      };
    }) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  it("adds an issue from the Add issue button, in the one project there is", async () => {
    vi.mocked(api.post).mockResolvedValue({ item: item({ id: "n2", title: "Seen on the phone" }) });
    renderAt("/planner?area=Queries");
    await userEvent.click(await screen.findByRole("button", { name: "Add issue" }));
    const sheet = within(screen.getByRole("dialog", { name: "Add issue" }));
    await userEvent.click(sheet.getByRole("button", { name: "Add issue" }));
    expect(sheet.getByRole("alert")).toHaveTextContent("The title is required.");
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.type(sheet.getByLabelText("Title"), " Seen on the phone ");
    await userEvent.selectOptions(sheet.getByLabelText("Kind"), "bug");
    await userEvent.click(sheet.getByRole("button", { name: "Add issue" }));
    expect(api.post).toHaveBeenCalledWith("/api/planner", { title: "Seen on the phone", kind: "bug", priority: "medium", projectIds: ["p1"], area: "Queries" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add issue" })).toBeNull());
  });

  it("gives a viewer no Add issue button", async () => {
    role = "viewer";
    renderAt("/planner");
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: "Add issue" })).toBeNull();
  });

  it("shows four columns as plain text, with no entry row and nothing to edit", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    expect(within(grid()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["No", "Reported issue", "Priority", "Status"]);
    expect(bodyRows()[0]).toEqual(["21", "Not Interested prospect being called", "High", "New"]);
    expect(within(grid()).queryByRole("textbox")).toBeNull();
    expect(within(grid()).queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "New issue at the top" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "New issue at the bottom" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Click to edit" })).toBeNull();
    // Tabs and the pager are still drawn.
    expect(screen.getByRole("tablist", { name: "Areas" })).toBeInTheDocument();
  });

  it("opens the side panel when a row is tapped, keeping the address's filters", async () => {
    renderAt("/planner?area=Main");
    await screen.findByRole("table");
    const r = rowOf("Not Interested prospect being called");
    fireEvent.click(within(r).getAllByRole("cell")[3]!);
    await waitFor(() => expect(screen.getByLabelText("address")).toHaveTextContent("/planner/i1?area=Main"));
    expect(await screen.findByRole("dialog", { name: "Not Interested prospect being called" })).toBeInTheDocument();
  });

  it("puts Kind, Reported by and Reported behind the Filters button, and keeps Priority and Status in the header", async () => {
    serveList({ reporters: ["Internal", "Uability"] });
    renderAt("/planner");
    await screen.findByRole("table");
    expect(screen.getByRole("button", { name: "Priority" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Status" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    const sheet = screen.getByRole("dialog", { name: "Filters" });
    const kind = within(sheet).getByRole("region", { name: "Filter by Kind" });
    await userEvent.click(within(kind).getByRole("checkbox", { name: "Bug" }));
    await waitFor(() => expect(screen.getByLabelText("address")).toHaveTextContent("/planner?kind=bug"));
    expect(within(screen.getByRole("dialog", { name: "Filters" })).getByRole("region", { name: "Filter by Reported by" })).toBeInTheDocument();
    expect(within(screen.getByRole("dialog", { name: "Filters" })).getByLabelText("From")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Filters, filtered" })).toBeInTheDocument();
  });

  it("draws the full grid again when the screen widens to 1024px", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    expect(within(grid()).getAllByRole("columnheader")).toHaveLength(4);
    act(() => setWidth(1024));
    await waitFor(() => expect(within(grid()).getAllByRole("columnheader")).toHaveLength(9));
    expect(screen.getByRole("textbox", { name: "New issue at the top" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Filters" })).toBeNull();
  });
  it("does not reopen the Filters sheet by itself after the screen widens and narrows again", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    expect(screen.getByRole("dialog", { name: "Filters" })).toBeInTheDocument();
    act(() => setWidth(1024));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Filters" })).toBeNull());
    act(() => setWidth(360));
    await waitFor(() => expect(within(grid()).getAllByRole("columnheader")).toHaveLength(4));
    expect(screen.queryByRole("dialog", { name: "Filters" })).toBeNull();
  });
});

describe("Planner grid — the Work column", () => {
  function serveRow(over: Partial<PlannerRow>) {
    vi.mocked(api.get).mockImplementation(async () => {
      const list = listFor([], role);
      return { ...list, rows: list.rows.map((r) => (r.title === open.title ? { ...r, ...over } : r)) };
    });
  }

  it("links the item to its investigation and issue, and says Investigating", async () => {
    serveRow({
      status: "shaping",
      conversation: { id: "c5", kind: "investigate", title: "Why?", startedBy: "Asha", mine: false },
      issue: { url: "https://github.com/acme/beacon-api/issues/62", number: 62, repo: "acme/beacon-api" },
    });
    renderAt("/planner");
    await screen.findByRole("table");
    const r = within(rowOf(open.title));
    expect(r.getByRole("link", { name: "Open investigation" })).toHaveAttribute("href", "/investigate/c5");
    expect(r.getByRole("link", { name: "Issue" })).toHaveAttribute("href", "https://github.com/acme/beacon-api/issues/62");
    expect(r.queryByRole("button", { name: /^(Shape|Investigate): / })).toBeNull();
    expect(within(r.getByLabelText("Status")).getByRole("option", { name: "Investigating" })).toBeInTheDocument();
  });

  it("offers no start on a closed item, or to a viewer", async () => {
    serveRow({ status: "closed" });
    const first = renderAt("/planner");
    await screen.findByRole("table");
    expect(within(rowOf(open.title)).queryByRole("button", { name: /^(Shape|Investigate): / })).toBeNull();
    first.unmount();
    role = "viewer";
    serveRow({});
    renderAt("/planner");
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: /^(Shape|Investigate): / })).toBeNull();
  });
});

describe("Planner page — projects", () => {
  const two = [
    { id: "p1", name: "Beacon", orgId: "o1", canWrite: true },
    { id: "p9", name: "Lens", orgId: "o1", canWrite: true },
  ];

  it("filters by project from the address and the picker, and drops the area with it", async () => {
    serveList({ projects: two });
    renderAt("/planner?project=p9&area=Main");
    const pick = await screen.findByLabelText("Project");
    expect(pick).toHaveValue("p9");
    expect(api.get).toHaveBeenCalledWith("/api/planner?page=1&project=p9&area=Main");
    expect(within(pick).getAllByRole("option").map((o) => o.textContent)).toEqual(["All my projects", "Beacon", "Lens"]);
    await userEvent.selectOptions(pick, "p1");
    expect(screen.getByLabelText("address")).toHaveTextContent("/planner?project=p1");
  });

  it("asks which project a typed issue goes to, unless the page already says", async () => {
    serveList({ projects: two });
    vi.mocked(api.post).mockResolvedValue({ item: item({ id: "n3", title: "Typed" }) });
    renderAt("/planner");
    const box = await screen.findByLabelText("New issue at the top");
    await userEvent.type(box, "Typed{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Pick at least one project.");
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.selectOptions(screen.getAllByLabelText("Project for the new issue")[0]!, "p9");
    await userEvent.type(box, "{Enter}");
    expect(api.post).toHaveBeenCalledWith("/api/planner", { projectIds: ["p9"], title: "Typed", kind: "idea", area: "" });
  });

  it("lets an admin put every issue without a project into one", async () => {
    role = "admin";
    serveList({ projects: two, noProject: 3, total: 3 });
    vi.mocked(api.post).mockResolvedValue({ assigned: 3 });
    renderAt("/planner?project=none&kind=idea");
    await userEvent.selectOptions(await screen.findByLabelText(/Put all 3 issues listed here in/), "p1");
    await userEvent.click(screen.getByRole("button", { name: "Put in project" }));
    expect(api.post).toHaveBeenCalledWith("/api/planner/assign?project=none&kind=idea", { projectIds: ["p1"] });
    expect(await screen.findByText("3 issues were put in the project.")).toBeInTheDocument();
  });

  it("tells a person in no project what to do, and offers them nothing else", async () => {
    serveList({ projects: [], rows: [], total: 0, areas: [] });
    renderAt("/planner");
    expect(await screen.findByText(/You are not in any project yet/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says so when a shared address names a project the person is not in", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path.includes("project=p7")) throw new ApiError(404, "project not found");
      return listFor([], role);
    });
    renderAt("/planner?project=p7");
    await userEvent.click(await screen.findByRole("button", { name: "Show my projects" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });
});

/**
 * The status dot (epic #279, Task 3; design "Task 3", D7). Pinned: every row's
 * Status cell has the dot of its status and the word beside it, in the wide and
 * the phone grid; Investigating takes the Shaping dot; only Needs confirmation
 * is a filled label; a member's pick saves through the status route and the
 * dot follows the saved status, so a refused save keeps the old dot.
 */
describe("Planner grid — status dot", () => {
  const inEvery: PlannerRow[] = [
    row({ id: "s1", title: "A new one", status: "new" }),
    row({ id: "s2", title: "Being shaped", status: "shaping", conversation: { id: "c1", kind: "shape" } as PlannerRow["conversation"] }),
    row({ id: "s3", title: "Being investigated", status: "shaping", conversation: { id: "c2", kind: "investigate" } as PlannerRow["conversation"] }),
    row({ id: "s4", title: "Under way", status: "in_progress" }),
    row({ id: "s5", title: "Waiting for a yes", status: "needs_confirmation" }),
    row({ id: "s6", title: "All done", status: "closed" }),
  ];
  const expected: Array<[string, string, string]> = [
    ["A new one", "new", "New"],
    ["Being shaped", "shaping", "Shaping"],
    ["Being investigated", "shaping", "Investigating"],
    ["Under way", "progress", "In progress"],
    ["Waiting for a yes", "confirm", "Needs confirmation"],
    ["All done", "closed", "Closed"],
  ];

  function statusCell(title: string, index: number): HTMLElement {
    return within(rowOf(title)).getAllByRole("cell")[index]!;
  }

  it("shows each status's dot and word for a viewer, and fills only Needs confirmation", async () => {
    role = "viewer";
    serveList({ orgs: [{ id: "o1", role: "viewer" }], rows: inEvery, total: inEvery.length });
    renderAt("/planner");
    await screen.findByRole("table");
    for (const [title, tone, word] of expected) {
      const cell = statusCell(title, 7);
      expect(cell.querySelectorAll(".planner-dot")).toHaveLength(1);
      expect(cell.querySelector(`.planner-dot-${tone}`)).not.toBeNull();
      expect(cell.querySelector(".planner-dot")).toHaveAttribute("aria-hidden", "true");
      expect(cellText(cell)).toBe(word);
    }
    const filled = grid().querySelectorAll(".planner-status-is-confirm, .planner-status-confirm");
    expect(filled).toHaveLength(1);
    expect(within(rowOf("Waiting for a yes")).getAllByRole("cell")[7]!.contains(filled[0]!)).toBe(true);
    // The closed row keeps its dimmed row class.
    expect(rowOf("All done")).toHaveClass("planner-status-closed");
  });

  it("puts the dot before a member's picker, and the fill on the picker for Needs confirmation only", async () => {
    serveList({ rows: inEvery, total: inEvery.length });
    renderAt("/planner");
    await screen.findByRole("table");
    for (const [title, tone, word] of expected) {
      const cell = statusCell(title, 7);
      const dot = cell.querySelector(".planner-dot")!;
      expect(dot).toHaveClass(`planner-dot-${tone}`);
      const picker = within(cell).getByRole("combobox", { name: "Status" });
      expect(dot.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(cellText(cell)).toBe(word);
      expect(picker.classList.contains("planner-status-confirm")).toBe(tone === "confirm");
    }
  });

  it("saves a status picked in the cell and moves the dot and the fill with it", async () => {
    vi.mocked(api.post).mockResolvedValue({ item: { ...open, status: "needs_confirmation" } });
    renderAt("/planner");
    await screen.findByRole("table");
    const cell = () => within(rowOf("Not Interested prospect being called")).getAllByRole("cell")[7]!;
    expect(cell().querySelector(".planner-dot-new")).not.toBeNull();
    await userEvent.selectOptions(within(cell()).getByRole("combobox", { name: "Status" }), "needs_confirmation");
    expect(api.post).toHaveBeenCalledWith("/api/planner/i1/status", { status: "needs_confirmation" });
    await waitFor(() => expect(cell().querySelector(".planner-dot-confirm")).not.toBeNull());
    expect(cell().querySelector(".planner-dot-new")).toBeNull();
    expect(within(cell()).getByRole("combobox", { name: "Status" })).toHaveClass("planner-status-confirm");
  });

  it("keeps the old dot when the save is refused", async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(403, "viewers cannot change the planner"));
    renderAt("/planner");
    await screen.findByRole("table");
    const r = rowOf("Not Interested prospect being called");
    const cell = within(r).getAllByRole("cell")[7]!;
    await userEvent.selectOptions(within(cell).getByRole("combobox", { name: "Status" }), "in_progress");
    expect(await within(cell).findByRole("alert")).toHaveTextContent("Viewers cannot change the planner.");
    expect(within(cell).getByRole("combobox", { name: "Status" })).toHaveValue("new");
    expect(cell.querySelector(".planner-dot-new")).not.toBeNull();
    expect(cell.querySelector(".planner-dot-progress")).toBeNull();
  });

  describe("under 1024px", () => {
    let original: typeof window.matchMedia;
    beforeEach(() => {
      original = window.matchMedia;
      window.matchMedia = vi.fn((q: string) => ({
        matches: /max-width: (\d+)px/.test(q) ? 360 <= Number(/max-width: (\d+)px/.exec(q)![1]) : false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })) as unknown as typeof window.matchMedia;
    });
    afterEach(() => {
      window.matchMedia = original;
    });

    it("shows each status's dot and word in the four-column phone grid", async () => {
      serveList({ rows: inEvery, total: inEvery.length });
      renderAt("/planner");
      await screen.findByRole("table");
      expect(within(grid()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["No", "Reported issue", "Priority", "Status"]);
      for (const [title, tone, word] of expected) {
        const cell = statusCell(title, 3);
        expect(cell.querySelector(`.planner-dot-${tone}`)).not.toBeNull();
        expect(cellText(cell)).toBe(word);
      }
      expect(grid().querySelectorAll(".planner-status-is-confirm")).toHaveLength(1);
    });
  });
});

/**
 * Time waiting on New rows (epic #279, Task 4; design D8–D11). Dates are counted
 * back from the viewer's own date today, so the bands do not drift as time passes.
 */
describe("Planner grid — time waiting", () => {
  /** The date `n` calendar days before the viewer's today, YYYY-MM-DD. */
  function daysAgo(n: number): string {
    const [y, m, d] = localToday().split("-").map(Number) as [number, number, number];
    return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
  }

  function reportedCell(title: string): HTMLElement {
    return within(rowOf(title)).getAllByRole("cell")[5]!;
  }

  function waitText(title: string): string {
    return reportedCell(title).querySelector(".planner-wait-text")?.textContent ?? "";
  }

  const boundaries: Array<[number, string | null, string]> = [
    [6, null, ""],
    [7, "1", "1 week waiting"],
    [29, "1", "4 weeks waiting"],
    [30, "2", "4 weeks waiting"],
    [89, "2", "12 weeks waiting"],
    [90, "3", "3 months waiting"],
  ];

  it("shows the band's line and words on a New row from 7 days, under the Reported date", async () => {
    const rows = boundaries.map(([n]) => row({ id: `w${n}`, title: `Waited ${n} days`, status: "new", reportedOn: daysAgo(n) }));
    serveList({ rows, total: rows.length });
    renderAt("/planner");
    await screen.findByRole("table");
    for (const [n, band, text] of boundaries) {
      const r = rowOf(`Waited ${n} days`);
      if (band) {
        expect(r).toHaveAttribute("data-wait-band", band);
        expect(r).toHaveClass("planner-wait", `planner-wait-${band}`);
      } else {
        expect(r).not.toHaveAttribute("data-wait-band");
        expect(r).not.toHaveClass("planner-wait");
      }
      expect(waitText(`Waited ${n} days`)).toBe(text);
      // The date stays on its own line above the words, in the same cell.
      expect(reportedCell(`Waited ${n} days`).querySelector(".planner-date-on")).toHaveTextContent(formatReportedOn(daysAgo(n)));
    }
  });

  it("never shows a wait on a row in any other status, however old", async () => {
    const others = [
      row({ id: "o1", title: "Old shaping", status: "shaping", conversation: { id: "c1", kind: "shape" } as PlannerRow["conversation"] }),
      row({ id: "o2", title: "Old investigating", status: "shaping", conversation: { id: "c2", kind: "investigate" } as PlannerRow["conversation"] }),
      row({ id: "o3", title: "Old in progress", status: "in_progress" }),
      row({ id: "o4", title: "Old needs confirmation", status: "needs_confirmation" }),
      row({ id: "o5", title: "Old closed", status: "closed" }),
    ].map((r) => ({ ...r, reportedOn: daysAgo(120) }));
    serveList({ rows: others, total: others.length });
    renderAt("/planner");
    await screen.findByRole("table");
    for (const r of others) {
      expect(rowOf(r.title)).not.toHaveAttribute("data-wait-band");
      // The empty line is still there, so every row has one shape (D9).
      expect(reportedCell(r.title).querySelector(".planner-wait-text")).not.toBeNull();
      expect(waitText(r.title)).toBe("");
    }
    expect(grid().querySelectorAll(".planner-wait")).toHaveLength(0);
  });

  it("takes the wait away when a member moves a New row on, and brings it back on New", async () => {
    const waiting = { ...open, reportedOn: daysAgo(40) };
    serveList({ rows: [row(waiting)], total: 1 });
    vi.mocked(api.post).mockResolvedValueOnce({ item: { ...waiting, status: "in_progress" } }).mockResolvedValueOnce({ item: { ...waiting, status: "new" } });
    renderAt("/planner");
    await screen.findByRole("table");
    const title = waiting.title;
    expect(rowOf(title)).toHaveAttribute("data-wait-band", "2");
    expect(waitText(title)).toBe("5 weeks waiting");
    const status = () => within(within(rowOf(title)).getAllByRole("cell")[7]!).getByRole("combobox", { name: "Status" });
    await userEvent.selectOptions(status(), "in_progress");
    await waitFor(() => expect(rowOf(title)).not.toHaveAttribute("data-wait-band"));
    expect(waitText(title)).toBe("");
    await userEvent.selectOptions(status(), "new");
    await waitFor(() => expect(rowOf(title)).toHaveAttribute("data-wait-band", "2"));
    expect(waitText(title)).toBe("5 weeks waiting");
  });

  it("shows the words under Reported in the side panel", async () => {
    const waiting = { ...open, reportedOn: daysAgo(20) };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") return { ...listFor([], role), rows: [row(waiting)], total: 1 };
      if (url.pathname === "/api/planner/i1") return { item: waiting, comments: [], role };
      return { targets: [] };
    });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: waiting.title });
    const reported = within(sheet).getByText("Reported", { selector: "dt" }).nextElementSibling as HTMLElement;
    const words = reported.querySelector(".planner-wait-text");
    expect(words).toHaveTextContent("2 weeks waiting");
    expect(words).toHaveClass("planner-wait-1");
    expect(reported).toHaveTextContent(formatReportedOn(daysAgo(20)));
  });

  it("shows nothing under Reported in the side panel for an item not waiting", async () => {
    const fresh = { ...open, reportedOn: daysAgo(3) };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") return { ...listFor([], role), rows: [row(fresh)], total: 1 };
      if (url.pathname === "/api/planner/i1") return { item: fresh, comments: [], role };
      return { targets: [] };
    });
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: fresh.title });
    const reported = within(sheet).getByText("Reported", { selector: "dt" }).nextElementSibling as HTMLElement;
    expect(reported.querySelector(".planner-wait-text")).toBeNull();
  });

  describe("under 1024px", () => {
    let original: typeof window.matchMedia;
    beforeEach(() => {
      original = window.matchMedia;
      window.matchMedia = vi.fn((q: string) => ({
        matches: /max-width: (\d+)px/.test(q) ? 360 <= Number(/max-width: (\d+)px/.exec(q)![1]) : false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })) as unknown as typeof window.matchMedia;
    });
    afterEach(() => {
      window.matchMedia = original;
    });

    it("draws the line on a phone row and says the wait to a screen reader", async () => {
      const rows = [row({ id: "p20", title: "Waited twenty days", status: "new", reportedOn: daysAgo(20) }), row({ id: "p3", title: "Waited three days", status: "new", reportedOn: daysAgo(3) })];
      serveList({ rows, total: rows.length });
      renderAt("/planner");
      await screen.findByRole("table");
      const waiting = rowOf("Waited twenty days");
      expect(waiting).toHaveAttribute("data-wait-band", "1");
      expect(waiting.querySelector(".planner-issue .sr-only")).toHaveTextContent("2 weeks waiting");
      expect(within(waiting).getByRole("link")).toHaveAccessibleName("Waited twenty days, 2 weeks waiting");
      const fresh = rowOf("Waited three days");
      expect(fresh).not.toHaveAttribute("data-wait-band");
      expect(fresh.querySelector(".sr-only")).toBeNull();
    });
  });
});

/** The key to the waiting line (epic #279, Task 5; design D12, D13). */
describe("Planner grid — waiting line key", () => {
  function keyOf(): HTMLElement {
    const key = document.querySelector<HTMLElement>(".planner-bar .planner-key");
    if (!key) throw new Error("no key");
    return key;
  }

  it("shows Not started for and the three labels in band order on the area tabs line, each with its band colour", async () => {
    renderAt("/planner");
    await screen.findByRole("table");
    const key = keyOf();
    // It sits after the tabs, at the right end of the same line.
    expect(key.previousElementSibling).toHaveClass("planner-tabs");
    expect(key.querySelector(".planner-key-title")).toHaveTextContent("Not started for");
    const items = [...key.querySelectorAll(".planner-key-item")];
    expect(items.map((i) => i.textContent)).toEqual(["1 to 4 weeks", "1 to 3 months", "Over 3 months"]);
    items.forEach((item, i) => {
      expect(item).toHaveClass(`planner-wait-${i + 1}`);
      // The swatch is the colour; the words carry the meaning, so screen readers skip it.
      expect(item.querySelector(".planner-key-swatch")).toHaveAttribute("aria-hidden", "true");
    });
    expect(key).toHaveTextContent("Not started for1 to 4 weeks1 to 3 monthsOver 3 months");
  });

  it("shows the key when there are no area tabs", async () => {
    serveList({ areas: [] });
    renderAt("/planner");
    await screen.findByRole("table");
    expect(screen.queryByRole("tablist", { name: "Areas" })).not.toBeInTheDocument();
    expect(keyOf()).toHaveTextContent("Not started for");
    expect(keyOf().querySelectorAll(".planner-key-item")).toHaveLength(3);
  });
});
