import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: {
    get: vi.fn(async (path: string) => {
      if (path.startsWith("/api/projects")) return { projects: [], unassigned: [] };
      if (path.startsWith("/api/my-work")) return { needsYou: [] };
      if (path.startsWith("/api/running")) return { running: [] };
      if (path.startsWith("/api/board")) return { columns: [], cards: [] };
      return {};
    }),
    post: vi.fn(),
    put: vi.fn(),
    del: vi.fn(),
  },
}));
vi.mock("../lib/filter.js", () => ({
  useFocus: () => ({ project: "", repo: "", setProject: () => undefined, setRepo: () => undefined, qs: "", key: "" }),
}));
vi.mock("./UpdateBar.js", () => ({ UpdateBar: () => null }));
vi.mock("./RunsBadge.js", () => ({ RunsBadge: () => null }));
vi.mock("./UsageBadge.js", () => ({ UsageBadge: () => null }));
const { Shell } = await import("./Shell.js");

/** Epic #210: the Planner link sits right after Shape and Investigate, on the desktop nav and the phone nav alike. */
describe("Shell navigation", () => {
  it("puts Planner beside Shape and Investigate in both navigations", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Shell me={{ login: "ana", name: "Ana", avatarUrl: null, orgs: [{ id: "o1", name: "Org", role: "viewer" }] }} setup={undefined}>
            <p>page</p>
          </Shell>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const navs = screen.getAllByRole("navigation", { name: "Primary" });
    expect(navs).toHaveLength(2);
    for (const nav of navs) {
      const names = within(nav)
        .getAllByRole("link")
        .map((l) => l.textContent);
      const at = names.indexOf("Investigate");
      expect(names[at - 1]).toBe("Shape");
      expect(names[at + 1]).toBe("Planner");
      expect(within(nav).getByRole("link", { name: "Planner" })).toHaveAttribute("href", "/planner");
    }
  });
});
