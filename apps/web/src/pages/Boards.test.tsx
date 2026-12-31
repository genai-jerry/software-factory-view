import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EpicWorkspace, GatePanelData, PrSummary } from "../types.js";
import { forgetStartPresses } from "../components/NextStep.js";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: { get: vi.fn(), post: vi.fn(), del: vi.fn() },
}));

const { api, ApiError } = await import("../api.js");
const { ReleaseBoard } = await import("./ReleaseBoard.js");
const { BuildBoard, taskWord } = await import("./BuildBoard.js");
const { EpicQuestions } = await import("../components/EpicQuestions.js");

/**
 * Release (board 8) and Build (board 6). Two things are pinned: shipping
 * merges the promotion PRs in order and stops at the first refusal, saying
 * what was and was not merged; and a stopped builder's question is answered
 * from the board.
 */

function renderIn(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const nextStep: EpicWorkspace["epic"]["nextStep"] = { who: "", how: "", startRole: null, startLabel: null, waitsOnPerson: false, automatic: false };

function task(over: Partial<EpicWorkspace["tasks"][number]>): EpicWorkspace["tasks"][number] {
  return { id: "t", number: 0, title: "", kind: "task", caseId: null, state: "factory:on-epic", open: true, htmlUrl: "", blockedBy: [], blocks: [], nextStep, startStatus: "none", approvable: false, ...over };
}

function epic(over: Partial<EpicWorkspace["epic"]>, tasks: EpicWorkspace["tasks"] = []): EpicWorkspace {
  return {
    epic: { id: "e1", number: 40, title: "WhatsApp link previews", bodyHtml: "<p>Links get a preview card.</p>", state: "factory:in-staging", open: true, author: "jerry", htmlUrl: "", labels: [], status: null, nextStep, ...over },
    repo: { id: "r", fullName: "genai-jerry/beacon-whatsapp", defaultBranch: "main" },
    pipeline: [],
    gate: null,
    expedite: { on: false, available: true, dormant: false, reason: null, lastFlip: null },
    startGate: { approvers: [], amApprover: true },
    tasks,
    rollup: { total: 3, ready: 0, inReview: 0, inTest: 0, shipping: 3, done: 0, blocked: 0, waiting: 0, inFlight: 3 },
    blockedSubIssues: [],
    change: null,
    artifacts: [],
    threads: [],
    bugs: { enabled: true, rows: [], report: { offered: false, reason: null } },
    systemTests: { enabled: true, mode: "gate", planned: true, plan: null, planTests: { offered: false, reason: null } },
    freshness: { lastSyncedAt: null, stale: false },
    orchestrator: { engine: "software-factory", githubActionsEnabled: false, canStart: false },
  };
}

function pr(id: string, title: string): PrSummary {
  return { id, number: 1, title, kind: "promotion", state: "open", draft: false, ciStatus: "success", headRef: "staging", baseRef: "main", htmlUrl: "" };
}

const gate: GatePanelData = {
  gate: "release",
  label: "G3",
  state: "factory:in-staging",
  amApprover: true,
  approvers: ["jerry"],
  approversFrom: null,
  commentApprovable: false,
  assembly: null,
  documentPrs: [],
  releasePrs: [pr("p1", "Promote beacon-api"), pr("p2", "Promote beacon-web")],
  artifacts: [],
  currentSha: null,
  changedSinceLastView: false,
  lastViewedSha: null,
  openQuestions: [],
};

beforeEach(() => {
  forgetStartPresses();
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path.endsWith("/gate")) return gate;
    if (path.endsWith("/timeline"))
      return {
        events: [
          { type: "state", at: "2026-10-30T10:12:00Z", detail: "→ factory:in-staging", actor: "jerry" },
          { type: "state", at: "2026-10-30T10:11:00Z", detail: "→ factory:test-skipped", actor: "acme-console[bot]" },
          { type: "state", at: "2026-10-30T10:11:00Z", detail: "− factory:manual-test", actor: "acme-console[bot]" },
          { type: "state", at: "2026-10-30T10:10:00Z", detail: "→ factory:test-skipped", actor: "acme-console[bot]" },
        ],
      };
    if (path.includes("/peek")) return { blocked: { since: null, question: "May the status column be the phone column?" } };
    return {};
  });
});

