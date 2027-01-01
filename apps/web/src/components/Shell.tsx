import { UpdateBar } from "./UpdateBar.js";
import { createContext, useContext, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api.js";
import { applyTheme, cycleTheme, getThemePref, type ThemePref } from "../theme.js";
import { useFocus } from "../lib/filter.js";
import { isOrgAdminRole, canReachSettings } from "../lib/labels.js";
import { decisionCards } from "../lib/work.js";
import type { BoardCard, Me, MyWork, ProjectsData, RunningItem, SetupStatus } from "../types.js";
import { repoColor } from "./RepoChip.js";
import { Sheet } from "./Sheet.js";
import { HaltBar } from "./HaltBar.js";
import { PageErrorBoundary } from "./ErrorBoundary.js";
import { TokenNeededBar, useTokenWaits } from "./PersonalToken.js";
import { RunsBadge } from "./RunsBadge.js";
import { UsageBadge } from "./UsageBadge.js";

export interface HaltState {
  title: string;
  detail?: string | null;
  actionLabel: string;
  onAction: () => void;
}

const HaltCtx = createContext<{ halt: HaltState | null; setHalt: (h: HaltState | null) => void } | null>(null);

export function useHalt() {
  const ctx = useContext(HaltCtx);
  if (!ctx) throw new Error("useHalt outside Shell");
  return ctx;
}

/** The left menu, hidden or shown, as this browser last had it. */
const NAV_KEY = "compass.nav.collapsed";

function readNavCollapsed(): boolean {
  try {
    return localStorage.getItem(NAV_KEY) === "1";
  } catch {
    return false;
  }
}

export { canReachSettings } from "../lib/labels.js";

export function Shell({
  me,
  setup,
  children,
}: {
  me: Me;
  setup: SetupStatus | undefined;
  children: ReactNode;
}) {
  const [halt, setHalt] = useState<HaltState | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(readNavCollapsed);
  const [themePref, setThemePref] = useState<ThemePref>(getThemePref());
  const toggleNav = () => {
    const next = !navCollapsed;
    setNavCollapsed(next);
    try {
      localStorage.setItem(NAV_KEY, next ? "1" : "0");
    } catch {
      /* the choice lasts until the page is reloaded */
    }
  };
  const location = useLocation();
  const showSettings = canReachSettings(me, setup);
  const focus = useFocus();
  // The Decisions badge counts work items, not issues: sixteen test cases on
  // one epic are one decision for the tester.
  const myWork = useQuery({ queryKey: ["my-work", focus.key], queryFn: () => api.get<MyWork>(`/api/my-work${focus.qs}`) });
  // A live run on an epic means its decision is already being acted on.
  const running = useQuery({
    queryKey: ["running"],
    queryFn: () => api.get<{ running: RunningItem[] }>("/api/running"),
    refetchInterval: 15_000,
  });
  // Counted by the same function that draws the page, so the two agree.
  const board = useQuery({
    queryKey: ["board", focus.key],
    queryFn: () => api.get<{ columns: string[]; cards: BoardCard[] }>(`/api/board${focus.qs}`),
  });
  // Work waiting for my subscription token is a decision too: add it.
  const tokenWaits = useTokenWaits();
  const inboxCount =
    (board.data && myWork.data ? decisionCards(board.data.cards, myWork.data.needsYou, running.data?.running ?? []).length : 0) +
    (tokenWaits.data?.waits.length ?? 0);

  return (
    <HaltCtx.Provider value={{ halt, setHalt }}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className={navCollapsed ? "shell nav-collapsed" : "shell"}>
        <header className="topbar" role="banner">
          <button
            type="button"
            className="nav-toggle"
            aria-expanded={!navCollapsed}
            aria-controls="side-nav"
            aria-label={navCollapsed ? "Show menu" : "Hide menu"}
            title={navCollapsed ? "Show menu" : "Hide menu"}
            onClick={toggleNav}
          >
            <span aria-hidden="true">☰</span>
            {/* The Decisions badge is out of sight with the menu, so its count moves here. */}
            {navCollapsed && inboxCount > 0 && (
              <span className="nav-badge" title={`${inboxCount} waiting on you`}>
                {inboxCount}
              </span>
            )}
          </button>
          <NavLink to="/" className="brand" end>
            <img src="/icon.svg" alt="" width={24} height={24} />
            Compass
          </NavLink>
          <FocusControls />
          <span className="topbar-who">
            <RunsBadge />
            <UsageBadge />
            {me.avatarUrl && <img src={me.avatarUrl} alt="" width={28} height={28} />}
            <span className="muted">@{me.login}</span>
          </span>
        </header>

        <UpdateBar />
        {halt && location.pathname === "/" && (
          <HaltBar title={halt.title} detail={halt.detail} actionLabel={halt.actionLabel} onAction={halt.onAction} />
        )}

        <div className="shell-body">
          <nav className="sidenav" id="side-nav" aria-label="Primary">
            <PrimaryLinks inboxCount={inboxCount} />
            <div className="sidenav-foot">
              <NavLink to="/token">Your token</NavLink>
              <NavLink to="/telegram">Telegram</NavLink>
              <NavLink to="/tools">Tools</NavLink>
              <NavLink to="/models">Models</NavLink>
              {showSettings && (
                <NavLink to="/settings">{setup?.canEditApp && !me.orgs.some((o) => isOrgAdminRole(o.role)) ? "GitHub App" : "Settings"}</NavLink>
              )}
              <button
                type="button"
                className="theme-toggle"
                onClick={() => {
                  const next = cycleTheme(themePref);
                  applyTheme(next);
                  setThemePref(next);
                }}
                aria-label={`Colour theme, currently ${themePref}`}
              >
                Theme: {themePref}
              </button>
              <button
                type="button"
                onClick={() => {
                  void api.post("/api/auth/logout").then(() => window.location.reload());
                }}
              >
                Sign out
              </button>
            </div>
          </nav>
          <main id="main" className="main" tabIndex={-1}>
            <TokenNeededBar />
            <PageErrorBoundary>{children}</PageErrorBoundary>
          </main>
        </div>

        <nav className="bottom-nav" aria-label="Primary">
          <PrimaryLinks
            inboxCount={inboxCount}
            onMore={() => setMoreOpen(true)}
            moreActive={isMorePage(location.pathname)}
          />
        </nav>
      </div>

      {moreOpen && (
        <Sheet title="More" onClose={() => setMoreOpen(false)}>
          <MoreMenu
            me={me}
            setup={setup}
            showSettings={showSettings}
            themePref={themePref}
            onTheme={() => {
              const next = cycleTheme(themePref);
              applyTheme(next);
              setThemePref(next);
            }}
            onNavigate={() => setMoreOpen(false)}
          />
        </Sheet>
      )}
    </HaltCtx.Provider>
  );
}

/**
 * The screens the bottom nav reaches only through More (design D2). When the
 * person is on one of them, the More button shows as the active item so they
 * can see where they are; a button cannot carry `aria-current`, so it takes
 * the `active` class instead.
 */
const MORE_PATHS = [
  "/activity",
  "/planner",
  "/tests",
  "/environments",
  "/pipeline",
  "/flow",
  "/blocked",
  "/decision-log",
  "/onboarding",
  "/telegram",
  "/token",
  "/tools",
  "/models",
  "/settings",
];

export function isMorePage(pathname: string): boolean {
  return MORE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * The side nav (desktop) lists every primary screen. The bottom nav (below
 * 1024px, `onMore` set) shows exactly five items in one row — Work,
 * Decisions, Shape, Investigate, More — and Activity, Planner (epic 210) and
 * Tests move into the More sheet (epic 178, design D2): six items wrapped to two rows on a phone.
 */
function PrimaryLinks({
  inboxCount,
  onMore,
  moreActive = false,
}: {
  inboxCount: number;
  onMore?: () => void;
  moreActive?: boolean;
}) {
  return (
    <>
      <NavLink to="/" end>
        Work
      </NavLink>
      <NavLink to="/decisions">
        Decisions
        {inboxCount > 0 && (
          <span className="nav-badge" aria-label={`${inboxCount} waiting on you`}>
            {inboxCount}
          </span>
        )}
      </NavLink>
      {!onMore && <NavLink to="/activity">Activity</NavLink>}
      {!onMore && <NavLink to="/environments">Environments</NavLink>}
      <NavLink to="/shape">Shape</NavLink>
      <NavLink to="/investigate">Investigate</NavLink>
      {!onMore && <NavLink to="/planner">Planner</NavLink>}
      {!onMore && <NavLink to="/tests">Tests</NavLink>}
      {onMore ? (
        <button type="button" className={moreActive ? "nav-more active" : "nav-more"} onClick={onMore}>
          More
        </button>
      ) : (
        <MoreInline />
      )}
    </>
  );
}

/** The screens the redesign hides from the team but engineers still reach. */
function EngineerLinks({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <>
      <NavLink to="/pipeline" onClick={onNavigate}>
        Pipeline
      </NavLink>
      <NavLink to="/flow" onClick={onNavigate}>
        Flow
      </NavLink>
      <NavLink to="/blocked" onClick={onNavigate}>
        Inbox
      </NavLink>
      <NavLink to="/decision-log" onClick={onNavigate}>
        Decision log
      </NavLink>
      <NavLink to="/onboarding" onClick={onNavigate}>
        Onboarding
      </NavLink>
    </>
  );
}

function MoreInline() {
  return (
    <div className="sidenav-group">
      <span className="sidenav-group-title">For engineers</span>
      <EngineerLinks />
    </div>
  );
}

function MoreMenu({
  me,
  setup,
  showSettings,
  themePref,
  onTheme,
  onNavigate,
}: {
  me: Me;
  setup: SetupStatus | undefined;
  showSettings: boolean;
  themePref: ThemePref;
  onTheme: () => void;
  onNavigate: () => void;
}) {
  const themeLabel = themePref === "system" ? "System" : themePref === "light" ? "Light" : "Dark";
  return (
    <div className="more-menu">
      <NavLink to="/activity" onClick={onNavigate}>
        Activity
      </NavLink>
      <NavLink to="/planner" onClick={onNavigate}>
        Planner
      </NavLink>
      <NavLink to="/tests" onClick={onNavigate}>
        Tests
      </NavLink>
      <NavLink to="/environments" onClick={onNavigate}>
        Environments
      </NavLink>
      <EngineerLinks onNavigate={onNavigate} />
      <NavLink to="/token" onClick={onNavigate}>
        Your token
      </NavLink>
      <NavLink to="/telegram" onClick={onNavigate}>
        Telegram
      </NavLink>
      <NavLink to="/tools" onClick={onNavigate}>
        Tools
      </NavLink>
      <NavLink to="/models" onClick={onNavigate}>
        Models
      </NavLink>
      {showSettings && setup?.canEditApp && (
        <NavLink to="/settings" onClick={onNavigate}>
          GitHub App
        </NavLink>
      )}
      {showSettings && me.orgs.some((o) => isOrgAdminRole(o.role)) && (
        <NavLink to="/settings" onClick={onNavigate}>
          Organisation
        </NavLink>
      )}
      <button type="button" onClick={onTheme} aria-label={`Colour theme, currently ${themeLabel}`}>
        Theme: {themeLabel}
      </button>
      <button
        type="button"
        onClick={() => {
          void api.post("/api/auth/logout").then(() => window.location.reload());
        }}
      >
        Sign out
      </button>
    </div>
  );
}

function FocusControls() {
  const focus = useFocus();
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.get<ProjectsData>("/api/projects") });
  if (!projects.data) return null;
  const { projects: projectList, unassigned } = projects.data;
  const repoOptions = focus.project
    ? (projectList.find((p) => p.id === focus.project)?.repos ?? [])
    : [...projectList.flatMap((p) => p.repos), ...unassigned];
  const activeRepo = repoOptions.find((r) => r.id === focus.repo);
  const activeProject = projectList.find((p) => p.id === focus.project);

  return (
    <div className="focus-controls">
      <label className="sr-only" htmlFor="focus-project">
        Focus project
      </label>
      {projectList.length > 0 && (
        <select id="focus-project" value={focus.project} onChange={(e) => focus.setProject(e.target.value)}>
          <option value="">All projects</option>
          {projectList.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      <label className="sr-only" htmlFor="focus-repo">
        Focus repository
      </label>
      <select id="focus-repo" value={focus.repo} onChange={(e) => focus.setRepo(e.target.value)}>
        <option value="">{focus.project ? "All repos in project" : "All repos"}</option>
        {repoOptions.map((r) => (
          <option value={r.id} key={r.id}>
            {r.fullName}
          </option>
        ))}
      </select>
      {(activeRepo || activeProject) && (
        <span className="badge focus-active">
          {activeRepo && <span className="repo-dot" style={{ background: repoColor(activeRepo.fullName) }} />}
          {activeRepo ? activeRepo.fullName : `project: ${activeProject!.name}`}
          <button
            className="focus-clear"
            type="button"
            aria-label="Clear focus"
            onClick={() => {
              focus.setProject("");
              focus.setRepo("");
            }}
          >
            Clear
          </button>
        </span>
      )}
    </div>
  );
}
