import { inflateRawSync } from "node:zlib";

/**
 * Simulated system tests as the factory lays them out (FACTORY.md §4b,
 * Simulated cases), read for Compass → Tests:
 *
 * - each simulated case `test(<epic>): ST-<n>` has one scenario file,
 *   `<pack>/<epic>-st-<n>.json`, in the epic's repo; the file's name is the
 *   scenario's name, and what the run repo's workflow takes in its `only`
 *   input (`1130-st-27,1190-st-20`);
 * - a run's `sim-scenarios-report` artifact holds `report.json`:
 *   `{"scenarios": [{"name", "result": "pass" | …, "covers": ["o/r#<epic> ST-<n>"], "failures": [...]}]}`.
 */

export const DEFAULT_SIM_WORKFLOW = "sim-scenarios.yml";
export const DEFAULT_SIM_PACK = "beacon/sim/scenarios";
export const DEFAULT_SIM_REPORT_ARTIFACT = "sim-scenarios-report";

/** The whole `simulate` block: where the scenarios live, and how a run is started and read. */
export interface SimulateDetails {
  runRepo: string;
  statusContext: string | null;
  pack: string;
  workflow: string;
  reportArtifact: string;
}

/** Strip leading and trailing slashes without a backtracking regex. */
function trimSlashes(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s[a] === "/") a++;
  while (b > a && s[b - 1] === "/") b--;
  return s.slice(a, b);
}

export function parseSimulateDetails(json: unknown): SimulateDetails | null {
  const sim = ((json ?? {}) as Record<string, unknown>).simulate as Record<string, unknown> | undefined;
  if (!sim || typeof sim !== "object") return null;
  const str = (k: string) => (typeof sim[k] === "string" && (sim[k] as string).trim() ? (sim[k] as string).trim() : null);
  const runRepo = str("run_repo") ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(runRepo)) return null;
  const workflow = str("workflow") ?? DEFAULT_SIM_WORKFLOW;
  return {
    runRepo,
    statusContext: str("status_context"),
    pack: trimSlashes(str("pack") ?? DEFAULT_SIM_PACK),
    // A file name only: it goes into a URL path.
    workflow: /^[\w.-]+\.ya?ml$/.test(workflow) ? workflow : DEFAULT_SIM_WORKFLOW,
    reportArtifact: str("report_artifact") ?? DEFAULT_SIM_REPORT_ARTIFACT,
  };
}

/** `ST-27` on epic 1130 -> `1130-st-27`; null when the case has no `ST-<n>`. */
export function scenarioNameFor(epicNumber: number, caseId: string | null): string | null {
  const m = /^ST-(\d+)$/i.exec(caseId ?? "");
  return m ? `${epicNumber}-st-${Number(m[1])}` : null;
}

/** A name the workflow's `only` input accepts: lowercase letters, digits and dashes. */
export function isScenarioName(name: string): boolean {
  return /^[a-z0-9-]{1,80}$/.test(name);
}

export interface SimReportRow {
  name: string;
  result: string;
  covers: string[];
  failures: string[];
}

/** The rows of a `report.json`; anything unreadable is skipped. */
export function parseSimReport(json: unknown): SimReportRow[] {
  const rows = ((json ?? {}) as { scenarios?: unknown }).scenarios;
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === "object")
    .filter((r) => typeof r.name === "string" && r.name)
    .map((r) => ({
      name: String(r.name),
      result: typeof r.result === "string" ? r.result : "unknown",
      covers: Array.isArray(r.covers) ? r.covers.map(String) : [],
      failures: Array.isArray(r.failures) ? r.failures.map(String) : [],
    }));
}

/**
 * One file out of a zip, by its base name (`report.json`), or null. Enough of
 * the format for an Actions artifact: the central directory, stored or
 * deflated entries, no encryption, no zip64.
 */
export function readZipEntry(zip: Buffer, baseName: string): Buffer | null {
  // End of central directory: the last 0x06054b50 within the final 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const entries = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries && at + 46 <= zip.length; n++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    at += 46 + nameLen + extraLen + commentLen;
    if (name.split("/").pop() !== baseName) continue;
    if (zip.readUInt32LE(local) !== 0x04034b50) return null;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + compressed);
    if (method === 0) return Buffer.from(data);
    if (method === 8) return inflateRawSync(data);
    return null;
  }
  return null;
}

/** `report.json` out of an artifact zip, as rows; null when there is none or it is not JSON. */
export function readSimReportZip(zip: Buffer): SimReportRow[] | null {
  try {
    const file = readZipEntry(zip, "report.json");
    if (!file) return null;
    return parseSimReport(JSON.parse(file.toString("utf8")));
  } catch {
    return null;
  }
}
