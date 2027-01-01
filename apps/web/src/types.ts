// Decision types are shared with the API (packages/core/src/decisions).
import type { AttentionEntry, BoardCard, BugRollup, RunningItem, TaskRollup, TestRollup } from "@console/decisions/types";
export type { AttentionEntry, BoardCard, BugRollup, RunningItem, TaskRollup, TestRollup };

/** DTO shapes mirroring the API responses. */

export interface SetupStatus {
  configured: boolean;
  source: "database" | "environment" | null;
  appSlug: string | null;
  /** The registered App's numeric id, shown so an operator can confirm which App is in use. */
  appId: string | null;
  /** The OAuth client id — public by construction, so the edit form can prefill it. */
  clientId: string | null;
  /** Whether a webhook secret is stored (the secret itself never leaves the API). */
  hasWebhookSecret: boolean;
  /** Whether this caller may register or edit the GitHub App (first-run bootstrap, or the signed-in App owner). */
  canEditApp: boolean;
  hasMasterKey: boolean;
  /** Set when a stored registration exists but cannot be decrypted. */
  credentialError: string | null;
  publicOrigin: string;
  insightEnabled: boolean;
  devLogin: boolean;
  /** When true, the home page can wipe the stored GitHub App registration (APP_RESET=true). */
  appReset: boolean;
}

export interface InstallationSummary {
  installationId: number | null;
  accountId: number | null;
  account: string;
  accountType: string;
  avatarUrl: string | null;
  estateId: string | null;
  estateName: string | null;
  /** GitHub App install/configure URL for this account, when the slug is known. */
  installUrl: string | null;
  /** Existing installation settings — add/remove repos or fix permissions. */
  configureUrl: string | null;
  repos: Array<{
    id: number | null;
    nodeId: string;
    fullName: string;
    defaultBranch: string;
    private: boolean;
    connected: boolean;
    /** False when the repo is visible to you but not yet granted to the GitHub App. */
    inInstallation: boolean;
  }>;
}

export interface Me {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  orgs: Array<{ id: string; name: string; role: string }>;
}

/** The owner-only ingestion log (/api/ops/ingestion): the server-side pipeline, on the web. */
export interface IngestionLog {
  summary: {
    lastReceivedAt: string | null;
    lastProcessedAt: string | null;
    /** Deliveries not yet projected. */
    pending: number;
    /** Pending deliveries whose last processing attempt errored. */
    failing: number;
    total: number;
  };
  deliveries: Array<{
    deliveryGuid: string;
    event: string;
    action: string | null;
    repo: string | null;
    receivedAt: string;
    processedAt: string | null;
    error: string | null;
  }>;
  reconciles: Array<{
    id: string;
    estateName: string | null;
    trigger: string;
    startedAt: string;
    finishedAt: string | null;
    reposWalked: number;
    issuesSeen: number;
    pullsSeen: number;
    errors: string[];
  }>;
}

/** Webhook pipeline health, returned alongside /api/estates. */
export interface IngestionHealth {
  /** Newest webhook delivery received — null means GitHub has never reached this Console. */
  lastReceivedAt: string | null;
  /** Newest delivery the worker finished projecting. */
  lastProcessedAt: string | null;
  /** Deliveries recorded but not yet processed (a growing number means the worker or Redis is down). */
  pending: number;
}

export interface EstateSummary {
  id: string;
  name: string;
  lastSyncedAt: string | null;
  stale: boolean;
  repos: Array<{
    id: string;
    fullName: string;
    defaultBranch: string;
    stagingBranch: string | null;
    factoryEnabled: boolean;
    lastSyncedAt: string | null;
  }>;
}


export type Phase = "specifying" | "planning" | "building" | "shipping" | "held";

export interface DepNode {
  id: string;
  number: number;
  title: string;
  state: string | null;
  open: boolean;
  htmlUrl: string;
}

export interface MineRow {
  issueId: string;
  epicId: string;
  number: number;
  title: string;
  repo: string;
  kind: string;
  state: string | null;
  phase: Phase;
  whyMine: "assigned" | "author";
  freshness: { lastMovedAt: string; quietDays: number };
  blocked: boolean;
  rollup?: TaskRollup;
}

export interface WaitingRow {
  issueId: string;
  number: number;
  title: string;
  repo: string;
  epicId: string;
  blocker: {
    issueId: string;
    number: number;
    title: string;
    state: string | null;
    phase: Phase;
    htmlUrl: string;
    assignees: string[];
    ageDays: number | null;
  };
}

