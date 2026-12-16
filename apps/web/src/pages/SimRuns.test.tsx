import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.js";
import type { SimFailureGroup, SimLastRun } from "../types.js";
import { LastRun, simAfterWords } from "./SimRuns.js";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const group = (key: string, cause: string, n: number): SimFailureGroup => ({
  key,
  cause,
  example: cause,
  count: n,
  scenarios: Array.from({ length: n }, (_, i) => ({
    name: `1130-st-${i + 1}`,
    result: "fail",
    failures: [`step 5 (scripts): ${cause} #${i + 1}`],
    cases: i === 0 ? [{ id: "case-1", title: "A missed call gets a text", epicId: "e9", epicTitle: "Missed calls get a text", repo: "acme/api" }] : [],
    scenarioPath: null,
  })),
});

const LAST: SimLastRun = {
  runRepo: "acme/infra",
  run: {
    id: 100,
    url: "https://github.com/acme/infra/actions/runs/100",
    startedAt: ago(60 * 24 * 3),
    finishedAt: null,
    conclusion: "failure",
    event: "workflow_dispatch",
    artifactId: 7,
    api: "http://beacon-api:8787",
    tested: [{ repo: "acme/api", sha: "1234567890abcdef" }],
  },
  counts: { total: 199, passed: 123, failed: 76, other: 0 },
  groups: [
    group("a", "Model requests had no canned answer: router lead_return_note", 12),
    group("b", "Needs the openai API key, which is not configured", 3),
    ...["c", "d", "e", "f", "g"].map((k) => group(k, `Cause ${k}`, 1)),
  ],
  laterUntested: 3,
  inProgress: { startedAt: ago(5), url: "https://github.com/acme/infra/actions/runs/101" },
  reason: null,
};

function show(view: SimLastRun) {
  vi.spyOn(api, "get").mockResolvedValue(view as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/environments"]}>
        <Routes>
          <Route path="/environments" element={<LastRun runRepo="acme/infra" />} />
          <Route path="/sim-run/:id" element={<p>Conversation page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("the last simulated run", () => {
  it("says when it ran, how it went and what it tested, and what came after", async () => {
    show(LAST);
    const head = await screen.findByText(/123 passed/);
    expect(head.closest("p")).toHaveTextContent("Last run · 3 d ago · 123 passed · 76 failed");
    expect(screen.getByRole("link", { name: "Last run" })).toHaveAttribute("href", "https://github.com/acme/infra/actions/runs/100");
    expect(screen.getByText("Tested api at 1234567")).toBeInTheDocument();
    expect(screen.getByText(/3 later runs tested nothing \(held or batched\)\. A run is in progress, started 5 min ago\./)).toBeInTheDocument();
    expect(screen.getByText("76 failures in 7 causes, biggest first:")).toBeInTheDocument();
  });

  it("lists causes five at a time, and opens one to its scenarios, cases and failure lines", async () => {
    show(LAST);
    const list = await screen.findByRole("list", { name: "Failures by cause" });
    expect(within(list).getAllByRole("button", { name: /^\d+ scenarios?: / })).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more causes" }));
    expect(within(list).getAllByRole("button", { name: /^\d+ scenarios?: / })).toHaveLength(7);
    const first = within(list).getByRole("button", { name: /^12 scenarios: Model requests had no canned answer/ });
    expect(first).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(first);
    expect(first).toHaveAttribute("aria-expanded", "true");
    // Cases by title, linking to the test; never by number.
    expect(within(list).getByRole("link", { name: "A missed call gets a text" })).toHaveAttribute("href", "/tests/case-1");
    expect(within(list).getByText("(Missed calls get a text)")).toBeInTheDocument();
    expect(within(list).getAllByText(/^1130-st-/)).toHaveLength(8);
    fireEvent.click(within(list).getByRole("button", { name: "Show all 12" }));
    expect(within(list).getAllByText(/^1130-st-/)).toHaveLength(12);
    expect(within(list).getByText(/#12$/)).toBeInTheDocument();
  });

  it("opens the analysis for the whole run, or for one cause", async () => {
    show(LAST);
    const post = vi.spyOn(api, "post").mockResolvedValue({ id: "conv-1" } as never);
    fireEvent.click(await screen.findByRole("button", { name: "Analyse with the Factory" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/shape", { kind: "sim-run", runRepo: "acme/infra", artifactId: 7 }));
    expect(await screen.findByText("Conversation page")).toBeInTheDocument();
  });

  it("asks about one cause", async () => {
    show(LAST);
    const post = vi.spyOn(api, "post").mockResolvedValue({ id: "conv-2" } as never);
    const ask = await screen.findAllByRole("button", { name: "Ask about this" });
    fireEvent.click(ask[1]!);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/shape", { kind: "sim-run", runRepo: "acme/infra", artifactId: 7, group: "b" }));
  });

  it("says when no run tested anything, and that recent ones were held or batched", async () => {
    show({ ...LAST, run: null, counts: null, groups: [], laterUntested: 5, inProgress: null, reason: "None of the recent runs tested anything. Press Run now to test." });
    expect(await screen.findByText(/None of the recent runs tested anything\. Press Run now/)).toBeInTheDocument();
    expect(screen.getByText("The last 5 runs tested nothing (held or batched).")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Analyse with the Factory" })).toBeNull();
  });

  it("words what came after", () => {
    const now = Date.parse("2026-12-16T10:00:00Z");
    expect(simAfterWords({ run: LAST.run, laterUntested: 1, inProgress: null }, now)).toEqual(["1 later run tested nothing (held or batched)."]);
    expect(simAfterWords({ run: LAST.run, laterUntested: 0, inProgress: { startedAt: "2026-12-16T09:58:00Z", url: "u" } }, now)).toEqual([
      "A run is in progress, started 2 min ago.",
    ]);
    expect(simAfterWords({ run: LAST.run, laterUntested: 0, inProgress: null }, now)).toEqual([]);
  });
});