describe("ReleaseBoard at production", () => {
  it("ships by merging the promotion PRs in order", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, sha: "abc" });
    renderIn(<ReleaseBoard data={epic({ state: "factory:in-staging" })} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ship to production" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.post).mock.calls.map((c) => c[0])).toEqual(["/api/prs/p1/merge", "/api/prs/p2/merge"]);
    expect(await screen.findByText("Shipped. Ops verifies production next.")).toBeInTheDocument();
    // The history says what each move means, folds repeats, and names a bot as the factory.
    const history = screen.getByRole("heading", { name: "How it got here" }).parentElement!;
    expect(within(history).getByText(/Released to staging/)).toBeInTheDocument();
    expect(within(history).getByText(/A test case was skipped \(2 times\)/)).toBeInTheDocument();
    expect(within(history).queryByText(/factory:/)).toBeNull();
    expect(within(history).queryByText(/\[bot\]/)).toBeNull();
  });

  it("does not claim a staging the repository does not have", async () => {
    const data = epic({ state: "factory:in-staging" });
    renderIn(<ReleaseBoard data={{ ...data, repo: { ...data.repo, noStaging: true } }} />);
    expect(await screen.findByRole("button", { name: "Ship to production" })).toBeInTheDocument();
    expect(screen.getByText("This repository has no staging, so it goes straight to production.")).toBeInTheDocument();
    expect(screen.queryByText(/On staging/)).toBeNull();
    expect(screen.getByText("A hold leaves it unreleased; nothing is lost.")).toBeInTheDocument();
  });

  it("stops at the first refusal and says what was merged", async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new ApiError(409, "GitHub declined the merge: not mergeable"));
    renderIn(<ReleaseBoard data={epic({ state: "factory:in-staging" })} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ship to production" }));
    expect(await screen.findByText(/Stopped after 1 of 2/)).toBeInTheDocument();
    expect(screen.getByText(/Promote beacon-web was declined/)).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it("warns before shipping when cases have not been run", async () => {
    const cases = [
      task({ id: "c1", number: 50, title: "test(40): ST-1 Preview shows", kind: "test", caseId: "ST-1", state: "factory:manual-test" }),
      task({ id: "c2", number: 51, title: "test(40): ST-2 No preview for a bare link", kind: "test", caseId: "ST-2", state: "factory:test-skipped", open: false }),
      task({ id: "c3", number: 52, title: "test(40): ST-3 Preview on a long link", kind: "test", caseId: "ST-3", state: "factory:test-passed", open: false }),
    ];
    renderIn(<ReleaseBoard data={epic({ state: "factory:in-staging" }, cases)} />);
    await screen.findByRole("heading", { name: "Your decision" });
    expect(screen.getByText("1 test case has not been run. Shipping now ships untested.")).toBeInTheDocument();
    // Skipped is said apart from passed, never folded into it.
    expect(screen.getByText("3 tasks, 1 of 3 tests passed, 1 skipped")).toBeInTheDocument();
  });

  it("shows an open question in full, holds the release until it is acknowledged, and can mark it answered", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path.endsWith("/gate"))
        return { ...gate, gate: "staging", state: "factory:epic-ready", releasePrs: [], openQuestions: [{ id: "t1", title: "Which time zone groups the days?", topicRef: "gate/staging", entryCount: 1 }] };
      if (path === "/api/threads/t1")
        return { id: "t1", title: "Which time zone groups the days?", topicKind: "gate", topicRef: "gate/staging", status: "open", entries: [{ id: "n1", source: "console", author: "sowmya", bodyHtml: "<p>Is it the workspace zone or UTC?</p>" }] };
      if (path.endsWith("/timeline")) return { events: [] };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    renderIn(<ReleaseBoard data={epic({ state: "factory:epic-ready" })} />);
    expect(await screen.findByText("Is it the workspace zone or UTC?")).toBeInTheDocument();
    const release = screen.getByRole("button", { name: "Release to staging" });
    expect(release).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: /Release anyway/ }));
    expect(release).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Mark as answered" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/threads/t1/status", { status: "resolved" }));
  });

  it("offers Release to staging at GS", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path.endsWith("/gate")) return { ...gate, gate: "staging", state: "factory:epic-ready", releasePrs: [] };
      if (path.endsWith("/timeline")) return { events: [] };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    renderIn(<ReleaseBoard data={epic({ state: "factory:epic-ready" })} />);
    await userEvent.click(await screen.findByRole("button", { name: "Release to staging" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/epics/e1/gate/approve", { acknowledgeOpenQuestions: false }));
  });

  it("says Approved on the Staging row once the release is approved, not Your decision", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path.endsWith("/gate"))
        return { ...gate, gate: "staging", state: "factory:epic-ready", releasePrs: [], releaseApproved: { by: "genai-jerry", at: null, ask: null, askLink: null } };
      if (path.endsWith("/timeline")) return { events: [] };
      return {};
    });
    renderIn(<ReleaseBoard data={epic({ state: "factory:epic-ready" })} />);
    expect(await screen.findByText(/Approved by @genai-jerry\. The factory is finishing it/)).toBeInTheDocument();
    expect(screen.queryByText("Your decision", { selector: ".stage-chip" })).toBeNull();
  });
});

