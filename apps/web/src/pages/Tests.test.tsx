import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { FocusProvider } from "../lib/filter.js";
import type { ProjectsData, ShapeConversation, SimTestRun, TestCaseRow, TestCaseView, TestsView } from "../types.js";
import { lastResult, runHeadline, TestsPage } from "./Tests.js";

const row = (over: Partial<TestCaseRow>): TestCaseRow => ({
  id: "c1",
  title: "A missed call gets a text",
  caseId: "ST-1",
  status: "ready",
  open: true,
  state: "factory:manual-test",
  execution: { kind: "simulated" },
  simulated: null,
  repo: "acme/api",
  htmlUrl: "https://github.com/acme/api/issues/21",
  epicId: "e9",
  scenario: "9-st-1",
  scenarioPath: "beacon/sim/scenarios/9-st-1.json",
  runnable: true,
  ...over,
});

const projects: ProjectsData = {
  projects: [{ id: "p1", orgId: "o1", name: "Beacon", repos: [{ id: "r1", fullName: "acme/api" }] }],
  unassigned: [],
};

const view: TestsView = {
  project: { id: "p1", name: "Beacon", orgId: "o1" },
  repos: [
    { id: "r1", fullName: "acme/api", stagingBranch: "staging", defaultBranch: "main", sim: { runRepo: "acme/infra", statusContext: null, pack: "beacon/sim/scenarios", workflow: "sim-scenarios.yml", reportArtifact: "sim-scenarios-report" } },
    { id: "r2", fullName: "acme/web", stagingBranch: "staging", defaultBranch: "main", sim: null },
  ],
  epics: [
    {
      id: "e9",
      title: "Missed calls get a text",
      repo: "acme/api",
      htmlUrl: null,
      open: true,
      plan: { path: "openspec/changes/9-missed/system-tests/test-plan.md", merged: true },
      cases: [
        row({ id: "c1", status: "failed", simulated: { run: 41, sha: "abc", runUrl: "https://x/41", result: "failed", failures: [] } }),
        row({ id: "c2", title: "A second call sends no second text", scenario: "9-st-2" }),
        row({ id: "c3", title: "The voicemail greeting plays", execution: { kind: "manual", reason: "real audio" }, scenario: null, scenarioPath: null, runnable: false }),
      ],
    },
    { id: "e3", title: "Leads page", repo: "acme/web", htmlUrl: null, open: false, plan: null, cases: [row({ id: "c4", title: "Leads list today's calls", status: "passed", repo: "acme/web", execution: null, scenario: null, runnable: false })] },
  ],
  simError: null,
  canRun: true,
};

const run = (over: Partial<SimTestRun>): SimTestRun => ({
  id: "run1",
  by: "alice",
  at: new Date().toISOString(),
  scenarios: [{ name: "9-st-2", caseIssueId: "c2", title: "A second call sends no second text" }],
  status: "completed",
  conclusion: "success",
  runUrl: "https://github.com/acme/infra/actions/runs/601",
  results: [{ name: "9-st-2", result: "pass", failures: [] }],
  error: null,
  ...over,
});

afterEach(() => vi.restoreAllMocks());

function show(url: string, answers: Record<string, unknown>) {
  const get = vi.spyOn(api, "get").mockImplementation((async (path: string) => {
    const key = Object.keys(answers).find((k) => path === k || path.startsWith(`${k}?`) || (k.endsWith("*") && path.startsWith(k.slice(0, -1))));
    if (!key) throw new Error(`unexpected GET ${path}`);
    return answers[key];
  }) as never);
  const post = vi.spyOn(api, "post");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <FocusProvider>
          <Routes>
            <Route path="/tests" element={<TestsPage />} />
            <Route path="/tests/:caseId" element={<TestsPage />} />
          </Routes>
        </FocusProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { get, post };
}

const LIST = { "/api/projects": projects, "/api/tests": view, "/api/tests/runs": { runs: [] as SimTestRun[] }, "/api/shape": { conversations: [] } };

