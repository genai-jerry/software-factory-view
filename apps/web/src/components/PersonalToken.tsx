import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ApiError, api } from "../api.js";

/** What Compass says about my token. Never the token itself. */
export interface AgentTokenStatus {
  set: boolean;
  updatedAt: string | null;
  lastUsedAt: string | null;
  resumed?: number;
}

export const AGENT_TOKEN_KEY = ["me-agent-token"] as const;

export function useAgentToken() {
  return useQuery({ queryKey: AGENT_TOKEN_KEY, queryFn: () => api.get<AgentTokenStatus>("/api/me/agent-token") });
}

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "never";
}

/**
 * Your subscription token: every person sets their own, and the factory runs
 * the work they start on it. The token is sent once and never shown again.
 */
export function PersonalTokenSection({ heading = "h2" }: { heading?: "h2" | "h3" }) {
  const qc = useQueryClient();
  const status = useAgentToken();
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const done = (s: AgentTokenStatus) => {
    qc.setQueryData(AGENT_TOKEN_KEY, s);
    void qc.invalidateQueries({ queryKey: ["my-token-waits"] });
    setValue("");
    setEditing(false);
    setFailure(null);
  };
  const save = useMutation({
    mutationFn: (token: string) => api.post<AgentTokenStatus>("/api/me/agent-token", { token }),
    onSuccess: (s) => {
      done(s);
      setNote(s.resumed ? `Saved. ${s.resumed === 1 ? "One piece of waiting work is" : `${s.resumed} pieces of waiting work are`} starting again.` : "Saved.");
    },
    onError: (e) => setFailure(e instanceof ApiError ? e.message : "That did not save. Try again."),
  });
  const remove = useMutation({
    mutationFn: () => api.del<AgentTokenStatus>("/api/me/agent-token"),
    onSuccess: (s) => {
      done(s);
      setNote("Removed. Work you start will wait until you add a token again.");
    },
    onError: (e) => setFailure(e instanceof ApiError ? e.message : "That did not go through. Try again."),
  });
  const s = status.data;
  const H = heading;
  const showForm = s && (!s.set || editing);

  return (
    <section className="card personal-token" aria-labelledby="personal-token-title">
      <H id="personal-token-title">Your subscription token</H>
      <p className="muted">
        The factory runs the work you start on your own Claude subscription. In a terminal, run <code>claude setup-token</code>, sign in, and paste the
        token it prints here.
      </p>
      {status.isLoading && <p className="muted">Loading…</p>}
      {s && (
        <ul className="facts">
          <li>{s.set ? <strong>Set</strong> : <strong>Not set</strong>}{s.set && s.updatedAt ? ` · saved ${when(s.updatedAt)}` : ""}</li>
          {s.set && <li>Last used: {when(s.lastUsedAt)}</li>}
          {!s.set && <li>Until you add it, work you start waits, and Shape, Ask and Investigate cannot answer you.</li>}
        </ul>
      )}
      {showForm && (
        <form
          className="personal-token-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) save.mutate(value);
          }}
        >
          <label htmlFor="personal-token-value" className="sr-only">
            Subscription token
          </label>
          <input
            id="personal-token-value"
            type="password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="sk-ant-oat…"
            autoComplete="off"
            spellCheck={false}
          />
          <div className="decision-actions">
            <button type="submit" className="primary" disabled={!value.trim() || save.isPending}>
              {save.isPending ? "Saving…" : "Save token"}
            </button>
            {s?.set && (
              <button type="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {s?.set && !editing && (
        <div className="decision-actions">
          <button type="button" onClick={() => setEditing(true)}>
            Replace
          </button>
          <button type="button" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? "Removing…" : "Remove"}
          </button>
        </div>
      )}
      {note && <p className="muted" role="status">{note}</p>}
      {failure && <p className="decision-failure">{failure}</p>}
    </section>
  );
}

/** The page everyone can reach: Your token. */
export function TokenPage() {
  return (
    <div>
      <h1>Your token</h1>
      <PersonalTokenSection />
    </div>
  );
}

/**
 * A standing line while I have no token: everything Claude does for me waits
 * on it, so every refused action points here.
 */
export function TokenNeededBar() {
  const status = useAgentToken();
  const location = useLocation();
  if (!status.data || status.data.set || location.pathname === "/token" || location.pathname === "/settings") return null;
  return (
    <div className="banner info token-needed" role="status">
      Add your subscription token: work you start, and Shape, Ask and Investigate, run on it. <Link to="/token">Add your token</Link>
    </div>
  );
}

/** One work item waiting for a token, as its page says it. */
export interface TokenWait {
  message: string;
  owner: { login: string; name: string | null } | null;
  you: boolean;
}

/** The banner on a work item that waits for its owner's token. */
export function TokenWaitBanner({ workId }: { workId: string }) {
  const wait = useQuery({
    queryKey: ["token-wait", workId],
    queryFn: () => api.get<{ waiting: TokenWait | null }>(`/api/epics/${workId}/token-wait`),
    refetchInterval: 60_000,
  });
  const qc = useQueryClient();
  const own = useMutation({
    mutationFn: () => api.post<{ resumed: number; needsToken: boolean }>(`/api/epics/${workId}/own`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["token-wait", workId] });
      void qc.invalidateQueries({ queryKey: ["my-token-waits"] });
    },
  });
  if (own.data && !own.data.needsToken) {
    return (
      <div className="banner success token-wait" role="status">
        This work is yours. {own.data.resumed > 0 ? "It is starting on your subscription." : "The factory starts it on your subscription within half an hour."}
      </div>
    );
  }
  const w = wait.data?.waiting;
  if (!w) return null;
  return (
    <div className="banner stale token-wait" role="status">
      {w.message}.{" "}
      {w.you ? (
        <Link to="/token">Add your token</Link>
      ) : w.owner ? (
        "The factory starts it as soon as they do."
      ) : (
        <>
          The factory runs work on its owner's Claude subscription.{" "}
          <button type="button" className="link" disabled={own.isPending} onClick={() => own.mutate()}>
            {own.isPending ? "Taking it on…" : "Make it mine"}
          </button>
          {own.isError && <> {(own.error as Error).message}</>}
        </>
      )}
    </div>
  );
}

/** My work that waits for my token. */
export function useTokenWaits() {
  return useQuery({
    queryKey: ["my-token-waits"],
    queryFn: () => api.get<{ waits: Array<{ id: string; repo: string; title: string; workId: string | null; since: string }> }>("/api/me/token-waits"),
    refetchInterval: 60_000,
  });
}

/** My work that waits for my token: one Decisions card each. */
export function TokenWaitCards() {
  const waits = useTokenWaits();
  const list = waits.data?.waits ?? [];
  if (list.length === 0) return null;
  return (
    <>
      {list.map((w) => (
        <div className="card decision-card token-wait-card" key={w.id}>
          <h3 style={{ margin: 0 }}>{w.workId ? <Link to={`/work/${w.workId}`}>{w.title}</Link> : w.title} is waiting for your subscription token</h3>
          <p className="muted">The factory runs your work on your own token. Add it and the work starts again.</p>
          <div className="decision-actions">
            <Link className="button primary" to="/token">
              Add your token
            </Link>
          </div>
        </div>
      ))}
    </>
  );
}
