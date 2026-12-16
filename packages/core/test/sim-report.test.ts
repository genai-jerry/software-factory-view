import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  causeKeywords,
  claimOf,
  countResults,
  groupFailures,
  isTraceNoise,
  logExcerpts,
  logMessage,
  maskValues,
  parseSimReportFull,
  readSimLogs,
  readSimReportFullZip,
  reportTested,
  stripStep,
  type SimReportScenario,
} from "../src/sim-report.js";
import { zipOf } from "./sim-tests.test.js";

const sc = (name: string, failures: string[], result = "fail", missing: string[] = []): SimReportScenario => ({
  name,
  result,
  seconds: 1,
  movesClock: false,
  failures,
  missingAnswers: missing,
  covers: [`acme/api#${name.split("-")[0]} ST-${name.split("-").pop()}`],
});

const KEY = (step: number, what: string) =>
  `step ${step} (scripts): ${what} failed: The script could not be put on Beacon voice: 'openai-realtime:gpt-realtime' needs the openai API key, which is not configured`;
const CANNED = (step: number, keys: string) => [`step ${step} (expect): model requests had no canned answer: ${keys}`, `Model requests had no canned answer: ${keys}`];

describe("reading a report", () => {
  it("keeps the run's fields and each scenario's missing answers", () => {
    const r = parseSimReportFull({
      run_id: "1d10cf68",
      api: "http://beacon-api:8787",
      started_at: "2026-12-13T09:07:35Z",
      result: "fail",
      scenarios: [{ name: "1130-st-17", result: "fail", seconds: 5.5, moves_clock: true, failures: ["x"], missing_answers: [{ kind: "router", key: "lead_return_note" }], covers: ["o/r#1130 ST-17"] }, { nope: 1 }],
    })!;
    expect(r).toMatchObject({ runId: "1d10cf68", api: "http://beacon-api:8787", finishedAt: null, result: "fail" });
    expect(r.scenarios).toEqual([{ name: "1130-st-17", result: "fail", seconds: 5.5, movesClock: true, failures: ["x"], missingAnswers: ["router lead_return_note"], covers: ["o/r#1130 ST-17"] }]);
    expect(parseSimReportFull({})).toBeNull();
    expect(readSimReportFullZip(zipOf({ "report/report.json": JSON.stringify({ scenarios: [] }) }))).toMatchObject({ scenarios: [] });
    expect(readSimReportFullZip(zipOf({ "report.json": "not json" }))).toBeNull();
  });

  it("calls a run tested only when some scenario was not skipped", () => {
    expect(reportTested({ scenarios: [] })).toBe(false);
    expect(reportTested({ scenarios: [sc("1-st-1", [], "skipped"), sc("1-st-2", [], "SKIP")] })).toBe(false);
    expect(reportTested({ scenarios: [sc("1-st-1", [], "skipped"), sc("1-st-2", [], "pass")] })).toBe(true);
    expect(reportTested(null)).toBe(false);
  });

  it("counts passed, failed and the rest", () => {
    expect(countResults([{ result: "pass" }, { result: "fail" }, { result: "error" }, { result: "passed" }])).toEqual({ total: 4, passed: 2, failed: 1, other: 1 });
  });
});

describe("failure causes", () => {
  it("cut a line to its claim, and mask numbers, timestamps and quoted values but not apostrophes", () => {
    expect(stripStep("step 14 (expect): model requests had no canned answer")).toBe("model requests had no canned answer");
    expect(claimOf("step 4 (expect): expected exactly 2 calls items with lead 'nina', found 1, at 2026-12-13T10:00:01Z")).toBe("expected exactly 2 calls items with lead 'nina', found 1");
    expect(claimOf("expected nina on today's list; it holds nobody")).toBe("expected nina on today's list");
    expect(claimOf("step 8 (scripts): keep only Variation 1 failed: The script could not be put on Beacon voice")).toBe("The script could not be put on Beacon voice");
    expect(maskValues("expected at most 40 items with script 'Main script', found 49 at 2026-12-13T10:01:12.105716Z")).toBe("expected at most N items with script '…', found N at N");
    expect(maskValues("expected sam's entry on today's list")).toBe("expected sam's entry on today's list");
    expect(maskValues("setting {'Beacon Status': 'With team'}")).toBe("setting {'…': '…'}");
    expect(maskValues("it reads ''")).toBe("it reads '…'");
  });

  it("group identical causes whatever their numbers, names or steps; the biggest group first", () => {
    const groups = groupFailures([
      sc("1130-st-13", [KEY(5, "making Variation 1 the main script")]),
      sc("1130-st-15", [KEY(8, "keep only Variation 1")]),
      sc("1354-st-30", ["step 4 (expect): expected tobi's handover ended; it is open"]),
      sc("1354-st-31", ["step 4 (expect): expected cass's handover ended; it is open"]),
      sc("1354-st-33", ["step 3 (expect): expected bram's handover ended; it is open"]),
      sc("1042-st-1", [], "pass"),
      sc("1042-st-2", [], "skipped"),
    ]);
    expect(groups.map((g) => g.scenarios.length)).toEqual([3, 2]);
    expect(groups[0]!.cause).toBe("Expected … handover ended");
    expect(groups[1]!.cause).toBe("The script could not be put on Beacon voice: '…' needs the openai API key, which is not configured");
    expect(groups[1]!.example).toContain("'openai-realtime:gpt-realtime'");
  });

  it("keep two different identifiers apart, and put a scenario with its most shared line", () => {
    const groups = groupFailures([
      sc("1-st-1", CANNED(10, "router lead_return_note"), "fail", ["router lead_return_note"]),
      sc("1-st-2", CANNED(8, "router lead_return_note")),
      // Failed two ways; the missing answer is shared with the others, so it lands with them.
      sc("1-st-3", ["step 10 (expect): expected cal, nina on today's list; it holds nobody", ...CANNED(10, "router lead_return_note").slice(1)]),
      sc("1-st-4", CANNED(3, "router rubric_from_setup")),
      sc("1-st-5", CANNED(13, "decision reply_reading")),
    ]);
    expect(groups.map((g) => [g.cause, g.scenarios.map((s) => s.name)])).toEqual([
      ["Model requests had no canned answer: router lead_return_note", ["1-st-1", "1-st-2", "1-st-3"]],
      ["Model requests had no canned answer: decision reply_reading", ["1-st-5"]],
      ["Model requests had no canned answer: router rubric_from_setup", ["1-st-4"]],
    ]);
    // The scenario keeps all its lines.
    expect(groups[0]!.scenarios[2]!.failures).toHaveLength(2);
  });

  it("give a scenario with no failure line a cause of its own", () => {
    expect(groupFailures([sc("1-st-1", [], "error")])[0]!.cause).toBe("Error with no failure written");
  });

  it("pick identifiers and long words as the cause's log keywords, never numbers or the runner's words", () => {
    const g = groupFailures([sc("1130-st-13", [KEY(5, "making Variation 1 the main script")])])[0]!;
    const kws = causeKeywords(g);
    expect(kws[0]).toBe("openai-realtime:gpt-realtime");
    expect(kws).toContain("configured");
    expect(kws).not.toContain("failed");
    const c = groupFailures([sc("1-st-1", ["step 3 (expect): expected exactly 2 calls items with lead 'nina', found 1, at 2026-12-13T10:00:01.373Z"])])[0]!;
    expect(causeKeywords(c).some((k) => k.startsWith("2026"))).toBe(false);
  });
});