export interface MyWork {
  needsYou: AttentionEntry[];
  mine: MineRow[];
  waitingOn: WaitingRow[];
}

export interface FlowData {
  estates: Array<{ id: string; name: string; milestones: FlowMilestone[] }>;
}

export interface FlowMilestone {
  title: string;
  trackerState: string | null;
  epics: FlowEpic[];
}

export interface FlowEpic {
  epicId: string;
  number: number;
  title: string;
  repo: string;
  state: string | null;
  phase: Phase;
  daysInState: number;
  rollup: TaskRollup;
  blockedCount: number;
  gate: { gate: string; label: string; approvers: string[] } | null;
  /** The epic carries `factory:expedite`. */
  expedited: boolean;
  /** Open PRs tied to this epic by the factory's branch naming — for a fast-track epic, the PR awaiting merge. */
  prs: EpicPr[];
  tasks: Array<{
    issueId: string;
    number: number;
    title: string;
    state: string | null;
    phase: Phase;
    open: boolean;
    assignees: string[];
    ageDays: number;
    blockedBy: number[];
  }>;
}

export interface EpicPr {
  number: number;
  title: string;
  kind: string;
  draft: boolean;
  ciStatus: string | null;
  htmlUrl: string;
}

export interface IssuePeekData {
  issue: {
    id: string;
    number: number;
    title: string;
    repo: string;
    kind: string;
    state: string | null;
    phase: Phase;
    open: boolean;
    htmlUrl: string;
    assignees: string[];
    author: string | null;
  };
  sentence: string;
  nextMover: string | null;
  gate: { gate: string; label: string; approvers: string[] } | null;
  deps: { blockedBy: DepNode[]; blocks: DepNode[] };
  lastEvent: { at: string; detail: string; actor: string | null } | null;
  /** `questions` is the role's `Questions for you:` list (FACTORY.md §1a rule 13); `question` is its first entry or, for older comments, the first line. */
  blocked: { since: string | null; question: string | null; questions?: string[] } | null;
  /** Open PRs tied to this issue by the factory's branch naming (fast-track: the PR awaiting merge). */
  prs: EpicPr[];
  epicId: string;
}





/**
 * A task the factory will not move on by itself: it stopped re-running the
 * role (its last runs changed nothing), or the task's pull request goes to a
 * branch other than the item's, so the merge onto the item never comes.
 */
export type TaskHalt =
  | { kind: "repeat-stop"; role: string | null; questions: string[]; at: string }
  | { kind: "off-epic"; base: string; prUrl: string };

