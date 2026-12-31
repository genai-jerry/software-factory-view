import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EpicWorkspace, Me } from "../types.js";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: { get: vi.fn(), post: vi.fn(), del: vi.fn() },
}));

const { api } = await import("../api.js");
const { WorkItemPage } = await import("./WorkItem.js");

/**
 * The work item page at Test (redesign board 7): the cases a person runs,
 * each with its steps from the plan and Pass/Fail that posts the verdict.
 */

const me: Me = { login: "sowmya", name: "Sowmya", avatarUrl: null, orgs: [] };

function renderItem(path = "/work/e35") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/work/:id" element={<WorkItemPage me={me} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const nextStep: EpicWorkspace["epic"]["nextStep"] = { who: "the testers", how: "run the case", startRole: null, startLabel: null, waitsOnPerson: true, automatic: false };

function task(over: Partial<EpicWorkspace["tasks"][number]>): EpicWorkspace["tasks"][number] {
  return {
    id: "t",
    number: 0,
    title: "",
    kind: "task",
    caseId: null,
    state: "factory:on-epic",
    open: true,
    htmlUrl: "https://github.com/x",
    blockedBy: [],
    blocks: [],
    nextStep,
    startStatus: "none",
    approvable: false,
    ...over,
  };
}

const epic: EpicWorkspace = {
  epic: {
    id: "e35",
    number: 35,
    title: "Show day-wise calling performance in the leads page",
    bodyHtml: "",
    state: "factory:design-approved",
    open: true,
    author: "genai-jerry",
    htmlUrl: "https://github.com/genai-jerry/beacon-api/issues/35",
    labels: ["factory:design-approved"],
    status: null,
    nextStep,
  },
  repo: { id: "r", fullName: "genai-jerry/beacon-api", defaultBranch: "main" },
  pipeline: [],
  gate: null,
  expedite: { on: true, available: true, dormant: false, reason: null, lastFlip: null },
  startGate: { approvers: [], amApprover: true },
  tasks: [
    task({ id: "k1", number: 62, title: "task(35): compute counts", state: "factory:on-epic" }),
    task({ id: "c1", number: 66, title: "test(35): ST-1 A lead's CRM calling status reaches the leads page", kind: "test", caseId: "ST-1", state: "factory:manual-test" }),
    task({ id: "c2", number: 67, title: "test(35): ST-2 A lead with no CRM calling status shows a placeholder", kind: "test", caseId: "ST-2", state: "factory:test-passed", open: false }),
    task({ id: "c4", number: 69, title: "test(35): ST-4 A status older than a day is greyed", kind: "test", caseId: "ST-4", state: "factory:test-skipped", open: false }),
    task({
      id: "c3",
      number: 68,
      title: "test(35): ST-3 A calling status changed in the CRM follows through",
      kind: "test",
      caseId: "ST-3",
      state: "factory:on-epic",
      blockedBy: [{ id: "k9", number: 25, title: "task(35): show status", state: "factory:ready", open: true, htmlUrl: "" }],
    }),
  ],
  rollup: { total: 1, ready: 0, inReview: 0, inTest: 0, shipping: 1, done: 0, blocked: 0, waiting: 0, inFlight: 1 },
  blockedSubIssues: [],
  change: { id: "ch", slug: "35-daywise", status: "open" },
  artifacts: [],
  threads: [],
  bugs: { enabled: true, rows: [], report: { offered: true, reason: null } },
  systemTests: {
    enabled: true,
    mode: "gate",
    planned: true,
    plan: { path: "openspec/changes/35-daywise/system-tests/test-plan.md", merged: true },
    planTests: { offered: false, reason: null },
  },
  freshness: { lastSyncedAt: null, stale: false },
  orchestrator: { engine: "software-factory", githubActionsEnabled: false, canStart: false },
};

