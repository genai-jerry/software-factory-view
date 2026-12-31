import type { PlannerKind, PlannerPriority, PlannerStatus } from "@console/db";

/**
 * Reading one tab of the planning sheet, exported as CSV (openspec
 * 210-compass-planner, Task 9; design D9, D11, D12). Pure functions, no
 * dependency: the export is plain RFC 4180 CSV, and a small parser keeps the
 * lockfile unchanged. The route in routes/planner.ts does the auth and the
 * insert; everything here can be tested without a database.
 *
 * The sheet this follows is the screenshot attached to the epic (115379.jpg):
 * columns `I No`, `Reported Issue`, `Reported By`, `Reported Date`, `Priority`,
 * `Status`, `Comments`; dates like `16-Nov-2026`; statuses `InProgress` and
 * `Closed`; several dated lines in one Comments cell.
 *
 * The team's sheet as it is today (openspec 252-planner-spreadsheet-grid,
 * Task 3; design D11, image 1 on the epic) heads the number column `Sl No`,
 * adds a `Next Steps` column, and writes `Done` beside `Closed`. `Sl No` is a
 * second name for the sheet number; Next Steps is an unknown header and so is
 * ignored like any other; Done is read as Closed, said once in the report's
 * `summary` rather than once per row.
 */

/** RFC 4180: comma separator, `"` quoting with `""` escape, CRLF or LF, line breaks inside quoted cells, a leading BOM stripped. */
export function parseCsv(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
    } else {
      cell += ch;
    }
    i += 1;
  }
  // A last record with no line end after it.
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Lowercase, letters and digits only: `I No`, `I No.`, `INo` and `i_no` all become `ino`. */
export function normaliseName(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const COLUMNS = {
  reportedissue: "title",
  reportedby: "reportedBy",
  reporteddate: "reportedDate",
  priority: "priority",
  status: "status",
  comments: "comments",
  ino: "sheetNumber",
  slno: "sheetNumber",
  kind: "kind",
} as const;
type Field = (typeof COLUMNS)[keyof typeof COLUMNS];

export const TITLE_COLUMN = "Reported Issue";
export const IMPORT_AUTHOR = "Sheet import";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const FULL_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function isoDate(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2999 || m < 1 || m > 12 || d < 1) return null;
  // A real calendar date: 31-Feb-2026 does not survive the round trip.
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * `16-Nov-2026` (English month names or their first three letters, any case),
 * `2026-11-16` and `16/11/2026`. Anything else, or a date that is not on the
 * calendar, is null.
 */
export function parseSheetDate(v: string): string | null {
  const s = v.trim();
  let m = /^(\d{1,2})[-\s]([A-Za-z]+)[-\s](\d{4})$/.exec(s);
  if (m) {
    const name = m[2]!.toLowerCase();
    const idx = MONTHS.findIndex((mon, i) => name === mon || name === FULL_MONTHS[i]);
    if (idx < 0) return null;
    return isoDate(Number(m[3]), idx + 1, Number(m[1]));
  }
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return isoDate(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}

const PRIORITY_BY_NAME: Record<string, PlannerPriority> = { urgent: "urgent", high: "high", medium: "medium", low: "low" };
const STATUS_BY_NAME: Record<string, PlannerStatus> = {
  new: "new",
  shaping: "shaping",
  inprogress: "in_progress",
  needsconfirmation: "needs_confirmation",
  closed: "closed",
  // D11: the sheet's Done is Closed; readSheet counts these for the summary.
  done: "closed",
};
const KIND_BY_NAME: Record<string, PlannerKind> = { idea: "idea", bug: "bug", query: "query" };

/** One row ready to insert. `comments` are the Comments cell's lines, in cell order. */
export interface ImportRow {
  row: number;
  title: string;
  kind: PlannerKind;
  priority: PlannerPriority;
  status: PlannerStatus;
  reportedBy: string;
  reportedOn: string;
  sheetNumber: string | null;
  comments: string[];
}

export interface ImportReport {
  rows: ImportRow[];
  skipped: Array<{ row: number; reason: string }>;
  notes: Array<{ row: number; note: string }>;
  /** Whole-file lines, e.g. `3 rows with status "Done" were read as Closed`. Empty when there is nothing to say. */
  summary: string[];
}

export type ReadSheetResult = ({ ok: true } & ImportReport) | { ok: false; error: string };

/**
 * Reads the parsed records into rows to add, rows skipped and notes. Row
 * numbers are the sheet's own (the record's position in the file, so the
 * header of a plain export is row 1) so the admin can find them in the sheet.
 */
export function readSheet(records: string[][], opts: { defaultKind: PlannerKind; today: string }): ReadSheetResult {
  const blank = (r: string[]) => r.every((c) => c.trim() === "");
  const headerAt = records.findIndex((r) => !blank(r));
  if (headerAt < 0) return { ok: false, error: "the file is empty" };

  const index = new Map<Field, number>();
  records[headerAt]!.forEach((name, i) => {
    const field = COLUMNS[normaliseName(name) as keyof typeof COLUMNS];
    if (field && !index.has(field)) index.set(field, i);
  });
  if (!index.has("title")) return { ok: false, error: `the file has no "${TITLE_COLUMN}" column` };

  const out: ImportReport = { rows: [], skipped: [], notes: [], summary: [] };
  let doneRows = 0;
  for (let r = headerAt + 1; r < records.length; r++) {
    const rec = records[r]!;
    if (blank(rec)) continue;
    const row = r + 1;
    const cell = (f: Field) => {
      const i = index.get(f);
      return i === undefined ? "" : (rec[i] ?? "").trim();
    };

    const title = cell("title");
    if (title === "") {
      out.skipped.push({ row, reason: "no title" });
      continue;
    }

    const rawDate = cell("reportedDate");
    let reportedOn: string;
    if (rawDate === "") {
      reportedOn = opts.today;
      out.notes.push({ row, note: "no reported date" });
    } else {
      const d = parseSheetDate(rawDate);
      if (!d) {
        out.skipped.push({ row, reason: `unreadable date "${rawDate}"` });
        continue;
      }
      reportedOn = d;
    }

    const rawPriority = cell("priority");
    let priority = PRIORITY_BY_NAME[normaliseName(rawPriority)];
    if (!priority) {
      priority = "medium";
      if (rawPriority !== "") out.notes.push({ row, note: `priority "${rawPriority}" read as Medium` });
    }

    const rawStatus = cell("status");
    const statusName = normaliseName(rawStatus);
    let status = STATUS_BY_NAME[statusName];
    if (statusName === "done") doneRows += 1;
    if (!status) {
      status = "new";
      out.notes.push({ row, note: `status "${rawStatus}" read as New` });
    }

    let kind = opts.defaultKind;
    if (index.has("kind")) {
      const rawKind = cell("kind");
      const k = KIND_BY_NAME[normaliseName(rawKind)];
      if (k) kind = k;
      else if (rawKind !== "") out.notes.push({ row, note: `kind "${rawKind}" read as ${labelKind(opts.defaultKind)}` });
    }

    const sheetNumber = cell("sheetNumber");
    out.rows.push({
      row,
      title,
      kind,
      priority,
      status,
      reportedBy: cell("reportedBy") || IMPORT_AUTHOR,
      reportedOn,
      sheetNumber: sheetNumber === "" ? null : sheetNumber,
      comments: cell("comments")
        .split(/\r\n|\r|\n/)
        .map((l) => l.trim())
        .filter((l) => l !== ""),
    });
  }
  if (doneRows > 0) {
    out.summary.push(`${doneRows} ${doneRows === 1 ? "row" : "rows"} with status "Done" ${doneRows === 1 ? "was" : "were"} read as Closed`);
  }
  return { ok: true, ...out };
}

function labelKind(k: PlannerKind): string {
  return k === "idea" ? "Idea" : k === "bug" ? "Bug" : "Query";
}