describe("BuildBoard", () => {
  const tasks = [
    task({ id: "a", number: 1, title: "task(34): The status map learns the sheet kind", state: "factory:on-epic" }),
    task({ id: "b", number: 4, title: "task(34): The adapter writes status words", state: "factory:blocked" }),
    task({ id: "c", number: 5, title: "task(34): The poller reports changes", state: "factory:in-review", running: true, runningRole: "reviewer", runId: "run-9" }),
    task({ id: "d", number: 6, title: "task(34): The page shows the columns", state: "factory:ready", blockedBy: [{ id: "b", number: 4, title: "task(34): Sync the setter status", state: "factory:blocked", open: true, htmlUrl: "" }] }),
  ];

  it("says each task's standing in words", () => {
    expect(tasks.map((t) => taskWord(t).text)).toEqual(["Done", "Stopped · asks you", "Being reviewed", "Waiting on another task"]);
  });

  it("says a merged task's release is still running, rather than Done", () => {
    const merging = task({ id: "m", number: 8, title: "task(34): bring the loaders into one", state: "factory:on-epic", running: true, runningRole: "release", runId: "run-7" });
    expect(taskWord(merging)).toEqual({ word: "merging", text: "Merged · release running" });
    expect(taskWord({ ...merging, running: false })).toEqual({ word: "done", text: "Done" });
    renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, [merging])} />);
    expect(screen.getByRole("link", { name: /Merged · release running/ })).toHaveAttribute("href", "/runs/run-7");
  });

  it("links a task's chip to its live run, and leaves the others as plain words", () => {
    const writing = task({ id: "w", number: 8, title: "task(34): bring the two test data loaders into one", state: "factory:in-progress", running: true, runningRole: "implementer", runId: "run-42" });
    const quiet = task({ id: "q", number: 9, title: "task(34): no run yet", state: "factory:in-progress" });
    renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, [writing, quiet, tasks[0]!])} />);
    expect(screen.getByRole("link", { name: /Being written/ })).toHaveAttribute("href", "/runs/run-42");
    expect(screen.getAllByRole("link", { name: /Being written|Done/ })).toHaveLength(1);
  });

  it("keeps the chip short and names what a task waits on under its title", () => {
    const open = (id: string, title: string) => ({ id, number: 0, title, state: "factory:ready", open: true, htmlUrl: "" });
    const many = task({ id: "e", number: 7, title: "task(34): test data — load DS-1..DS-5", state: "factory:ready", blockedBy: [open("x", "task(34): A sender name"), open("y", "task(34): A lead keeps the number")] });
    expect(taskWord(many).text).toBe("Waiting on 2 tasks");
    const { container } = renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, [many])} />);
    expect(container.querySelector(".task-after")?.textContent).toBe("After A sender name, A lead keeps the number");
  });

  it("answers a stopped builder from the board", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, tasks)} />);
    const card = await screen.findByRole("region", { name: "Needs an answer" });
    expect(await within(card).findByText("May the status column be the phone column?")).toBeInTheDocument();
    await userEvent.type(within(card).getByLabelText("Your answer"), "Refuse the phone column.");
    await userEvent.click(within(card).getByRole("button", { name: "Reply and continue" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/b/reply", { body: "Refuse the phone column." }));
    expect(screen.getByText("1 of 4 built")).toBeInTheDocument();
    expect(screen.getByText("Reviewer on task 5.")).toBeInTheDocument();
  });

  it("lets the reader ask about the question before answering it, without posting anything", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, answer: "Option 1 keeps this task small; the sentence becomes its own task.", model: "m" });
    renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, tasks)} />);
    const card = await screen.findByRole("region", { name: "Needs an answer" });
    await within(card).findByText("May the status column be the phone column?");
    await userEvent.click(within(card).getByRole("button", { name: "Ask about this" }));
    const ask = within(card).getByRole("group", { name: "Ask about this question" });
    await userEvent.type(within(ask).getByLabelText("Ask about this question"), "What would option 1 change?");
    await userEvent.click(within(ask).getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/b/ask", { question: "What would option 1 change?" }));
    expect(await within(ask).findByText("Option 1 keeps this task small; the sentence becomes its own task.")).toBeInTheDocument();
    expect(within(ask).getByText(/Nothing here posts to GitHub/)).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalledWith("/api/issues/b/reply", expect.anything());
    // the answer box is still there to reply with
    expect(within(card).getByLabelText("Your answer")).toBeInTheDocument();
  });

  /**
   * The complaint this came from: three tasks sat at in-review with nobody
   * running, the board said "Nothing waits on you. The factory has it.", and
   * the only Start the Reviewer button was on the engineers' Tasks tab.
   */
  it("asks the reader to start a review the factory will not start itself", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, role: "reviewer", detail: "run queued" });
    const reviewStep = { who: "you, then the Reviewer", how: "Start the Reviewer.", startRole: "reviewer" as const, startLabel: "Start the Reviewer", waitsOnPerson: true, automatic: false };
    const testStep = { ...reviewStep, who: "you, then QA", startRole: "qa" as const, startLabel: "Start QA" };
    const written = [
      task({ id: "r1", number: 3, title: "task(34): A sender name on every linked number", state: "factory:in-review", nextStep: reviewStep }),
      task({ id: "r2", number: 5, title: "task(34): A resource is delivered once", state: "factory:in-review", nextStep: reviewStep }),
      task({ id: "q1", number: 7, title: "task(34): The admin page", state: "factory:in-test", nextStep: testStep }),
      task({ id: "x", number: 8, title: "task(34): Expedited one", state: "factory:in-review", nextStep: { ...reviewStep, automatic: true, waitsOnPerson: false } }),
    ];
    expect(written.map((t) => taskWord(t).text)).toEqual([
      "Waiting for you to start the review",
      "Waiting for you to start the review",
      "Waiting for you to start the test",
      "Waiting for review",
    ]);
    renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, written)} />);
    expect(screen.getByText("You need to: start the review on 2 tasks and the test on 1 task, above.")).toBeInTheDocument();
    expect(screen.getByText("1 in flight · 3 to start")).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", { name: "Start the review" });
    expect(buttons).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Start the test" })).toBeInTheDocument();
    await userEvent.click(buttons[0]!);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/r1/start-role", { role: "reviewer" }));
    expect(await screen.findByText(/Started — run queued/)).toBeInTheDocument();
    // Pressed: the button stays disabled until the task moves on, so a
    // second press cannot put a second run on the same task.
    const pressedButton = screen.getByRole("button", { name: "Started" });
    expect(pressedButton).toBeDisabled();
    expect(screen.getAllByRole("button", { name: "Mark Reviewed" })[0]).toBeDisabled();
    expect(screen.getAllByRole("button", { name: "Start the review" })).toHaveLength(1);
    await userEvent.click(pressedButton);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("asks the reader to start the merge on a green task, and counts it as built only once it is on the epic branch", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, role: "release", detail: "run queued" });
    const mergeStep = { who: "you, then the Release Manager", how: "Start the Release Manager.", startRole: "release" as const, startLabel: "Start the Release Manager", waitsOnPerson: true, automatic: false };
    const green = [
      task({ id: "g1", number: 3, title: "task(34): A sender name", state: "factory:ready-to-ship", nextStep: mergeStep }),
      task({ id: "g2", number: 5, title: "task(34): Delivered once", state: "factory:ready-to-ship", nextStep: mergeStep, running: true, runningRole: "release" }),
      task({ id: "g3", number: 7, title: "task(34): Expedited", state: "factory:ready-to-ship", nextStep: { ...mergeStep, automatic: true, waitsOnPerson: false } }),
      task({ id: "g4", number: 8, title: "task(34): On the branch", state: "factory:on-epic" }),
    ];
    expect(green.map((t) => taskWord(t).text)).toEqual(["Waiting for you to start the merge", "Being merged", "Waiting for the merge", "Done"]);
    const data = epic({ state: "factory:design-approved" }, green);
    renderIn(<BuildBoard data={{ ...data, systemTests: { ...data.systemTests, runOn: "staging" } }} />);
    expect(screen.getByText("1 of 4 built")).toBeInTheDocument();
    expect(screen.getByText("You need to: start the merge on 1 task, above.")).toBeInTheDocument();
    expect(screen.getByText(/you are asked to release the item to staging. The tests run there/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start the merge" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/g1/start-role", { role: "release" }));
  });

  it("offers to run the item through to staging with one switch, and to take it back", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, on: true });
    const mergeStep = { who: "you, then the Release Manager", how: "", startRole: "release" as const, startLabel: "Start the Release Manager", waitsOnPerson: true, automatic: false };
    const green = [task({ id: "g1", number: 3, title: "task(34): A sender name", state: "factory:ready-to-ship", nextStep: mergeStep })];
    const { unmount } = renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, green)} />);
    await userEvent.click(screen.getByRole("button", { name: "Let the factory run it to staging" }));
    expect(screen.getByText(/the start above, every review, test and merge/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Run it to staging" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/epics/e1/expedite", { on: true }));
    unmount();

    const on = epic({ state: "factory:design-approved" }, [{ ...green[0]!, nextStep: { ...mergeStep, automatic: true, waitsOnPerson: false } }]);
    renderIn(<BuildBoard data={{ ...on, expedite: { ...on.expedite, on: true } }} />);
    expect(screen.getByText(/The factory runs it through to the staging release, and asks you once/)).toBeInTheDocument();
    expect(screen.getByText("Waiting for the merge")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start the merge" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Ask me at each step instead" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/epics/e1/expedite", { on: false }));
  });

  it("lists every question when the role asked more than one", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path.includes("/peek"))
        return { blocked: { since: null, question: "Allow one more round, or take the fix yourself?", questions: ["Allow one more round, or take the fix yourself?", "Keep the move message?"] } };
      return {};
    });
    renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, tasks)} />);
    const card = await screen.findByRole("region", { name: "Needs an answer" });
    const list = await within(card).findByRole("list", { name: "Questions for you" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Allow one more round, or take the fix yourself?", "Keep the move message?"]);
    expect(within(card).getByText(/answer the factory's questions\./)).toBeInTheDocument();
  });
});