export interface EpicWorkspace {
  epic: {
    id: string;
    number: number;
    title: string;
    bodyHtml: string;
    state: string | null;
    open: boolean;
    author: string | null;
    htmlUrl: string;
    labels: string[];
    /** Derived progress where the label cannot carry it; null means use the label. */
    status: string | null;
    /** The stage the epic's work is actually in (the label stays at design-approved for the whole build); null: use `state`. */
    stage?: string | null;
    nextStep: NextStep;
    /** When the epic reached its current state. */
    inStateSince?: string;
    /** A factory run live on the epic itself, with the orchestrator's word for the role when it can say. */
    running?: { role: string | null; runId: string | null } | null;
    /** The factory's newest comment on the epic asks a person something, and nobody has answered since. */
    openQuestions?: { questions: string[]; at: string; htmlUrl: string | null } | null;
  };
  /** `noStaging`: the repo has no integration branch; its releases go straight to production. */
  repo: { id: string; fullName: string; defaultBranch: string; noStaging?: boolean };
  pipeline: string[];
  gate: { gate: string; label: string; amApprover: boolean; approvers: string[] } | null;
  /**
   * The expedite marker and its toggle: on/off from the label, whether it may
   * be flipped here and why not, and the Console's record of the last flip —
   * `lastFlip.on` while `on` is false is the factory having reverted it.
   */
  expedite: {
    on: boolean;
    available: boolean;
    dormant: boolean;
    reason: string | null;
    lastFlip: { on: boolean; actor: string | null; at: string } | null;
  };
  /** The task start gate — who may Approve a `factory:ready` task into build. */
  startGate: { approvers: string[]; amApprover: boolean };
  tasks: Array<{
    id: string;
    number: number;
    title: string;
    kind: string;
    caseId: string | null;
    /** A case's kind (FACTORY.md §4b, Simulated cases): simulated, or manual with the reason. */
    execution?: SimulatedCaseExecution | null;
    /** The newest simulated run's verdict on this case. */
    simulated?: SimulatedCaseVerdict | null;
    /** The fix already filed for this case (`Blocked by #<n>`). */
    fixFiled?: number | null;
    state: string | null;
    open: boolean;
    htmlUrl: string;
    blockedBy: DepNode[];
    blocks: DepNode[];
    /** Where this task stands at the start gate — see `startStatusLabel`. */
    nextStep: NextStep;
    startStatus: TaskStartStatus;
    /** A factory run is live on this task now, and which role it is. */
    running?: boolean;
    runningRole?: string | null;
    /** The live orchestrator run on this task, and the repo the task is in. */
    runId?: string | null;
    repo?: string;
    /** The start gate is open AND still takes an approval: draw the button. */
    approvable: boolean;
    /** Why a task that looks like it is moving is not: see `TaskHalt`. */
    halt?: TaskHalt | null;
  }>;
  rollup: TaskRollup;
  blockedSubIssues: Array<{ id: string; number: number; title: string; htmlUrl: string }>;
  change: { id: string; slug: string; status: string } | null;
  artifacts: Array<{ id: string; kind: string; path: string; latestSha: string | null; mergedSha: string | null; diverged: boolean }>;
  threads: Array<{ id: string; topicKind: string; topicRef: string; title: string; status: string; entryCount: number }>;
  /**
   * The epic's system-test standing (FACTORY.md §4b) — what the Tests tab
   * renders when there are no cases to render.
   *
   * `enabled` is the repo's mirrored `.github/factory-testing.json`: null
   * means the Console has not read the file, which is not the same as tests
   * being off and must not render as it.
   */
  /**
   * The epic's bug reports (FACTORY.md §4c) and whether another may be
   * raised here — the Tests tab's second half. `enabled: null` is an unread
   * policy, not bugs being off.
   */
  bugs: {
    enabled: boolean | null;
    rows: Array<{
      id: string;
      number: number;
      title: string;
      state: string | null;
      open: boolean;
      htmlUrl: string;
      /** The task(s) filed to fix it. */
      fixes: DepNode[];
      nextStep: NextStep;
    }>;
    report: { offered: boolean; reason: string | null };
  };
  systemTests: {
    enabled: boolean | null;
    mode: "gate" | "advisory" | null;
    /** Where the cases run. On `staging` they wait for the staging release (gate GS). */
    runOn?: "epic" | "staging" | null;
    /** A plan exists: the document, the cases, or both. */
    planned: boolean;
    /** The newest simulated run recorded on this epic, and the regressions it named. */
    simulatedRun?: { run: number; runUrl: string | null; regressions: string[] } | null;
    /** The plan document. `merged: false` is why cases are not runnable yet. */
    plan: { path: string; merged: boolean } | null;
    /** Whether to offer Plan tests, and — when not — why not. */
    planTests: { offered: boolean; reason: string | null };
  };
  freshness: { lastSyncedAt: string | null; stale: boolean };
  orchestrator: {
    engine: "github-actions" | "software-factory";
    githubActionsEnabled: boolean;
    canStart: boolean;
  };
}

export interface TimelineEvent {
  type: "state" | "run";
  at: string;
  detail: string;
  actor: string | null;
  link?: string;
}

export interface ArtifactView {
  path: string;
  ref: string;
  sha: string;
  markdown: string;
  html: string;
  otherSha: string | null;
}

export interface ThreadDetail {
  id: string;
  title: string;
  topicKind: string;
  topicRef: string;
  status: string;
  /** The issue is at factory:blocked, and these are the questions the role asked (FACTORY.md §1a rule 13). */
  blocked?: boolean;
  questions?: string[];
  entries: Array<{
    id: string;
    source: string;
    author: string | null;
    bodyHtml: string;
    isAgent: boolean;
    isApproval: boolean;
    htmlUrl: string | null;
    createdAt: string;
  }>;
}

