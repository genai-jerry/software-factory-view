# Design — Planner as a spreadsheet grid

Epic: genai-jerry/software-factory-view#252. One repository: software-factory-view.
Home branch: `factory/epic-252`, cut from `main` (`.github/factory-branches.json`
has `epics: true`). Every task PR bases on it, and the epic reaches `main` in one
merge after the release to staging (GS). A task may leave the page between two
looks, but every task leaves `pnpm typecheck && pnpm build` and `pnpm test` green.

Image 1 attached to the epic is the team's sheet: `Sl No`, `Reported Issue`,
`Next Steps`, `Reported By`, `Reported Date`, `Priority`, `Status`, `Comments`, a
filter arrow on every header, `Done` beside `Closed` in Status, dated lines in one
Comments cell, and "Add 1000 more rows at the bottom". The grid (the grid page
task), the header filters (the header filters task) and the import (the sheet
import task) follow it. Image 2 is today's Planner page: Add item, Import from
sheet, a Status select and the Priority / Status / Reported date tabs. The grid
page task removes all of those except Import from sheet.

## Decisions

### D1 — The planner list sorts, filters and pages in the database, and the page asks for one page at a time
Why: today the route loads every item and groups them in TypeScript. A page of 50
with a total count is one `limit`/`offset` query plus one `count()`, and the
filters become `WHERE` clauses inside the same organisation scope.

### D2 — With no area chosen, the list is the All tab; an empty area value is "No area"
Why: when an organisation has one area the All tab is not drawn, and "all" and
that one area list the same items, so no area name has to be reserved for "All".
Items with no area get a "No area" tab, last, when any exist.

### D3 — A tab's count is the number of items that match every other filter, so with no filter it is the open count
Why: the spec asks for open counts, and the text search task asks the counts to
follow the search. Counting "everything but the tab itself" gives both: with no
filter, Closed is hidden, so the count is the open count.

### D4 — A new row's number is the highest whole number already used in its area, plus one
Why: the sheet numbers each tab on its own (image 1), and the grid's tabs are the
sheet's tabs. No column is added: the number goes in the existing sheet number.
Two people adding in the same second may get the same number; the number is a
label, not a key, so that is accepted.

### D5 — A new row from the grid has no project; the side panel still sets one
Why: the grid has no Project column, and guessing a project from the tab would be
wrong for mixed tabs. The panel keeps its project and area fields.

### D6 — The Comments cell counts people's and the sheet's comments only, not status changes
Why: "Status: New → Shaping" lines are the log's history, not comments, and would
push the real latest comment out of the cell. The panel still shows every line.

### D7 — An imported comment shows its own text alone; a person's comment shows its date first
Why: imported lines already start with the sheet's date ("15-Dec: …"), and their
stored time is the import time, which would show a wrong date in front.

### D8 — The page address holds the tab, the page, each header filter and the search term; lists repeat the key
Why: an address like `?area=Main&status=new&status=closed&page=2` opens the same
view for the person it is sent to. Repeating the key keeps reporter names with
commas intact. Changing any filter, the search or the tab drops `page`.

### D9 — A row typed into an entry row stays where it was typed until the tab, a filter, the page or the browser reloads the list
Why: the spec says "until the page reloads". The page holds the new rows in its
own state above or below the fetched rows and leaves them out of the fetched rows,
so the list can refetch for the tab counts without moving them.

### D10 — Under 1024px the grid shows four columns and a tap opens the side panel; the entry rows are hidden
Why: the spec's phone grid. 1024px is the app's existing desktop line
(`src/lib/screens.ts`, `src/styles.css`). Adding on a phone is outside this epic.

### D11 — Done in the sheet imports as Closed, with one line in the import report; Next Steps is read and ignored
Why: the two open questions on the epic, answered with their defaults in the spec.

## API contract

One route changes: `GET /api/planner`. Create, edit, comment, status, delete and
import keep their paths, bodies and answers, except two additions: create sets
the sheet number (D4), and the import answer gains `summary`.

### `GET /api/planner` (after the text search task)

