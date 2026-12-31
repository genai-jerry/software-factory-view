import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlannerComment, PlannerItem, PlannerListPage, PlannerRow } from "../types.js";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() },
}));
const { api, ApiError } = await import("../api.js");
const { PlannerPage } = await import("./Planner.js");
const { formatReportedOn } = await import("../lib/planner.js");

/**
 * Planner page (epic #210, task 4). Pinned: the list is grouped by project and
 * then area with each item's title, kind, reported by, reported date, priority
 * and status; closed items are hidden until the status filter asks for them;
 * the sort controls ask the API for the chosen order.
 *
 * Task 5 adds the writing controls: hidden from a viewer, shown to a member
 * (without Delete) and to an admin (with Delete). An empty title or an empty
 * comment never reaches the API; a status change shows its log line.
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

/** The flat page the API answers (epic #252, Task 1); no status = every status but Closed. */
function listFor(statuses: string[], role = "member"): PlannerListPage {
  const all = [open, query, loose, closed];
  const shown = all.filter((i) => (statuses.length === 0 ? i.status !== "closed" : statuses.includes(i.status)));
  const rows: PlannerRow[] = shown.map((i) => ({ ...i, commentLines: 0, latestComment: null }));
  return { orgs: [{ id: "o1", role }], rows, total: rows.length, page: 1, pageSize: 50, areas: [], reporters: [] };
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
    if (url.pathname === "/api/planner") return listFor(url.searchParams.getAll("status"), role);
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
    expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/planner?page=1");

    await userEvent.selectOptions(screen.getByLabelText("Status filter"), "closed");
    expect(await screen.findByText("Discrepancy in call status marking")).toBeInTheDocument();
    expect(screen.queryByText("Not Interested prospect being called")).not.toBeInTheDocument();
    expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/planner?page=1&status=closed");
  });

  it("sorts the page by the chosen tab without sending a sort to the API", async () => {
    const urgent = item({ id: "i5", title: "Urgent and older", priority: "urgent", reportedOn: "2026-11-01" });
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") {
        const l = listFor([], role);
        l.rows.push({ ...urgent, commentLines: 0, latestComment: null });
        return l;
      }
      return {};
    });
    renderAt("/planner");
    await screen.findByText("Urgent and older");
    const main = () => within(screen.getByRole("region", { name: "Beacon" })).getAllByRole("link").map((l) => l.textContent ?? "");
    // Priority (the default): Urgent before High.
    expect(main()[0]).toContain("Urgent and older");
    await userEvent.click(screen.getByRole("tab", { name: "Reported date" }));
    expect(screen.getByRole("tab", { name: "Reported date" })).toHaveAttribute("aria-selected", "true");
    // Newest reported first.
    expect(main()[0]).toContain("Not Interested prospect being called");
    for (const [path] of vi.mocked(api.get).mock.calls) expect(String(path)).not.toContain("sort=");
  });

  it("asks for every status when the filter picks All", async () => {
    renderAt("/planner");
    await screen.findByText("Not Interested prospect being called");
    await userEvent.selectOptions(screen.getByLabelText("Status filter"), "all");
    expect(await screen.findByText("Discrepancy in call status marking")).toBeInTheDocument();
    expect(vi.mocked(api.get)).toHaveBeenCalledWith(
      "/api/planner?page=1&status=new&status=shaping&status=in_progress&status=needs_confirmation&status=closed",
    );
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

  it("gives a member add, edit, comment and status, but no Delete", async () => {
    renderAt("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: "Not Interested prospect being called" });
    expect(await within(sheet).findByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Item status")).toHaveValue("new");
    // QA (task 5): spec "Manual override" — any of the five statuses can be set by hand.
    const statuses = within(within(sheet).getByLabelText("Item status")).getAllByRole("option").map((o) => (o as HTMLOptionElement).value);
    expect(statuses.sort()).toEqual(["closed", "in_progress", "needs_confirmation", "new", "shaping"]);
    expect(within(sheet).getByLabelText("Comment")).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add item" })).toBeInTheDocument();
  });

  it("adds a bug, and says the title is required without calling the API", async () => {
    vi.mocked(api.post).mockResolvedValue({ item: open });
    renderAt("/planner");
    await screen.findByText("Not Interested prospect being called");
    await userEvent.click(screen.getByRole("button", { name: "Add item" }));
    const sheet = await screen.findByRole("dialog", { name: "Add item" });

    await userEvent.click(within(sheet).getByRole("button", { name: "Add item" }));
    expect(within(sheet).getByRole("alert")).toHaveTextContent("The title is required.");
    expect(api.post).not.toHaveBeenCalled();

    await userEvent.type(within(sheet).getByLabelText("Title"), "  Call back time is ignored ");
    await userEvent.selectOptions(within(sheet).getByLabelText("Kind"), "bug");
    await userEvent.selectOptions(within(sheet).getByLabelText("Priority"), "high");
    await userEvent.type(within(sheet).getByLabelText("Area"), "Main");
    await userEvent.click(within(sheet).getByRole("button", { name: "Add item" }));
    expect(api.post).toHaveBeenCalledWith("/api/planner", {
      title: "Call back time is ignored",
      kind: "bug",
      priority: "high",
      area: "Main",
      orgId: "o1",
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add item" })).not.toBeInTheDocument());
  });

  it("shows the API's message when it refuses an add", async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiError(400, "the title is required"));
    renderAt("/planner");
    await screen.findByText("Not Interested prospect being called");
    await userEvent.click(screen.getByRole("button", { name: "Add item" }));
    const sheet = await screen.findByRole("dialog", { name: "Add item" });
    await userEvent.type(within(sheet).getByLabelText("Title"), "x");
    await userEvent.click(within(sheet).getByRole("button", { name: "Add item" }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("The title is required.");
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
      projectId: "p1",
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

  it("says how to find closed items when nothing is open", async () => {
    vi.mocked(api.get).mockImplementation(async () => ({ ...listFor([]), rows: [], total: 0 }));
    renderAt("/planner");
    expect(await screen.findByText(/No open items/)).toBeInTheDocument();
  });
});

/**
 * Import screen (task 10, design "Task 10"). Pinned: only admins and owners see
 * the control; the report shows what was added, skipped and read differently;
 * a missing "Reported Issue" column shows the API's message; the list
 * refreshes with the imported items beside the existing ones.
 */
describe("Planner import screen", () => {
  const sheetCsv = "I No,Reported Issue,Reported By,Reported Date,Priority,Status,Comments\n20,Discrepancy in call status marking,Internal,16-Nov-2026,High,Closed,\n";

  async function openImport() {
    renderAt("/planner");
    await userEvent.click(await screen.findByRole("button", { name: "Import from sheet" }));
    return screen.getByRole("dialog", { name: "Import from sheet" });
  }

  async function fillAndImport(sheet: HTMLElement, csv = sheetCsv) {
    await userEvent.upload(within(sheet).getByLabelText("CSV file"), new File([csv], "Main.csv", { type: "text/csv" }));
    await userEvent.selectOptions(within(sheet).getByLabelText("Project"), "p1");
    await userEvent.type(within(sheet).getByLabelText("Area"), "Main");
    await userEvent.selectOptions(within(sheet).getByLabelText("Kind for rows without one"), "bug");
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
  }

  it.each(["member", "viewer"])("is hidden from a %s", async (r) => {
    role = r;
    renderAt("/planner");
    await screen.findByRole("region", { name: "Beacon" });
    expect(screen.queryByRole("button", { name: "Import from sheet" })).not.toBeInTheDocument();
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
    expect(api.post).toHaveBeenCalledWith("/api/planner/import", { csv: sheetCsv, area: "Main", kind: "bug", projectId: "p1" });
    expect(await within(sheet).findByText("Added 5 items.")).toBeInTheDocument();
    const skipped = within(sheet).getByRole("list", { name: "Rows skipped" });
    expect(skipped).toHaveTextContent("Row 7: no title");
    expect(skipped).toHaveTextContent('Row 9: unreadable date "32-Nov-2026"');
    expect(within(sheet).getByRole("list", { name: "Rows read differently" })).toHaveTextContent('Row 4: status "Parked" read as New');
    // The whole-file line (epic 252, Done read as Closed) shows once.
    expect(within(sheet).getByRole("list", { name: "Import summary" })).toHaveTextContent('2 rows with status "Done" were read as Closed');
  });

  it("imports into the admin's organisation when no project is chosen", async () => {
    role = "admin";
    vi.mocked(api.post).mockResolvedValue({ added: 1, skipped: [], notes: [] });
    renderAt("/planner");
    await userEvent.click(await screen.findByRole("button", { name: "Import from sheet" }));
    const sheet = screen.getByRole("dialog", { name: "Import from sheet" });
    await userEvent.upload(within(sheet).getByLabelText("CSV file"), new File([sheetCsv], "Main.csv", { type: "text/csv" }));
    await userEvent.type(within(sheet).getByLabelText("Area"), "Queries");
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
    expect(api.post).toHaveBeenCalledWith("/api/planner/import", { csv: sheetCsv, area: "Queries", kind: "idea", orgId: "o1" });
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

  it("refreshes the list with the imported items beside the existing ones", async () => {
    role = "admin";
    const imported = item({ id: "i9", title: "Discrepancy in call status marking", status: "new", reportedBy: "Internal", sheetNumber: "20" });
    let done = false;
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/planner") {
        const l = listFor([], role);
        if (done) l.rows.push({ ...imported, commentLines: 0, latestComment: null });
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
    const beacon = screen.getByRole("region", { name: "Beacon" });
    expect(await within(beacon).findByRole("link", { name: /Discrepancy in call status marking/ })).toBeInTheDocument();
    expect(within(beacon).getByRole("link", { name: /Not Interested prospect being called/ })).toBeInTheDocument();
  });
});

/**
 * Task 8: "Shape this" on an idea or a query, "Investigate this" on a bug,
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
      { id: "r5", fullName: "acme/loose-tool", projectId: null, projectName: null, factoryEnabled: true },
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

  it("offers Investigate this on a bug and Shape this on an idea or a query", async () => {
    serve(open);
    const { unmount } = renderWithShape("/planner/i1");
    const sheet = await screen.findByRole("dialog", { name: open.title });
    expect(await within(sheet).findByRole("button", { name: "Investigate this" })).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Shape this" })).not.toBeInTheDocument();
    unmount();

    for (const it of [loose, query]) {
      serve(it);
      const r = renderWithShape(`/planner/${it.id}`);
      const s = await screen.findByRole("dialog", { name: it.title });
      expect(await within(s).findByRole("button", { name: "Shape this" })).toBeInTheDocument();
      expect(within(s).queryByRole("button", { name: "Investigate this" })).not.toBeInTheDocument();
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
    expect(api.post).toHaveBeenCalledWith("/api/shape", { plannerItemId: "i1", repoId: "r2" });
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
    expect(api.post).toHaveBeenLastCalledWith("/api/shape", { plannerItemId: "i3", repoId: "r9" });

    await userEvent.click(within(sheet).getByRole("button", { name: "Start a new one" }));
    expect(api.post).toHaveBeenLastCalledWith("/api/shape", { plannerItemId: "i3", repoId: "r9", replace: true });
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
