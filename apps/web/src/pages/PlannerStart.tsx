import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api.js";
import { Sheet } from "../components/Sheet.js";
import { conversationPath } from "../lib/planner.js";
import type { PlannerItem } from "../types.js";
import { NEW_PRODUCT, targetOptions, type Target as ShapeTarget } from "./Shape.js";

/**
 * Starting a Shape or an investigation from a planner item: in the grid's Work
 * column and in the item's side panel. Either lane is open to any kind of item;
 * the kind only decides which comes first. From the start on, the item's status
 * follows the conversation: Shaping or Investigating, In progress once it is
 * opened as work, Needs confirmation when that work closes.
 */

export type Lane = "shape" | "investigate";

/** The lanes for an item, the likelier one first: a bug is investigated, an idea or a query is shaped. */
function lanesFor(item: Pick<PlannerItem, "kind">): Lane[] {
  return item.kind === "bug" ? ["investigate", "shape"] : ["shape", "investigate"];
}

/**
 * The choices for where a conversation from an item runs: the Shape page's
 * own list (design "Task 8"), without "something new", with the item's
 * projects — "All of <project>" and its repositories — moved to the front.
 */
export function plannerTargetOptions(enabled: ShapeTarget[], projectIds: string[]): Array<{ value: string; label: string }> {
  const options = targetOptions(enabled).filter((o) => o.value !== NEW_PRODUCT);
  const mine = (id: string | null) => id !== null && projectIds.includes(id);
  const inProject = new Set([...projectIds.map((id) => `project:${id}`), ...enabled.filter((t) => mine(t.projectId)).map((t) => t.id)]);
  return [...options.filter((o) => inProject.has(o.value)), ...options.filter((o) => !inProject.has(o.value))];
}

/** What a 409 from POST /api/shape carries: who holds the item's conversation. */
interface LinkHolder {
  linkedBy: string;
  conversationTitle: string;
}

function linkHolderOf(e: unknown): LinkHolder | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null;
  const body = (e.body ?? {}) as Partial<LinkHolder>;
  return { linkedBy: body.linkedBy || "Someone", conversationTitle: body.conversationTitle ?? "" };
}

function errorText(e: unknown): string {
  const msg = e instanceof ApiError ? e.message : "Something went wrong. Try again.";
  const s = msg.charAt(0).toUpperCase() + msg.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/** The panel's "Shape this" and "Investigate this"; pressing one asks where it runs. */
export function StartConversation({ item }: { item: PlannerItem }) {
  const [lane, setLane] = useState<Lane | null>(null);
  if (lane) return <StartForm item={item} lane={lane} onCancel={() => setLane(null)} />;
  return (
    <div className="planner-start">
      {lanesFor(item).map((l, i) => (
        <button key={l} type="button" className={i === 0 ? "primary" : undefined} onClick={() => setLane(l)}>
          {l === "investigate" ? "Investigate this" : "Shape this"}
        </button>
      ))}
    </div>
  );
}

/**
 * Where the conversation runs, then the start. When someone already started a
 * conversation on the item, the API answers 409 and the person confirms before
 * a new one takes the link (design D7).
 */
function StartForm({ item, lane, onCancel }: { item: PlannerItem; lane: Lane; onCancel: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const investigate = lane === "investigate";
  const [choice, setChoice] = useState("");
  const targets = useQuery({
    queryKey: ["work-targets"],
    queryFn: () => api.get<{ targets: ShapeTarget[] }>("/api/work/targets"),
  });
  const enabled = (targets.data?.targets ?? []).filter((t) => t.factoryEnabled);
  const options = plannerTargetOptions(enabled, item.projects.map((p) => p.id));
  const chosen = choice || options[0]?.value || "";
  const pickId = useId();

  const start = useMutation({
    mutationFn: (replace: boolean) =>
      api.post<{ id: string }>("/api/shape", {
        plannerItemId: item.id,
        kind: lane,
        ...(chosen.startsWith("project:") ? { projectId: chosen.slice("project:".length) } : { repoId: chosen }),
        ...(replace ? { replace: true } : {}),
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["planner"] });
      void qc.invalidateQueries({ queryKey: ["planner-item", item.id] });
      void qc.invalidateQueries({ queryKey: ["shape"] });
      navigate(conversationPath({ id: r.id, kind: lane }));
    },
  });
  const holder = linkHolderOf(start.error);

  return (
    <div className="planner-start">
      <label htmlFor={pickId}>{investigate ? "Where did it happen" : "Which product"}</label>
      {targets.isLoading ? (
        <p className="muted">Reading the projects…</p>
      ) : targets.isError ? (
        <p className="planner-error" role="alert">
          The projects could not be loaded. Try again in a moment.
        </p>
      ) : options.length === 0 ? (
        <p className="muted">No repository is set up for the factory yet.</p>
      ) : (
        <select id={pickId} value={chosen} onChange={(e) => setChoice(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {holder ? (
        <div className="planner-replace" role="alert">
          <p>
            {holder.linkedBy} already started a conversation on this item{holder.conversationTitle ? `: ${holder.conversationTitle}` : ""}.
          </p>
          <button type="button" className="primary" disabled={start.isPending} onClick={() => start.mutate(true)}>
            Start a new one
          </button>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      ) : (
        <>
          <button type="button" className="primary" disabled={!chosen || start.isPending} onClick={() => start.mutate(false)}>
            {start.isPending ? "Opening…" : investigate ? "Investigate this" : "Shape this"}
          </button>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          {start.error && (
            <p className="planner-error" role="alert">
              {errorText(start.error)}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The grid's Work cell: the item's conversation and issue once it has them,
 * else Shape and Investigate for a person who may write. A closed item with
 * neither offers nothing.
 */
export function WorkCell({ item, writer }: { item: PlannerItem; writer: boolean }) {
  const [lane, setLane] = useState<Lane | null>(null);
  if (item.conversation || item.issue) {
    return (
      <span className="planner-work">
        {item.conversation && (
          <Link to={conversationPath(item.conversation)} title={`${item.conversation.title} — started by ${item.conversation.startedBy}`}>
            {item.conversation.kind === "investigate" ? "Open investigation" : "Open shape"}
          </Link>
        )}
        {item.issue && (
          <a href={item.issue.url} target="_blank" rel="noreferrer">
            Issue
          </a>
        )}
      </span>
    );
  }
  if (!writer || item.status === "closed") return null;
  return (
    <>
      <span className="planner-work">
        {lanesFor(item).map((l) => {
          const label = l === "investigate" ? "Investigate" : "Shape";
          return (
            <button key={l} type="button" aria-label={`${label}: ${item.title}`} onClick={() => setLane(l)}>
              {label}
            </button>
          );
        })}
      </span>
      {/* Outside the table: inside a cell it would take the cell's one-line text. */}
      {lane &&
        createPortal(
          <Sheet title={`${lane === "investigate" ? "Investigate" : "Shape"}: ${item.title}`} onClose={() => setLane(null)}>
            <StartForm item={item} lane={lane} onCancel={() => setLane(null)} />
          </Sheet>,
          document.body,
        )}
    </>
  );
}