export interface GatePanelData {
  gate: string;
  label: string;
  state: string | null;
  amApprover: boolean;
  approvers: string[];
  /** The gate whose list is standing in, when this gate's own is unset (GS → release). */
  approversFrom: string | null;
  commentApprovable: boolean;
  /** Gate GS only: what the factory assembled, which is what GS decides on. */
  assembly: {
    cases: Array<{
      number: number;
      title: string;
      state: string | null;
      open: boolean;
      htmlUrl: string;
      caseId: string | null;
      verdict: "passed" | "failed" | "runnable" | "pending" | "skipped";
      verdictBy: string | null;
      verdictAt: string | null;
      id?: string;
      execution?: SimulatedCaseExecution | null;
      simulated?: SimulatedCaseVerdict | null;
      fixFiled?: number | null;
    }>;
    testsOutstanding: number;
    simulatedRun?: { run: number; runUrl: string | null; regressions: string[] } | null;
    /** Bug reports raised against this epic (FACTORY.md §4c). */
    bugs: Array<{ number: number; title: string; state: string | null; open: boolean; htmlUrl: string }>;
    bugsOpen: number;
    tasks: Array<{ number: number; title: string; state: string | null; open: boolean; htmlUrl: string }>;
    allGreen: boolean;
    report: { author: string | null; at: string; html: string; htmlUrl: string | null } | null;
    prs: PrSummary[];
  } | null;
  /** Gate GS already approved: the factory is finishing the release; `ask` is what it still needs from a person. */
  releaseApproved?: { by: string; at: string | null; ask: string | null; askLink: string | null } | null;
  documentPrs: PrSummary[];
  releasePrs: PrSummary[];
  artifacts: Array<{ path: string; kind: string; sha: string | null; mergedSha: string | null; html: string | null }>;
  currentSha: string | null;
  changedSinceLastView: boolean;
  lastViewedSha: string | null;
  openQuestions: Array<{ id: string; title: string; topicRef: string; entryCount: number }>;
}

export interface PrSummary {
  id: string;
  number: number;
  title: string;
  kind: string;
  state: string;
  draft: boolean;
  ciStatus: string | null;
  headRef: string;
  baseRef: string;
  htmlUrl: string;
}

export interface Decision {
  id: string;
  title: string;
  context: string | null;
  options: string[];
  chosen: string | null;
  consequences: string | null;
  decidedBy: string | null;
  status: string;
  supersedesId: string | null;
  createdAt: string;
}

export interface BlockedIssue {
  id: string;
  number: number;
  title: string;
  repo: string;
  epicId: string;
  htmlUrl: string;
  ageDays: number;
}

export interface QaData {
  conversations: Array<{
    id: string;
    visibility: string;
    messages: Array<{ role: string; body: string; citations: Citation[]; createdAt: string }>;
  }>;
  enabled: boolean;
  /** "claude": the orchestrator's Claude CLI on the factory's subscription token (tried first); "api": the org's API key. */
  via?: "claude" | "api";
  /** The provider/model this org's questions run on (org override or instance default). */
  provider?: string;
  model?: string;
  budget: { used: number; total: number } | null;
}

export interface TreeDep {
  id: string;
  number: number;
  title: string;
  state: string | null;
  open: boolean;
  htmlUrl: string;
  repo: string;
  inTree: boolean;
}

/**
 * The start gate has three moments and one of them wants a button — the API
 * derives this from the run marker and the approval comment, because the
 * `factory:ready` label alone covers all three (see core/start-gate.ts).
 */
export type TaskStartStatus = "none" | "awaiting" | "approved" | "running" | "stalled" | "auto";

/**
 * What is expected of the next actor — the same answer the factory posts on
 * the issue when a run ends, shown beside the state it belongs to. A state is
 * not an instruction: "In review" means "start the Reviewer", and until this
 * was on screen nothing said so.
 */
export interface NextStep {
  who: string;
  how: string;
  /** The role a person has to start here, when that is the move. */
  startRole: "architect" | "reviewer" | "qa" | "release" | "ops" | null;
  startLabel: string | null;
  waitsOnPerson: boolean;
  /**
   * The factory takes this hop itself (expedite). `startRole` may still be
   * set — a human may take any stage over — so the Console shows the automatic
   * cue and keeps the manual start behind an explicit affordance.
   */
  automatic: boolean;
}

export interface TreeNode {
  id: string;
  number: number;
  title: string;
  state: string | null;
  open: boolean;
  htmlUrl: string;
  repo: string;
  crossRepo: boolean;
  assignees: string[];
  blockedBy: TreeDep[];
  blocks: TreeDep[];
  waiting: boolean;
  agentHalted: boolean;
  nextStep: NextStep;
  startStatus: TaskStartStatus;
  approvable: boolean;
}

