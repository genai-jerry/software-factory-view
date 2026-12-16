import { gunzipSync } from "node:zlib";
import { readZipEntry } from "./sim-tests.js";

/**
 * A whole simulated run, read for Compass → Environments: the report the run
 * repo's scenario workflow uploads (`sim-scenarios-report`: report.json,
 * report.md, junit.xml and logs/<service>.log.gz), with the failing scenarios
 * grouped by cause and the log lines that go with each cause.
 *
 * Grouping is template mining in the small: each failure line is cut to its
 * claim (no step number, no trailing evidence), numbers, ids, timestamps and
 * quoted values are masked, and lines of the same length that differ in at
 * most a quarter of their words share a template. A scenario falls in the
 * group of its most widely shared line, so a scenario that failed three ways,
 * one of which is the same missing key as forty others, lands with the forty.
 *
 * Everything here is linear scans; no backtracking regex touches report text
 * (CodeQL js/polynomial-redos).
 */

export interface SimReportScenario {
  name: string;
  result: string;
  seconds: number | null;
  movesClock: boolean;
  failures: string[];
  /** Model requests the simulator had no canned answer for, as `kind key`. */
  missingAnswers: string[];
  /** The cases the scenario covers: `owner/repo#<epic> ST-<n>`. */
  covers: string[];
}

export interface SimReport {
  runId: string | null;
  /** The API the scenarios ran against, as the runner names it. */
  api: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  result: string | null;
  scenarios: SimReportScenario[];
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** `report.json` in full; null when it is not a report. */
export function parseSimReportFull(json: unknown): SimReport | null {
  if (!json || typeof json !== "object") return null;
  const j = json as Record<string, unknown>;
  if (!Array.isArray(j.scenarios)) return null;
  const scenarios: SimReportScenario[] = [];
  for (const raw of j.scenarios) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.name !== "string" || !r.name) continue;
    scenarios.push({
      name: r.name,
      result: typeof r.result === "string" ? r.result : "unknown",
      seconds: typeof r.seconds === "number" ? r.seconds : null,
      movesClock: r.moves_clock === true,
      failures: Array.isArray(r.failures) ? r.failures.map(String) : [],
      missingAnswers: Array.isArray(r.missing_answers)
        ? r.missing_answers.map((m) => {
            const o = (m ?? {}) as Record<string, unknown>;
            return [o.kind, o.key].filter((x) => typeof x === "string" && x).join(" ");
          })
        : [],
      covers: Array.isArray(r.covers) ? r.covers.map(String) : [],
    });
  }
  return { runId: str(j.run_id), api: str(j.api), startedAt: str(j.started_at), finishedAt: str(j.finished_at), result: str(j.result), scenarios };
}

const NOT_RUN = new Set(["skip", "skipped", "not_run", "not run", "notrun", "held", "queued"]);

/**
 * Whether a report shows a run that tested something: at least one scenario
 * with a result other than skipped. A held or batched run (its commit taken
 * by another run, or queued only) uploads no report, or one with nothing run.
 */
export function reportTested(report: Pick<SimReport, "scenarios"> | null): boolean {
  return Boolean(report && report.scenarios.some((s) => !NOT_RUN.has(s.result.toLowerCase())));
}

/** The full report out of an artifact zip; null when there is none or it is not JSON. */
export function readSimReportFullZip(zip: Buffer): SimReport | null {
  try {
    const file = readZipEntry(zip, "report.json");
    return file ? parseSimReportFull(JSON.parse(file.toString("utf8"))) : null;
  } catch {
    return null;
  }
}

/* ------------------------------- failure causes ------------------------------- */

const isDigit = (c: string) => c >= "0" && c <= "9";
const isWordChar = (c: string | undefined) => c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || isDigit(c) || c === "_");

/** `step 5 (scripts): making …` -> `making …`. */
export function stripStep(line: string): string {
  const s = line.trim();
  if (!s.toLowerCase().startsWith("step ")) return s;
  const colon = s.indexOf("): ");
  if (colon < 0 || colon > 60) return s;
  return s.slice(colon + 3).trim();
}

/**
 * The claim without its evidence: what follows `, at ` (timestamps) or `; `
 * (what was found instead), and without the action a `… failed: <why>` names.
 */
export function claimOf(line: string): string {
  let s = stripStep(line);
  // `keep only Variation 1 failed: <why>`: the why is the cause; the step it broke varies.
  const why = s.indexOf(" failed: ");
  if (why > 0 && why < 120) s = s.slice(why + " failed: ".length);
  for (const cut of ["; ", ", at "]) {
    const i = s.indexOf(cut);
    if (i > 0) s = s.slice(0, i);
  }
  return s.trim();
}

