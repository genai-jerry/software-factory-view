import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: { get: vi.fn(), post: vi.fn(), del: vi.fn() },
}));

const { api } = await import("../api.js");
const { TokenPage, TokenNeededBar, TokenWaitBanner, TokenWaitCards } = await import("./PersonalToken.js");

function wrap(node: ReactNode, path = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.del).mockReset();
});

describe("Your subscription token", () => {
  it("explains how to get one, and saves it without ever showing it back", async () => {
    vi.mocked(api.get).mockResolvedValue({ set: false, updatedAt: null, lastUsedAt: null });
    vi.mocked(api.post).mockResolvedValue({ set: true, updatedAt: "2026-12-10T09:00:00Z", lastUsedAt: null, resumed: 1 });
    wrap(<TokenPage />, "/token");
    expect(await screen.findByText("Not set")).toBeTruthy();
    expect(screen.getByText("claude setup-token")).toBeTruthy();
    const field = screen.getByLabelText("Subscription token");
    expect(field.getAttribute("type")).toBe("password");
    await userEvent.type(field, "sk-ant-oat01-very-secret");
    await userEvent.click(screen.getByRole("button", { name: "Save token" }));
    expect(api.post).toHaveBeenCalledWith("/api/me/agent-token", { token: "sk-ant-oat01-very-secret" });
    expect(await screen.findByText(/One piece of waiting work is starting again/)).toBeTruthy();
    expect(screen.getByText("Set")).toBeTruthy();
    expect(document.body.textContent).not.toContain("very-secret");
  });

  it("shows when it was last used, with Replace and Remove", async () => {
    vi.mocked(api.get).mockResolvedValue({ set: true, updatedAt: "2026-12-01T09:00:00Z", lastUsedAt: "2026-12-09T15:30:00Z" });
    vi.mocked(api.del).mockResolvedValue({ set: false, updatedAt: null, lastUsedAt: null });
    wrap(<TokenPage />, "/token");
    expect(await screen.findByText(/Last used:/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(screen.getByLabelText("Subscription token")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(api.del).toHaveBeenCalledWith("/api/me/agent-token");
    expect(await screen.findByText("Not set")).toBeTruthy();
  });
});

describe("the prompts to add a token", () => {
  it("shows a standing bar with a link while there is none", async () => {
    vi.mocked(api.get).mockResolvedValue({ set: false, updatedAt: null, lastUsedAt: null });
    wrap(<TokenNeededBar />);
    const link = await screen.findByRole("link", { name: "Add your token" });
    expect(link.getAttribute("href")).toBe("/token");
  });

  it("names who the work waits for on its page", async () => {
    vi.mocked(api.get).mockResolvedValue({ waiting: { message: "Waiting for Alice to add their subscription token", owner: { login: "alice", name: "Alice" }, you: false } });
    wrap(<TokenWaitBanner workId="e1" />);
    expect(await screen.findByText(/Waiting for Alice to add their subscription token/)).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/api/epics/e1/token-wait");
  });

  it("lets me take on work nobody owns", async () => {
    vi.mocked(api.get).mockResolvedValue({ waiting: { message: "This work has no owner in Compass", owner: null, you: false } });
    vi.mocked(api.post).mockResolvedValue({ resumed: 1, needsToken: false });
    wrap(<TokenWaitBanner workId="e1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Make it mine" }));
    expect(api.post).toHaveBeenCalledWith("/api/epics/e1/own");
    expect(await screen.findByText(/This work is yours\. It is starting on your subscription\./)).toBeTruthy();
  });

  it("puts my waiting work in Decisions by name", async () => {
    vi.mocked(api.get).mockResolvedValue({ waits: [{ id: "w1", repo: "acme/app", title: "Calls follow the clinic's hours", workId: "e1", since: "2026-12-10T09:00:00Z" }] });
    wrap(<TokenWaitCards />);
    await waitFor(() => expect(screen.getByText(/is waiting for your subscription token/)).toBeTruthy());
    expect(screen.getByRole("link", { name: "Calls follow the clinic's hours" }).getAttribute("href")).toBe("/work/e1");
  });
});