export interface EpicTree {
  epic: {
    id: string;
    number: number;
    title: string;
    state: string | null;
    open: boolean;
    htmlUrl: string;
    repo: string;
    gate: { gate: string; label: string } | null;
    rollup: TaskRollup;
    /** Derived progress where the label cannot carry it; null means use the label. */
    status: string | null;
    nextStep: NextStep;
    /** The epic carries `factory:expedite`; every node below inherits it. */
    expedited: boolean;
  };
  startGate: { approvers: string[]; amApprover: boolean };
  nodes: TreeNode[];
}

export interface OrgSettings {
  id: string;
  name: string;
  role: string;
  orchestrator: {
    engine: "github-actions" | "software-factory";
    githubActionsEnabled: boolean;
  };
  insight: {
    provider: string;
    model: string | null;
    hasKey: boolean;
    defaultModel: string;
    globalKeyConfigured: boolean;
    providers: string[];
  };
  branches: {
    defaultBranch: string | null;
    stagingBranch: string | null;
  };
  allowedSecrets: string[];
  retainedSecrets: Array<{ name: string; updatedAt: string; updatedBy: string | null }>;
}

export interface ProjectsData {
  projects: Array<{ id: string; orgId: string; name: string; repos: Array<{ id: string; fullName: string }> }>;
  unassigned: Array<{ id: string; orgId: string; fullName: string }>;
}

export interface SecretWriteResult {
  name: string;
  stored?: boolean;
  githubActions?: boolean;
  results: Array<{ repo: string; ok: boolean; error?: string }>;
}

export interface Citation {
  kind: string;
  ref: string;
  detail?: string;
}

export interface OnboardingState {
  estateId: string;
  orchestrator: {
    engine: "github-actions" | "software-factory";
    githubActionsEnabled: boolean;
  };
  repos: Array<{
    repoId: string;
    fullName: string;
    factoryEnabled: boolean;
    steps: Record<string, { status: string; detail: Record<string, unknown>; updatedAt: string }>;
  }>;
}

export interface ValidationResult {
  ok: boolean;
  checks: Array<{ check: string; ok: boolean | null; detail: string }>;
}


/** One finished factory run, from GET /api/runs/recent. */
export interface PastRunItem {
  runId: string;
  repo: string;
  number: number;
  /** The task or epic the run was on, when the Console knows it. */
  title: string | null;
  kind: string | null;
  epicId: string | null;
  epicNumber: number | null;
  role: string;
  /** success | error | timeout | no_op */
  outcome: string;
  startedAt: string;
  finishedAt: string;
  seconds: number;
  model: string | null;
  error: string | null;
  /** The run's log can still be opened. */
  hasLog: boolean;
}

/** GET /api/orchestrator/usage — the orchestrator's GET /usage. */
export interface FactoryUsage {
  as_of: string;
  window_hours: number;
  runs: number;
  measured_runs: number;
  active_runs: number;
  total_tokens: number;
  cost_usd: number;
  limit: { reached: boolean; resets_at: string | null; waiting_issues: string[]; message: string | null };
  /** Rate-limit detail a run reported, if any (e.g. five_hour.used_percentage). */
  rate_limit: Record<string, unknown> | null;
  /** The signed-in person's own five-hour session, from their newest run; absent from older orchestrators. */
  session?: SessionWindow | null;
}

/** One person's five-hour subscription window, as their last run reported it. */
export interface SessionWindow {
  /** 0-100, or null when the run reported only the reset time. */
  used_percent: number | null;
  resets_at: string | null;
  /** The window is used up: runs on this token wait for the reset. */
  limited: boolean;
  /** When the reading was taken (the run's end). */
  reported_at: string;
}

/* Shape — a chat that turns an idea into work (GET/POST /api/shape…). */
/** The epic a Shape idea is about, when it is about one. */
export interface ShapeEpicRef {
  id: string;
  number: number;
  title: string;
  state: string | null;
}

