import { describe, expect, it } from "vitest";
import { normaliseName, parseCsv, parseSheetDate, readSheet } from "../src/planner-csv.js";

/**
 * The sheet-tab reader (openspec 210-compass-planner, Task 9). The rows below
 * copy the screenshot attached to the epic (115379.jpg). Scenarios: Sheet
 * values are mapped, Unknown status, Comments cell becomes the log,
 * Unreadable rows are reported, Missing title column.
 */

const opts = { defaultKind: "bug" as const, today: "2026-12-01" };

const SHEET = [
  "I No,Reported Issue,Reported By,Reported Date,Priority,Status,Comments",
  '20,Discrepancy in call status marking - calls marked as NotConnected/Failed incorrectly,Internal,16-Nov-2026,High,Closed,"17-Nov: Handled in the code, need Uability to confirm behavior"',
  '21,Not Interested prospect being called,Uability,16-Nov-2026,High,Closed,"16-Nov: the 7 try rule is ON by default\r\n17-Nov: Should not happen as per latest code changes"',
  "24,Would agent disqualify any leads?,Internal,17-Nov-2026,High,InProgress,",
].join("\r\n");

describe("parseCsv", () => {
  it("reads quoted cells, doubled quotes, line breaks inside a cell and a BOM", () => {
    const rows = parseCsv('﻿a,b,c\n1,"x, ""y""","line1\nline2"\n');
    expect(rows).toEqual([
      ["a", "b", "c"],
      ["1", 'x, "y"', "line1\nline2"],
    ]);
  });

  it("keeps a last record with no line end and handles CRLF", () => {
    expect(parseCsv("a,b\r\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});

describe("header names", () => {
  it("ignores case, spacing and punctuation", () => {
    expect(["I No", "I No.", "INo", "i_no"].map(normaliseName)).toEqual(["ino", "ino", "ino", "ino"]);
    expect(normaliseName(" reported  ISSUE ")).toBe("reportedissue");
  });
});

describe("parseSheetDate", () => {
  it("reads the sheet's dates and two other common shapes", () => {
    expect(parseSheetDate("16-Nov-2026")).toBe("2026-11-16");
    expect(parseSheetDate("3-nov-2026")).toBe("2026-11-03");
    expect(parseSheetDate("16-November-2026")).toBe("2026-11-16");
    expect(parseSheetDate("2026-11-16")).toBe("2026-11-16");
    expect(parseSheetDate("16/11/2026")).toBe("2026-11-16");
  });

  it("refuses dates not on the calendar and other shapes", () => {
    expect(parseSheetDate("31-Feb-2026")).toBeNull();
    expect(parseSheetDate("16-Nox-2026")).toBeNull();
    expect(parseSheetDate("next week")).toBeNull();
    expect(parseSheetDate("11/16/2026")).toBeNull();
  });
});

describe("readSheet", () => {
  it("maps the screenshot's rows", () => {
    const res = readSheet(parseCsv(SHEET), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.skipped).toEqual([]);
    expect(res.notes).toEqual([]);
    expect(res.rows.map((r) => [r.row, r.sheetNumber, r.reportedOn, r.priority, r.status, r.kind, r.reportedBy])).toEqual([
      [2, "20", "2026-11-16", "high", "closed", "bug", "Internal"],
      [3, "21", "2026-11-16", "high", "closed", "bug", "Uability"],
      [4, "24", "2026-11-17", "high", "in_progress", "bug", "Internal"],
    ]);
    expect(res.rows[0]!.comments).toEqual(["17-Nov: Handled in the code, need Uability to confirm behavior"]);
    // A multi-line Comments cell becomes one entry per line, in order.
    expect(res.rows[1]!.comments).toEqual(["16-Nov: the 7 try rule is ON by default", "17-Nov: Should not happen as per latest code changes"]);
    expect(res.rows[2]!.comments).toEqual([]);
  });

  it("matches header variants and reads statuses in any spelling", () => {
    const csv = "reported issue,STATUS,reported_date,i no.\nA,In progress,1-Dec-2026,7\nB,needs confirmation,1-Dec-2026,\nC,shaping,1-Dec-2026,";
    const res = readSheet(parseCsv(csv), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows.map((r) => [r.title, r.status, r.sheetNumber])).toEqual([
      ["A", "in_progress", "7"],
      ["B", "needs_confirmation", null],
      ["C", "shaping", null],
    ]);
  });

  it("reads an unknown or empty status as New and lists the value it could not read", () => {
    const csv = "Reported Issue,Reported Date,Status\nA,1-Dec-2026,Parked\nB,1-Dec-2026,";
    const res = readSheet(parseCsv(csv), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows.map((r) => r.status)).toEqual(["new", "new"]);
    expect(res.notes).toEqual([
      { row: 2, note: 'status "Parked" read as New' },
      { row: 3, note: 'status "" read as New' },
    ]);
  });

  it("skips rows with no title or an unreadable date, with their row numbers", () => {
    const csv = "Reported Issue,Reported Date,Status\n,1-Dec-2026,New\nB,31-Feb-2026,New\n,,\nD,2-Dec-2026,New";
    const res = readSheet(parseCsv(csv), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows.map((r) => [r.row, r.title])).toEqual([[5, "D"]]);
    // Row 4 is blank in every cell: ignored, not reported.
    expect(res.skipped).toEqual([
      { row: 2, reason: "no title" },
      { row: 3, reason: 'unreadable date "31-Feb-2026"' },
    ]);
  });

  it("keeps a row with an empty date as today, with a note (design D11)", () => {
    const res = readSheet(parseCsv("Reported Issue,Reported Date,Status\nA,,New"), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows[0]!.reportedOn).toBe("2026-12-01");
    expect(res.notes).toEqual([{ row: 2, note: "no reported date" }]);
  });

  it("reads an unknown priority as Medium with a note, and an empty one without (design D12)", () => {
    const res = readSheet(parseCsv("Reported Issue,Reported Date,Status,Priority\nA,1-Dec-2026,New,P1\nB,1-Dec-2026,New,"), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows.map((r) => r.priority)).toEqual(["medium", "medium"]);
    expect(res.notes).toEqual([{ row: 2, note: 'priority "P1" read as Medium' }]);
  });

  it("uses the Kind column when present and the default kind otherwise", () => {
    const res = readSheet(parseCsv("Reported Issue,Reported Date,Status,Kind\nA,1-Dec-2026,New,Idea\nB,1-Dec-2026,New,\nC,1-Dec-2026,New,Feature"), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows.map((r) => r.kind)).toEqual(["idea", "bug", "bug"]);
    expect(res.notes).toEqual([{ row: 4, note: 'kind "Feature" read as Bug' }]);
  });

  it("names the missing title column and reads nothing", () => {
    expect(readSheet(parseCsv("Issue,Reported Date\nA,1-Dec-2026"), opts)).toEqual({ ok: false, error: 'the file has no "Reported Issue" column' });
    expect(readSheet(parseCsv("\n\n"), opts)).toEqual({ ok: false, error: "the file is empty" });
  });

  it("fills an empty Reported By with the import's name", () => {
    const res = readSheet(parseCsv("Reported Issue,Reported Date,Status,Reported By\nA,1-Dec-2026,New,"), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows[0]!.reportedBy).toBe("Sheet import");
  });

  it("an I No file keeps its numbers and says nothing in the summary", () => {
    const res = readSheet(parseCsv(SHEET), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows.map((r) => r.sheetNumber)).toEqual(["20", "21", "24"]);
    expect(res.summary).toEqual([]);
  });
});

/**
 * The team's sheet as it is today (openspec 252-planner-spreadsheet-grid,
 * Task 3; image 1 on the epic): `Sl No`, a Next Steps column, and Done beside
 * Closed. Scenarios: Done rows, Sl No header, Next Steps column.
 */
describe("readSheet, the sheet of image 1", () => {
  const TODAY_SHEET = [
    "Sl No,Reported Issue,Next Steps,Reported By,Reported Date,Priority,Status,Comments",
    "78,Zoho Calendar Integration,Implement,Learnathon,14-Dec-2026,High,Done,",
    '82,"WhatsApp msg - ""No reply msg"" is not being sent",Implement,Learnathon,15-Dec-2026,High,Closed,"15-Dec: Seems like a bug in our system."',
    "92,The dates display in AI Calling/List/Leads from dates reverts to last 7 days' dates,Implement,Learnathon,23-Dec-2026,Medium,Done,23-Dec: dates chosen change",
    "97,WA follow up not working,Implement,Learnathon,26-Dec-2026,High,Closed,28-Dec: see investigate",
  ].join("\r\n");

  it("reads Sl No as the sheet number, Done as Closed, and ignores Next Steps", () => {
    const res = readSheet(parseCsv(TODAY_SHEET), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.skipped).toEqual([]);
    // Done adds no per-row note, and Next Steps adds no warning.
    expect(res.notes).toEqual([]);
    expect(res.rows.map((r) => [r.sheetNumber, r.status, r.reportedOn, r.priority, r.reportedBy])).toEqual([
      ["78", "closed", "2026-12-14", "high", "Learnathon"],
      ["82", "closed", "2026-12-15", "high", "Learnathon"],
      ["92", "closed", "2026-12-23", "medium", "Learnathon"],
      ["97", "closed", "2026-12-26", "high", "Learnathon"],
    ]);
    expect(res.rows[1]!.title).toBe('WhatsApp msg - "No reply msg" is not being sent');
    // Next Steps ("Implement") is stored nowhere: not in the title, not in the log.
    for (const r of res.rows) {
      expect(r.title).not.toBe("Implement");
      expect(r.comments).not.toContain("Implement");
    }
    expect(res.summary).toEqual(['2 rows with status "Done" were read as Closed']);
  });

  it("reads Done in any spelling and says one Done row in the singular", () => {
    const csv = 'Sl No,Reported Issue,Reported Date,Status\n1,A,1-Dec-2026, done \n2,B,1-Dec-2026,DONE\n3,C,1-Dec-2026,New';
    const res = readSheet(parseCsv(csv), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows.map((r) => r.status)).toEqual(["closed", "closed", "new"]);
    expect(res.summary).toEqual(['2 rows with status "Done" were read as Closed']);
    const one = readSheet(parseCsv("Reported Issue,Reported Date,Status\nA,1-Dec-2026,Done"), opts);
    if (!one.ok) throw new Error(one.error);
    expect(one.summary).toEqual(['1 row with status "Done" was read as Closed']);
  });

  it("takes the first number column when a file has both I No and Sl No", () => {
    const res = readSheet(parseCsv("Sl No,I No,Reported Issue,Reported Date,Status\n5,9,A,1-Dec-2026,New"), opts);
    if (!res.ok) throw new Error(res.error);
    expect(res.rows[0]!.sheetNumber).toBe("5");
    expect(normaliseName("Sl No")).toBe("slno");
  });
});
