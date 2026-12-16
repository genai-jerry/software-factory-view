import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { isScenarioName, parseSimReport, parseSimulateDetails, readSimReportZip, readZipEntry, scenarioNameFor } from "../src/sim-tests.js";

/** A minimal zip writer for the tests: one entry per file, deflated or stored. */
export function zipOf(files: Record<string, string | Buffer>, deflate = true): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = typeof text === "string" ? Buffer.from(text, "utf8") : text;
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

describe("scenario names", () => {
  it("names a case's scenario the way the Test Planner files it", () => {
    expect(scenarioNameFor(1130, "ST-27")).toBe("1130-st-27");
    expect(scenarioNameFor(9, "st-3")).toBe("9-st-3");
    expect(scenarioNameFor(9, null)).toBeNull();
    expect(scenarioNameFor(9, "TC-3")).toBeNull();
  });

  it("accepts only what the workflow's only input takes", () => {
    expect(isScenarioName("1130-st-27")).toBe(true);
    expect(isScenarioName("1130-st-27,1")).toBe(false);
    expect(isScenarioName("a b")).toBe(false);
  });
});

describe("parseSimulateDetails", () => {
  it("reads the pack, workflow and artifact, with the factory's defaults", () => {
    expect(parseSimulateDetails({ simulate: { run_repo: "o/infra", status_context: "o/sim", pack: "beacon/sim/scenarios/" } })).toEqual({
      runRepo: "o/infra",
      statusContext: "o/sim",
      pack: "beacon/sim/scenarios",
      workflow: "sim-scenarios.yml",
      reportArtifact: "sim-scenarios-report",
    });
    expect(parseSimulateDetails({ simulate: { run_repo: "o/infra", workflow: "../x" } })?.workflow).toBe("sim-scenarios.yml");
    expect(parseSimulateDetails({ simulate: { run_repo: "nope" } })).toBeNull();
    expect(parseSimulateDetails({})).toBeNull();
  });
});

describe("the run's report", () => {
  const report = {
    scenarios: [
      { name: "9-st-1", result: "pass", covers: ["acme/api#9 ST-1"] },
      { name: "9-st-2", result: "fail", covers: ["acme/api#9 ST-2"], failures: ["step 2: expected 200, got 500"] },
      { result: "pass" },
    ],
  };

  it("keeps the named rows", () => {
    expect(parseSimReport(report)).toEqual([
      { name: "9-st-1", result: "pass", covers: ["acme/api#9 ST-1"], failures: [] },
      { name: "9-st-2", result: "fail", covers: ["acme/api#9 ST-2"], failures: ["step 2: expected 200, got 500"] },
    ]);
    expect(parseSimReport(null)).toEqual([]);
  });

  it("finds report.json in the artifact zip, deflated or stored", () => {
    for (const deflate of [true, false]) {
      const zip = zipOf({ "report.md": "# hi", "run/report.json": JSON.stringify(report) }, deflate);
      expect(readZipEntry(zip, "report.md")?.toString()).toBe("# hi");
      expect(readSimReportZip(zip)?.map((r) => r.result)).toEqual(["pass", "fail"]);
    }
    expect(readSimReportZip(zipOf({ "report.md": "x" }))).toBeNull();
    expect(readSimReportZip(Buffer.from("not a zip"))).toBeNull();
  });
});