describe("the Tests list", () => {
  it("groups every test by its change, with its result and how it runs", async () => {
    show("/tests", LIST);
    const change = await screen.findByRole("region", { name: "Missed calls get a text" });
    expect(within(change).getByRole("link", { name: "A missed call gets a text" })).toHaveAttribute("href", "/tests/c1?project=p1");
    expect(within(change).getAllByText("Simulated")).toHaveLength(2);
    expect(within(change).getByText("By hand")).toBeInTheDocument();
    expect(within(change).getByText("Failed")).toBeInTheDocument();
    expect(within(change).getByText("Last simulated run: failed")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Leads page" })).toBeInTheDocument();
    expect(screen.getByText(/1 passed · 1 failed · 2 ready to run/)).toBeInTheDocument();
    // Names, not numbers.
    expect(screen.queryByText(/ST-1/)).toBeNull();
    expect(screen.queryByText(/#21/)).toBeNull();
  });

  it("filters by words, result and how a test runs", async () => {
    show("/tests", LIST);
    await screen.findByRole("region", { name: "Missed calls get a text" });
    fireEvent.change(screen.getByLabelText("Search tests"), { target: { value: "voicemail" } });
    expect(screen.getByRole("link", { name: "The voicemail greeting plays" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "A missed call gets a text" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Search tests"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Result"), { target: { value: "passed" } });
    expect(screen.getByRole("link", { name: "Leads list today's calls" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Missed calls get a text" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Result"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("How it runs"), { target: { value: "manual" } });
    expect(screen.getByRole("link", { name: "The voicemail greeting plays" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "A second call sends no second text" })).toBeNull();
  });

  it("runs one simulated test, and a selected group; only simulated tests can be picked", async () => {
    const { post } = show("/tests", LIST);
    post.mockResolvedValue({ runs: [run({ status: "queued", results: null })] } as never);
    await screen.findByRole("region", { name: "Missed calls get a text" });
    expect(screen.getByLabelText("Select The voicemail greeting plays")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Run The voicemail greeting plays" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Run A missed call gets a text" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/tests/runs", { projectId: "p1", caseIds: ["c1"] }));

    fireEvent.click(screen.getByRole("tab", { name: /Tests/ }));
    fireEvent.click(await screen.findByLabelText("Select A missed call gets a text"));
    fireEvent.click(screen.getByLabelText("Select A second call sends no second text"));
    const bar = screen.getByRole("region", { name: "Selected tests" });
    expect(within(bar).getByText("2 selected")).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole("button", { name: "Run selected" }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/api/tests/runs", { projectId: "p1", caseIds: ["c1", "c2"] }));
  });

  it("offers no run to someone who cannot start one", async () => {
    show("/tests", { ...LIST, "/api/tests": { ...view, canRun: false } });
    await screen.findByRole("region", { name: "Missed calls get a text" });
    expect(screen.queryByRole("button", { name: /^Run / })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("shows how each run went, scenario by scenario", async () => {
    show("/tests", {
      ...LIST,
      "/api/tests/runs": {
        runs: [
          run({ id: "a", status: "in_progress", results: null }),
          run({ id: "b", results: [{ name: "9-st-2", result: "fail", failures: ["step 2: a second text was sent"] }] }),
          run({ id: "c", status: "completed", conclusion: "failure", results: null, error: "The run ended before it wrote a report. Open the run to see why." }),
        ],
      },
    });
    await screen.findByRole("region", { name: "Missed calls get a text" });
    fireEvent.click(screen.getByRole("tab", { name: "Runs" }));
    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.getByText("1 of 1 failed")).toBeInTheDocument();
    expect(screen.getByText("step 2: a second text was sent")).toBeInTheDocument();
    expect(screen.getByText("No result")).toBeInTheDocument();
    expect(screen.getByText(/ended before it wrote a report/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Open the run" })[0]).toHaveAttribute("href", "https://github.com/acme/infra/actions/runs/601");
  });

  it("asks across the project, and opens Claude's proposed tests as work on the card's button", async () => {
    const proposal = {
      title: "Add tests for repeated missed calls",
      repo: "acme/web",
      change: null,
      cases: [{ title: "Three missed calls send one text", preconditions: null, steps: ["Call three times"], expected: "One text", simulated: true }],
    };
    const conv: ShapeConversation = {
      conversation: { id: "t1", kind: "tests", title: "Tests: Beacon", repoId: "r1", repo: "acme/api", spec: null, specUpdatedAt: null, issueUrl: null, issueId: null },
      messages: [
        { id: "m1", role: "user", body: "What is missing?", bodyHtml: "", mocks: [], attachments: [], createdAt: "" },
        { id: "m2", role: "assistant", body: "x", bodyHtml: "<p>Nothing covers repeated calls.</p>", mocks: [], attachments: [], testsProposal: proposal, status: "done", createdAt: "" },
      ],
    };
    const { post } = show("/tests", {
      ...LIST,
      "/api/shape": { conversations: [{ id: "t1", title: "Tests: Beacon", repo: "acme/api", repoId: "r1", updatedAt: "", hasSpec: false, issueUrl: null }] },
      "/api/shape/t1": conv,
    });
    post.mockResolvedValue({ htmlUrl: "https://github.com/acme/web/issues/80", title: proposal.title } as never);
    await screen.findByRole("region", { name: "Missed calls get a text" });
    fireEvent.click(screen.getByRole("tab", { name: "Ask" }));
    const card = await screen.findByRole("region", { name: "Proposed tests" });
    expect(within(card).getByText(/Three missed calls send one text/)).toBeInTheDocument();
    expect(within(card).getByLabelText("Repository the tests go in")).toHaveValue("r2");
    fireEvent.click(within(card).getByRole("button", { name: "Add these tests" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/shape/t1/tests", { messageId: "m2", repoId: "r2" }));
    expect(await within(card).findByText(/Opened as work/)).toBeInTheDocument();
  });

  it("starts a project-wide talk on the first question", async () => {
    const { post } = show("/tests", LIST);
    post.mockImplementation((async (path: string) => (path === "/api/shape" ? { id: "new1" } : { message: {} })) as never);
    await screen.findByRole("region", { name: "Missed calls get a text" });
    fireEvent.click(screen.getByRole("tab", { name: "Ask" }));
    fireEvent.click(screen.getByRole("button", { name: "Which scenarios are missing?" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/shape", { kind: "tests", projectId: "p1" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/shape/new1/messages", { text: "Which scenarios are missing?", attachmentIds: [] }));
  });
});

describe("one test", () => {
  const one: TestCaseView = {
    project: view.project,
    epic: { id: "e9", title: "Missed calls get a text", htmlUrl: null, plan: { path: "openspec/changes/9-missed/system-tests/test-plan.md", merged: true } },
    case: view.epics[0]!.cases[0]!,
    bodyHtml: "<p>See the plan.</p>",
    history: [{ author: "factory-bot", isAgent: true, at: new Date().toISOString(), htmlUrl: "", bodyHtml: "<p>Failed in the simulated environment</p>" }],
    scenario: { name: "9-st-1", path: "beacon/sim/scenarios/9-st-1.json", ref: "staging", content: '{"name":"9-st-1","covers":["acme/api#9 ST-1"]}' },
    canRun: true,
    runs: [run({ scenarios: [{ name: "9-st-1", caseIssueId: "c1", title: "A missed call gets a text" }], results: [{ name: "9-st-1", result: "pass", failures: [] }] })],
  };
  const plan = {
    path: one.epic.plan!.path,
    markdown: "# Plan\n\n## Test cases\n\n### ST-1: A missed call gets a text\n- `Preconditions:` A lead with a phone\n- `Steps:`\n  1. Call the number\n  2. Do not answer\n- `Expected:` A text arrives within a minute\n",
  };

  it("shows the steps from the plan, the scenario, its runs and history, and asks about it", async () => {
    const { post } = show("/tests/c1", {
      "/api/tests/cases/c1": one,
      "/api/epics/e9/artifact": plan,
      "/api/tests": view,
      "/api/shape": { conversations: [] },
      "/api/projects": projects,
    });
    post.mockResolvedValue({ runs: [] } as never);
    expect(await screen.findByRole("heading", { level: 1, name: "A missed call gets a text" })).toBeInTheDocument();
    expect(await screen.findByText("Call the number")).toBeInTheDocument();
    expect(screen.getByText("A text arrives within a minute")).toBeInTheDocument();
    expect(screen.getByText("beacon/sim/scenarios/9-st-1.json")).toBeInTheDocument();
    expect(screen.getByText(/"covers": \[/)).toBeInTheDocument();
    expect(screen.getByText("Failed in the simulated environment")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Runs from Compass" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tests" })).toHaveAttribute("href", "/tests?project=p1");
    fireEvent.click(screen.getByRole("button", { name: "Run in the simulated environment" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/tests/runs", { projectId: "p1", caseIds: ["c1"] }));
    expect(screen.getByRole("button", { name: "What does this test check?" })).toBeInTheDocument();
  });
});

describe("result words", () => {
  it("prefers a run started here over the factory's last simulated run", () => {
    const c = view.epics[0]!.cases[0]!;
    expect(lastResult(c, [])).toMatchObject({ text: "Last simulated run: failed", failed: true });
    expect(lastResult(c, [run({ scenarios: [{ name: "9-st-1", caseIssueId: "c1", title: null }], results: [{ name: "9-st-1", result: "pass", failures: [] }] })])).toMatchObject({
      text: "Passed in your last run",
      failed: false,
    });
    expect(lastResult(c, [run({ status: "queued", results: null, scenarios: [{ name: "9-st-1", caseIssueId: "c1", title: null }] })])?.text).toBe("Waiting to run");
    expect(runHeadline(run({ status: "dispatched", results: null })).text).toBe("Starting");
    expect(runHeadline(run({})).text).toBe("Passed");
  });
});