Auth: any signed-in person, `requireAuth`. Every query is scoped with
`inArray(plannerItems.orgId, orgIds)`, where `orgIds` is `ctx.orgIds`, or the one
`orgId` asked for (404 `organisation not found` when it is not the caller's).

Query parameters, all optional. A list parameter may repeat
(`status=new&status=closed`); Fastify's query parser turns a repeated key into an
array, and the route accepts a string or an array.

| Parameter | Meaning | Refused with 400 when |
|---|---|---|
| `page` | 1-based page number, default 1 | not a whole number ≥ 1 (`page must be a whole number from 1`) |
| `area` | An area's exact name. Empty string = no area. Absent = all areas (D2) | longer than 200 characters |
| `status` | One or more status codes. Absent = every status but `closed` | any value is not a status code (`status must be new, shaping, in_progress, needs_confirmation or closed`) |
| `kind` | One or more of `idea`, `bug`, `query` | any value is not a kind |
| `priority` | One or more of `urgent`, `high`, `medium`, `low` | any value is not a priority |
| `by` | One or more "reported by" names, matched exactly | any value longer than 200 characters |
| `from`, `to` | Reported date range, `YYYY-MM-DD`, each end included | not a real calendar date, or `from` after `to` (`from must be on or before to`) |
| `q` | Text search (the text search task): case-insensitive "contains" over the title and the item's `comment` log entries. Blank = none | longer than 200 characters (`the search is longer than 200 characters`) |
| `orgId` | One of the caller's organisations | not the caller's (404) |

The old `sort` parameter and the `status=open` / `status=all` values are gone; an
unknown parameter is ignored. A page past the last one answers an empty `rows`
with the real `total`, so the page can step back.

Answer `200`:

```ts
interface PlannerListPage {
  orgs: Array<{ id: string; role: string }>;      // unchanged
  rows: PlannerRowDto[];                           // at most 50
  total: number;                                   // items matching every filter, all pages
  page: number;                                    // the page answered, 1-based
  pageSize: 50;
  areas: Array<{ area: string; count: number }>;   // D3; by name, "" (No area) last; an area with count 0 is still listed
  reporters: string[];                             // distinct reportedBy in scope, by name, for the header filter
}

interface PlannerRowDto extends PlannerItemDto {   // PlannerItemDto as today
  commentLines: number;                            // `comment` entries only (D6)
  latestComment: { body: string; author: string; authorKind: "person" | "import" | "work"; createdAt: string } | null;
}
```

Order: `reported_on` newest first, then `created_at` newest first, then `id`, so
pages never swap rows between two loads.

`areas` is computed by one grouped `count()` over the same conditions minus the
area condition (D3). `areas` lists every area the organisation uses, so a tab
whose count drops to 0 under a filter does not vanish; that needs a second, cheap
`selectDistinct` of `area` in scope. `reporters` is a `selectDistinct` of
`reported_by` in scope, with no other filter, so the header list does not shrink
as filters are picked.

### `POST /api/planner` (the entry rows task)

Body unchanged: `{ orgId?, title, kind, priority?, area?, projectId? }`. New: the
item's `sheetNumber` is set to the next number in its area (D4). The answer is
`201 { item: PlannerItemDto }` as now.

### `POST /api/planner/import` (the sheet import task)

Answer gains `summary: string[]` — whole-file lines such as
`3 rows with status "Done" were read as Closed`. Empty when there is nothing to say.

## Data

No schema change and no migration. The existing `planner_items_org (org_id,
status)` index carries the organisation scope; the planning sheet is hundreds of
rows per organisation, so the sort and the `ILIKE` search need no new index. If a
later organisation reaches tens of thousands of items, an index on `(org_id,
reported_on desc, created_at desc)` is the first addition, in a new numbered
migration.

## Task 1 — Planner list: a page of rows with filters and area counts (#254)

Depends on nothing.

- `apps/api/src/routes/planner.ts`: rewrite the `GET /api/planner` handler to the
  contract above, without `q`. Add a small hand-written reader
  `readListQuery(query): { ok: true; filters } | { ok: false; error }` in the same
  file (profile convention: hand validation, no zod). A list value is read with
  `toList(v: unknown): string[]` (string → `[v]`, array → the strings in it).
- Build conditions with drizzle helpers only: `inArray` for status, kind,
  priority, `by`; `eq(plannerItems.area, area)` when `area` is given; `gte`/`lte`
  on `reportedOn` (a `date` column in string mode, so ISO strings compare as
  dates); `ne(status, "closed")` when `status` is absent.
- Split `loadItems` into the select it has today plus a `limit`/`offset` and
  `orderBy(desc(reportedOn), desc(createdAt), desc(id))`. Keep `loadItem` (single
  item) on the same code path. `total` is a `select({ n: count() })` with the same
  `where`.
- `commentLines` and `latestComment`: one query on `planner_comments` for the
  page's item ids with `entry = 'comment'`, ordered `desc(createdAt),
  desc(ordinal)`; the first row per item is the latest, the count per item is
  `commentLines`. `commentCount` stays as it is (every entry) for the panel.
- Remove `comparePlannerItems`, `groupPlannerItems`, `SORTS` and their tests in
  `apps/api/test/planner.test.ts`; add tests for each filter, the default Closed
  rule, two pages of a 60-item fixture in the right order, a page past the end,
  each 400, the `areas` counts with and without a filter, `reporters`, and two
  organisations where a filter value of the other's (an area name, a reporter)
  returns nothing of it.
- `apps/web/src/types.ts`: replace `PlannerList` with `PlannerListPage` and
  `PlannerRow`. `apps/web/src/pages/Planner.tsx`: the list keeps its current look
  for now; its loader asks for `page=1` with the old status choice mapped
  (`open` → no `status`, `all` → every status, one status → that one), and groups
  `rows` by project and area in the page so the existing tests keep passing. The
  sort tabs stop sending `sort`. The grid page task replaces all of this.

Failure modes: a reporter name the caller cannot see returns no rows, never an
error; `from` alone or `to` alone is a half-open range.

## Task 2 — Planner list: text search over titles and comments (#255)

Depends on the planner list task.

- `apps/api/src/routes/planner.ts`: read `q` (trim; blank = none; over 200
  characters = 400). Escape `\`, `%` and `_` in the term, then add
  `or(ilike(plannerItems.title, pattern), exists(db.select({ one: plannerComments.id })
  .from(plannerComments).where(and(eq(plannerComments.itemId, plannerItems.id),
  eq(plannerComments.orgId, plannerItems.orgId), eq(plannerComments.entry, "comment"),
  ilike(plannerComments.body, pattern)))))` with `pattern = %term%`.
- The condition joins the shared condition list, so `total` and `areas` follow it.
- Tests: a match in the title only, in a comment only, in a status line only (no
  match), case-insensitive, `%` and `_` searched literally, a blank term, a long
  term refused, and no match across organisations.

## Task 3 — Sheet import: Done as Closed, Sl No and no Next Steps (#256)

Depends on nothing.

- `apps/api/src/planner-csv.ts`: in `COLUMNS` add `slno: "sheetNumber"` beside
  `ino` (the first matching header wins, as now). In `STATUS_BY_NAME` add
  `done: "closed"`. `readSheet` counts the rows read from `done` and returns
  `summary: string[]` on `ImportReport`, with one line when the count is above 0:
  `<n> row(s) with status "Done" were read as Closed` (D11). A Done row adds no
  per-row note.
- Next Steps needs no code: unknown headers are already ignored. Add a test that
  proves it, using a header row copied from image 1.
- `apps/api/src/routes/planner.ts` import handler: return `summary`.
  `apps/web/src/pages/Planner.tsx` import sheet: show `summary` lines above
  "Rows read differently". Extend the report type.
- Tests in `apps/api/test/planner-csv.test.ts` and `planner.test.ts`: the image 1
  header row, `Sl No` numbers kept, Done → Closed with the summary line, an
  `I No` file unchanged, and every existing import test still green.

## Task 4 — Planner page: the grid, area tabs and pages (#257)

Depends on the planner list task.

- `apps/web/src/pages/Planner.tsx`: replace the grouped list, the Status select,
  the sort tabs, `PlannerRow`, `AddItemSheet` and the Add item button with a
  `PlannerGrid` component in a new file `apps/web/src/pages/PlannerGrid.tsx`.
  Keep `PlannerItemSheet`, `ItemForm` (edit mode), `StartConversation`,
  `PlannerLog`, `CommentBox` and `ImportSheet` as they are.
- The grid is a real `<table>` inside `.scroll-x`, columns in image 1's order
  without Next Steps: No (`sheetNumber`, else blank), Reported issue, Kind,
  Reported by, Reported (`formatReportedOn`), Priority, Status, Comments.
- Area tabs reuse `components/SegmentedTabs.tsx`: All (only when more than one
  tab), then each area by name, then "No area" last; each label carries its count
  (`Main · 12`). The All count is the sum. The chosen tab is `area` in the address
  (D2, D8); absent means All, or the single area when there is one.
- Pages: `page` in the address, 1-based. Use `components/Pager.tsx` with
  `prev="‹ Previous"`, `next="Next ›"`, and add "Page 2 of 3" beside it: extend
  `Pager` with an optional `showPages` prop rather than writing a second pager.
- Comments cell: for a person, `formatReportedOn(createdAt day) — body`; for an
  import line, the body alone (D7); then `+N` when `commentLines > 1`. One line,
  cut with CSS ellipsis. The cell and the No cell are links to
  `/planner/:id?<same search>`, which opens the existing panel. After a comment is
  added in the panel, invalidate the list query so the cell shows it.
- The panel's edit form keeps project and area; after a save, invalidate the list
  so a moved item leaves the tab.
- Query key: `["planner", search]` where `search` is the address query string, so
  a shared address and the back button both work.
- Styles in `src/styles.css` next to the existing `.planner-*` rules: a
  `.planner-grid` table with sticky header, one-line cells, and the remove of the
  rules for the grouped list.
- Tests: rebuild `Planner.test.tsx` around the grid: column order, tabs and their
  counts, the All tab rule, the page controls and `page` in the address, the
  Comments cell for person, import and no comment, opening the panel, a viewer's
  read-only grid, and Import from sheet only for an admin.

## Task 5 — Column header filters, kept in the page address (#258)

Depends on the text search task and the grid page task.

- New `apps/web/src/lib/planner-filters.ts`: `readFilters(params: URLSearchParams)`
  and `writeFilters(filters): URLSearchParams` for `status`, `kind`, `priority`,
  `by` (repeated keys), `from`, `to`, `q`, plus `area` and `page`. Unknown values
  are dropped on read. Writing any filter drops `page` (D8). Unit-test both ways.
- Header filter control in `PlannerGrid.tsx`: a button in the header cell
  (`aria-haspopup`, `aria-expanded`) that opens a small popover with checkboxes
  for Kind, Priority, Status (Closed listed last) and Reported by (from
  `reporters`), and two date inputs for Reported. Apply on change; a Clear button
  per header; a header with an active filter shows a filled marker and
  `aria-label="Status, filtered"`. Esc closes the popover. Reuse
  `lib/filter.tsx` if its chip/option pieces fit; do not add a library.
- Search box above the grid, label "Search issues and comments", debounced
  300 ms into `q`.
- The list query sends exactly the address's filters to `GET /api/planner`.
- Tests: picking two statuses puts two `status` keys in the address and in the
  request; a shared address opens with those filters; a filter change from page 3
  returns to page 1; Closed hidden until picked; date range; search; clear.

## Task 6 — Edit a cell in place (#259)

Depends on the grid page task.

- In `PlannerGrid.tsx`, for writers only (`canWritePlanner(role)` of the row's
  organisation, from `orgs`): the Reported issue cell is a button that turns into
  an `<input>` on click or Enter. Enter saves with `PATCH /api/planner/:id
  { title }`; Esc puts the old text back; blur cancels (no surprise saves). A
  blank title is not sent: the cell keeps the old text and shows
  `TITLE_REQUIRED_MESSAGE` under it (`role="alert"`).
- Kind and Priority cells are `<select>`s; a change sends `PATCH` at once. Status
  is a `<select>` that sends `POST /api/planner/:id/status`, the same route as
  the panel's status control, so the same rules and log line apply.
- After a save, put the returned item into the cached page with
  `queryClient.setQueryData` and invalidate the item's panel query. On an error,
  put the previous value back and show the API's message in the cell.
- Viewers get plain text cells, no inputs.
- Tests: title save, Esc, blank title message, priority save, status through the
  status route, a failed save restoring the value, and a viewer seeing no input.

## Task 7 — Entry rows at the top and the bottom (#260)

Depends on the edit-in-place task.

- API (`apps/api/src/routes/planner.ts`, create handler): before the insert, read
  `selectDistinct sheetNumber` for the same organisation and area, take the
  highest value that is a whole number, and set `sheetNumber` to that plus one
  (`"1"` when there is none) (D4). Test: next after 97, ignores non-numbers,
  counts per area, never reads another organisation's numbers.
- Web, in `PlannerGrid.tsx`: an `EntryRow` component, drawn as a `<tr>` in a
  `<thead>` above the header row and in a `<tfoot>` below the last row, for
  writers only and only at 1024px and up (D10). Its title input has the
  placeholder "Type a new issue and press Enter". Enter with text sends
  `POST /api/planner { orgId, title, kind: "idea", area }`, where `area` is the
  open tab's area and `""` on All and No area. Enter with nothing, and Esc, send
  nothing and clear the input.
- The created item goes into page state, `pinnedTop` or `pinnedBottom` (D9),
  drawn right under the top entry row or right above the bottom one, and its id
  is left out of the fetched rows. The list query is invalidated for the counts.
  The pinned lists are cleared when `area`, a filter, `q` or `page` changes.
- A refused create keeps the typed text and shows the API's message under it.
- Tests: add from the top and from the bottom with the stated defaults, the area
  tab rule, Esc, empty Enter, a refused create, and no entry rows for a viewer.

## Task 8 — Phone grid: four columns, tap opens the panel (#261)

Depends on the header filters task and the entry rows task.

- `apps/web/src/lib/screens.ts`: add `useIsBelowDesktop()` beside `useIsPhone()`,
  on `(max-width: 1023px)`, following the same pattern.
- `PlannerGrid.tsx`: below desktop, draw only No, Reported issue, Priority and
  Status, plain text; a tap anywhere on a row navigates to `/planner/:id`; no
  entry rows; no cell editing. Header filters for the hidden columns move into
  one "Filters" button above the grid that opens the same controls in the
  existing `Sheet`.
- CSS: under `@media (max-width: 1023px)` the table is `width: 100%`,
  `table-layout: fixed`, the title wraps to two lines, so a 360px screen does not
  scroll sideways. Tabs and the pager wrap. Targets keep `var(--target)` height.
- Tests (mock `window.matchMedia` the way `Environments.test.tsx` does): four
  column headers, a tap opens the panel, no input and no entry row, filters
  reachable; at desktop width nothing changes.

## Failure modes and edge cases

| Scenario | Edge case | Handling |
|---|---|---|
| Filter by picked values | A value the server does not know | 400 naming the parameter; the page drops unknown values on read, so a hand-edited address still loads |
| Filter by date range | `from` after `to` | 400; the page swaps nothing and shows the message |
| Text search | `%`, `_` or `\` in the term | Escaped, searched literally |
| Closed hidden by default | Status filter has Closed only | Only Closed items listed |
| Shared address respects the organisation | Receiver in another organisation | Same filters, own organisation's rows; an area or reporter name of the sender's matches nothing |
| More than one page | Page number past the last page after a delete | Empty `rows`, real `total`; the page steps back to the last page |
| Filters reset the page | Any filter, search or tab change | `page` removed from the address |
| Add from the top / bottom | Two people add at once | Both saved; their numbers may be equal (D4) |
| New row takes the open area tab | Tab is No area or All | Area `""` |
| Edit a title in place | Someone else changed it meanwhile | Last save wins, as the panel does today |
| Status in place | Status set to the same value | No log line (existing `movePlannerStatus` rule) |
| Comments cell | Item has only status lines | Cell empty (D6) |
| Done rows | Status "done", "DONE", " Done " | All read as Closed (`normaliseName`) |
| Sl No header | File has both `I No` and `Sl No` | The first one in the header row wins |
| Open on a phone | Rotating across 1024px | The hook follows the change; an open cell edit is dropped |

## Rollout and rollback

All tasks merge onto `factory/epic-252`. The epic reaches `main`, and so
production, in one merge after the release to staging (GS); merging to `main`
deploys (profile `deploy.notes`). No migration runs, so rollback is reverting that
one merge commit: the old grouped page and route come back together, and no data
was changed. The sheet import change is safe on its own: Done rows imported while
it is live stay Closed after a rollback.

## Open questions

- None block the design. The two open questions on the epic are answered by the
  spec's defaults (D11). If the team later wants Done as its own status, that is a
  new status code in `packages/db/src/planner.ts` and `apps/web/src/lib/planner.ts`
  and a change to the factory-facing status rules, so it belongs in its own epic.
- Image 1 shows "Add 1000 more rows at the bottom". The spec asks for one entry
  row at the top and one at the bottom, not a bulk add, so the design follows the
  spec.
