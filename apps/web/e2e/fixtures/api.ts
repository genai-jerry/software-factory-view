/*
 * Recorded API answers for the phone checks (epic #178, design D8).
 *
 * The phone checks open the real app, not the component harness, so every
 * `/api/*` call the app makes is answered here instead of by the API. Nothing
 * needs a database, Redis or GitHub: the checks run anywhere the Vite server
 * runs. The values are synthetic, and several are deliberately long and
 * unbroken (repository names, URLs, model ids, log lines), because those are
 * what used to push a phone page wider than the screen.
 *
 * Keys are a path, or a path plus its query string. `answerFor` prefers the
 * exact path-and-query entry and falls back to the bare path, so a page that
 * adds a filter (`?estateId=…`) still gets an answer.
 */
import type {
  ArtifactView,
  BoardCard,
  EnvironmentsView,
  EpicTree,
  EpicWorkspace,
  FlowData,
  GatePanelData,
  IngestionLog,
  Me,
  MyWork,
  OnboardingState,
  OrgSettings,
  PlannerComment,
  PlannerItem,
  PlannerListPage,
  PastRunItem,
  ProjectsData,
  RunningItem,
  SetupStatus,
  ShapeConversation,
  ShapeConversationSummary,
  SimTestRun,
  TaskRollup,
  TestCaseRow,
  TestCaseView,
  TestsView,
  ThreadDetail,
} from "../../src/types.js";

/** Ids the route list builds its URLs from. */
export const IDS = {
  org: "org-1",
  estate: "e1",
  epic: "epic-9",
  /** An epic waiting at design approval (G2), so its gate tab shows the Approve bar. */
  gateEpic: "epic-4",
  task: "task-10",
  run: "run-1",
  shape: "shape-1",
  investigate: "inv-1",
  simRun: "simrun-1",
  thread: "thread-1",
  plannerItem: "pi-1",
  testCase: "case-1",
} as const;

export const LONG_REPO = "acme/a-really-long-repository-name-that-will-not-fit-on-a-phone";
const LONG_URL =
  "https://mcp.example.invalid/v1/organisations/acme-engineering-platform/servers/production-logs-and-metrics/endpoint?token_scope=read_only_everything";
const LONG_MODEL = "claude-opus-5-5-with-an-unusually-long-model-identifier-20261201";
const when = "2026-11-13T04:44:00.000Z";
const later = "2026-11-13T05:10:00.000Z";

export const me: Me = {
  login: "tester",
  name: "Test User",
  avatarUrl: null,
  orgs: [{ id: IDS.org, name: "acme", role: "admin" }],
};

export const setup: SetupStatus = {
  configured: true,
  source: "database",
  appSlug: "factory",
  appId: "1",
  clientId: "client",
  hasWebhookSecret: true,
  canEditApp: true,
  hasMasterKey: true,
  credentialError: null,
  publicOrigin: "https://compass.example.invalid",
  insightEnabled: true,
  devLogin: false,
  appReset: false,
};

const rollup: TaskRollup = {
  total: 3,
  ready: 1,
  inReview: 0,
  inTest: 1,
  shipping: 0,
  done: 1,
  blocked: 0,
  waiting: 0,
  inFlight: 1,
};

const nextStepFactory = {
  who: "the factory",
  how: "The Implementer is building this task. Nothing to do.",
  startRole: null,
  startLabel: null,
  waitsOnPerson: false,
  automatic: false,
} as const;

const cards: BoardCard[] = [
  {
    epicId: IDS.epic,
    number: 9,
    title: "Payment reminders that follow the customer's own time zone and their preferred channel",
    repo: LONG_REPO,
    estateId: IDS.estate,
    state: "factory:design-approved",
    open: true,
    daysInState: 2,
    blocked: false,
    expedited: false,
    tasks: rollup,
  },
  {
    epicId: "epic-4",
    number: 4,
    title: "Intake flow",
    repo: "acme/api",
    estateId: IDS.estate,
    state: "factory:spec-ready",
    open: true,
    daysInState: 1,
    blocked: false,
    expedited: false,
    tasks: { ...rollup, total: 0, ready: 0, inTest: 0, done: 0, inFlight: 0 },
  },
];

const running: RunningItem[] = [
  {
    issueId: IDS.task,
    number: 10,
    title: "task(9): reminder schedule",
    repo: LONG_REPO,
    kind: "task",
    role: "implementer",
    runId: IDS.run,
    epicId: IDS.epic,
    epicNumber: 9,
    epicTitle: "Payment reminders",
  },
];

