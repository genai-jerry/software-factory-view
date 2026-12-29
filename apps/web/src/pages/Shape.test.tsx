import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShapeConversation, ShapeConversationSummary } from "../types.js";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() },
}));
const focusState = vi.hoisted(() => ({ project: "", setProject: (_id: string) => undefined as void }));
vi.mock("../lib/filter.js", () => ({
  useFocus: () => ({ project: focusState.project, repo: "", setProject: (id: string) => focusState.setProject(id), setRepo: () => undefined, qs: "", key: "" }),
}));
const pdf = vi.hoisted(() => ({ download: vi.fn(async (_input: unknown) => undefined) }));
vi.mock("../lib/spec-pdf.js", () => ({ downloadSpecPdf: (input: unknown) => pdf.download(input) }));
const { api } = await import("../api.js");
const { ShapePage } = await import("./Shape.js");

/**
 * Shape: the person's ideas on the left, the conversation in the middle. Pinned:
 * sending uploads the attachment first and then posts the message; an HTML
 * mock in an answer renders in a sandboxed preview; Write the requirement
 * shows the spec; Open as work posts and shows where the item went.
 */

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/shape" element={<ShapePage />} />
          <Route path="/shape/:id" element={<ShapePage />} />
          <Route path="/investigate" element={<ShapePage kind="investigate" />} />
          <Route path="/investigate/:id" element={<ShapePage kind="investigate" />} />
          <Route path="/sim-run" element={<ShapePage kind="sim-run" />} />
          <Route path="/sim-run/:id" element={<ShapePage kind="sim-run" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const targets = { targets: [{ id: "r1", fullName: "genai-jerry/beacon-web", projectId: "p", projectName: "Beacon", factoryEnabled: true }] };
const summaries: ShapeConversationSummary[] = [
  { id: "c1", title: "Day-wise calling panel", repo: "genai-jerry/beacon-web", repoId: "r1", updatedAt: "2026-11-01T10:00:00Z", hasSpec: false, issueUrl: null },
];
const MOCK_HTML = "<!doctype html><html><body><h1>Leads</h1><p>Day-wise panel</p></body></html>";
const conversation: ShapeConversation = {
  conversation: { id: "c1", title: "Day-wise calling panel", repoId: "r1", repo: "genai-jerry/beacon-web", spec: null, specUpdatedAt: null, issueUrl: null, issueId: null },
  messages: [
    { id: "m1", role: "user", body: "Show me the leads page with a day-wise panel", bodyHtml: "", mocks: [], attachments: [], createdAt: "2026-11-01T10:00:00Z" },
    {
      id: "m2",
      role: "assistant",
      body: "Here is the page with the panel.",
      bodyHtml: "<p>Here is the page with the panel.</p>",
      mocks: [{ html: MOCK_HTML }],
      attachments: [],
      createdAt: "2026-11-01T10:01:00Z",
    },
  ],
};

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.put).mockReset();
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/api/shape") return { conversations: summaries };
    if (path === "/api/work/targets") return targets;
    if (path === "/api/shape/c1") return conversation;
    if (path.startsWith("/api/board")) return { columns: [], cards };
    return {};
  });
});

const cards = [
  { epicId: "e35", number: 35, title: "Day-wise calling performance", repo: "genai-jerry/beacon-api", estateId: "s", state: "factory:design-approved", open: true, daysInState: 1, blocked: false, expedited: false, tasks: {} },
  { epicId: "t62", number: 62, title: "task(35): compute counts", repo: "genai-jerry/beacon-api", estateId: "s", state: "factory:ready", open: true, daysInState: 1, blocked: false, expedited: false, tasks: {} },
];