export interface ShapeConversationSummary {
  id: string;
  title: string;
  /** False for a teammate's conversation (listed under Team). */
  mine?: boolean;
  /** Who started it. */
  owner?: string;
  /** `investigate`: finding what went wrong in production. `sim-run`: a simulated run's failures. Absent or `shape`: shaping an idea. */
  kind?: "shape" | "investigate" | "sim-run";
  /** Null for a new product, which has no repository until it is opened as work. */
  repo: string | null;
  repoId: string | null;
  /** `project`: the idea spans every factory-enabled repository of the project; `new`: a new product, no code; `repo` is the default. */
  scope?: "repo" | "project" | "new";
  projectName?: string | null;
  updatedAt: string;
  hasSpec: boolean;
  issueUrl: string | null;
  epic?: ShapeEpicRef | null;
}

export interface ShapeAttachment {
  id: string;
  name: string;
  mime: string;
  url: string;
}

export interface ShapeMessage {
  id: string;
  role: "user" | "assistant";
  body: string;
  bodyHtml: string;
  mocks: Array<{ html: string }>;
  /** Mermaid diagrams the answer carried, drawn below its prose. */
  diagrams?: Array<{ code: string }>;
  /** A repository Claude proposed for a new product; Compass asks the person to confirm it. */
  repoProposal?: { name: string; description: string; private: boolean; project: string } | null;
  /** Claude proposed opening the idea as work; Compass asks the person to confirm it. */
  workProposal?: { title: string; fast: boolean } | null;
  /** A test talk proposed new system test cases; Compass opens them as work on a button. */
  testsProposal?: TestsProposal | null;
  attachments: ShapeAttachment[];
  /** A question's asker: conversations are open to the team. */
  author?: string;
  /** False when a teammate asked it. */
  mine?: boolean;
  /** An answer is written in the background: pending until it lands, failed with `error` when it did not. */
  status?: "pending" | "done" | "failed";
  /** A pending answer that still waits for a free Claude session. */
  queued?: boolean;
  error?: string | null;
  createdAt: string;
}

export interface ShapeConversation {
  conversation: {
    id: string;
    /** False when a teammate started it: anyone in the team may open it, ask in it and open its work. */
    mine?: boolean;
    /** Who started it. */
    owner?: string;
    kind?: "shape" | "investigate" | "tests" | "sim-run";
    title: string;
    repoId: string | null;
    repo: string | null;
    scope?: "repo" | "project" | "new";
    /** The project around the idea, with the repositories the work may open in. */
    project?: { id: string; name: string; repos: Array<{ id: string; fullName: string }> } | null;
    /** A new product: every factory repository it may open in. */
    homes?: Array<{ id: string; fullName: string }>;
    orgId?: string;
    spec: string | null;
    specUpdatedAt: string | null;
    /** The requirement is written in the background. */
    specStatus?: "idle" | "pending" | "done" | "failed";
    /** While pending: it still waits for a free Claude session. */
    specQueued?: boolean;
    specError?: string | null;
    issueUrl: string | null;
    issueId: string | null;
    /** Set when the idea is about an epic: it reads the epic's branch and documents. */
    epic?: ShapeEpicRef | null;
    /** The planner item the conversation started from (epic #210); null once the item is deleted. */
    plannerItem?: { id: string; title: string } | null;
    /** A test talk about one case. */
    caseId?: string | null;
    /** A talk about a simulated run's failures: the run, and the cause it started from. */
    simRun?: { runRepo: string; runUrl: string; ranAt: string | null; groupCause: string | null; scenarios: number } | null;
  };
  messages: ShapeMessage[];
}

/** GET /api/environments: where the Claude sessions run. */
export interface EnvTurn {
  runId: string | null;
  /** The model the run uses, e.g. "claude-opus-5-5", once the orchestrator has recorded it. */
  model?: string | null;
  role: string;
  title: string | null;
  /** running · starting · waiting for a session · waiting (queued for the environment) */
  state: string;
  since: string | null;
}

export interface EnvNote {
  at: string | null;
  role: string;
  title: string | null;
  outcome: string;
  summary: string;
  runId: string | null;
  /** The model the run used, e.g. "claude-opus-5-5". */
  model?: string | null;
  /** The pull requests the run merged, oldest first, each with the branch it went onto. */
  merged?: EnvMerge[];
}

export interface EnvMerge {
  number: number;
  title: string;
  baseRef: string;
  url: string;
}

