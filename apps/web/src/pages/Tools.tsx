import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, api } from "../api.js";
import type { Me, ProjectsData } from "../types.js";

export interface McpToolView {
  name: string;
  title?: string;
  description?: string;
  readOnly: boolean;
  allowed: boolean;
}

export interface McpServerView {
  id: string;
  name: string;
  label: string;
  url: string;
  transport: "http" | "sse";
  headerNames: string[];
  /** "oauth": a person signed in and Compass renews the token; "headers": an API key typed here. */
  authKind?: "headers" | "oauth";
  /** Compass login of whoever signed in. */
  oauthBy?: string | null;
  oauthExpiresAt?: string | null;
  /** The projects this server is for; empty means every project. */
  projectIds: string[];
  tools: McpToolView[];
  useShape: boolean;
  useAsk: boolean;
  useBuild: boolean;
  enabled: boolean;
  checkedAt: string | null;
  checkError: string | null;
  updatedBy: string | null;
}

interface OrgTools {
  orgId: string;
  orgName: string;
  canEdit: boolean;
  servers: McpServerView[];
}

const PLACES = [
  { key: "useShape", label: "Shape", hint: "shaping ideas" },
  { key: "useAsk", label: "Ask", hint: "questions on a thread, Telegram discussions" },
  { key: "useBuild", label: "Builds", hint: "every factory role run, unattended" },
] as const;

/** Send the browser to the server's sign-in page; it comes back to Tools. */
async function startSignIn(orgId: string, body: Record<string, unknown>): Promise<void> {
  const { authorizeUrl } = await api.post<{ authorizeUrl: string }>(`/api/orgs/${orgId}/tools/sign-in`, body);
  window.location.assign(authorizeUrl);
}

function errorText(e: unknown): string {
  return e instanceof ApiError ? e.message : "That did not go through. Try again.";
}

/**
 * Compass → Tools: MCP servers the factory's Claude can use. Connectors added
 * on claude.ai belong to that account and never reach the factory, so a
 * server is added here once, for the whole org.
 */
export function ToolsPage({ me }: { me: Me }) {
  // Coming back from a server's sign-in page: say how it went, once.
  const [returned] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return { signedIn: q.get("signed_in"), error: q.get("sign_in_error") };
  });
  useEffect(() => {
    if (returned.signedIn || returned.error) window.history.replaceState(null, "", window.location.pathname);
  }, [returned]);
  return (
    <div>
      <h1>Tools</h1>
      {returned.signedIn && <div className="banner info">Signed in to {returned.signedIn}. Its tools are listed below.</div>}
      {returned.error && <div className="banner error">{returned.error}</div>}
      <p className="muted">
        MCP servers the factory&apos;s Claude can use — in Shape, when answering questions, and in builds. Connectors you added on claude.ai belong to your
        claude.ai account and do not reach the factory; add the same server here by its URL. A change applies from the next message or run.
      </p>
      {me.orgs.map((o) => (
        <OrgToolsCard key={o.id} orgId={o.id} />
      ))}
      {me.orgs.length === 0 && <p className="muted">No orgs yet — connect an organisation first.</p>}
    </div>
  );
}

interface ProjectRef {
  id: string;
  name: string;
}

/** Which projects a tool is for: tick some, or tick none for every project. */
function ProjectPicker({ projects, value, onChange, disabled }: { projects: ProjectRef[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  if (projects.length === 0) return <p className="muted">No projects yet, so this tool is for everything.</p>;
  return (
    <fieldset style={{ border: 0, padding: 0, margin: "0.6rem 0" }}>
      <legend className="muted">For projects</legend>
      <div className="row" style={{ flexWrap: "wrap", gap: "1rem" }}>
        {projects.map((p) => (
          <label key={p.id}>
            <input
              type="checkbox"
              checked={value.includes(p.id)}
              disabled={disabled}
              onChange={(e) => onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))}
            />{" "}
            {p.name}
          </label>
        ))}
      </div>
      <p className="muted">
        {value.length === 0
          ? "None ticked: every project can use it."
          : "Only conversations and runs in the ticked projects get it. One project's production logs stay out of another's investigation."}
      </p>
    </fieldset>
  );
}

function OrgToolsCard({ orgId }: { orgId: string }) {
  const q = useQuery({ queryKey: ["org-tools", orgId], queryFn: () => api.get<OrgTools>(`/api/orgs/${orgId}/tools`) });
  const allProjects = useQuery({ queryKey: ["projects"], queryFn: () => api.get<ProjectsData>("/api/projects") });
  const projects: ProjectRef[] = (allProjects.data?.projects ?? []).filter((p) => p.orgId === orgId).map((p) => ({ id: p.id, name: p.name }));
  if (q.isLoading) return <p className="muted">Loading…</p>;
  if (q.isError || !q.data) return <div className="banner error">{errorText(q.error)}</div>;
  const d = q.data;
  return (
    <section className="card">
      <h2>{d.orgName}</h2>
      {d.servers.length === 0 && <p className="muted">No tools yet. Claude can read the code and the issue threads, and builds can also search the web.</p>}
      {d.servers.map((s) => (
        <ServerBlock key={s.id} orgId={orgId} server={s} canEdit={d.canEdit} projects={projects} />
      ))}
      {d.canEdit ? <AddServer orgId={orgId} projects={projects} /> : <p className="muted">An org admin adds and changes tools.</p>}
    </section>
  );
}