const myWork: MyWork = {
  needsYou: [
    {
      kind: "gate",
      rank: 1,
      whyYou: "You approve the spec (G1)",
      epicId: "epic-4",
      issueId: "epic-4",
      title: "Intake flow",
      repo: "acme/api",
      state: "factory:spec-ready",
      ageDays: 1,
      question: null,
      expedited: false,
      link: "https://github.com/acme/api/issues/4",
    },
  ],
  mine: [
    {
      issueId: IDS.epic,
      epicId: IDS.epic,
      number: 9,
      title: "Payment reminders",
      repo: LONG_REPO,
      kind: "epic",
      state: "factory:design-approved",
      phase: "building",
      whyMine: "author",
      freshness: { lastMovedAt: when, quietDays: 0 },
      blocked: false,
      rollup,
    },
  ],
  waitingOn: [],
};

const projects: ProjectsData = {
  projects: [
    { id: "p1", orgId: IDS.org, name: "A project with a fairly long name for a phone", repos: [{ id: "r1", fullName: LONG_REPO }] },
  ],
  unassigned: [{ id: "r2", orgId: IDS.org, fullName: "acme/api" }],
};

const estates = {
  estates: [
    {
      id: IDS.estate,
      name: "acme",
      lastSyncedAt: when,
      stale: false,
      repos: [
        { id: "r1", fullName: LONG_REPO, defaultBranch: "main", stagingBranch: "staging", factoryEnabled: true, lastSyncedAt: when },
        { id: "r2", fullName: "acme/api", defaultBranch: "main", stagingBranch: null, factoryEnabled: true, lastSyncedAt: when },
      ],
    },
  ],
  ingestion: { lastReceivedAt: when, lastProcessedAt: when, pending: 0 },
};

const workspace: EpicWorkspace = {
  epic: {
    id: IDS.epic,
    number: 9,
    title: "Payment reminders",
    bodyHtml: `<p>Remind customers before a payment is due. See <a href="${LONG_URL}">${LONG_URL}</a>.</p>`,
    state: "factory:design-approved",
    open: true,
    author: "alice",
    htmlUrl: `https://github.com/${LONG_REPO}/issues/9`,
    labels: ["factory:design-approved"],
    status: "Building 1/3",
    nextStep: { ...nextStepFactory, who: "its tasks", how: "Building — 1 of 3 tasks done." },
    inStateSince: when,
    running: null,
  },
  repo: { id: "r1", fullName: LONG_REPO, defaultBranch: "main" },
  pipeline: ["factory:intake", "factory:spec-ready", "factory:spec-approved", "factory:design-ready", "factory:design-approved"],
  gate: null,
  expedite: { on: false, available: true, dormant: false, reason: null, lastFlip: null },
  startGate: { approvers: ["tester"], amApprover: true },
  tasks: [
    {
      id: IDS.task,
      number: 10,
      title: "task(9): reminder schedule",
      kind: "task",
      caseId: null,
      state: "factory:ready",
      open: true,
      htmlUrl: `https://github.com/${LONG_REPO}/issues/10`,
      blockedBy: [],
      blocks: [],
      nextStep: {
        who: "you — a start approver",
        how: "Comment Approved on the task to start its Implementer.",
        startRole: null,
        startLabel: null,
        waitsOnPerson: true,
        automatic: false,
      },
      startStatus: "awaiting",
      approvable: true,
      repo: LONG_REPO,
    },
    {
      id: "task-11",
      number: 11,
      title: "task(9): reminder email",
      kind: "task",
      caseId: null,
      state: "factory:in-test",
      open: true,
      htmlUrl: `https://github.com/${LONG_REPO}/issues/11`,
      blockedBy: [],
      blocks: [],
      nextStep: { ...nextStepFactory, how: "QA is checking this task." },
      startStatus: "none",
      approvable: false,
      repo: LONG_REPO,
    },
  ],
  rollup,
  blockedSubIssues: [],
  change: { id: "c1", slug: "9-payment-reminders", status: "active" },
  artifacts: [
    { id: "a1", kind: "proposal", path: "openspec/changes/9-payment-reminders/proposal.md", latestSha: "abc1234", mergedSha: "abc1234", diverged: false },
    { id: "a2", kind: "tasks", path: "openspec/changes/9-payment-reminders/tasks.md", latestSha: "abc1234", mergedSha: "abc1234", diverged: false },
  ],
  threads: [],
  bugs: { enabled: true, rows: [], report: { offered: true, reason: null } },
  systemTests: {
    enabled: false,
    mode: null,
    planned: false,
    plan: null,
    planTests: { offered: false, reason: "System tests are off in this repository." },
  },
  freshness: { lastSyncedAt: when, stale: false },
  orchestrator: { engine: "software-factory", githubActionsEnabled: false, canStart: true },
};