export interface EnvCard {
  id: string;
  kind: "staging" | "epic" | "task" | "issue";
  repo: string;
  title: string;
  issueId: string | null;
  epicId: string | null;
  active: EnvTurn | null;
  queue: EnvTurn[];
  notes: EnvNote[];
  lastUsedAt: string | null;
  /** Staging only: the epics already merged onto it and not yet shipped. */
  onStaging?: Array<{ ref: string; title: string }>;
  /** The pull requests behind this card, newest first (see the API's EnvCard). */
  pulls: EnvPull[];
}

export interface EnvPull {
  number: number;
  title: string;
  state: "open" | "merged" | "closed";
  mergedAt: string | null;
  headRef: string;
  baseRef: string;
  url: string;
}

export interface EnvLane {
  ref: string;
  epicId: string | null;
  title: string;
  epic: EnvCard | null;
  tasks: EnvCard[];
  tasksTotal: number;
  tasksMerged: number;
}

export interface EnvSession {
  runId: string | null;
  model?: string | null;
  role: string;
  title: string | null;
  staging: boolean;
  since: string | null;
}

export interface EnvironmentsView {
  available: boolean;
  sessions: { total: number; /** Free sessions builds may not take. */ keptForQuestions?: number; inUse: EnvSession[]; waiting: EnvSession[] } | null;
  staging: EnvCard[];
  lanes: EnvLane[];
  other: EnvCard[];
}

/** A repo's simulated scenario runs, as `/api/sim-runs` reads them. */
export interface SimRun {
  repo: string;
  /** The repo whose workflow runs the scenarios; its SIM_SCENARIOS variable is the switch. */
  runRepo: string;
  statusContext: string | null;
  /** Null when the variable could not be read; `reason` says why. */
  mode: "automatic" | "manual" | null;
  reason: string | null;
  latest: { state: string; description: string | null; url: string | null; sha: string } | null;
}

export interface SimRunsView {
  sims: SimRun[];
}

/** A case a failing scenario covers, as Compass holds it (title, not number). */
export interface SimCaseRef {
  id: string | null;
  title: string;
  epicId: string | null;
  epicTitle: string | null;
  repo: string;
}

/** Failing scenarios that share a cause, as `/api/sim-runs/last-run` groups them. */
export interface SimFailureGroup {
  key: string;
  /** The cause in words; the parts that vary read N, '…' or …. */
  cause: string;
  /** One real line of it. */
  example: string;
  count: number;
  scenarios: Array<{ name: string; result: string; failures: string[]; cases: SimCaseRef[]; scenarioPath: string | null }>;
}

/** The newest simulated run that tested something (runs that were held or batched are passed over). */
export interface SimLastRun {
  runRepo: string;
  run: {
    id: number;
    url: string;
    startedAt: string | null;
    finishedAt: string | null;
    conclusion: string | null;
    event: string | null;
    artifactId: number;
    api: string | null;
    tested: Array<{ repo: string; sha: string }>;
  } | null;
  counts: { total: number; passed: number; failed: number; other: number } | null;
  groups: SimFailureGroup[];
  /** Runs after it (or recent runs, when there is none) that tested nothing. */
  laterUntested: number;
  inProgress: { startedAt: string; url: string } | null;
  reason: string | null;
}

export type SimulatedCaseExecution = { kind: "simulated" } | { kind: "manual"; reason: string | null };

export interface SimulatedCaseVerdict {
  run: number;
  sha: string;
  runUrl: string | null;
  result: "passed" | "failed";
  /** The failing steps, as the scenario runner wrote them. */
  failures: string[];
}

/** Planner (epic #210): one row of the team's list, as `/api/planner` returns it. */
export type PlannerKind = "idea" | "bug" | "query";
export type PlannerPriority = "urgent" | "high" | "medium" | "low";
export type PlannerStatus = "new" | "shaping" | "in_progress" | "needs_confirmation" | "closed";