/**
 * 6 Dec 2026: a task in another repo said "Waiting for the merge" for hours.
 * The factory had stopped re-running its release, and its pull request went
 * to staging, not the item's branch; the Dispatcher's questions on the item
 * showed nowhere because the item was never labelled blocked.
 */
describe("what an item is stuck on", () => {
  const mergeStep = { who: "the factory", how: "", startRole: "release" as const, startLabel: "Start the Release Manager", waitsOnPerson: false, automatic: true };
  const stopped = task({
    id: "s1",
    number: 44,
    title: "task(1190): simulator — call scripts for wrong number and disqualify",
    state: "factory:ready-to-ship",
    repo: "genai-jerry/beacon-voice",
    nextStep: mergeStep,
    halt: { kind: "repeat-stop", role: "release", questions: ["Create the item's branch in beacon-voice?"], at: "2026-12-06T08:00:00Z" },
  });
  const offEpic = task({
    id: "o1",
    number: 45,
    title: "task(1190): voice prompt copy",
    state: "factory:ready-to-ship",
    repo: "genai-jerry/beacon-voice",
    nextStep: mergeStep,
    halt: { kind: "off-epic", base: "staging", prUrl: "https://github.com/genai-jerry/beacon-voice/pull/7" },
  });
  const home = task({ id: "h1", number: 1191, title: "task(1190): API accepts disqualify", state: "factory:on-epic", repo: "genai-jerry/beacon-whatsapp" });

  it("says a stopped task is stopped, not waiting for the merge", () => {
    expect(taskWord(stopped)).toEqual({ word: "stopped", text: "Stopped · needs you" });
    expect(taskWord(offEpic)).toEqual({ word: "stopped", text: "Stopped · needs you" });
    expect(taskWord({ ...stopped, halt: null })).toEqual({ word: "merging", text: "Waiting for the merge" });
  });

  it("asks the reader to answer and start the merge again when the factory stopped re-running it", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true, role: "release", detail: "run queued" });
    renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, [stopped])} />);
    expect(screen.getByText("The factory stopped re-running the merge: its last runs changed nothing.")).toBeInTheDocument();
    const card = screen.getByRole("region", { name: "Needs you" });
    expect(within(card).getByText("simulator — call scripts for wrong number and disqualify")).toBeInTheDocument();
    expect(within(card).getByText("Create the item's branch in beacon-voice?")).toBeInTheDocument();
    expect(screen.getByText(/You need to: see to the stopped task above/)).toBeInTheDocument();
    expect(within(card).queryByText(/#44/)).toBeNull();
    await userEvent.type(within(card).getByLabelText("Your answer"), "Yes, create it.");
    await userEvent.click(within(card).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/s1/reply", { body: "Yes, create it." }));
    await userEvent.click(within(card).getByRole("button", { name: "Start the merge again" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/s1/start-role", { role: "release" }));
  });

  it("says a green task's pull request is not on the item's branch", () => {
    renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, [offEpic])} />);
    expect(screen.getByText("Its pull request goes to staging, not to this item's branch.")).toBeInTheDocument();
    const card = screen.getByRole("region", { name: "Needs you" });
    expect(within(card).getByRole("link", { name: "Open the pull request" })).toHaveAttribute("href", "https://github.com/genai-jerry/beacon-voice/pull/7");
    expect(screen.queryByText("Waiting for the merge")).toBeNull();
  });

  it("names the repo of a task that lives in another repo, and only then", () => {
    const { container } = renderIn(<BuildBoard data={epic({ state: "factory:design-approved" }, [home, { ...offEpic, halt: null }])} />);
    const repoLines = [...container.querySelectorAll(".task-repo")].map((e) => e.textContent);
    expect(repoLines).toEqual(["In beacon-voice"]);
  });

  it("shows the factory's open questions on the item and replies as the reader", async () => {
    vi.mocked(api.post).mockResolvedValue({ ok: true });
    const data = epic({
      state: "factory:design-approved",
      openQuestions: { questions: ["Should the voice task wait for the API task?", "Is staging the right base?"], at: "2026-12-06T08:00:00Z", htmlUrl: "https://gh/c/1" },
    });
    renderIn(<EpicQuestions data={data} />);
    const card = screen.getByRole("region", { name: "Needs an answer" });
    const list = within(card).getByRole("list", { name: "Questions for you" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    await userEvent.type(within(card).getByLabelText("Your answer"), "1. Yes. 2. No, make the branch.");
    await userEvent.click(within(card).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/issues/e1/reply", { body: "1. Yes. 2. No, make the branch." }));
    expect(await within(card).findByText(/Sent\./)).toBeInTheDocument();
  });

  it("shows nothing when the item has no open question", () => {
    const { container } = renderIn(<EpicQuestions data={epic({ openQuestions: null })} />);
    expect(container.querySelector(".needs-answer")).toBeNull();
  });
});