describe("ShapePage", () => {
  // Task 8 (epic #210): a conversation started from a planner item links back to it.
  it("shows the planner item a conversation started from, as a link back", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: summaries };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return { ...conversation, conversation: { ...conversation.conversation, plannerItem: { id: "i1", title: "Not Interested prospect being called" } } };
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    renderAt("/shape/c1");
    const link = await screen.findByRole("link", { name: "Not Interested prospect being called" });
    expect(link).toHaveAttribute("href", "/planner/i1");
    expect(link.parentElement).toHaveTextContent("From the planner: Not Interested prospect being called");
  });

  it("lists the team's investigations under Team, and opens a teammate's with who started it and who asked", async () => {
    const theirs: ShapeConversationSummary = { ...summaries[0]!, id: "c7", title: "Calls to opted-out leads", mine: false, owner: "Asha" };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape?kind=investigate") return { conversations: [] };
      if (path === "/api/shape?kind=investigate&who=team") return { conversations: [theirs] };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c7")
        return {
          conversation: { ...conversation.conversation, id: "c7", kind: "investigate", title: "Calls to opted-out leads", mine: false, owner: "Asha" },
          messages: [{ ...conversation.messages[0]!, author: "Asha", mine: false }, conversation.messages[1]!],
        };
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    renderAt("/investigate");
    expect(await screen.findByText(/Nothing investigated yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Team" }));
    const link = await screen.findByRole("link", { name: /Calls to opted-out leads/ });
    expect(link).toHaveTextContent("Started by Asha");
    expect(link).toHaveAttribute("href", "/investigate/c7");

    renderAt("/investigate/c7");
    expect(await screen.findByText(/Started by Asha\. You can ask here too/)).toBeInTheDocument();
    expect(screen.getByText("Asha", { selector: ".shape-author" })).toBeInTheDocument();
  });

  it("renames a conversation from its heading", async () => {
    vi.mocked(api.patch).mockResolvedValue({ title: "Booked before the lead agreed" });
    renderAt("/shape/c1");
    expect(await screen.findByRole("heading", { level: 1, name: "Day-wise calling panel" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input).toHaveValue("Day-wise calling panel");
    await userEvent.clear(input);
    await userEvent.type(input, "  Booked before the lead agreed {Enter}");
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/api/shape/c1", { title: "Booked before the lead agreed" }));
    // Escape leaves the name as it was, and an unchanged name saves nothing.
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it("shows no planner line on a conversation not started from an item", async () => {
    renderAt("/shape/c1");
    expect(await screen.findByRole("heading", { level: 1, name: "Day-wise calling panel" })).toBeInTheDocument();
    expect(screen.queryByText(/From the planner/)).not.toBeInTheDocument();
  });

  it("lists the person's ideas and opens a new one in the chosen repository", async () => {
    vi.mocked(api.post).mockResolvedValue({ id: "c9" });
    renderAt("/shape");
    expect(await screen.findByRole("link", { name: /Day-wise calling panel/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New idea" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape", { repoId: "r1" }));
  });

  it("lists five ideas, adds five more on See more, and always lists the open one", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ ...summaries[0]!, id: `c${i + 1}`, title: `Idea ${i + 1}` }));
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: many };
      if (path === "/api/work/targets") return targets;
      if (path.startsWith("/api/shape/")) return { ...conversation, conversation: { ...conversation.conversation, id: "c9", title: "Idea 9" } };
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    renderAt("/shape/c9");
    expect(await screen.findByRole("link", { name: /Idea 5/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Idea 6/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Idea 9/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "See more (6 more)" }));
    expect(screen.getByRole("link", { name: /Idea 10/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Idea 11/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "See more (2 more)" }));
    expect(screen.getByRole("link", { name: /Idea 12/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /See more/ })).toBeNull();
  });

  it("offers the whole project when it has more than one repository, and opens the work where the person picks", async () => {
    const two = {
      targets: [
        { id: "r1", fullName: "genai-jerry/beacon-web", projectId: "p", projectName: "Beacon", factoryEnabled: true },
        { id: "r2", fullName: "genai-jerry/beacon-api", projectId: "p", projectName: "Beacon", factoryEnabled: true },
      ],
    };
    const spanning: ShapeConversation = {
      ...conversation,
      conversation: {
        ...conversation.conversation,
        scope: "project",
        repoId: "r2",
        project: { id: "p", name: "Beacon", repos: [{ id: "r2", fullName: "genai-jerry/beacon-api" }, { id: "r1", fullName: "genai-jerry/beacon-web" }] },
        spec: "## What should be built?\n- A shared status.",
      },
    };
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: [{ ...summaries[0]!, scope: "project", projectName: "Beacon" }] };
      if (p === "/api/work/targets") return two;
      if (p === "/api/shape/c1") return spanning;
      if (p.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (p: string) => (p === "/api/shape" ? { id: "c9" } : { number: 121, htmlUrl: "https://github.com/genai-jerry/beacon-web/issues/121" }));
    renderAt("/shape/c1");
    expect(await screen.findByText("Here is the page with the panel.")).toBeInTheDocument();
    expect(screen.getAllByText("All of Beacon").length).toBeGreaterThan(0);
    expect(screen.getByText(/reads the latest main of every repository in Beacon/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Open as work" }));
    const form = screen.getByRole("dialog", { name: "Open as work" });
    await userEvent.selectOptions(within(form).getByLabelText("Where it opens"), "beacon-web");
    await userEvent.click(within(form).getByRole("button", { name: "Open it" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/work", { title: "Day-wise calling panel", fast: false, repoId: "r1" }));

    // A new idea across the whole project (this navigates away from the conversation).
    await userEvent.selectOptions(screen.getByLabelText("Which product"), "All of Beacon");
    await userEvent.click(screen.getByRole("button", { name: "New idea" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape", { projectId: "p" }));
  });

  it("renders an answer's mock in a sandboxed preview, with the code one toggle away", async () => {
    renderAt("/shape/c1");
    expect(await screen.findByText("Here is the page with the panel.")).toBeInTheDocument();
    const frame = screen.getByTitle(/^Mock \d+$/) as HTMLIFrameElement;
    expect(frame.getAttribute("srcdoc")).toBe(MOCK_HTML);
    expect(frame.getAttribute("sandbox")).toBe("");
    await userEvent.click(screen.getByRole("tab", { name: "Code" }));
    expect(screen.getByText(/Day-wise panel<\/p>/)).toBeInTheDocument();
  });

  it("uploads the attachment first, then posts the message with its id", async () => {
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path.endsWith("/attachments")) return { id: "a1", name: "shot.png", mime: "image/png", url: "/api/shape/attachments/a1" };
      if (path.endsWith("/messages")) return { message: conversation.messages[1], conversation: { title: "Day-wise calling panel" } };
      return {};
    });
    renderAt("/shape/c1");
    await screen.findByText("Here is the page with the panel.");
    const file = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    await userEvent.upload(screen.getByLabelText("Attach images"), file);
    expect(await screen.findByAltText("shot.png")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Your message"), "Make the panel match this");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/messages", { text: "Make the panel match this", attachmentIds: ["a1"] }));
    const calls = vi.mocked(api.post).mock.calls.map((c) => c[0]);
    expect(calls.indexOf("/api/shape/c1/attachments")).toBeLessThan(calls.indexOf("/api/shape/c1/messages"));
    expect(vi.mocked(api.post).mock.calls.find((c) => c[0] === "/api/shape/c1/attachments")?.[1]).toMatchObject({ name: "shot.png", mime: "image/png", dataB64: expect.any(String) });
  });

  /* Spec scenario "Removing an attached image" (epic #178, Task 8): the
     remove button is the `.shape-thumb button` that styles.test.ts proves is
     a 44 by 44 target, and pressing it removes the image. */
  it("shows a remove button on an attached image, inside the 44 by 44 rule, that removes it", async () => {
    renderAt("/shape/c1");
    await screen.findByText("Here is the page with the panel.");
    const file = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    await userEvent.upload(screen.getByLabelText("Attach images"), file);
    expect(await screen.findByAltText("shot.png")).toBeInTheDocument();
    const remove = screen.getByRole("button", { name: "Remove shot.png" });
    expect(remove.tagName).toBe("BUTTON");
    expect(remove.parentElement?.classList.contains("shape-thumb")).toBe(true);
    await userEvent.click(remove);
    await waitFor(() => expect(screen.queryByAltText("shot.png")).not.toBeInTheDocument());
  });

  it("keeps Enter as a new line and sends only on Send", async () => {
    vi.mocked(api.post).mockResolvedValue({ message: conversation.messages[1], conversation: { title: "Day-wise calling panel" } });
    renderAt("/shape/c1");
    await screen.findByText("Here is the page with the panel.");
    const box = screen.getByLabelText("Your message");
    await userEvent.type(box, "First line{Enter}Second line");
    expect(box).toHaveValue("First line\nSecond line");
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/messages", { text: "First line\nSecond line", attachmentIds: [] }));
  });

  it("writes the requirement and shows it beside the conversation", async () => {
    const spec = "## What should be built?\n- A day-wise panel beside the monthly table.\n## Open questions\n1. Which time zone?";
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path.endsWith("/spec")) {
        vi.mocked(api.get).mockImplementation(async (p: string) => {
          if (p === "/api/shape") return { conversations: summaries };
          if (p === "/api/work/targets") return targets;
          if (p === "/api/shape/c1") return { ...conversation, conversation: { ...conversation.conversation, spec } };
          return {};
        });
        return { spec };
      }
      return {};
    });
    renderAt("/shape/c1");
    await screen.findByText("Here is the page with the panel.");
    await userEvent.click(screen.getByRole("button", { name: "Write the requirement" }));
    const panel = await screen.findByRole("complementary", { name: "Requirement" });
    await waitFor(() => expect(within(panel).getByText("A day-wise panel beside the monthly table.")).toBeInTheDocument());
    expect(within(panel).getByText("Which time zone?")).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith("/api/shape/c1/spec");
  });

  it("shows the OpenSpec draft one file per fold, the proposal open", async () => {
    const spec = [
      "## Problem / need\nLeads get asked to confirm twice.",
      "## OpenSpec change: appointment-continuity",
      "````openspec proposal.md\n## Why\nA lead confirms once.\n````",
      "````openspec specs/appointment-continuity/spec.md\n### Requirement: Confirm once\n#### Scenario: Reschedule\n- **WHEN** the CRM moves the call\n- **THEN** no confirmation is sent\n````",
    ].join("\n\n");
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: summaries };
      if (p === "/api/work/targets") return targets;
      if (p === "/api/shape/c1") return { ...conversation, conversation: { ...conversation.conversation, spec } };
      return {};
    });
    renderAt("/shape/c1");
    await screen.findByText("Here is the page with the panel.");
    await userEvent.click(screen.getByRole("button", { name: "Show the requirement" }));
    const panel = await screen.findByRole("complementary", { name: "Requirement" });
    expect(within(panel).getByText("Leads get asked to confirm twice.")).toBeInTheDocument();
    expect(within(panel).getByText("appointment-continuity")).toBeInTheDocument();
    const proposal = within(panel).getByText("proposal.md").closest("details")!;
    const specFile = within(panel).getByText("specs/appointment-continuity/spec.md").closest("details")!;
    expect(proposal).toHaveAttribute("open");
    expect(specFile).not.toHaveAttribute("open");
    expect(within(specFile).getByText("WHEN").tagName).toBe("STRONG");
    // The fences themselves never show.
    expect(panel.textContent).not.toContain("````");
    // Download PDF hands over the spec as it stands, named after the conversation.
    await userEvent.click(within(panel).getByRole("button", { name: "Download PDF" }));
    await waitFor(() => expect(pdf.download).toHaveBeenCalledWith({ title: "Day-wise calling panel", kind: "Requirement", spec }));
  });

  it("opens the requirement as work and shows where it went", async () => {
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: summaries };
      if (p === "/api/work/targets") return targets;
      if (p === "/api/shape/c1") return { ...conversation, conversation: { ...conversation.conversation, spec: "## What should be built?\n- A panel." } };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ number: 120, htmlUrl: "https://github.com/genai-jerry/beacon-web/issues/120", epicId: "e120" });
    renderAt("/shape/c1");
    await screen.findByText("Here is the page with the panel.");
    await userEvent.click(screen.getByRole("button", { name: "Open as work" }));
    const form = screen.getByRole("dialog", { name: "Open as work" });
    await userEvent.click(within(form).getByRole("checkbox"));
    await userEvent.click(within(form).getByRole("button", { name: "Open it" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/work", { title: "Day-wise calling panel", fast: true }));
    const banner = await screen.findByRole("status");
    expect(within(banner).getByRole("link", { name: "Day-wise calling panel" })).toHaveAttribute("href", "/work/e120");
  });

  it("starts an idea about an epic, and says so at the top of the conversation", async () => {
    vi.mocked(api.post).mockResolvedValue({ id: "c35" });
    renderAt("/shape");
    await screen.findByRole("link", { name: /Day-wise calling panel/ });
    await userEvent.click(screen.getByRole("radio", { name: "About an epic" }));
    const pick = (await screen.findByLabelText("Which epic")) as HTMLSelectElement;
    // Only epics are offered, never their tasks.
    expect(Array.from(pick.options).map((o) => o.textContent)).toEqual(["Day-wise calling performance"]);
    await userEvent.click(screen.getByRole("button", { name: "New idea" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape", { epicId: "e35" }));
  });

  it("shows which epic a conversation is about and offers the epic's questions", async () => {
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: summaries };
      if (p === "/api/work/targets") return targets;
      if (p === "/api/shape/c1")
        return {
          conversation: { ...conversation.conversation, epic: { id: "e35", number: 35, title: "Day-wise calling performance", state: "factory:design-approved" } },
          messages: [],
        };
      return {};
    });
    renderAt("/shape/c1");
    expect(await screen.findByRole("link", { name: "Day-wise calling performance" })).toHaveAttribute("href", "/work/e35");
    expect(screen.getByText(/reads its branch and documents/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "What is left before this ships?" })).toBeInTheDocument();
    expect(screen.queryByText(/reads the latest main/)).toBeNull();
  });
});