export interface PlannerItem {
  id: string;
  orgId: string;
  /** The item's projects this person may see, by name; empty while nobody has placed it. */
  projects: Array<{ id: string; name: string }>;
  area: string;
  title: string;
  kind: PlannerKind;
  priority: PlannerPriority;
  status: PlannerStatus;
  reportedBy: string;
  /** YYYY-MM-DD */
  reportedOn: string;
  sheetNumber: string | null;
  conversation: { id: string; kind: "shape" | "investigate"; title: string; startedBy: string; mine: boolean } | null;
  issue: { url: string; number: number; repo: string } | null;
  commentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlannerComment {
  id: string;
  entry: "comment" | "status";
  authorKind: "person" | "import" | "work";
  author: string;
  body: string;
  fromStatus: string | null;
  toStatus: string | null;
  createdAt: string;
}

/** One row of the planner grid: the item plus what its Comments cell shows (epic #252, design "API contract"). */
export interface PlannerRow extends PlannerItem {
  /** People's and the sheet's comments only; status lines are left out (design D6). */
  commentLines: number;
  latestComment: { body: string; author: string; authorKind: "person" | "import" | "work"; createdAt: string } | null;
}

/** A project in the planner; `canWrite` is false for a viewer. */
export interface PlannerProject {
  id: string;
  name: string;
  orgId: string;
  canWrite: boolean;
}

/** `GET /api/planner`: one page of rows, newest reported first, with the total and the area tabs' counts. */
export interface PlannerListPage {
  orgs: Array<{ id: string; role: string }>;
  /** The projects this person may see in the planner, by name. */
  projects: PlannerProject[];
  /** Open items in no project, for an admin to place; null for everyone else. */
  noProject: number | null;
  rows: PlannerRow[];
  /** Items matching every filter, across all pages. */
  total: number;
  /** The page answered, 1-based. */
  page: number;
  pageSize: number;
  /** Every area in scope, by name, "" (No area) last; each count follows every filter but the area. */
  areas: Array<{ area: string; count: number }>;
  /** Every "reported by" name in scope, for the header filter. */
  reporters: string[];
}

export interface PlannerItemView {
  item: PlannerItem;
  comments: PlannerComment[];
  role: string | null;
}

/* ------------------------------ Compass → Tests ------------------------------ */

export interface TestsProposal {
  title: string;
  repo: string | null;
  change: string | null;
  cases: Array<{ title: string; preconditions: string | null; steps: string[]; expected: string | null; simulated: boolean }>;
}

export type TestCaseStatus = "passed" | "failed" | "skipped" | "ready" | "waiting";

export interface TestCaseRow {
  id: string;
  title: string;
  caseId: string | null;
  status: TestCaseStatus;
  open: boolean;
  state: string | null;
  execution: SimulatedCaseExecution | null;
  simulated: SimulatedCaseVerdict | null;
  repo: string;
  htmlUrl: string;
  epicId: string | null;
  scenario: string | null;
  scenarioPath: string | null;
  runnable: boolean;
  /** When the case last changed on GitHub (ISO). */
  updatedAt?: string;
}

/** A case as GET /api/tests lists it: the single-test endpoint carries the rest. */
export type TestCaseListRow = Omit<TestCaseRow, "htmlUrl" | "state" | "caseId" | "scenarioPath" | "simulated"> & {
  simulated: Omit<SimulatedCaseVerdict, "failures" | "sha"> | null;
};

export interface SimSettings {
  runRepo: string;
  statusContext: string | null;
  pack: string;
  workflow: string;
  reportArtifact: string;
}

/** GET /api/tests?project= */
export interface TestsView {
  project: { id: string; name: string; orgId: string };
  repos: Array<{ id: string; fullName: string; stagingBranch: string | null; defaultBranch: string; sim: SimSettings | null }>;
  epics: Array<{
    id: string | null;
    title: string;
    repo: string;
    htmlUrl: string | null;
    open: boolean;
    plan: { path: string; merged: boolean } | null;
    cases: TestCaseListRow[];
  }>;
  simError: string | null;
  canRun: boolean;
}

/** A simulated run started from Compass → Tests. */
export interface SimTestRun {
  id: string;
  by: string;
  at: string;
  scenarios: Array<{ name: string; caseIssueId: string | null; title: string | null }>;
  /** dispatched (no run found yet) · queued · in_progress · completed */
  status: string;
  conclusion: string | null;
  runUrl: string | null;
  results: Array<{ name: string; result: string; failures: string[] }> | null;
  error: string | null;
}

/** GET /api/tests/cases/:id */
export interface TestCaseView {
  project: { id: string; name: string; orgId: string };
  epic: { id: string | null; title: string; htmlUrl: string | null; plan: { path: string; merged: boolean } | null };
  case: TestCaseRow;
  bodyHtml: string;
  history: Array<{ author: string | null; isAgent: boolean; at: string; htmlUrl: string; bodyHtml: string }>;
  scenario: { name: string; path: string; ref: string | null; content: string | null } | null;
  canRun: boolean;
  runs: SimTestRun[];
}
