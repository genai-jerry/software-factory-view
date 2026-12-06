import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api } from "../api.js";
import type { EpicWorkspace } from "../types.js";
import { AskAboutQuestion } from "./AskAboutQuestion.js";

/**
 * The factory's open questions on the item itself. A role (the Dispatcher,
 * say) can end a comment on the epic with `Questions for you:` without
 * labelling it `factory:blocked`; nothing else on the page would show it,
 * and the item would sit waiting on an answer nobody knew was asked. The
 * reply is an ordinary comment, posted as the reader — the same reply a
 * stopped task takes.
 */
export function EpicQuestions({ data }: { data: EpicWorkspace }) {
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const asked = data.epic.openQuestions;
  const reply = useMutation({
    mutationFn: () => api.post(`/api/issues/${data.epic.id}/reply`, { body: body.trim() }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["epic", data.epic.id] }),
    onError: (e) => setFailure(e instanceof ApiError ? e.message : "That did not go through. Try again."),
  });
  if (!data.epic.open || !asked || asked.questions.length === 0) return null;
  const several = asked.questions.length > 1;
  return (
    <section className="card needs-answer" aria-labelledby="epic-questions">
      <h2 id="epic-questions">Needs an answer</h2>
      <p className="need">You need to: answer the factory's question{several ? "s" : ""} about this item. It may be waiting on {several ? "them" : "it"}.</p>
      {several ? (
        <ol className="question" aria-label="Questions for you">
          {asked.questions.map((q, i) => (
            <li key={i}>{q}</li>
          ))}
        </ol>
      ) : (
        <blockquote className="question">{asked.questions[0]}</blockquote>
      )}
      {!reply.isSuccess && <AskAboutQuestion issueId={data.epic.id} />}
      {reply.isSuccess ? (
        <p className="muted">Sent. Your answer is in the conversation on GitHub.</p>
      ) : (
        <div className="decision-reply">
          <label htmlFor="reply-epic">Your answer</label>
          <textarea id="reply-epic" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="decision-actions">
            <button type="button" className="primary" disabled={!body.trim() || reply.isPending} onClick={() => reply.mutate()}>
              {reply.isPending ? "Sending…" : "Reply"}
            </button>
            {asked.htmlUrl && (
              <a href={asked.htmlUrl} target="_blank" rel="noreferrer" className="button">
                Read the whole comment
              </a>
            )}
          </div>
          <p className="muted">Your reply posts to the conversation on GitHub.</p>
        </div>
      )}
      {failure && <p className="decision-failure">{failure}</p>}
    </section>
  );
}