const PLAN = `# Plan

## Environment

Run both repos on the local stack.

| Needs | Detail |
|---|---|
| Auth | \`AUTH_ENABLED=true\` |

## Test cases

### ST-1: A lead's CRM calling status reaches the leads page

- \`Steps:\`
  1. Open \`/leads\` in beacon-web.
  2. Find the three leads.
- \`Expected:\` each row shows its CRM status.
`;

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/api/epics/e35") return epic;
    if (path.startsWith("/api/epics/e35/artifact")) return { path: "", ref: "proposed", sha: "s", markdown: PLAN, html: "", otherSha: null };
    if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
    if (path.startsWith("/api/setup/status")) return {};
    if (path.startsWith("/api/threads")) return { threads: [] };
    return {};
  });
});

describe("WorkItemPage waiting on the factory", () => {
  const atIntake = (over: Partial<EpicWorkspace["epic"]>): EpicWorkspace => ({
    ...epic,
    epic: { ...epic.epic, state: "factory:intake", labels: ["factory:intake"], ...over },
    tasks: [],
    rollup: { total: 0, ready: 0, inReview: 0, inTest: 0, shipping: 0, done: 0, blocked: 0, waiting: 0, inFlight: 0 },
    change: null,
  });

  it("says nothing has started when the item has sat at intake with no run, and starts it on request", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/e35") return atIntake({ inStateSince: new Date(Date.now() - 17 * 60_000).toISOString(), running: null });
      if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ role: "intake" });
    renderItem();
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent("Nothing has started on this in 17 minutes.");
    expect(screen.getByText("Waiting for the factory to write the plan. You will be asked to approve it.")).toBeInTheDocument();
    await userEvent.click(within(banner).getByRole("button", { name: "Start it" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/epics/e35/start"));
    expect(await screen.findByText(/Started\. The factory is on it/)).toBeInTheDocument();
  });

  it("says a fast-track run ran out of time, and tries again on request", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/e35") return atIntake({ state: "factory:fast-track", labels: ["factory:fast-track"], running: null });
      if (path === "/api/epics/e35/failed-run") {
        return { failed: { runId: "r9", outOfTime: true, finishedAt: new Date(Date.now() - 3 * 3600_000).toISOString(), retrying: true, pullUrl: null } };
      }
      if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ role: "fasttrack" });
    renderItem();
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent("The last run ran out of time 3 hours ago. The factory tries again by itself.");
    expect(within(banner).getByRole("link", { name: "See the run" })).toHaveAttribute("href", "/runs/r9");
    await userEvent.click(within(banner).getByRole("button", { name: "Try again now" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/epics/e35/start"));
    expect(await screen.findByText(/Started\. The factory is on it/)).toBeInTheDocument();
  });

  it("stays quiet while a run is live, and says the plan is being written now", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/e35") return atIntake({ inStateSince: new Date(Date.now() - 40 * 60_000).toISOString(), running: { role: "intake", runId: "r1" } });
      if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      return {};
    });
    renderItem();
    expect(await screen.findByText("The plan is being written now. You will be asked to approve it.")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("stays quiet when the item only just arrived", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/e35") return atIntake({ inStateSince: new Date(Date.now() - 2 * 60_000).toISOString(), running: null });
      if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      return {};
    });
    renderItem();
    await screen.findByText("Waiting for the factory to write the plan. You will be asked to approve it.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("WorkItemPage at Test", () => {
  it("puts the item at Test and lists the cases with their standing", async () => {
    renderItem();
    await screen.findByRole("heading", { name: /Test cases/ });
    expect(screen.getByRole("navigation", { name: "Stage" }).querySelector(".wi-stage.now")).toHaveTextContent("Test");
    // A skipped case is done but never counted as passed.
    expect(screen.getByText("1 of 4 passed · 1 skipped")).toBeInTheDocument();
    expect(screen.getByText("1 to run · 1 not ready")).toBeInTheDocument();
    const st1 = screen.getByRole("article", { name: /^ST-1:/ });
    expect(within(st1).getByText("Run it")).toBeInTheDocument();
    // Steps come from the plan (a second read) and are open on a runnable case.
    expect(await within(st1).findByText("Open /leads in beacon-web.")).toBeInTheDocument();
    expect(within(st1).getByText(/each row shows its CRM status/)).toBeInTheDocument();
    // A case that waits on a task says which.
    expect(within(screen.getByRole("article", { name: /^ST-3:/ })).getByText("After show status is built.")).toBeInTheDocument();
    // The environment comes from the plan.
    expect(screen.getByText("Run both repos on the local stack.")).toBeInTheDocument();
    expect(screen.getByText("AUTH_ENABLED=true")).toBeInTheDocument();
    // Passed and skipped cases are folded away together.
    await userEvent.click(screen.getByRole("button", { name: "Show the 2 passed and skipped tests" }));
    expect(within(screen.getByRole("article", { name: /^ST-4:/ })).getByText("Skipped · not run")).toBeInTheDocument();
  });

  it("skips the open cases by asking the factory on the epic", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    renderItem();
    await screen.findByRole("heading", { name: /Test cases/ });
    await userEvent.click(screen.getByRole("button", { name: "Skip the tests" }));
    expect(screen.getByText(/Close every open case \(2\) as skipped\. Bugs already raised stay open\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip them" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/e35/reply", { body: "Skip tests" }));
    expect(await screen.findByText(/The factory is closing the open cases as skipped/)).toBeInTheDocument();
  });

  it("records a pass from the case", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    renderItem();
    const st1 = await screen.findByRole("article", { name: /^ST-1:/ });
    await userEvent.click(within(st1).getByRole("button", { name: "Pass" }));
    await userEvent.click(within(st1).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/c1/test-verdict", { verdict: "passed", evidence: undefined }));
  });
});

