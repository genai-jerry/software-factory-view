/*
 * Every route the app defines, as a URL the phone checks can open (epic #178,
 * design D8). `src/routes.test.ts` reads `src/App.tsx` and fails when a
 * `<Route path>` is missing here, so a new screen cannot skip the checks.
 *
 * `ready` is text that is visible only once the route has rendered its real
 * content from the recorded answers in `fixtures/api.ts`. Waiting for it means
 * a route that fell back to an error banner, or is still loading, cannot pass.
 *
 * `/setup` only redirects (to Settings for an admin), so it is checked where it
 * lands.
 */
import { IDS } from "./fixtures/api.js";

export interface PhoneRoute {
  /** The path exactly as it is written in `<Route path>` in src/App.tsx. */
  path: string;
  /** A concrete URL for that path, with ids from the recorded answers. */
  url: string;
  /** Text that proves the route rendered its content. */
  ready: string | RegExp;
}

export const ROUTES: PhoneRoute[] = [
  { path: "/", url: "/", ready: "Payment reminders" },
  { path: "/pipeline", url: "/pipeline", ready: "Payment reminders" },
  { path: "/flow", url: "/flow", ready: "December release" },
  { path: "/epics/:id", url: `/epics/${IDS.epic}`, ready: "Payment reminders" },
  { path: "/work/new", url: "/work/new", ready: /Add work/i },
  { path: "/work/:id", url: `/work/${IDS.task}`, ready: "reminder schedule" },
  { path: "/activity", url: "/activity", ready: "approved the design (G2)" },
  { path: "/environments", url: "/environments", ready: "Payment reminders" },
  { path: "/blocked", url: "/blocked", ready: "Inbox" },
  { path: "/decisions", url: "/decisions", ready: "Intake flow" },
  { path: "/telegram", url: "/telegram", ready: "Connect your chat" },
  { path: "/token", url: "/token", ready: "Your subscription token" },
  { path: "/tools", url: "/tools", ready: "Production logs and metrics for every service in the estate" },
  { path: "/models", url: "/models", ready: "Implementer" },
  { path: "/decision-log", url: "/decision-log", ready: "Send reminders in the customer's own time zone" },
  { path: "/onboarding", url: "/onboarding", ready: "Onboarding" },
  { path: "/runs/:runId", url: `/runs/${IDS.run}`, ready: "So far" },
  { path: "/shape", url: "/shape", ready: "Shape an idea" },
  { path: "/shape/:id", url: `/shape/${IDS.shape}`, ready: "Customers in Sydney get reminders at 3am." },
  { path: "/investigate", url: "/investigate", ready: "Investigate a problem" },
  { path: "/investigate/:id", url: `/investigate/${IDS.investigate}`, ready: "Customers in Sydney get reminders at 3am." },
  { path: "/sim-run", url: "/sim-run", ready: "Simulated run failures" },
  { path: "/sim-run/:id", url: `/sim-run/${IDS.simRun}`, ready: "Customers in Sydney get reminders at 3am." },
  { path: "/planner", url: "/planner", ready: "Reminders go out at 3am for customers in Sydney" },
  { path: "/planner/:id", url: `/planner/${IDS.plannerItem}`, ready: /Seen again on Tuesday/ },
  // Opened on its epic, so the case rows are measured too.
  { path: "/tests", url: `/tests?open=${IDS.epic}`, ready: "A reminder that is already late goes out at once" },
  { path: "/tests/:caseId", url: `/tests/${IDS.testCase}`, ready: "beacon/sim/scenarios/9-st-1.json" },
  { path: "/settings", url: "/settings", ready: "Ingestion log" },
  { path: "/setup", url: "/setup", ready: "Ingestion log" },
];