describe("ShapePage answers in the background", () => {
  const pendingReply = { ...conversation.messages[1]!, id: "m3", body: "", bodyHtml: "", mocks: [], status: "pending" as const, error: null };
  const doneReply = { ...pendingReply, body: "It lives in the leads list component.", bodyHtml: "<p>It lives in the leads list component.</p>", status: "done" as const };

  it("shows the thinking bubble at once, polls, and swaps in the answer when it lands", async () => {
    let answered = false;
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: summaries };
      if (p === "/api/work/targets") return targets;
      if (p === "/api/shape/c1") {
        const extra = answered ? doneReply : pendingReply;
        return { ...conversation, messages: [...conversation.messages, { ...conversation.messages[0]!, id: "u2", body: "Where does it live?" }, extra] };
      }
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ message: pendingReply, conversation: { title: "Day-wise calling panel" } });
    renderAt("/shape/c1");
    expect(await screen.findByText("Thinking…")).toBeInTheDocument();
    // The composer waits while the answer is written.
    expect(screen.getByLabelText("Your message")).toBeDisabled();
    expect(screen.getByLabelText("Your message")).toHaveAttribute("placeholder", "Waiting for the answer…");
    answered = true;
    expect(await screen.findByText("It lives in the leads list component.", {}, { timeout: 6_000 })).toBeInTheDocument();
    expect(screen.queryByText("Thinking…")).toBeNull();
    expect(screen.getByLabelText("Your message")).toBeEnabled();
  }, 10_000);

  it("says a question is in the queue until Claude starts on it", async () => {
    let queued = true;
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: summaries };
      if (p === "/api/work/targets") return targets;
      if (p === "/api/shape/c1") return { ...conversation, messages: [...conversation.messages, { ...pendingReply, queued }] };
      return {};
    });
    renderAt("/shape/c1");
    expect(await screen.findByText(/In the queue: waiting for a free Claude session/)).toBeInTheDocument();
    expect(screen.queryByText("Thinking…")).toBeNull();
    queued = false;
    expect(await screen.findByText("Thinking…", {}, { timeout: 6_000 })).toBeInTheDocument();
    expect(screen.queryByText(/In the queue/)).toBeNull();
  }, 10_000);

  it("shows why an answer failed and tries it again on request", async () => {
    const failed = { ...pendingReply, status: "failed" as const, error: "No model in the preference chain for 'ask' is accessible" };
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: summaries };
      if (p === "/api/work/targets") return targets;
      if (p === "/api/shape/c1") return { ...conversation, messages: [...conversation.messages, failed] };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ message: pendingReply, conversation: { title: "Day-wise calling panel" } });
    renderAt("/shape/c1");
    expect(await screen.findByText(/No model in the preference chain/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/messages/m3/retry", {}));
  });

  it("says the requirement is being written, then shows it", async () => {
    let phase: "idle" | "pending" | "done" = "idle";
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: summaries };
      if (p === "/api/work/targets") return targets;
      if (p === "/api/shape/c1")
        return phase === "done"
          ? { ...conversation, conversation: { ...conversation.conversation, spec: "## What should be built?\n- A panel.", specStatus: "done" } }
          : { ...conversation, conversation: { ...conversation.conversation, specStatus: phase } };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path.endsWith("/spec")) {
        phase = "pending";
        return { specStatus: "pending" };
      }
      return {};
    });
    renderAt("/shape/c1");
    await screen.findByText("Here is the page with the panel.");
    await userEvent.click(screen.getByRole("button", { name: "Write the requirement" }));
    expect(await screen.findByText(/Writing the requirement…/)).toBeInTheDocument();
    phase = "done";
    // The next poll swaps the waiting panel for the written requirement.
    await waitFor(() => expect(screen.getByText("A panel.")).toBeInTheDocument(), { timeout: 6_000 });
    expect(screen.queryByText(/Writing the requirement…/)).toBeNull();
  }, 10_000);
});

