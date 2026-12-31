import { describe, expect, it } from "vitest";
import { isPromotionPull, promotedEpics } from "../src/promotion.js";

const pr = (title: string, headRef: string, baseRef = "main") => ({ title, headRef, baseRef });
const staged = { defaultBranch: "main", stagingBranch: "staging" };
const direct = { defaultBranch: "main", stagingBranch: null };

describe("promotion pull requests", () => {
  it("reads the epics from the title", () => {
    expect(promotedEpics("release(252): promote factory/epic-252 to main")).toEqual([252]);
    expect(promotedEpics("release(34, #35): promote staging to main")).toEqual([34, 35]);
    expect(promotedEpics("feat(252): the grid")).toEqual([]);
  });

  it("is the integration branch into the default branch where there is one", () => {
    expect(isPromotionPull(pr("release(34): promote", "staging"), staged)).toBe(true);
    expect(isPromotionPull(pr("release(34): promote", "factory/epic-34"), staged)).toBe(false);
    expect(isPromotionPull(pr("release(34): assemble", "staging", "develop"), staged)).toBe(false);
  });

  it("is a factory branch titled as a release where there is none", () => {
    expect(isPromotionPull(pr("release(252): promote", "factory/epic-252"), direct)).toBe(true);
    expect(isPromotionPull(pr("release(178): the last task", "factory/189-ci"), direct)).toBe(true);
    expect(isPromotionPull(pr("feat(178): the last task", "factory/189-ci"), direct)).toBe(false);
    expect(isPromotionPull(pr("release(178): by hand", "someone/patch"), direct)).toBe(false);
    expect(isPromotionPull(pr("release(252): promote", "factory/epic-252", "factory/epic-9"), direct)).toBe(false);
  });
});