/** The same shape, for an epic at design approval (G2) that this person may approve. */
const gateWorkspace: EpicWorkspace = {
  ...workspace,
  epic: {
    ...workspace.epic,
    id: IDS.gateEpic,
    number: 4,
    title: "Intake flow",
    state: "factory:design-ready",
    labels: ["factory:design-ready"],
    status: null,
    nextStep: { ...nextStepFactory, who: "you — a design approver", how: "Read the design, then approve it.", waitsOnPerson: true },
  },
  gate: { gate: "design", label: "G2", amApprover: true, approvers: ["tester"] },
  tasks: [],
};

/** A task's own page: the workspace API answers a task id with the task's view. */
const taskWorkspace: EpicWorkspace = {
  ...workspace,
  epic: {
    ...workspace.epic,
    id: IDS.task,
    number: 10,
    title: "task(9): reminder schedule",
    state: "factory:ready",
    labels: ["factory:ready"],
    status: null,
  },
  tasks: [],
};

const gate: GatePanelData = {
  gate: "design",
  label: "G2",
  state: "factory:design-approved",
  amApprover: true,
  approvers: ["tester"],
  approversFrom: null,
  commentApprovable: false,
  assembly: null,
  documentPrs: [],
  releasePrs: [],
  artifacts: [],
  currentSha: "abc1234",
  changedSinceLastView: false,
  lastViewedSha: "abc1234",
  openQuestions: [],
};

/** G2 is approved by a comment, and this person is on its list: the Decide card and its Approve bar show. */
const designGate: GatePanelData = {
  ...gate,
  state: "factory:design-ready",
  commentApprovable: true,
  artifacts: [
    {
      path: "openspec/changes/4-intake-flow/design.md",
      kind: "design",
      sha: "def5678",
      mergedSha: null,
      html: "<h1>Design</h1><p>File the issue, then wait for a person at G1.</p>",
    },
  ],
};

const tree: EpicTree = {
  epic: {
    id: IDS.epic,
    number: 9,
    title: "Payment reminders",
    state: "factory:design-approved",
    open: true,
    htmlUrl: `https://github.com/${LONG_REPO}/issues/9`,
    repo: LONG_REPO,
    gate: null,
    rollup,
    status: "Building 1/3",
    nextStep: workspace.epic.nextStep,
    expedited: false,
  },
  startGate: { approvers: ["tester"], amApprover: true },
  nodes: [],
};

const artifact: ArtifactView = {
  path: "openspec/changes/9-payment-reminders/proposal.md",
  ref: "main",
  sha: "abc1234",
  markdown: "# Proposal\n\nRemind customers before a payment is due.",
  html: "<h1>Proposal</h1><p>Remind customers before a payment is due.</p>",
  otherSha: null,
};

const thread: ThreadDetail = {
  id: IDS.thread,
  title: "Which channel first?",
  topicKind: "epic",
  topicRef: IDS.epic,
  status: "open",
  entries: [],
};