function ServerBlock({ orgId, server: s, canEdit, projects }: { orgId: string; server: McpServerView; canEdit: boolean; projects: ProjectRef[] }) {
  const qc = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const done = () => {
    setFailure(null);
    void qc.invalidateQueries({ queryKey: ["org-tools", orgId] });
  };
  const change = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/api/orgs/${orgId}/tools/${s.id}`, body),
    onSuccess: done,
    onError: (e) => setFailure(errorText(e)),
  });
  const test = useMutation({
    mutationFn: () => api.post(`/api/orgs/${orgId}/tools/${s.id}/test`),
    onSuccess: done,
    onError: (e) => setFailure(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/orgs/${orgId}/tools/${s.id}`),
    onSuccess: done,
    onError: (e) => setFailure(errorText(e)),
  });
  const signIn = useMutation({
    mutationFn: () => startSignIn(orgId, { serverId: s.id }),
    onError: (e) => setFailure(errorText(e)),
  });
  const busy = change.isPending || test.isPending || remove.isPending || signIn.isPending;
  const allowed = s.tools.filter((t) => t.allowed).length;

  return (
    <div className="tool-server" style={{ borderTop: "1px solid var(--border)", padding: "0.9rem 0" }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "0.5rem" }}>
        <h3 className="wrap-anywhere" style={{ margin: 0 }}>
          {s.label} {!s.enabled && <span className="badge">off</span>}
        </h3>
        <span className="muted wrap-anywhere">
          {s.url}
          {s.transport === "sse" ? " · SSE" : ""}
          {s.authKind === "oauth" ? "" : s.headerNames.length > 0 ? ` · headers: ${s.headerNames.join(", ")}` : ""}
        </span>
      </div>
      {s.authKind === "oauth" && (
        <p className="muted">
          Signed in{s.oauthBy ? ` as ${s.oauthBy}'s account` : ""}. Compass renews the sign-in by itself. Every session this server is used in reads that
          account.
        </p>
      )}
      {s.checkError && <p className="decision-failure wrap-anywhere">Last test failed: {s.checkError}</p>}

      <ProjectPicker projects={projects} value={s.projectIds ?? []} disabled={!canEdit || busy} onChange={(ids) => change.mutate({ projectIds: ids })} />

      <fieldset style={{ border: 0, padding: 0, margin: "0.6rem 0" }}>
        <legend className="muted">Used in</legend>
        <div className="row" style={{ flexWrap: "wrap", gap: "1rem" }}>
          {PLACES.map((p) => (
            <label key={p.key} title={p.hint}>
              <input type="checkbox" checked={s[p.key]} disabled={!canEdit || busy} onChange={(e) => change.mutate({ [p.key]: e.target.checked })} /> {p.label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset style={{ border: 0, padding: 0, margin: "0.6rem 0" }}>
        <legend className="muted">
          Tools — {allowed} of {s.tools.length} allowed
        </legend>
        <ul className="facts" style={{ listStyle: "none", paddingLeft: 0 }}>
          {s.tools.map((t) => (
            <li key={t.name}>
              <label className="wrap-anywhere">
                <input
                  type="checkbox"
                  checked={t.allowed}
                  disabled={!canEdit || busy}
                  onChange={(e) => change.mutate({ tools: { [t.name]: e.target.checked } })}
                />{" "}
                <strong>{t.title ?? t.name}</strong> {t.readOnly ? <span className="badge">read-only</span> : <span className="badge blocked">can change things</span>}
              </label>
              {t.description && <div className="muted wrap-anywhere">{t.description}</div>}
            </li>
          ))}
        </ul>
        {s.useBuild && s.tools.some((t) => t.allowed && !t.readOnly) && (
          <p className="muted">Builds run unattended: a tool that can change things will be used without anyone approving each call.</p>
        )}
      </fieldset>

      {canEdit && (
        <div className="decision-actions">
          <button type="button" disabled={busy} onClick={() => test.mutate()}>
            {test.isPending ? "Testing…" : "Test again"}
          </button>
          {s.authKind === "oauth" && (
            <button type="button" disabled={busy} onClick={() => signIn.mutate()}>
              {signIn.isPending ? "Opening sign-in…" : "Sign in again"}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => change.mutate({ enabled: !s.enabled })}>
            {s.enabled ? "Turn off" : "Turn on"}
          </button>
          {confirmRemove ? (
            <>
              <button type="button" className="danger" disabled={busy} onClick={() => remove.mutate()}>
                Yes, remove
              </button>
              <button type="button" onClick={() => setConfirmRemove(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => setConfirmRemove(true)}>
              Remove
            </button>
          )}
          {s.checkedAt && <span className="muted">Tested {new Date(s.checkedAt).toLocaleString()}</span>}
        </div>
      )}
      {failure && <p className="decision-failure wrap-anywhere">{failure}</p>}
    </div>
  );
}

function AddServer({ orgId, projects }: { orgId: string; projects: ProjectRef[] }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [transport, setTransport] = useState<"http" | "sse">("http");
  const [headers, setHeaders] = useState<Array<{ name: string; value: string }>>([]);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const add = useMutation({
    mutationFn: () =>
      api.post<McpServerView>(`/api/orgs/${orgId}/tools`, {
        label: label.trim(),
        url: url.trim(),
        transport,
        headers: headers.filter((h) => h.name.trim() || h.value.trim()),
        ...(projectIds.length > 0 ? { projectIds } : {}),
      }),
    onSuccess: () => {
      setLabel("");
      setUrl("");
      setTransport("http");
      setHeaders([]);
      setProjectIds([]);
      void qc.invalidateQueries({ queryKey: ["org-tools", orgId] });
    },
  });
  const signIn = useMutation({
    mutationFn: () =>
      startSignIn(orgId, {
        label: label.trim(),
        url: url.trim(),
        transport,
        ...(projectIds.length > 0 ? { projectIds } : {}),
      }),
  });
  const wantsSignIn = add.error instanceof ApiError && /sign in/i.test(add.error.message);
  const setHeader = (i: number, patch: Partial<{ name: string; value: string }>) => setHeaders((hs) => hs.map((h, j) => (j === i ? { ...h, ...patch } : h)));

  return (
    <form
      style={{ borderTop: "1px solid var(--border)", paddingTop: "0.9rem" }}
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <h3>Add an MCP server</h3>
      <p className="muted wrap-anywhere">
        Paste the server&apos;s URL — the same one you would give claude.ai, like <code>https://docs.sarvam.ai/_mcp/server</code>. Compass connects and lists its
        tools before saving. Read-only tools start allowed; tools that can change things start off.
      </p>
      <div style={{ display: "grid", gap: "0.5rem", maxWidth: "40rem" }}>
        <label>
          <span className="muted">Name</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Sarvam docs" style={{ width: "100%" }} />
        </label>
        <label>
          <span className="muted">URL</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" required inputMode="url" style={{ width: "100%" }} />
        </label>
        <label>
          <span className="muted">Transport</span>{" "}
          <select value={transport} onChange={(e) => setTransport(e.target.value as "http" | "sse")}>
            <option value="http">Streamable HTTP (most servers)</option>
            <option value="sse">SSE (older servers)</option>
          </select>
        </label>
        {headers.map((h, i) => (
          <div key={i} className="row tool-header-row">
            <input aria-label="Header name" className="tool-header-name" value={h.name} onChange={(e) => setHeader(i, { name: e.target.value })} placeholder="Authorization" />
            <input
              aria-label="Header value"
              type="password"
              autoComplete="off"
              value={h.value}
              onChange={(e) => setHeader(i, { value: e.target.value })}
              placeholder="Bearer …"
              className="tool-header-value"
            />
            <button type="button" onClick={() => setHeaders((hs) => hs.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}
        <ProjectPicker projects={projects} value={projectIds} onChange={setProjectIds} />
        <div className="decision-actions">
          <button type="button" onClick={() => setHeaders((hs) => [...hs, { name: "", value: "" }])}>
            Add a header (API key)
          </button>
          <button type="submit" className={wantsSignIn ? "" : "primary"} disabled={add.isPending || signIn.isPending || !url.trim()}>
            {add.isPending ? "Connecting…" : "Add server"}
          </button>
          <button type="button" className={wantsSignIn ? "primary" : ""} disabled={add.isPending || signIn.isPending || !url.trim()} onClick={() => signIn.mutate()}>
            {signIn.isPending ? "Opening sign-in…" : "Sign in"}
          </button>
        </div>
        <p className="muted">
          Header values are stored sealed and are never shown again. For a server that asks you to sign in (like Fathom), press Sign in: you approve
          Compass on the server&apos;s own page, and every session this server is used in then reads your account.
        </p>
      </div>
      {add.isError && <p className="decision-failure">{errorText(add.error)}</p>}
      {signIn.isError && <p className="decision-failure">{errorText(signIn.error)}</p>}
    </form>
  );
}