describe("WorkItemPage at Test with cases that run on staging", () => {
  const staging = (state: string, tasks: EpicWorkspace["tasks"]): EpicWorkspace => ({
    ...epic,
    epic: { ...epic.epic, state, labels: [state] },
    tasks,
    rollup: { ...epic.rollup, total: tasks.filter((t) => t.kind !== "test").length },
    systemTests: { ...epic.systemTests, runOn: "staging" },
  });
  const pending = [
    task({ id: "c1", number: 66, title: "test(35): ST-1 A lead's status reaches the page", kind: "test", caseId: "ST-1", state: null }),
    task({ id: "c2", number: 67, title: "test(35): ST-2 A placeholder", kind: "test", caseId: "ST-2", state: null }),
  ];

  it("says the tests wait for staging, and offers the staging release at gate GS", async () => {
    const data = staging("factory:epic-ready", [task({ id: "k1", number: 62, title: "task(35): compute counts", state: "factory:on-epic" }), ...pending]);
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/e35") return data;
      if (path.startsWith("/api/epics/e35/artifact")) return { path: "", ref: "proposed", sha: "s", markdown: PLAN, html: "", otherSha: null };
      if (path === "/api/epics/e35/gate")
        return { gate: "staging", label: "GS", state: "factory:epic-ready", amApprover: true, approvers: [], approversFrom: null, commentApprovable: true, assembly: null, documentPrs: [], releasePrs: [], artifacts: [], currentSha: null, changedSinceLastView: false, lastViewedSha: null, openQuestions: [] };
      if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      if (path.startsWith("/api/threads")) return { threads: [] };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    // The epic's label puts it at Release; the reader who opens the Test
    // stage from the rail still has to be told, so the board is rendered directly.
    const { TestBoard } = await import("./WorkItem.js");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TestBoard data={data} cases={pending} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("You need to: release it to staging, or hold it.")).toBeInTheDocument();
    expect(screen.getByText("You need to: release the item to staging, above. The tests run there.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Release to staging" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/epics/e35/gate/approve", { acknowledgeOpenQuestions: false }));
  });

  it("says what still has to happen before the staging release when the build is not finished", async () => {
    const data = staging("factory:design-approved", [
      task({ id: "k1", number: 62, title: "task(35): compute counts", state: "factory:ready-to-ship" }),
      task({ id: "k2", number: 63, title: "task(35): show counts", state: null }),
      ...pending,
    ]);
    const { TestBoard } = await import("./WorkItem.js");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TestBoard data={data} cases={pending} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("heading", { name: "Staging first" })).toBeInTheDocument();
    expect(screen.getByText(/1 task is still to build and 1 task waits for a merge onto the item's branch\. The Build stage has the buttons\./)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Waiting for staging" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Release to staging" })).toBeNull();
  });
});

describe("WorkItemPage on one test case", () => {
  it("shows the case's steps and takes the verdict, naming its epic", async () => {
    const caseIssue: EpicWorkspace = {
      ...epic,
      epic: { ...epic.epic, id: "c12", number: 55, title: "test(35): ST-1 A lead's CRM calling status reaches the leads page", state: "factory:manual-test" },
      tasks: [],
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/c12") return caseIssue;
      if (path === "/api/board") return { columns: [], cards: [{ epicId: "e35", number: 35, repo: epic.repo.fullName, title: "Day-wise calling performance" }] };
      if (path === "/api/epics/e35") return epic;
      if (path.startsWith("/api/epics/e35/artifact")) return { path: "", ref: "proposed", sha: "s", markdown: PLAN, html: "", otherSha: null };
      if (path.includes("/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/work/c12"]}>
          <Routes>
            <Route path="/work/:id" element={<WorkItemPage me={me} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Run this test" })).toBeInTheDocument();
    expect(screen.queryByText(/test\(35\)/)).toBeNull();
    expect(await screen.findByRole("link", { name: /All the tests for Day-wise calling performance/ })).toBeInTheDocument();
    const st1 = await screen.findByRole("article", { name: /^ST-1:/ });
    await waitFor(() => expect(within(st1).getByText(/each row shows its CRM status/)).toBeInTheDocument());
    await userEvent.click(within(st1).getByRole("button", { name: "Pass" }));
    await userEvent.click(within(st1).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/c12/test-verdict", { verdict: "passed", evidence: undefined }));
  });
});

describe("Discuss in Shape", () => {
  it("opens the epic's existing Shape conversation, or starts one", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/e35") return epic;
      if (path.startsWith("/api/epics/e35/artifact")) return { path: "", ref: "proposed", sha: "s", markdown: PLAN, html: "", otherSha: null };
      if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      if (path === "/api/shape?epicId=e35") return { conversations: [] };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ id: "c35" });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/work/e35"]}>
          <Routes>
            <Route path="/work/:id" element={<WorkItemPage me={me} />} />
            <Route path="/shape/:id" element={<p>Shape page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Discuss in Shape" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape", { epicId: "e35" }));
    expect(await screen.findByText("Shape page")).toBeInTheDocument();
  });
});

describe("WorkItemPage: reading a finished stage", () => {
  const atRelease: EpicWorkspace = { ...epic, epic: { ...epic.epic, state: "factory:epic-ready", labels: ["factory:epic-ready"] } };
  beforeEach(() => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/e35") return atRelease;
      if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      if (path.startsWith("/api/epics/e35/timeline")) return { events: [] };
      return {};
    });
  });

  it("links the finished stages, not the ones ahead", async () => {
    renderItem();
    const rail = await screen.findByRole("navigation", { name: "Stage" });
    expect(within(rail).getByRole("link", { name: /Clarify/ })).toHaveAttribute("href", "/work/e35?stage=clarify");
    expect(within(rail).getByRole("link", { name: /Design/ })).toHaveAttribute("href", "/work/e35?stage=design");
    expect(within(rail).getByRole("link", { name: /Release/ })).toHaveAttribute("aria-current", "step");
  });

  it("shows what was done at Clarify, marked done, with no approve button", async () => {
    renderItem("/work/e35?stage=clarify");
    expect(await screen.findByText(/You are reading what was done at/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Decided" })).toBeInTheDocument();
    expect(screen.getByText(/The plan was approved, and the factory moved on/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve the plan" })).toBeNull();
    expect(screen.getByRole("link", { name: "Back to Release" })).toBeInTheDocument();
  });

  it("ignores a stage the item has not reached", async () => {
    const atDesign: EpicWorkspace = { ...epic, epic: { ...epic.epic, state: "factory:spec-approved", labels: [] }, tasks: [] };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/epics/e35") return atDesign;
      if (path.startsWith("/api/epics/e35/qa")) return { enabled: false, provider: null, model: null, budget: null, conversations: [] };
      return {};
    });
    renderItem("/work/e35?stage=release");
    await screen.findByRole("navigation", { name: "Stage" });
    expect(screen.queryByText(/You are reading what was done at/)).toBeNull();
  });
});