const flow: FlowData = {
  estates: [
    {
      id: IDS.estate,
      name: "acme",
      milestones: [
        {
          title: "December release",
          trackerState: "factory:release-approved",
          epics: [
            {
              epicId: IDS.epic,
              number: 9,
              title: "Payment reminders",
              repo: LONG_REPO,
              state: "factory:design-approved",
              phase: "building",
              daysInState: 2,
              rollup,
              blockedCount: 0,
              gate: null,
              expedited: false,
              prs: [],
              tasks: [
                {
                  issueId: IDS.task,
                  number: 10,
                  title: "task(9): reminder schedule",
                  state: "factory:ready",
                  phase: "building",
                  open: true,
                  assignees: [],
                  ageDays: 1,
                  blockedBy: [],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const recentRuns: PastRunItem[] = [
  {
    runId: "run-0",
    repo: LONG_REPO,
    number: 11,
    title: "task(9): reminder email",
    kind: "task",
    epicId: IDS.epic,
    epicNumber: 9,
    role: "reviewer",
    outcome: "success",
    startedAt: when,
    finishedAt: later,
    seconds: 1560,
    model: LONG_MODEL,
    error: null,
    hasLog: true,
  },
];

const environments: EnvironmentsView = {
  available: true,
  sessions: {
    total: 4,
    inUse: [{ runId: IDS.run, model: LONG_MODEL, role: "implementer", title: "task(9): reminder schedule", staging: false, since: when }],
    waiting: [],
  },
  staging: [
    {
      id: "env-staging",
      kind: "staging",
      repo: LONG_REPO,
      title: "Staging",
      issueId: null,
      epicId: null,
      active: null,
      queue: [],
      notes: [],
      lastUsedAt: when,
      onStaging: [],
      pulls: [],
    },
  ],
  lanes: [
    {
      ref: "factory/epic-9",
      epicId: IDS.epic,
      title: "Payment reminders",
      epic: null,
      tasks: [
        {
          id: "env-task-10",
          kind: "task",
          repo: LONG_REPO,
          title: "task(9): reminder schedule",
          issueId: IDS.task,
          epicId: IDS.epic,
          active: { runId: IDS.run, model: LONG_MODEL, role: "implementer", title: "task(9): reminder schedule", state: "running", since: when },
          queue: [],
          notes: [
            {
              at: when,
              role: "implementer",
              title: "task(9): reminder schedule",
              outcome: "success",
              summary: `Pushed factory/10-reminder-schedule; see ${LONG_URL}`,
              runId: "run-0",
              model: LONG_MODEL,
              merged: [],
            },
          ],
          lastUsedAt: when,
          pulls: [
            {
              number: 21,
              title: "feat(9): reminder schedule",
              state: "open",
              mergedAt: null,
              headRef: "factory/10-reminder-schedule-with-a-long-branch-name",
              baseRef: "factory/epic-9",
              url: `https://github.com/${LONG_REPO}/pull/21`,
            },
          ],
        },
      ],
      tasksTotal: 3,
      tasksMerged: 1,
    },
  ],
  other: [],
};

const orchestratorRun = {
  id: IDS.run,
  repo: LONG_REPO,
  issue: 10,
  role: "implementer",
  trigger: "label",
  model: LONG_MODEL,
  started_at: when,
  finished_at: later,
  outcome: "success",
  error: null,
  events: [
    { ts: when, kind: "phase", message: `preparing the workspace at /data/workspaces/${LONG_REPO}/10/repo from ${LONG_URL}` },
    { ts: later, kind: "phase", message: "running tests" },
  ],
};

const shapeSummaries: ShapeConversationSummary[] = [
  {
    id: IDS.shape,
    title: "Reminders in the customer's own time zone",
    kind: "shape",
    repo: LONG_REPO,
    repoId: "r1",
    scope: "repo",
    updatedAt: when,
    hasSpec: false,
    issueUrl: null,
  },
];

const investigateSummaries: ShapeConversationSummary[] = [
  {
    id: IDS.investigate,
    title: "Reminders went out twice on Tuesday",
    kind: "investigate",
    repo: LONG_REPO,
    repoId: "r1",
    scope: "repo",
    updatedAt: when,
    hasSpec: false,
    issueUrl: null,
  },
];

const simRunSummaries: ShapeConversationSummary[] = [
  { ...investigateSummaries[0]!, id: IDS.simRun, title: "Sim failures: the voice key is missing", kind: "sim-run", scope: "project" },
];

function conversation(id: string, kind: "shape" | "investigate" | "sim-run", title: string): ShapeConversation {
  return {
    conversation: {
      id,
      kind,
      title,
      repoId: "r1",
      repo: LONG_REPO,
      scope: "repo",
      project: null,
      orgId: IDS.org,
      spec: null,
      specUpdatedAt: null,
      specStatus: "idle",
      issueUrl: null,
      issueId: null,
      epic: null,
    },
    messages: [
      {
        id: `${id}-m1`,
        role: "user",
        body: "Customers in Sydney get reminders at 3am.",
        bodyHtml: "<p>Customers in Sydney get reminders at 3am.</p>",
        mocks: [],
        attachments: [],
        status: "done",
        createdAt: when,
      },
      {
        id: `${id}-m2`,
        role: "assistant",
        body: "Send each reminder at 9am in the customer's own time zone.",
        bodyHtml: `<p>Send each reminder at 9am in the customer's own time zone. The schedule lives at <code>${LONG_URL}</code>.</p>`,
        mocks: [],
        attachments: [],
        status: "done",
        createdAt: later,
      },
    ],
  };
}

const settings: OrgSettings = {
  id: IDS.org,
  name: "acme",
  role: "admin",
  orchestrator: { engine: "software-factory", githubActionsEnabled: false },
  insight: {
    provider: "anthropic",
    model: null,
    hasKey: true,
    defaultModel: "claude-sonnet-5",
    globalKeyConfigured: true,
    providers: ["anthropic", "openai"],
  },
  branches: { defaultBranch: "main", stagingBranch: "staging" },
  allowedSecrets: ["ANTHROPIC_API_KEY", "FACTORY_CROSS_REPO_TOKEN"],
  retainedSecrets: [{ name: "FACTORY_CROSS_REPO_TOKEN", updatedAt: when, updatedBy: "a-person-with-a-long-github-login" }],
};

const ingestion: IngestionLog = {
  summary: { lastReceivedAt: when, lastProcessedAt: when, pending: 1, failing: 1, total: 3 },
  deliveries: [
    {
      deliveryGuid: "g1",
      event: "pull_request_review_comment",
      action: "created",
      repo: LONG_REPO,
      receivedAt: when,
      processedAt: null,
      error: `projection failed: https://api.github.com/repos/${LONG_REPO}/pulls/123456 returned 502`,
    },
    { deliveryGuid: "g2", event: "issues", action: "labeled", repo: LONG_REPO, receivedAt: when, processedAt: when, error: null },
  ],
  reconciles: [
    {
      id: "rc1",
      estateName: "acme",
      trigger: "nightly",
      startedAt: when,
      finishedAt: later,
      reposWalked: 12,
      issuesSeen: 340,
      pullsSeen: 120,
      errors: [],
    },
  ],
};

const onboarding: OnboardingState = {
  estateId: IDS.estate,
  orchestrator: { engine: "software-factory", githubActionsEnabled: false },
  repos: [
    {
      repoId: "r1",
      fullName: LONG_REPO,
      factoryEnabled: true,
      steps: {
        labels: { status: "ok", detail: { found: 20, created: 12, fixed: 0 }, updatedAt: when },
      },
    },
  ],
};

const targets = {
  targets: [
    { id: "r1", fullName: LONG_REPO, projectId: "p1", projectName: "A project with a fairly long name for a phone", factoryEnabled: true },
    { id: "r2", fullName: "acme/api", projectId: null, projectName: null, factoryEnabled: true },
  ],
};

const tools = {
  orgId: IDS.org,
  orgName: "acme",
  canEdit: true,
  servers: [
    {
      id: "srv-1",
      name: "production_logs_and_metrics_for_every_service_in_the_estate",
      label: "Production logs and metrics for every service in the estate",
      url: LONG_URL,
      transport: "http",
      headerNames: ["X-Organisation-Access-Token-For-Production-Logs"],
      authKind: "oauth",
      oauthBy: "a-person-with-a-very-long-github-login-name",
      oauthExpiresAt: null,
      projectIds: [],
      tools: [
        { name: "search_logs_across_every_service_and_environment_at_once", description: "Searches every log line.", readOnly: true, allowed: true },
      ],
      useShape: true,
      useAsk: true,
      useBuild: false,
      enabled: true,
      checkedAt: null,
      checkError: `connect ECONNREFUSED ${LONG_URL}`,
      updatedBy: "tester",
    },
  ],
};

const models = {
  orgId: IDS.org,
  orgName: "acme",
  canEdit: true,
  phases: [
    {
      id: "build",
      label: "Build",
      detail: "Implementer, reviewer and QA.",
      steps: [{ key: "implementer", label: "Implementer", detail: "Writes the code." }],
    },
  ],
  maxChain: 2,
  org: { chains: { "phase:build": [LONG_MODEL, "claude-sonnet-5-5"] }, updatedBy: "tester", updatedAt: when },
  projects: [],
};

const availableModels = {
  ok: true,
  source: "known",
  models: [
    { id: LONG_MODEL, name: "Opus 5.5 (long id)", deprecated: false },
    { id: "claude-sonnet-5-5", name: "Sonnet 5.5", deprecated: false },
  ],
  listedAt: when,
};

/** The viewer's date `n` calendar days ago, YYYY-MM-DD, read from the local clock as the Planner does. */
function reportedDaysAgo(n: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function plannerItem(over: Partial<PlannerItem> & { id: string; title: string }): PlannerItem {
  return {
    orgId: IDS.org,
    projects: [{ id: "p1", name: "A project with a fairly long name for a phone" }],
    area: "Reminders and notifications for customers in every time zone",
    kind: "bug",
    priority: "high",
    status: "new",
    reportedBy: "a-person-with-a-long-github-login",
    reportedOn: "2026-11-16",
    sheetNumber: "21",
    conversation: null,
    issue: null,
    commentCount: 1,
    createdAt: when,
    updatedAt: when,
    ...over,
  };
}

const plannerItems: PlannerItem[] = [
  plannerItem({ id: IDS.plannerItem, title: "Reminders go out at 3am for customers in Sydney" }),
  plannerItem({
    id: "pi-2",
    title: "Which reminders count as sent when the email bounced?",
    kind: "query",
    priority: "low",
    status: "in_progress",
    issue: { url: `https://github.com/${LONG_REPO}/issues/9`, number: 9, repo: LONG_REPO },
  }),
  plannerItem({ id: "pi-3", title: "A dark theme for the reminders page", kind: "idea", priority: "medium", projects: [], area: "" }),
  // Planner colour coding (epic #279, design Task 5): a row in every status, and New rows in
  // every waiting band. Their dates count back from today, so the bands do not drift with time.
  plannerItem({ id: "pi-4", title: "Reminder emails show the wrong sender name", reportedOn: reportedDaysAgo(10) }),
  plannerItem({ id: "pi-5", title: "Reminders for a cancelled booking still go out", priority: "medium", reportedOn: reportedDaysAgo(45) }),
  plannerItem({ id: "pi-6", title: "The reminder log does not say who turned a reminder off", priority: "low", reportedOn: reportedDaysAgo(120) }),
  plannerItem({ id: "pi-7", title: "A weekly digest of sent reminders", kind: "idea", status: "shaping", reportedOn: reportedDaysAgo(50), conversation: { id: "c-7", kind: "shape", title: "Weekly digest", startedBy: "tester", mine: true } }),
  plannerItem({ id: "pi-8", title: "Why some reminders arrive twice", status: "shaping", reportedOn: reportedDaysAgo(50), conversation: { id: "c-8", kind: "investigate", title: "Reminders twice", startedBy: "tester", mine: true } }),
  plannerItem({ id: "pi-9", title: "The quiet hours setting is saved for every customer", status: "needs_confirmation", reportedOn: reportedDaysAgo(120) }),
  // Low priority: a dimmed Closed row's amber High word falls under 4.5:1 (since epic #210), a separate fix.
  plannerItem({ id: "pi-10", title: "Reminder times ignore summer time", priority: "low", status: "closed", reportedOn: reportedDaysAgo(120) }),
];

const plannerList: PlannerListPage = {
  orgs: [{ id: IDS.org, role: "admin" }],
  projects: [{ id: "p1", name: "A project with a fairly long name for a phone", orgId: IDS.org, canWrite: true }],
  noProject: 1,
  rows: plannerItems.map((i) => ({ ...i, commentLines: 0, latestComment: null })),
  total: plannerItems.length,
  page: 1,
  pageSize: 50,
  areas: [
    { area: plannerItems[0]!.area, count: plannerItems.filter((i) => i.area && i.status !== "closed").length },
    { area: "", count: 1 },
  ],
  reporters: [...new Set(plannerItems.map((i) => i.reportedBy))],
};

const plannerComments: PlannerComment[] = [
  {
    id: "pc-1",
    entry: "comment",
    authorKind: "person",
    author: "tester",
    body: `Seen again on Tuesday; see ${LONG_URL}`,
    fromStatus: null,
    toStatus: null,
    createdAt: when,
  },
];

const testCase = (over: Partial<TestCaseRow> & { id: string; title: string }): TestCaseRow => ({
  caseId: "ST-1",
  status: "ready",
  open: true,
  state: "factory:manual-test",
  execution: { kind: "simulated" },
  simulated: null,
  repo: LONG_REPO,
  htmlUrl: "https://github.com/acme/api/issues/21",
  epicId: IDS.epic,
  scenario: "9-st-1",
  scenarioPath: "beacon/sim/scenarios/9-st-1.json",
  runnable: true,
  ...over,
});

const testsView: TestsView = {
  project: { id: "p1", name: "A project with a fairly long name for a phone", orgId: IDS.org },
  repos: [
    {
      id: "r1",
      fullName: LONG_REPO,
      stagingBranch: "staging",
      defaultBranch: "main",
      sim: { runRepo: "acme/infra", statusContext: "acme/sim-scenarios", pack: "beacon/sim/scenarios", workflow: "sim-scenarios.yml", reportArtifact: "sim-scenarios-report" },
    },
  ],
  epics: [
    {
      id: IDS.epic,
      title: "Payment reminders",
      repo: LONG_REPO,
      htmlUrl: null,
      open: true,
      plan: null,
      cases: [
        testCase({ id: IDS.testCase, title: "A reminder that is already late goes out at once", status: "failed", simulated: { run: 41, sha: "abc1234", runUrl: null, result: "failed", failures: ["step 2"] } }),
        testCase({ id: "case-2", title: "The reminder reads well to a customer", execution: { kind: "manual", reason: "a person judges the words" }, scenario: null, scenarioPath: null, runnable: false }),
      ],
    },
  ],
  simError: null,
  canRun: true,
};

const testRuns: SimTestRun[] = [
  {
    id: "str-1",
    by: "a-person-with-a-long-github-login",
    at: when,
    scenarios: [{ name: "9-st-1", caseIssueId: IDS.testCase, title: "A reminder that is already late goes out at once" }],
    status: "completed",
    conclusion: "failure",
    runUrl: "https://github.com/acme/infra/actions/runs/601",
    results: [{ name: "9-st-1", result: "fail", failures: [`step 2: expected one reminder, got ${"a-very-long-unbroken-value-".repeat(4)}`] }],
    error: null,
  },
];

const testCaseView: TestCaseView = {
  project: testsView.project,
  epic: { id: IDS.epic, title: "Payment reminders", htmlUrl: null, plan: null },
  case: testsView.epics[0]!.cases[0]! as TestCaseRow,
  bodyHtml: "<p>The steps are in the test plan.</p>",
  history: [{ author: "factory-bot", isAgent: true, at: when, htmlUrl: "", bodyHtml: "<p>Failed in the simulated environment.</p>" }],
  scenario: { name: "9-st-1", path: "beacon/sim/scenarios/9-st-1.json", ref: "staging", content: JSON.stringify({ name: "9-st-1", covers: [`${LONG_REPO}#9 ST-1`] }) },
  canRun: true,
  runs: testRuns,
};

/** Every recorded answer, by path (and, where it matters, query). */
export const answers: Record<string, unknown> = {
  "/api/me": me,
  "/api/setup/status": setup,
  "/api/my-work": myWork,
  "/api/running": { running },
  "/api/board": { columns: [], cards },
  "/api/projects": projects,
  "/api/projects/p1/members": {
    people: [
      { userId: "u-1", login: "tester", name: null, role: "owner", added: false, always: true },
      { userId: "u-2", login: "a-person-with-a-long-github-login", name: "A Person With A Long Name", role: "member", added: true, always: false },
    ],
  },
  "/api/projects/p1/permissions": {
    repos: [LONG_REPO],
    production: ["a-person-with-a-long-github-login"],
    staging: [],
    mixed: false,
    members: ["a-person-with-a-long-github-login", "tester"],
  },
  "/api/estates": estates,
  "/api/installations": {
    installations: [
      {
        installationId: 1,
        accountId: 1,
        account: "acme",
        accountType: "Organization",
        avatarUrl: null,
        estateId: IDS.estate,
        estateName: "acme",
        installUrl: null,
        configureUrl: null,
        repos: [],
      },
    ],
  },
  [`/api/estates/${IDS.estate}/onboarding`]: onboarding,
  "/api/orchestrator/usage": { usage: null },
  "/api/runs/recent": { runs: recentRuns, hasMore: false },
  "/api/flow": flow,
  [`/api/epics/${IDS.epic}`]: workspace,
  [`/api/epics/${IDS.epic}/gate`]: gate,
  [`/api/epics/${IDS.epic}/tree`]: tree,
  [`/api/epics/${IDS.epic}/timeline`]: { events: [{ type: "state", at: when, detail: "Design approved", actor: "tester" }] },
  [`/api/epics/${IDS.epic}/decisions`]: { decisions: [] },
  [`/api/epics/${IDS.epic}/artifact`]: artifact,
  [`/api/epics/${IDS.epic}/qa`]: { conversations: [], enabled: true, via: "claude", budget: null },
  [`/api/epics/${IDS.gateEpic}`]: gateWorkspace,
  [`/api/epics/${IDS.gateEpic}/gate`]: designGate,
  [`/api/epics/${IDS.gateEpic}/qa`]: { conversations: [], enabled: true, via: "claude", budget: null },
  [`/api/epics/${IDS.gateEpic}/timeline`]: { events: [] },
  [`/api/epics/${IDS.gateEpic}/decisions`]: { decisions: [] },
  [`/api/epics/${IDS.task}`]: taskWorkspace,
  [`/api/epics/${IDS.task}/qa`]: { conversations: [], enabled: true, via: "claude", budget: null },
  [`/api/epics/${IDS.task}/timeline`]: { events: [] },
  [`/api/epics/${IDS.task}/decisions`]: { decisions: [] },
  [`/api/threads/${IDS.thread}`]: thread,
  "/api/work/targets": targets,
  "/api/planner": plannerList,
  [`/api/planner/${IDS.plannerItem}`]: { item: plannerItems[0], comments: plannerComments, role: "admin" },
  "/api/activity": {
    lines: [
      { at: when, who: "tester", person: true, text: "approved the design (G2)", stage: "factory:design-approved", repo: LONG_REPO, epicId: IDS.epic },
      { at: later, who: "the Implementer", person: false, text: "started task(9): reminder schedule", stage: "factory:ready", repo: LONG_REPO, epicId: IDS.epic },
    ],
  },
  "/api/environments": environments,
  "/api/sim-runs": { sims: [] },
  "/api/tests": testsView,
  "/api/tests/runs": { runs: testRuns },
  [`/api/tests/cases/${IDS.testCase}`]: testCaseView,
  "/api/shape?kind=tests&caseId=none&projectId=p1": { conversations: [] },
  [`/api/shape?kind=tests&caseId=${IDS.testCase}`]: { conversations: [] },
  "/api/blocked": { issues: [] },
  "/api/me/telegram": { enabled: true, botUsername: "compass_factory_bot", linked: false },
  "/api/me/agent-token": { set: true, updatedAt: "2026-12-01T09:00:00Z", lastUsedAt: "2026-12-09T15:30:00Z" },
  "/api/me/token-waits": { waits: [] },
  [`/api/orgs/${IDS.org}/tools`]: tools,
  [`/api/orgs/${IDS.org}/models`]: models,
  [`/api/orgs/${IDS.org}/models/available`]: availableModels,
  [`/api/orgs/${IDS.org}/settings`]: settings,
  "/api/ops/ingestion": ingestion,
  "/api/decisions": {
    decisions: [
      {
        id: "d1",
        title: "Send reminders in the customer's own time zone",
        context: "Customers in Sydney got reminders at 3am.",
        options: ["Server time", "Customer time zone"],
        chosen: "Customer time zone",
        consequences: null,
        decidedBy: "tester",
        status: "decided",
        supersedesId: null,
        createdAt: when,
      },
    ],
  },
  [`/api/orchestrator/runs/${IDS.run}`]: orchestratorRun,
  [`/api/orchestrator/runs/${IDS.run}/transcript`]: {
    transcript: `$ pnpm test --reporter=verbose -- ${"a-very-long-unbroken-argument-".repeat(8)}\nall tests passed`,
  },
  "/api/shape": { conversations: shapeSummaries },
  "/api/shape?kind=investigate": { conversations: investigateSummaries },
  [`/api/shape/${IDS.shape}`]: conversation(IDS.shape, "shape", "Reminders in the customer's own time zone"),
  [`/api/shape/${IDS.investigate}`]: conversation(IDS.investigate, "investigate", "Reminders went out twice on Tuesday"),
  "/api/shape?kind=sim-run": { conversations: simRunSummaries },
  [`/api/shape/${IDS.simRun}`]: conversation(IDS.simRun, "sim-run", "Sim failures: the voice key is missing"),
};

/** The recorded answer for a request URL, or undefined when there is none. */
export function answerFor(url: URL): unknown {
  const withQuery = `${url.pathname}${url.search}`;
  if (withQuery in answers) return answers[withQuery];
  if (url.pathname in answers) return answers[url.pathname];
  return undefined;
}
