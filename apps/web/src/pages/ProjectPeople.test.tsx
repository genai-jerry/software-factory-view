import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { ProjectPeople } from "./Settings.js";

const people = [
  { userId: "u1", login: "jerry", name: null, role: "owner", added: false, always: true },
  { userId: "u2", login: "asha", name: "Asha", role: "member", added: true, always: false },
  { userId: "u3", login: "ravi", name: null, role: "member", added: false, always: false },
];

function show(canEdit = true) {
  vi.spyOn(api, "get").mockResolvedValue({ people });
  const post = vi.spyOn(api, "post").mockResolvedValue({ ok: true });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><ProjectPeople projectId="p1" name="Beacon" canEdit={canEdit} /></QueryClientProvider>);
  return post;
}

afterEach(() => vi.restoreAllMocks());

describe("ProjectPeople", () => {
  it("adds a person, and keeps an owner in without a choice", async () => {
    const post = show();
    await screen.findByRole("heading", { name: "People in Beacon" });
    const owner = screen.getByLabelText(/@jerry/) as HTMLInputElement;
    expect([owner.checked, owner.disabled]).toEqual([true, true]);
    fireEvent.click(screen.getByLabelText("@ravi"));
    fireEvent.click(screen.getByRole("button", { name: "Save people in Beacon" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/projects/p1/members", { userIds: ["u2", "u3"] }));
  });

  it("is read-only without admin rights", async () => {
    show(false);
    await screen.findByRole("heading", { name: "People in Beacon" });
    expect((screen.getByLabelText("@ravi") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
