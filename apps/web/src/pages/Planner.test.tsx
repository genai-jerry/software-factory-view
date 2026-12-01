import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlannerItem, PlannerList } from "../types.js";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
const { api } = await import("../api.js");
const { PlannerPage } = await import("./Planner.js");
const { formatReportedOn } = await import("../lib/planner.js");

/**
 * Planner page (epic #210, task 4). Pinned: the list is grouped by project and
 * then area with each item's title, kind, reported by, reported date, priority
 * and status; closed items are hidden until the status filter asks for them;
 * the sort controls ask the API for the chosen order; and the page carries no
 * write control — a viewer and a member see the same page in this task.
 */

function item(over: Partial<PlannerItem>): PlannerItem {
  return {
    id: "i1",
    orgId: "o1",
    projectId: "p1",
    projectName: "Beacon",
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
const loose = item({ id: "i3", title: "Dark theme for the leads page", kind: "idea", priority: "medium", projectId: null, projectName: null, area: "" });
const closed = item({ id: "i4", title: "Discrepancy in call status marking", status: "closed", reportedBy: "Internal" });

function listFor(status: string, role = "member"): PlannerList {
  const all = [open, query, loose, closed];
  const shown = all.filter((i) => (status === "open" ? i.status !== "closed" : status === "all" ? true : i.status === status));
  const groups: PlannerList["groups"] = [];
  for (const i of shown) {
    let g = groups.find((x) => x.projectId === i.projectId);
    if (!g) groups.push((g = { projectId: i.projectId, projectName: i.projectName, areas: [] }));
    let a = g.areas.find((x) => x.area === i.area);
    if (!a) g.areas.push((a = { area: i.area, items: [] }));
    a.items.push(i);
  }
  return { orgs: [{ id: "o1", role }], groups };
}

let role = "member";

beforeEach(() => {
  role = "member";
  vi.mocked(api.get).mockReset();
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    const url = new URL(path, "http://x");
    if (url.pathname === "/api/planner") return listFor(url.searchParams.get("status") ?? "open", role);
    if (url.pathname === "/api/planner/i1") return { item: open, comments: [], role };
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
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Planner page", () => {
  it("lists the items grouped by project then area, with every column the spec names", async () => {
    renderAt("/planner");
    const beacon = await screen.findByRole("region", { name: "Beacon" });
    expect(within(beacon).getByRole("heading", { level: 3, name: "Main" })).toBeInTheDocument();
    expect(within(beacon).getByRole("heading", { level: 3, name: "Queries" })).toBeInTheDocument();
    const row = within(beacon).getByRole("link", { name: /Not Interested prospect being called/ });
    expect(row).toHaveTextContent("Bug");
    expect(row).toHaveTextContent("High");
    expect(row).toHaveTextContent("New");
    expect(row).toHaveTextContent("Uability");
    expect(row).toHaveTextContent("16 Nov 2026");
    expect(within(beacon).getByRole("link", { name: /Which leads count as booked/ })).toHaveTextContent("In progress");

    const none = screen.getByRole("region", { name: "No project" });
    expect(within(none).getByRole("heading", { level: 3, name: "No area" })).toBeInTheDocument();
    expect(within(none).getByText("Dark theme for the leads page")).toBeInTheDocument();
  });

  it("hides closed items by default and shows them when the filter picks Closed", async () => {
    renderAt("/planner");
    await screen.findByText("Not Interested prospect being called");
    expect(screen.queryByText("Discrepancy in call status marking")).not.toBeInTheDocument();
    expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/planner?status=open&sort=priority");

    await userEvent.selectOptions(screen.getByLabelText("Status filter"), "closed");
    expect(await screen.findByText("Discrepancy in call status marking")).toBeInTheDocument();
    expect(screen.queryByText("Not Interested prospect being called")).not.toBeInTheDocument();
    expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/planner?status=closed&sort=priority");
  });

  it("asks the API for the chosen sort", async () => {
    renderAt("/planner");
    await screen.findByText("Not Interested prospect being called");
    await userEvent.click(screen.getByRole("tab", { name: "Reported date" }));
    expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/planner?status=open&sort=reported");
    expect(screen.getByRole("tab", { name: "Reported date" })).toHaveAttribute("aria-selected", "true");
  });

  it.each(["member", "viewer"])("shows a %s no write controls", async (r) => {
    role = r;
    renderAt("/planner");
    await screen.findByText("Not Interested prospect being called");
    for (const name of [/add/i, /edit/i, /delete/i, /comment/i]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("opens an item over the list, read-only", async () => {
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    expect(await within(sheet).findByText("Uability")).toBeInTheDocument();
    expect(within(sheet).getByText("Beacon")).toBeInTheDocument();
    expect(within(sheet).getByText("No comments yet.")).toBeInTheDocument();
    expect(within(sheet).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close"]);
  });

  it("says how to find closed items when nothing is open", async () => {
    vi.mocked(api.get).mockImplementation(async () => ({ orgs: [{ id: "o1", role: "member" }], groups: [] }));
    renderAt("/planner");
    expect(await screen.findByText(/No open items/)).toBeInTheDocument();
  });
});

describe("formatReportedOn", () => {
  it("reads the calendar date without a time zone shift", () => {
    expect(formatReportedOn("2026-11-16")).toBe("16 Nov 2026");
    expect(formatReportedOn("2026-01-01")).toBe("1 Jan 2026");
    expect(formatReportedOn("not a date")).toBe("not a date");
  });
});