/**
 * Numbers, ids and timestamps become `N`; quoted values become `'…'`. An
 * apostrophe inside a word (`today's`) is not a quote.
 */
export function maskValues(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if ((c === "'" || c === '"') && !isWordChar(s[i - 1])) {
      // The closing quote: the same character, not followed by a letter or digit.
      let j = i + 1;
      let close = -1;
      while (j < s.length) {
        if (s[j] === c && !isWordChar(s[j + 1])) {
          close = j;
          break;
        }
        j++;
      }
      if (close > 0) {
        out += "'…'";
        i = close + 1;
        continue;
      }
    }
    if (isDigit(c)) {
      let j = i + 1;
      while (j < s.length && (isDigit(s[j]!) || s[j] === "." || s[j] === ":" || s[j] === "-" || s[j] === "T" || s[j] === "Z")) j++;
      out += "N";
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function words(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (const c of s) {
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      if (cur) out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

const WILD = "…";
const MAX_WORDS = 40;

/** The words a failure line is compared by. */
export function failureWords(line: string): string[] {
  return words(maskValues(claimOf(line))).slice(0, MAX_WORDS);
}

interface Template {
  words: string[];
  lower: string[];
  example: string;
}

/** How many words two lines of this length may differ in and still be one cause. */
const allowedDiffs = (n: number) => (n <= 3 ? 0 : Math.max(1, Math.floor(n / 6)));

/** An identifier (`lead_return_note`, `openai-realtime:gpt-realtime`) names the cause: two different ones never merge. */
const isIdent = (w: string) => w.includes("_") || (w.includes(":") && !w.endsWith(":"));

function mergeInto(templates: Template[], ws: string[], example: string): number {
  const lower = ws.map((w) => w.toLowerCase());
  for (let t = 0; t < templates.length; t++) {
    const tpl = templates[t]!;
    if (tpl.lower.length !== lower.length) continue;
    let diffs = 0;
    for (let k = 0; k < lower.length && diffs <= allowedDiffs(lower.length); k++) {
      if (tpl.lower[k] === WILD || tpl.lower[k] === lower[k]) continue;
      diffs += isIdent(tpl.lower[k]!) || isIdent(lower[k]!) ? 1_000 : 1;
    }
    // Two different leading words are two different claims, however alike the rest.
    if (diffs <= allowedDiffs(lower.length) && (tpl.lower[0] === lower[0] || tpl.lower[0] === WILD)) {
      for (let k = 0; k < lower.length; k++) {
        if (tpl.lower[k] !== WILD && tpl.lower[k] !== lower[k]) {
          tpl.lower[k] = WILD;
          tpl.words[k] = WILD;
        }
      }
      return t;
    }
  }
  templates.push({ words: [...ws], lower, example });
  return templates.length - 1;
}

/** A template as a sentence: masked numbers read as N, merged words as …, the first letter capitalised. */
function sentence(ws: string[]): string {
  const s = ws.join(" ");
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

export interface FailureGroupScenario {
  name: string;
  result: string;
  failures: string[];
  missingAnswers: string[];
  covers: string[];
}

export interface FailureGroup {
  /** Stable within one report: the template, lowercased. */
  key: string;
  /** The cause in words, with the parts that vary masked (`N`, `'…'`, `…`). */
  cause: string;
  /** One real line of it, as the runner wrote it (without the step number). */
  example: string;
  scenarios: FailureGroupScenario[];
}

export interface SimRunCounts {
  total: number;
  passed: number;
  failed: number;
  /** Neither passed nor failed: errored, skipped, not run. */
  other: number;
}

export function countResults(scenarios: Array<{ result: string }>): SimRunCounts {
  let passed = 0;
  let failed = 0;
  for (const s of scenarios) {
    if (isPass(s.result)) passed++;
    else if (s.result === "fail" || s.result === "failed") failed++;
  }
  return { total: scenarios.length, passed, failed, other: scenarios.length - passed - failed };
}

const isPass = (r: string) => r === "pass" || r === "passed";

/** The scenarios that neither passed nor were skipped, grouped by cause; the biggest group first. */
export function groupFailures(scenarios: SimReportScenario[]): FailureGroup[] {
  const failing = scenarios.filter((s) => !isPass(s.result) && !NOT_RUN.has(s.result.toLowerCase()));
  const templates: Template[] = [];
  const linesOf = failing.map((s) => {
    const lines = s.failures.length > 0 ? s.failures : [`${s.result === "fail" ? "Failed" : s.result} with no failure written`];
    return lines.map((l) => mergeInto(templates, failureWords(l), stripStep(l)));
  });
  // How many scenarios share each template: a scenario lands with its most shared line.
  const support = new Array<number>(templates.length).fill(0);
  for (const ts of linesOf) for (const t of new Set(ts)) support[t]!++;
  const groups = new Map<number, FailureGroup>();
  failing.forEach((s, i) => {
    const ts = linesOf[i]!;
    let best = ts[0]!;
    for (const t of ts) if (support[t]! > support[best]!) best = t;
    if (!groups.has(best)) {
      const tpl = templates[best]!;
      groups.set(best, { key: tpl.lower.join(" "), cause: sentence(tpl.words), example: tpl.example, scenarios: [] });
    }
    groups.get(best)!.scenarios.push({ name: s.name, result: s.result, failures: s.failures, missingAnswers: s.missingAnswers, covers: s.covers });
  });
  return [...groups.values()].sort((a, b) => b.scenarios.length - a.scenarios.length || a.cause.localeCompare(b.cause));
}

/* ------------------------------------ logs ------------------------------------ */

export interface SimLog {
  /** `beacon-api`, from `logs/beacon-api.log.gz`. */
  service: string;
  lines: string[];
}

export const SIM_LOG_SERVICES = ["beacon-api", "beacon-worker", "beacon-worker-slow", "beacon-beat", "connectors", "call-sim"] as const;

/** The services' logs out of the artifact zip; a log that is missing or unreadable is left out. */
export function readSimLogs(zip: Buffer, services: readonly string[] = SIM_LOG_SERVICES): SimLog[] {
  const out: SimLog[] = [];
  for (const service of services) {
    try {
      const gz = readZipEntry(zip, `${service}.log.gz`);
      if (!gz) continue;
      out.push({ service, lines: gunzipSync(gz).toString("utf8").split("\n") });
    } catch {
      // A broken log says nothing; the others still do.
    }
  }
  return out;
}

/** `beacon-api-1  | 2026-…Z ERROR …` -> `ERROR …`: the line without its container and time. */
export function logMessage(line: string): string {
  let s = line;
  const bar = s.indexOf(" | ");
  if (bar >= 0 && bar < 60) s = s.slice(bar + 3);
  s = s.trimStart();
  if (isDigit(s[0] ?? "")) {
    const sp = s.indexOf(" ");
    if (sp > 0 && sp < 40 && s.slice(0, sp).includes("T")) s = s.slice(sp + 1);
  }
  return s.trimEnd();
}

const ERRORISH = ["ERROR", "WARNING", "WARNI", "CRITICAL", "Traceback", "Exception", "Error:"];
export function isErrorLine(message: string): boolean {
  return ERRORISH.some((w) => message.includes(w));
}

/** A stack frame or a caret line: says nothing without the exception it belongs to. */
export function isTraceNoise(message: string): boolean {
  if (message.includes('File "') || message.includes("Traceback (most recent call last)")) return true;
  // A frame's code line (indented under its File line), and Python's chaining notes.
  if (message.includes("    ") || message.includes("exception was the direct cause") || message.includes("During handling of the above")) return true;
  let carets = 0;
  for (const c of message) if (c === "^" || c === "~") carets++;
  return carets >= 3;
}

const STOP = new Set([
  "expected", "exactly", "items", "found", "least", "most", "between", "failed", "failure", "received", "nothing",
  "script", "scripts", "should", "which", "there", "their", "would", "could", "about", "after", "before", "within",
  "variation", "requests", "request", "answer", "answered", "simulator", "reached", "didn't", "doesn't", "making",
  "today's", "holds", "nobody", "calls", "ai_calls", "expect",
]);

const PUNCT = new Set([".", ":", "-"]);
function trimPunct(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && PUNCT.has(s[a]!)) a++;
  while (b > a && PUNCT.has(s[b - 1]!)) b--;
  return s.slice(a, b);
}

/**
 * The words that pick a cause's lines out of the logs: identifiers first
 * (`lead_return_note`, `openai-realtime:gpt-realtime`), then long plain
 * words; never the runner's own vocabulary.
 */
export function causeKeywords(group: Pick<FailureGroup, "example" | "scenarios">, max = 8): string[] {
  const texts = [group.example, ...group.scenarios.slice(0, 3).flatMap((s) => [...s.failures.slice(0, 2), ...s.missingAnswers])].map(claimOf);
  const idents: string[] = [];
  const plain: string[] = [];
  for (const t of texts) {
    let cur = "";
    const flush = () => {
      const w = trimPunct(cur);
      cur = "";
      if (w.length < 5 || isDigit(w[0]!) || !/[a-z]/i.test(w) || STOP.has(w.toLowerCase())) return;
      if (/^[0-9a-f-]+$/i.test(w) && /\d/.test(w)) return; // an id
      const id = w.includes("_") || w.includes("-") || w.includes(":") || w.includes(".");
      (id ? idents : w.length >= 6 ? plain : []).push(w);
    };
    for (const c of t) {
      if (isWordChar(c) || c === "-" || c === ":" || c === ".") cur += c;
      else flush();
    }
    flush();
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of [...idents, ...plain]) {
    const k = w.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

export interface ExcerptCaps {
  perGroup: number;
  total: number;
  /** The errors that match no cause, once, ahead of the groups. */
  general: number;
}

export const DEFAULT_EXCERPT_CAPS: ExcerptCaps = { perGroup: 15_000, total: 60_000, general: 8_000 };

/** A log line for comparing: numbers and ids masked, so a repeat of the same line is seen as one. */
const dedupeKey = (message: string) => maskValues(message).slice(0, 300);

/**
 * Log lines for each group (ERROR, WARNING and Traceback lines that name the
 * cause's words first, then any line that does), and the most repeated other
 * errors once; deduplicated, each line as `[service] message`, within the caps.
 */
export function logExcerpts(
  logs: SimLog[],
  groups: Array<Pick<FailureGroup, "key" | "example" | "scenarios">>,
  caps: ExcerptCaps = DEFAULT_EXCERPT_CAPS,
): { general: string; byGroup: Map<string, string> } {
  const messages: Array<{ service: string; message: string; error: boolean; lower: string }> = [];
  for (const log of logs) {
    for (const line of log.lines) {
      const message = logMessage(line);
      if (!message || isTraceNoise(message)) continue;
      messages.push({ service: log.service, message: message.slice(0, 600), error: isErrorLine(message), lower: message.toLowerCase() });
    }
  }
  // The general errors keep their share; the groups split the rest, biggest group first.
  let budget = Math.max(0, caps.total - caps.general);
  const take = (picked: Array<{ service: string; message: string }>, cap: number): string => {
    const seen = new Set<string>();
    let out = "";
    for (const m of picked) {
      const k = dedupeKey(m.message);
      if (seen.has(k)) continue;
      const line = `[${m.service}] ${m.message}\n`;
      if (out.length + line.length > cap) break;
      seen.add(k);
      out += line;
    }
    return out;
  };
  const used = new Set<string>();
  const byGroup = new Map<string, string>();
  const keywordsOf = new Map(groups.map((g) => [g.key, causeKeywords(g).map((w) => w.toLowerCase())]));
  for (const g of groups) {
    if (budget <= 0) break;
    const kws = keywordsOf.get(g.key) ?? [];
    // The runner names each scenario's workspace `…-sim-<scenario>-<run>`: an error tagged so belongs to it.
    const tags = g.scenarios.slice(0, 5).map((s) => `sim-${s.name.toLowerCase()}-`);
    if (kws.length === 0 && tags.length === 0) continue;
    // An identifier counts double; then errors before other lines; then log order.
    const scored = messages
      .map((m, i) => ({
        m,
        i,
        score:
          kws.reduce((n, k) => n + (m.lower.includes(k) ? (isIdent(k) || k.includes("-") ? 2 : 1) : 0), 0) +
          (tags.some((t) => m.lower.includes(t)) ? 1 : 0),
      }))
      // A plain word alone picks errors only; an identifier, or two words, any line.
      .filter((x) => x.score >= 2 || (x.score > 0 && x.m.error));
    scored.sort((a, b) => b.score - a.score || Number(b.m.error) - Number(a.m.error) || a.i - b.i);
    const hits = scored.map((x) => x.m);
    const ordered = hits;
    const text = take(ordered, Math.min(caps.perGroup, budget));
    budget -= text.length;
    for (const m of hits) used.add(dedupeKey(m.message));
    if (text) byGroup.set(g.key, text);
  }
  // The other errors, most repeated first: what no cause's words picked out.
  const tally = new Map<string, { service: string; message: string; n: number }>();
  for (const m of messages) {
    if (!m.error) continue;
    const k = dedupeKey(m.message);
    if (used.has(k)) continue;
    const t = tally.get(k);
    if (t) t.n++;
    else tally.set(k, { service: m.service, message: m.message, n: 1 });
  }
  const general = take([...tally.values()].sort((a, b) => b.n - a.n), Math.min(caps.general, caps.total));
  return { general, byGroup };
}