describe("log excerpts", () => {
  const lines = [
    "beacon-api-1  | 2026-12-13T09:32:59.602Z INFO started",
    "beacon-api-1  | 2026-12-13T09:32:59.603Z ERROR [x.stderr] beacon.voice.ModelSpecInvalid: 'openai-realtime:gpt-realtime' needs the openai API key, which is not configured",
    "beacon-api-1  | 2026-12-13T09:33:00.111Z ERROR [x.stderr] beacon.voice.ModelSpecInvalid: 'openai-realtime:gpt-realtime' needs the openai API key, which is not configured",
    'beacon-api-1  | 2026-12-13T09:33:00.112Z ERROR [x.stderr]   File "/usr/lib/a.py", line 4, in run',
    "beacon-api-1  | 2026-12-13T09:33:00.113Z ERROR [x.stderr]     return await future",
    "beacon-api-1  | 2026-12-13T09:33:00.114Z ERROR [x.stderr] Traceback (most recent call last):",
    "beacon-api-1  | 2026-12-13T09:34:00.000Z ERROR duplicate key value violates unique constraint 7",
    "beacon-api-1  | 2026-12-13T09:34:01.000Z ERROR duplicate key value violates unique constraint 8",
    "connectors-1  | 2026-12-13T09:35:00.000Z WARNING sim-1130-st-13-1d10cf68 refused",
  ];
  const logs = [
    { service: "beacon-api", lines: lines.filter((l) => l.startsWith("beacon-api")) },
    { service: "connectors", lines: lines.filter((l) => l.startsWith("connectors")) },
  ];
  const group = groupFailures([sc("1130-st-13", [KEY(5, "making Variation 1 the main script")])])[0]!;

  it("read the service logs out of the zip", () => {
    const zip = zipOf({ "logs/beacon-api.log.gz": gzipSync(lines.join("\n")) });
    const got = readSimLogs(zip, ["beacon-api", "connectors"]);
    expect(got.map((l) => l.service)).toEqual(["beacon-api"]);
    expect(got[0]!.lines).toHaveLength(lines.length);
  });

  it("strip the container and time, and drop stack frames", () => {
    expect(logMessage(lines[1]!)).toMatch(/^ERROR \[x.stderr\] beacon.voice/);
    expect(isTraceNoise(logMessage(lines[3]!))).toBe(true);
    expect(isTraceNoise(logMessage(lines[4]!))).toBe(true);
    expect(isTraceNoise(logMessage(lines[5]!))).toBe(true);
    expect(isTraceNoise("ERROR ^^^^^^^^")).toBe(true);
    expect(isTraceNoise(logMessage(lines[1]!))).toBe(false);
  });

  it("give each cause its own lines once, the scenario's tagged errors too, and the other errors once", () => {
    const got = logExcerpts(logs, [group]);
    const mine = got.byGroup.get(group.key)!;
    expect(mine.split("\n").filter((l) => l.includes("ModelSpecInvalid"))).toHaveLength(1);
    expect(mine).toContain("[connectors] WARNING sim-1130-st-13-1d10cf68 refused");
    expect(mine).not.toContain("INFO started");
    expect(got.general.split("\n").filter((l) => l.includes("duplicate key"))).toHaveLength(1);
    expect(got.general).not.toContain("File");
    expect(got.general).not.toContain("ModelSpecInvalid");
  });

  it("stay within the caps", () => {
    const many = { service: "beacon-api", lines: Array.from({ length: 2_000 }, (_, i) => `beacon-api-1  | 2026-12-13T09:00:00Z ERROR openai-realtime:gpt-realtime variant ${"x".repeat(i % 50)}${String.fromCharCode(97 + (i % 26))}${i}`) };
    const got = logExcerpts([many], [group], { perGroup: 1_000, total: 1_500, general: 300 });
    expect(got.byGroup.get(group.key)!.length).toBeLessThanOrEqual(1_000);
    expect(got.general.length).toBeLessThanOrEqual(300);
  });
});