describe("ShapePage while the requirement is in the queue", () => {
  it("says it waits for a free session, then that it is being written", async () => {
    let state: { specStatus: "idle" | "pending"; specQueued?: boolean } = { specStatus: "idle" };
    vi.mocked(api.get).mockImplementation(async (p: string) => {
      if (p === "/api/shape") return { conversations: summaries };
      if (p === "/api/work/targets") return targets;
      if (p === "/api/shape/c1") return { ...conversation, conversation: { ...conversation.conversation, ...state } };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async () => {
      state = { specStatus: "pending", specQueued: true };
      return { specStatus: "pending" };
    });
    renderAt("/shape/c1");
    await screen.findByText("Here is the page with the panel.");
    await userEvent.click(screen.getByRole("button", { name: "Write the requirement" }));
    expect(await screen.findByText(/In the queue: waiting for a free Claude session/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "In the queue…" })).toBeDisabled();
    expect(screen.queryByText(/Writing the requirement…/)).toBeNull();
    state = { specStatus: "pending", specQueued: false };
    expect(await screen.findByText(/Writing the requirement…/, {}, { timeout: 6_000 })).toBeInTheDocument();
    expect(screen.queryByText(/In the queue/)).toBeNull();
  }, 10_000);
});

describe("ShapePage for a new product", () => {
  it("offers something new, and starts it with no repository", async () => {
    vi.mocked(api.post).mockResolvedValue({ id: "c9" });
    renderAt("/shape");
    await userEvent.selectOptions(await screen.findByLabelText("Which product"), "Something new (no repository yet)");
    expect(screen.getByText(/Claude reads no code/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New idea" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape", { newProduct: true }));
  });

  it("turns an idea about Beacon into a new product", async () => {
    vi.mocked(api.post).mockResolvedValue({ scope: "new" });
    renderAt("/shape/c1");
    await userEvent.click(await screen.findByRole("button", { name: /Not about beacon-web\? Treat it as a new product/ }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/new-product", {}));
  });

  it("shows a new product as such, and makes the person pick where the work opens", async () => {
    const fresh: ShapeConversation = {
      conversation: { ...conversation.conversation, scope: "new", repo: null, repoId: null, spec: "## What should be built?\nA translator.", homes: [{ id: "r1", fullName: "genai-jerry/beacon-web" }] },
      messages: conversation.messages,
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: [{ ...summaries[0]!, scope: "new", repo: null, repoId: null }] };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return fresh;
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    vi.mocked(api.post).mockResolvedValue({ number: 1, htmlUrl: "https://github.com/genai-jerry/beacon-web/issues/1" });
    renderAt("/shape/c1");
    expect(await screen.findByText(/shaped from scratch/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Treat it as a new product/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open as work" }));
    expect(screen.getByText(/A new product usually gets its own repository/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open it" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/work", { title: "Day-wise calling panel", fast: false, repoId: "r1" }));
  });

  it("creates a repository for the new product, then opens the work in it", async () => {
    const fresh: ShapeConversation = {
      conversation: { ...conversation.conversation, title: "Lens — camera translator", orgId: "o1", scope: "new", repo: null, repoId: null, spec: "## What should be built?\nA translator.", homes: [] },
      messages: conversation.messages,
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: [] };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return fresh;
      if (path === "/api/orgs/o1/repo-homes")
        return { canEdit: true, accounts: [{ estateId: "e1", login: "genai-jerry", type: "User", canCreate: true }, { estateId: "e2", login: "other", type: "User", canCreate: false }] };
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path === "/api/orgs/o1/repos") return { repoId: "r9", fullName: "genai-jerry/lens-camera-translator", setUp: true };
      return { number: 1, htmlUrl: "https://github.com/genai-jerry/lens-camera-translator/issues/1" };
    });
    renderAt("/shape/c1");
    await userEvent.click(await screen.findByRole("button", { name: "Open as work" }));
    expect(await screen.findByLabelText("Repository name")).toHaveValue("lens-camera-translator");
    expect(screen.queryByRole("option", { name: "other" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Create the repository and open it" }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/api/orgs/o1/repos", {
        estateId: "e1",
        name: "lens-camera-translator",
        description: "Lens — camera translator",
        private: true,
        projectName: "Lens camera translator", // from the repository's name, editable
      }),
    );
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/work", { title: "Lens — camera translator", fast: false, repoId: "r9" }));
  });

  it("puts a repository made while in a project into that project, and can make a new one", async () => {
    focusState.project = "p";
    try {
      const fresh: ShapeConversation = {
        conversation: { ...conversation.conversation, title: "Beacon mobile", orgId: "o1", scope: "new", repo: null, repoId: null, spec: "## What\nAn app.", homes: [] },
        messages: conversation.messages,
      };
      vi.mocked(api.get).mockImplementation(async (path: string) => {
        if (path === "/api/shape") return { conversations: [] };
        if (path === "/api/work/targets") return targets;
        if (path === "/api/shape/c1") return fresh;
        if (path === "/api/orgs/o1/repo-homes") return { canEdit: true, accounts: [{ estateId: "e1", login: "genai-jerry", type: "User", canCreate: true }] };
        if (path.startsWith("/api/board")) return { columns: [], cards };
        return {};
      });
      vi.mocked(api.post).mockImplementation(async (path: string) =>
        path === "/api/orgs/o1/repos" ? { repoId: "r9", fullName: "genai-jerry/beacon-mobile", setUp: true, projectId: "p" } : { number: 1, htmlUrl: "https://github.com/x/1" },
      );
      renderAt("/shape/c1");
      await userEvent.click(await screen.findByRole("button", { name: "Open as work" }));
      expect(await screen.findByLabelText("Project")).toHaveValue("p");
      expect(screen.getByRole("option", { name: "Beacon (the project you are in)" })).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Create the repository and open it" }));
      await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/orgs/o1/repos", expect.objectContaining({ projectName: "Beacon" })));
    } finally {
      focusState.project = "";
    }
  });

  it("shows Claude's proposed repository as a card, and creates it only when the person confirms", async () => {
    const proposing: ShapeConversation = {
      conversation: { ...conversation.conversation, title: "Lens", orgId: "o1", scope: "new", repo: null, repoId: null, homes: [] },
      messages: [
        conversation.messages[0]!,
        {
          ...conversation.messages[1]!,
          mocks: [],
          bodyHtml: "<p>Proposed a repository.</p>",
          repoProposal: { name: "lens", description: "Camera translator", private: true, project: "new" },
        },
      ],
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: [] };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return proposing;
      if (path === "/api/orgs/o1/repo-homes") return { canEdit: true, accounts: [{ estateId: "e1", login: "genai-jerry", type: "User", canCreate: true }] };
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (path: string) =>
      path === "/api/orgs/o1/repos" ? { repoId: "r9", fullName: "genai-jerry/lens", htmlUrl: "https://github.com/genai-jerry/lens", setUp: true } : { repoId: "r9", repo: "genai-jerry/lens" },
    );
    renderAt("/shape/c1");
    const card = await screen.findByRole("region", { name: "Proposed repository" });
    expect(await within(card).findByLabelText("Repository name")).toHaveValue("lens");
    expect(within(card).getByLabelText("Project")).toHaveValue(""); // "new": a project of its own
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole("button", { name: "Create it" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/orgs/o1/repos", expect.objectContaining({ name: "lens", description: "Camera translator", private: true })));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/repo", { repoId: "r9" }));
    expect(await screen.findByText(/The idea now lives there/)).toBeInTheDocument();
  });

  it("opens the idea as work from Claude's proposal: writes the requirement first, then opens it", async () => {
    let specStatus: "idle" | "pending" | "done" = "idle";
    const proposing = (): ShapeConversation => ({
      conversation: { ...conversation.conversation, spec: specStatus === "done" ? "## What\nA translator." : null, specStatus },
      messages: [
        conversation.messages[0]!,
        { ...conversation.messages[1]!, mocks: [], bodyHtml: "<p>Ready.</p>", workProposal: { title: "Mirror: camera translator", fast: false } },
      ],
    });
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: summaries };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return proposing();
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (path: string) => {
      if (path === "/api/shape/c1/spec") {
        specStatus = "done";
        return { specStatus: "pending" };
      }
      return { number: 5, htmlUrl: "https://github.com/genai-jerry/beacon-web/issues/5" };
    });
    renderAt("/shape/c1");
    const card = await screen.findByRole("region", { name: "Open as work" });
    expect(within(card).getByLabelText("Name it")).toHaveValue("Mirror: camera translator");
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole("button", { name: "Write the requirement and open it" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/spec"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/work", { title: "Mirror: camera translator", fast: false }), { timeout: 8_000 });
    const order = vi.mocked(api.post).mock.calls.map((c) => c[0]);
    expect(order.indexOf("/api/shape/c1/spec")).toBeLessThan(order.indexOf("/api/shape/c1/work"));
  }, 12_000);

  it("says what to do next, and that a typed yes does not act on a proposal", async () => {
    const waiting: ShapeConversation = {
      conversation: { ...conversation.conversation, orgId: "o1" },
      messages: [conversation.messages[0]!, { ...conversation.messages[1]!, mocks: [], workProposal: { title: "Panel", fast: false } }],
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: summaries };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return waiting;
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    renderAt("/shape/c1");
    expect(await screen.findByText(/press its button\. Replying “yes” in the chat does not do it/)).toBeInTheDocument();
  });

  it("disables the proposal's button while the requirement is being written", async () => {
    const writing: ShapeConversation = {
      conversation: { ...conversation.conversation, orgId: "o1", specStatus: "pending" },
      messages: [conversation.messages[0]!, { ...conversation.messages[1]!, mocks: [], workProposal: { title: "Panel", fast: false } }],
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: summaries };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return writing;
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    renderAt("/shape/c1");
    const card = await screen.findByLabelText("Open as work");
    expect(within(card).getByRole("button", { name: "Writing the requirement…" })).toBeDisabled();
  });

  it("lets the person name a new project, starting from the repository's name", async () => {
    const fresh: ShapeConversation = {
      conversation: { ...conversation.conversation, title: "Mirror", orgId: "o1", scope: "new", repo: null, repoId: null, spec: "## What\nAn app.", homes: [] },
      messages: conversation.messages,
    };
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape") return { conversations: [] };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return fresh;
      if (path === "/api/orgs/o1/repo-homes") return { canEdit: true, accounts: [{ estateId: "e1", login: "genai-jerry", type: "User", canCreate: true }] };
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
    vi.mocked(api.post).mockImplementation(async (path: string) =>
      path === "/api/orgs/o1/repos" ? { repoId: "r9", fullName: "genai-jerry/mirror", setUp: true } : { number: 1, htmlUrl: "https://github.com/x/1" },
    );
    renderAt("/shape/c1");
    await userEvent.click(await screen.findByRole("button", { name: "Open as work" }));
    const name = await screen.findByLabelText("Project name");
    expect(name).toHaveValue("Mirror");
    await userEvent.clear(name);
    await userEvent.type(name, "Mirror translator");
    await userEvent.click(screen.getByRole("button", { name: "Create the repository and open it" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/orgs/o1/repos", expect.objectContaining({ name: "mirror", projectName: "Mirror translator" })));
  });
});

describe("Investigate", () => {
  const found: ShapeConversation = {
    conversation: { ...conversation.conversation, kind: "investigate", title: "Replies vanished", orgId: "o1", spec: null },
    messages: [],
  };
  const open = (tools: unknown) => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape?kind=investigate") return { conversations: [{ ...summaries[0]!, kind: "investigate", title: "Replies vanished" }] };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return found;
      if (path === "/api/orgs/o1/tools") return tools;
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
  };

  it("starts an investigation in a running product: no epic, no 'something new'", async () => {
    open({ servers: [] });
    vi.mocked(api.post).mockResolvedValue({ id: "i9" });
    renderAt("/investigate");
    expect((await screen.findAllByRole("heading", { name: "Investigate a problem" })).length).toBeGreaterThan(0);
    expect(screen.queryByText("About an epic")).toBeNull();
    expect(await screen.findByLabelText("Where did it happen")).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Something new/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "New investigation" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape", { repoId: "r1", kind: "investigate" }));
  });

  it("talks about logs and fix plans, and says when no log tool is connected", async () => {
    open({ servers: [] });
    renderAt("/investigate/c1");
    expect(await screen.findByRole("button", { name: "Write the fix plan" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Investigate" })).toHaveAttribute("href", "/investigate");
    expect(screen.getByText(/Claude searches the production logs and reads the code/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "What errors repeated most in the last 24 hours?" })).toBeInTheDocument();
    expect(await screen.findByText(/No tool is connected, so Claude can read the code but not the production logs/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Treat it as a new product/ })).toBeNull();
  });

  it("does not nag when a tool is connected", async () => {
    open({ servers: [{ enabled: true, useShape: true }] });
    renderAt("/investigate/c1");
    await screen.findByRole("button", { name: "Write the fix plan" });
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/orgs/o1/tools"));
    expect(screen.queryByText(/No tool is connected/)).toBeNull();
  });
});


describe("A simulated run's failures", () => {
  const found: ShapeConversation = {
    conversation: {
      ...conversation.conversation,
      kind: "sim-run",
      title: "Sim failures: Needs the openai API key",
      orgId: "o1",
      spec: null,
      scope: "project",
      project: { id: "p1", name: "Beacon", repos: [{ id: "r1", fullName: "acme/api" }] },
      simRun: { runRepo: "acme/infra", runUrl: "https://github.com/acme/infra/actions/runs/100", ranAt: "2026-12-13T09:07:35Z", groupCause: "Needs the openai API key", scenarios: 3 },
    },
    messages: [],
  };
  const open = () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/shape?kind=sim-run") return { conversations: [{ ...summaries[0]!, kind: "sim-run", title: found.conversation.title }] };
      if (path === "/api/work/targets") return targets;
      if (path === "/api/shape/c1") return found;
      if (path.startsWith("/api/board")) return { columns: [], cards };
      return {};
    });
  };

  it("lists the analyses, started from Environments rather than here", async () => {
    open();
    renderAt("/sim-run");
    expect((await screen.findAllByRole("heading", { name: "Simulated run failures" })).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Open Environments" })).toHaveAttribute("href", "/environments");
    expect(screen.queryByRole("button", { name: /^New/ })).toBeNull();
    expect(await screen.findByText("Sim failures: Needs the openai API key")).toBeInTheDocument();
  });

  it("names the run and the cause it started from, and ends in a fix plan", async () => {
    open();
    renderAt("/sim-run/c1");
    expect(await screen.findByRole("button", { name: "Write the fix plan" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /the simulated run of/ })).toHaveAttribute("href", "https://github.com/acme/infra/actions/runs/100");
    expect(screen.getByText(/starting from “Needs the openai API key” · 3 failing scenarios/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Which of these are environment problems, product bugs or broken tests?" })).toBeInTheDocument();
    expect(screen.getByText(/reads the staging branch of every repository in Beacon/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Treat it as a new product/ })).toBeNull();
  });
});

/**
 * Epic #178, design D6 — spec scenario "Finding past conversations": at 360px
 * the chat fills the screen and a Conversations button opens the list as a
 * sheet. Tablet and desktop keep the list in the page.
 */
describe("Shape on a phone", () => {
  const original = window.matchMedia;
  function screenIs(phone: boolean) {
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === "(max-width: 767px)" ? phone : false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
  }
  afterEach(() => {
    window.matchMedia = original;
  });

  it("shows the chat alone, and opens the conversations in a sheet from the Conversations button", async () => {
    screenIs(true);
    renderAt("/shape/c1");
    expect(await screen.findByRole("region", { name: "Conversation" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Your ideas" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Day-wise calling panel/ })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Conversations" }));
    const sheet = screen.getByRole("dialog", { name: "Conversations" });
    expect(await within(sheet).findByRole("link", { name: /Day-wise calling panel/ })).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "New idea" })).toBeInTheDocument();

    await userEvent.click(within(sheet).getByRole("link", { name: /Day-wise calling panel/ }));
    expect(screen.queryByRole("dialog", { name: "Conversations" })).toBeNull();
  });

  it("closes the sheet once a new conversation is started", async () => {
    screenIs(true);
    vi.mocked(api.post).mockResolvedValue({ id: "c9" });
    renderAt("/shape");
    expect(await screen.findByText(/Press Conversations/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Conversations" }));
    const sheet = screen.getByRole("dialog", { name: "Conversations" });
    await userEvent.click(await within(sheet).findByRole("button", { name: "New idea" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape", { repoId: "r1" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Conversations" })).toBeNull());
  });

  it("hides the bottom nav while the composer has focus, and brings it back on blur", async () => {
    // Spec scenario "Typing a message on a phone" (Task 8): the keyboard covers
    // the nav's place, so the shell steps it aside while the person types.
    screenIs(true);
    const shell = document.createElement("div");
    shell.className = "shell";
    document.body.appendChild(shell);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/shape/c1"]}>
          <Routes>
            <Route path="/shape/:id" element={<ShapePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
      { container: shell.appendChild(document.createElement("div")) },
    );
    const box = await screen.findByRole("textbox", { name: "Your message" });
    expect(shell.classList.contains("keyboard-open")).toBe(false);
    act(() => box.focus());
    expect(shell.classList.contains("keyboard-open")).toBe(true);
    act(() => box.blur());
    expect(shell.classList.contains("keyboard-open")).toBe(false);
    shell.remove();
  });

  it("keeps the message box focused while Send is tapped, so the tap is not lost", async () => {
    // Review finding on Task 8: a tap that blurs the message box brings the nav
    // back and shrinks the chat before the tap ends, so Send moves away.
    screenIs(true);
    const shell = document.createElement("div");
    shell.className = "shell";
    document.body.appendChild(shell);
    vi.mocked(api.post).mockResolvedValue({ message: { id: "m9" }, conversation: { title: "t" } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/shape/c1"]}>
          <Routes>
            <Route path="/shape/:id" element={<ShapePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
      { container: shell.appendChild(document.createElement("div")) },
    );
    const box = await screen.findByRole("textbox", { name: "Your message" });
    act(() => box.focus());
    fireEvent.change(box, { target: { value: "Hello" } });
    const send = screen.getByRole("button", { name: "Send" });
    // The default of the press (moving focus to the button) is prevented.
    expect(fireEvent.pointerDown(send)).toBe(false);
    expect(fireEvent.mouseDown(send)).toBe(false);
    expect(fireEvent.mouseDown(screen.getByRole("button", { name: "Attach image" }))).toBe(false);
    expect(document.activeElement).toBe(box);
    expect(shell.classList.contains("keyboard-open")).toBe(true);
    fireEvent.click(send);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/shape/c1/messages", { text: "Hello", attachmentIds: [] }));
    shell.remove();
  });

  it("scrolls only the message list to the latest message while typing, never the page", async () => {
    // Review finding on Task 8: scrolling the page to the list's end pushed
    // the composer below the screen, under the keyboard.
    screenIs(true);
    const shell = document.createElement("div");
    shell.className = "shell";
    document.body.appendChild(shell);
    const calls: unknown[] = [];
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
      calls.push(arg);
    };
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/shape/c1"]}>
            <Routes>
              <Route path="/shape/:id" element={<ShapePage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
        { container: shell.appendChild(document.createElement("div")) },
      );
      const box = await screen.findByRole("textbox", { name: "Your message" });
      const list = document.querySelector(".shape-messages") as HTMLElement;
      Object.defineProperty(list, "scrollHeight", { configurable: true, value: 900 });
      act(() => box.focus());
      expect(shell.classList.contains("keyboard-open")).toBe(true);
      expect(list.scrollTop).toBe(900);
      // The chat moves to the top of the screen; nothing aligns to the page's end.
      expect(calls).toContainEqual({ block: "start" });
      expect(calls).not.toContainEqual({ block: "end" });
    } finally {
      Element.prototype.scrollIntoView = before;
      shell.remove();
    }
  });

  it("leaves the nav alone on tablet and desktop when the composer has focus", async () => {
    screenIs(false);
    const shell = document.createElement("div");
    shell.className = "shell";
    document.body.appendChild(shell);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/shape/c1"]}>
          <Routes>
            <Route path="/shape/:id" element={<ShapePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
      { container: shell.appendChild(document.createElement("div")) },
    );
    const box = await screen.findByRole("textbox", { name: "Your message" });
    act(() => box.focus());
    expect(shell.classList.contains("keyboard-open")).toBe(false);
    shell.remove();
  });

  it("keeps the list in the page on tablet and desktop, with no Conversations button", async () => {
    screenIs(false);
    renderAt("/investigate");
    expect(await screen.findByRole("complementary", { name: "Your investigations" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Conversations" })).toBeNull();
  });
});
