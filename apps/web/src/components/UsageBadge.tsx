import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api.js";
import type { FactoryUsage, SessionWindow } from "../types.js";

/** 1234 → "1.2k", 1_412_000 → "1.4M". */
export function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** A reported share of the five-hour allowance, when a run ever carried one. */
export function fiveHourPercent(rateLimit: Record<string, unknown> | null): number | null {
  const five = rateLimit?.["five_hour"];
  const pct = five && typeof five === "object" ? (five as Record<string, unknown>)["used_percentage"] : null;
  return typeof pct === "number" ? Math.round(pct) : null;
}

/** 8_000_000 ms -> "2h 13m", 780_000 -> "13m", under a minute -> "<1m". */
export function timeLeft(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "<1m";
  const h = Math.floor(mins / 60);
  return h > 0 ? `${h}h ${String(mins % 60).padStart(2, "0")}m` : `${mins}m`;
}

/** The clock, moved on every 30 seconds so "time left" counts down between fetches. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/**
 * The signed-in person's own five-hour session on their subscription token:
 * the share used and the time until it resets, from their newest run.
 */
function SessionBadge({ s, now, factoryNote }: { s: SessionWindow; now: number; factoryNote: string }) {
  const resets = s.resets_at ? Date.parse(s.resets_at) : NaN;
  const left = Number.isFinite(resets) ? timeLeft(resets - now) : null;
  const pct = s.used_percent !== null ? Math.round(s.used_percent) : null;
  const limited = s.limited || (pct !== null && pct >= 100);
  const title =
    `Your Claude subscription's five-hour session: ${pct !== null ? `${pct}% used` : "share used not reported"}` +
    (s.resets_at ? `, resets at ${clock(s.resets_at)}` : "") +
    `. Measured when your last run finished, at ${clock(s.reported_at)}.\n${factoryNote}`;
  if (limited) {
    return (
      <span className="badge usage limit" title={title} role="status">
        Session limit reached{left && ` · resets in ${left}`}
      </span>
    );
  }
  return (
    <span className={`badge usage${pct !== null && pct >= 80 ? " high" : ""}`} title={title} role="status">
      Session {pct !== null ? `${pct}%` : "in use"}
      {left && ` · ${left} left`}
    </span>
  );
}

/**
 * Header badge. With a reading from the signed-in person's own runs: their
 * five-hour session (share used, time left). Otherwise how much Claude the
 * factory used in the last five hours, and whether a usage limit stopped it.
 */
export function UsageBadge() {
  const q = useQuery({
    queryKey: ["factory-usage"],
    queryFn: () => api.get<{ usage: FactoryUsage | null }>("/api/orchestrator/usage"),
    refetchInterval: 60_000,
  });
  const now = useNow();
  const u = q.data?.usage;
  if (!u) return null;
  const hours = u.window_hours;
  const session = u.session ?? null;
  const windowOver = session?.resets_at ? Date.parse(session.resets_at) <= now : false;
  if (session && !windowOver && !u.limit.reached) {
    const note =
      `Factory, last ${hours} hours: ${u.runs} runs, ${u.total_tokens.toLocaleString()} tokens, ` +
      `about $${u.cost_usd.toFixed(2)} at API prices (Claude Code's estimate, not your bill).`;
    return <SessionBadge s={session} now={now} factoryNote={note} />;
  }
  if (u.limit.reached && u.limit.resets_at) {
    const waiting = u.limit.waiting_issues;
    const title =
      `Claude's usage limit stopped the factory. Runs restart on their own after ${clock(u.limit.resets_at)}.` +
      (waiting.length ? `\nWaiting: ${waiting.join(", ")}` : "");
    return (
      <span className="badge usage limit" title={title} role="status">
        Claude limit · resets {clock(u.limit.resets_at)}
        {waiting.length > 0 && ` · ${waiting.length} waiting`}
      </span>
    );
  }
  const pct = fiveHourPercent(u.rate_limit);
  const title =
    `Last ${hours} hours: ${u.runs} runs (${u.active_runs} running), ${u.total_tokens.toLocaleString()} tokens, ` +
    `about $${u.cost_usd.toFixed(2)} at API prices (Claude Code's estimate, not your bill).`;
  return (
    <span className="badge usage" title={title} role="status">
      Claude · {pct !== null ? `${pct}% of 5 h · ` : ""}
      {compactTokens(u.total_tokens)} tokens / {hours} h
    </span>
  );
}
