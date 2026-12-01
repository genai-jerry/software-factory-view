# Design — Compass planner

Epic: genai-jerry/software-factory-view#210. One repository: software-factory-view.
Home branch: `main` (`.github/factory-branches.json` has `required: false` and no
`epics` key, and the profile records no staging branch). Every task PR bases on
`main`, and every merge to `main` deploys production, so each task below leaves
the app working on its own.

The screenshot attached to the epic (`115379.jpg`) shows the planning sheet:
columns `I No`, `Reported Issue`, `Reported By`, `Reported Date`, `Priority`,
`Status`, `Comments`; dates like `16-Nov-2026`; statuses `Closed` and
`InProgress`; several dated lines in one Comments cell; tabs Main, Uability_Not…,
Queries, CallingRules, AI Calling D…. The import (Task 9) and its screen
(Task 10) follow that image. The Planner page has no mock-up; its layout follows
the existing Shape page and the repo's phone rules.

## Decisions

### D1 — Planner items and their comments live in two new Compass tables, not on GitHub
Why: the spec makes items organisation data that never becomes a GitHub issue on
its own; they are console-native like Shape conversations, so they go under the
console-native banner in `packages/db/src/schema.ts` and are backed up with it.

### D2 — Every status change is written into the item's comment log as a "status" entry
Why: the spec asks for a dated record of who or what moved the status. One log
table with an entry kind keeps the history in one place and in date order,
instead of a second history table the page would have to merge.

### D3 — Viewers read; members, admins and owners write; only admins and owners delete and import
Why: this is the spec's rule, checked on the server from the person's role in the
item's organisation (the existing `memberships.role`), so a hidden button is never
the only guard.

### D4 — Closed items are hidden from the list unless the person picks the Closed filter or "All"
Why: the spec's default view is the open backlog; a status filter brings the
closed items back without a second page.

### D5 — "Shape this" and "Investigate this" create the conversation through the existing start-conversation route, with the item attached
Why: one way to start a conversation keeps the repository checks, the lanes and
privacy exactly as they are today; the item only adds a link and starting context.

### D6 — The conversation reads the item's title and comment log as background on every answer, rather than copying them in as a first message
Why: a copied message would trigger an answer nobody asked for and go stale as
the team adds comments; reading the item live keeps Claude current.

### D7 — An item links one conversation at a time; starting another asks first, and the old conversation is left as it is
Why: this is the spec's rule. The server refuses a second link unless the request
says "replace", so two people pressing the button at once cannot both win silently.

### D8 — The status moves to "Needs confirmation" when Compass's own copy of the linked issue shows it closed, whether a webhook or the nightly repair brought the news
Why: Compass already keeps a copy of every issue from both sources. Hooking the
move there catches every close once, even when a webhook is lost.

### D9 — The CSV is read by a small parser written in the repo, not a new library
Why: the sheet's export is plain CSV (quoted cells, line breaks inside a cell).
About 60 lines with tests cover it and keep the lockfile unchanged.

### D10 — The admin uploads one tab's CSV as text in the request, up to 2 MB, and the import adds all good rows in one database transaction
Why: matches how Shape uploads attachments today (JSON body, raised body limit).
One transaction means a failure part way adds nothing, so a retry cannot double rows.

### D11 — A row with an empty Reported Date is kept with the import day as its date, and the report lists it
Why: the spec skips rows whose date cannot be read, but an empty cell is not an
unreadable one, and dropping real backlog rows for a missing date loses work.
This is the one place the design fills a gap in the spec; see Open questions.

### D12 — An unknown Priority imports as Medium and is listed in the report, like an unknown Status
Why: the spec fixes four priorities and says nothing about other values; treating
them like unknown statuses keeps the row and tells the admin.

## Data model

New migration `packages/db/migrations/0033_planner.sql` (forward-only,
statements separated by `--> statement-breakpoint`, `IF NOT EXISTS` like 0017).
Drizzle definitions go in `packages/db/src/schema.ts` under a new banner
`/* ---- console-native: planner ---- */` after the Shape tables.

Stored codes (text columns, typed with `.$type<…>()`):

| Field | Codes | Shown as |
|---|---|---|
| kind | `idea`, `bug`, `query` | Idea, Bug, Query |
| priority | `urgent`, `high`, `medium`, `low` | Urgent, High, Medium, Low |
| status | `new`, `shaping`, `in_progress`, `needs_confirmation`, `closed` | New, Shaping, In progress, Needs confirmation, Closed |

`planner_items`

| Column | Type | Notes |
|---|---|---|
| id | uuid pk default random | |
| org_id | uuid not null | references `orgs` on delete cascade |
| project_id | uuid null | references `projects` on delete set null |
| area | text not null default `''` | free text; `''` means no area |
| title | text not null | |
| kind | text not null | |
| priority | text not null default `medium` | |
| status | text not null default `new` | |
| reported_by | text not null | person's name or login, or the sheet's text |
| reported_by_user_id | uuid null | references `users` on delete set null; null for imported rows |
| reported_on | date not null (`mode: "string"`, `YYYY-MM-DD`) | |
| sheet_number | text null | the sheet's `I No`, kept as text |
| conversation_id | uuid null | references `shape_conversations` on delete set null |
| conversation_user_id | uuid null | who started it (references `users` on delete set null) |
| issue_repo_id | uuid null | references `repos` on delete set null |
| issue_number | integer null | |
| issue_url | text null | |
| issue_closed_seen_at | timestamptz null | the close already acted on (Task 7) |
| created_at, updated_at | timestamptz not null default now() | |

Indexes: `planner_items_org (org_id, status)`, `planner_items_issue (issue_repo_id, issue_number)`.

`planner_comments`

| Column | Type | Notes |
|---|---|---|
| id | uuid pk | |
| org_id | uuid not null | |
| item_id | uuid not null | references `planner_items` on delete cascade |
| entry | text not null | `comment` or `status` |
| author_kind | text not null | `person`, `import` or `work` |
| author_user_id | uuid null | set for `person` |
| author_name | text not null | the person's name/login at the time, `Sheet import`, or `owner/repo#n` |
| body | text not null | the comment, or for `status` a readable line (`Status: New → Shaping`) |
| from_status, to_status | text null | set for `status` entries |
| ordinal | integer not null default 0 | keeps imported lines in order when they share a time |
| created_at | timestamptz not null default now() | |

Index: `planner_comments_item (item_id, created_at, ordinal)`.

`shape_conversations` gains `planner_item_id uuid null references planner_items on delete set null`.
It records which item a conversation started from and never changes after that
(D7): replacing the link on the item does not touch the old conversation.

Deleting an item cascades to its comments. Its conversation keeps its messages
and its issue; only the conversation's pointer to the deleted item is cleared,
which is what the spec's "left unchanged" means for the conversation the person
reads.

### Shared status helper

`packages/db/src/planner.ts`, re-exported from `packages/db/src/index.ts`:

```ts
// Illustrative.
export async function movePlannerStatus(
  db: Db,
  item: { id: string; orgId: string; status: PlannerStatus },
  to: PlannerStatus,
  cause: { kind: "person"; userId: string; name: string } | { kind: "work"; name: string },
  extra?: Partial<typeof plannerItems.$inferInsert>,
): Promise<void>; // updates status (+ extra, updatedAt) and inserts one `status` comment; no-op when status is unchanged and no extra
```

The API (Tasks 3, 6, 7) and the worker (Task 7) both move statuses, and both
depend on `@console/db`, so the helper lives there (query builder only). Plus
the code lists `PLANNER_KINDS`, `PLANNER_PRIORITIES`, `PLANNER_STATUSES` with
their ranks and labels, exported from the same file.

## API contract

All routes are in a new `apps/api/src/routes/planner.ts`,
`registerPlannerRoutes(app, deps)`, wired in `apps/api/src/app.ts` beside
`registerShapeRoutes`. Each starts with `requireAuth` and scopes every query
with `inArray(plannerItems.orgId, ctx.orgIds)`. Writes are non-GET, so the CSRF
header check applies. Errors are `{ error: "lowercase message" }`.

Role check: a new `orgRole(deps, ctx, orgId): Promise<Role | null>` in
`apps/api/src/context.ts` reads `memberships` for that person and organisation.
Routes call `canWrite(role)` (owner, admin, member) or `isAdmin(role)` (owner,
admin) and answer **403** `{ error: "viewers can read the planner but not change it" }`
or `{ error: "only an admin or owner can do this" }`. `loadOrg` in
`routes/settings.ts` keeps its own check; it is not changed.

An item from another organisation answers **404** `item not found`, never 403,
so its existence is not revealed.

```ts
// Item as returned by every route. Illustrative.
interface PlannerItemDto {
  id: string; orgId: string;
  projectId: string | null; projectName: string | null; area: string;
  title: string; kind: "idea" | "bug" | "query";
  priority: "urgent" | "high" | "medium" | "low";
  status: "new" | "shaping" | "in_progress" | "needs_confirmation" | "closed";
  reportedBy: string; reportedOn: string; // YYYY-MM-DD
  sheetNumber: string | null;
  conversation: { id: string; kind: "shape" | "investigate"; title: string; startedBy: string; mine: boolean } | null;
  issue: { url: string; number: number; repo: string } | null;
  commentCount: number;
  createdAt: string; updatedAt: string;
}
interface PlannerCommentDto {
  id: string; entry: "comment" | "status"; authorKind: "person" | "import" | "work";
  author: string; body: string; fromStatus: string | null; toStatus: string | null; createdAt: string;
}
```

| Method and path | Body / query | Success | Refusals | Task |
|---|---|---|---|---|
| `GET /api/planner` | `?status=open\|all\|<code>` (default `open` = all but closed), `?sort=priority\|status\|reported` (default `priority`), `?orgId=` optional | `{ orgs: [{ id, role }], groups: [{ projectId, projectName, areas: [{ area, items: PlannerItemDto[] }] }] }` | 400 unknown status or sort | 2 |
| `POST /api/planner` | `{ title, kind, priority?, projectId?, area?, orgId? }` | `{ item }` status 201 | 400 `the title is required`, 400 unknown kind/priority, 404 project, 403 viewer | 2 |
| `GET /api/planner/:id` | — | `{ item, comments: PlannerCommentDto[], role }` | 404 | 2 (comments added in 3) |
| `PATCH /api/planner/:id` | any of `{ title, kind, priority, projectId (null clears), area }` | `{ item }` | 400 empty title / bad code, 404, 403 viewer | 2 |
| `POST /api/planner/:id/comments` | `{ body }` | `{ comment }` 201 | 400 `write a comment first` (empty after trim), 404, 403 viewer | 3 |
| `POST /api/planner/:id/status` | `{ status }` | `{ item }` | 400 bad code, 404, 403 viewer | 3 |
| `DELETE /api/planner/:id` | — | `{ ok: true }` | 404, 403 member or viewer | 3 |
| `POST /api/planner/import` (`bodyLimit` 2 MB) | `{ csv, orgId?, projectId?, area, kind }` | `{ added, skipped: [{ row, reason }], notes: [{ row, note }] }` | 400 `the file has no "Reported Issue" column`, 400 empty file / over 2000 rows, 404 project, 403 member or viewer | 9 |

Changed Shape routes (`apps/api/src/routes/shape.ts`):

| Route | Change | Task |
|---|---|---|
| `POST /api/shape` | accepts `plannerItemId` and `replace?: boolean`. Responds **409** `{ error, linkedBy, conversationTitle }` when the item already links a conversation and `replace` is not true | 6 |
| `GET /api/shape/:id` | adds `plannerItem: { id, title } \| null` | 6 |
| `GET /api/shape` (list) | adds `plannerItemId` per conversation | 6 |
| `POST /api/shape/:id/work` | after the issue is filed, records it on the linked item and adds the link-back line to the issue body | 7 |

Org choice: with no `orgId`, `POST /api/planner` and import use the project's
organisation when a project is given, else `ctx.orgIds[0]`; an `orgId` outside
`ctx.orgIds` is 404.

Grouping and sort: the route fetches the organisation's matching items (one
query, joined to `projects` for the name and to `shape_conversations`/`users`
for the link) and groups in TypeScript. Projects sort by name with "No project"
last; areas by name with "No area" last; items by the chosen sort using the
code lists' ranks (priority: Urgent first; status: lifecycle order; reported:
newest first), ties broken by reported date then title. Sorting in TypeScript
avoids raw SQL `CASE` (profile convention) and is cheap at sheet sizes.

## Task 1 — Planner tables in the database (#212)

Depends on: nothing.

- Migration `0033_planner.sql` and the two Drizzle tables, plus
  `shapeConversations.plannerItemId`, as in Data model.
- `packages/db/src/planner.ts` with the code lists and `movePlannerStatus`.
  The helper is written and unit-tested here (it only touches the new tables)
  so later tasks share one implementation.
- Run `pnpm build` so `dist/migrations` carries the new file (profile gotcha).
- Test: a new `packages/db/test/planner.test.ts` on PGlite applies every
  migration, inserts an item and comments, checks cascade on delete, and checks
  `movePlannerStatus` writes one `status` entry and none when the status is
  unchanged. (packages/db runs vitest with `--passWithNoTests`; this is its
  first test file, no config change.)

No route reads the tables; the app behaves exactly as before.

## Task 2 — Planner API: list, add and edit items (#213)

Depends on: the planner tables task.

- `apps/api/src/routes/planner.ts` with `GET /api/planner`, `POST /api/planner`,
  `GET /api/planner/:id` (item only; `comments: []` until the next task) and
  `PATCH /api/planner/:id`.
- `orgRole`, `canWrite`, `isAdmin` in `apps/api/src/context.ts`.
- Add sets `status = new`, `reported_by` = the person's GitHub name, falling
  back to login, `reported_by_user_id`, `reported_on` = today in UTC.
- `projectId` must belong to the item's organisation (404 otherwise).
- Body validation by hand (profile convention), with the code lists from
  `@console/db`.
- Tests in `apps/api/test/planner.test.ts`, shaped like
  `apps/api/test/security.test.ts`: two organisations, a member, a viewer and
  an admin. Covers: list grouped and default-open; `status=closed`; a viewer's
  POST and PATCH answer 403; another organisation's item answers 404 and never
  appears in the list; empty title 400 with `the title is required`; a member
  edits an item another member reported.

## Task 3 — Planner API: comments, status by hand and delete (#214)

Depends on: the list, add and edit API task.

- `POST /api/planner/:id/comments`: trims; empty is 400 and adds nothing.
  Author is the person (`author_kind = person`).
- `POST /api/planner/:id/status`: any of the five codes, via
  `movePlannerStatus` with the person as cause. Setting the same status is a
  no-op answer 200. This is the only route that can set `closed` (D8).
- `DELETE /api/planner/:id`: admin or owner; deletes the row (comments
  cascade). Conversation and issue untouched. Writes an `auditLog` row
  (`action: "planner.delete"`, item title) as `gate.ts` and `write.ts` do for
  irreversible acts.
- `GET /api/planner/:id` now returns the comments, ordered by
  `created_at, ordinal`.
- Tests: comment shown with author and date; empty comment 400 and none added;
  status by hand logs one `status` entry with the person; Closed hides the item
  from the default list; member DELETE 403 and the item remains; admin DELETE
  removes item and comments and leaves a linked conversation row in place;
  viewer comment, status and delete are 403.

## Task 4 — Planner page: the list and the navigation link (#215)

Depends on: the list, add and edit API task.

- New `apps/web/src/pages/Planner.tsx`, routes `/planner` and `/planner/:id`
  in `apps/web/src/App.tsx`. `/planner/:id` opens the item in the existing
  `Sheet` component over the list (read-only in this task: fields and, once the
  next API task lands, the comment log).
- Navigation: a `Planner` `NavLink` right after `Investigate` in
  `apps/web/src/components/Shell.tsx`, which renders both the side nav and the
  phone bottom nav, so one edit covers both.
- Data through `api.get` and TanStack Query (`["planner", status, sort]`).
- Layout: one section per project, a sub-heading per area, one row per item
  with title, kind chip, reported by, reported date (`16 Nov 2026`), priority
  and status chips. A `SegmentedTabs` (existing component) for sort and a
  `<select>` for status: Open (default), each status, All. On a phone a row
  wraps to two lines; no horizontal scroll (repo phone rules, epic 178).
- Types in `apps/web/src/types.ts`: `PlannerItem`, `PlannerComment`, matching
  the contract.
- Test `apps/web/src/pages/Planner.test.tsx` (pattern of `Shape.test.tsx`):
  renders groups, hides Closed by default, shows them with the filter, shows no
  write controls; and a Shell test that the Planner link sits beside Shape and
  Investigate.

## Task 5 — Planner page: add, edit, comment, status and delete (#218)

Depends on: the page list task and the comments, status and delete API task.

- Role: the page reads `orgs[].role` from `GET /api/planner` (and `role` from
  `GET /api/planner/:id`). Write controls show when the role is owner, admin
  or member; delete when owner or admin (`isOrgAdminRole` in
  `apps/web/src/lib/labels.ts`).
- Add: an "Add item" button opens a `Sheet` with title, kind, priority
  (default Medium), project (the organisation's projects from the existing
  `/api/work/targets` project names) and area (text with a datalist of areas
  already in use). Empty title shows "The title is required" without calling
  the API; a 400 from the API shows its message too.
- The item sheet: the same fields editable in place (PATCH on save), the
  comment log oldest first (status entries in a muted style), a comment box
  (send disabled while empty), a status `<select>`, and Delete with a confirm
  for admins and owners.
- Mutations invalidate `["planner"]`.
- Tests: viewer sees no controls; member sees no Delete; empty title message;
  empty comment cannot be sent; a status change shows its log line.

## Task 6 — Start a Shape or Investigate conversation from an item (#216)

Depends on: the list, add and edit API task.

- `POST /api/shape` with `plannerItemId`:
  1. Load the item scoped to `ctx.orgIds` (404), require `canWrite` (403).
  2. Lane comes from the item: `bug` → `investigate`, `idea`/`query` →
     `shape`. A conflicting `kind` in the body is ignored.
     `newProduct` and `epicId` are refused with an item (400): the person
     picks a repository or a project, as today.
  3. If `item.conversation_id` is set and `replace` is not true: 409 with who
     started it and its title.
  4. Create the conversation as today (title = item title,
     `planner_item_id` = item). Then a conditional update of the item —
     `WHERE id = ? AND conversation_id IS NOT DISTINCT FROM <value read in 3>`
     — sets `conversation_id`, `conversation_user_id`. If that update hits no
     row (someone linked in between), delete the just-created empty
     conversation and answer 409 as in step 3.
  5. `movePlannerStatus(…, "shaping", person)`. The helper logs a status entry
     only when the status changes. The link itself is always logged as a
     `comment` entry by the person: "Started a Shape conversation" or
     "Started an investigation".
- Starting context (D6): in `grounding()` in `shape.ts`, when
  `conv.plannerItemId` is set, prepend a block "This conversation started
  from a planner item:" with the item's title, kind, priority, area and its
  comment log (person and import comments, newest last), capped at 8 000
  characters with the oldest lines dropped first. If the item was deleted the
  block is simply absent.
- Privacy unchanged: `own()` still requires `userId = ctx.userId` for every
  conversation route. The item DTO carries only the conversation's id, kind,
  title, starter name and `mine`. The page opens the conversation only when
  `mine` is true.
- `GET /api/shape/:id` returns `plannerItem: { id, title }` (org-scoped join,
  null when deleted).
- Tests (`apps/api/test/planner-shape.test.ts`): an idea starts a `shape`
  conversation, a bug an `investigate` one; item becomes Shaping with a status
  entry; a second start without `replace` is 409 naming the starter; with
  `replace` the link moves and the old conversation row is unchanged; another
  member's GET of the conversation is 404 while the item shows the link; a
  viewer is 403; the grounding text contains the item's title and comments
  (assert on the exported helper, not on a Claude call).

## Task 7 — Status follows the linked work (#219)

Depends on: the start-conversation task.

- **Opened as work.** In `POST /api/shape/:id/work`, when
  `conv.plannerItemId` is set:
  - before filing, add a line to the issue body, above the hidden
    `shaped in Compass` marker: `Planner item: [<item title>](<PUBLIC_ORIGIN>/planner/<item id>)`.
    It is a visible line, so it can never trim to `Approved`.
  - after the issue is created, and only if the item's `conversation_id` is
    still this conversation, set `issue_repo_id`, `issue_number`,
    `issue_url`, clear `issue_closed_seen_at`, and
    `movePlannerStatus(…, "in_progress", person)`.
  A conversation that lost the link (replaced) opens its issue as today and
  does not touch the item.
- **Issue closes.** In `apps/worker/src/project.ts` `projectIssue`, after the
  upsert, call a new `followPlannerIssue(db, repo, row)` from a new
  `apps/worker/src/planner.ts`. It reads the stored issue row (state and
  `closed_at` after the last-writer-wins guard), and when `state = closed`:
  ```ts
  // Illustrative: one move per distinct close, safe under at-least-once delivery.
  update planner_items set status = 'needs_confirmation', issue_closed_seen_at = :closedAt
   where issue_repo_id = :repoId and issue_number = :number
     and status <> 'closed'
     and (issue_closed_seen_at is null or issue_closed_seen_at < :closedAt)
   returning id, org_id, status
  ```
  written with the query builder, then one `status` entry per returned row
  (`author_kind = work`, `author_name = owner/repo#n`, body "Issue
  owner/repo#n closed"). Because `projectIssue` runs for the `issues` webhook,
  the `issue_comment` webhook and the reconciler, every route a close can take
  reaches it; the `issue_closed_seen_at` guard makes it happen once per close.
  An issue closed, reopened and closed again has a later `closed_at` and moves
  the item again. A reopen does not move the item.
  - An item a person already set to Closed is not moved (spec: only a person
    sets Closed, and a manual status stays until the next change; D8).
  - The hook runs inside the worker's existing projection path, which already
    acts across organisations by design. It filters on the projected issue's
    repo id and takes `org_id` from the matched item rows, so it adds no new
    cross-tenant escape hatch.
- Tests: worker test using `apps/worker/test/helpers.ts` — project a closed
  issue twice (duplicate delivery) and see one move and one log line; project
  out of order (closed then an older open) and see the move stand; extend the
  existing shuffled-replay test with a linked item so it still converges. API
  test — opening as work sets the issue and In progress and the body carries
  the planner link (assert on the fake GitHub client's received body).

## Task 8 — Shape this and Investigate this on the Planner page (#220)

Depends on: the page write-controls task and the start-conversation task.

- In the item sheet, for members, admins and owners: "Shape this" on an idea
  or query, "Investigate this" on a bug.
- Pressing it opens a small picker in the sheet: the same repository choices
  the Shape page offers (from `/api/work/targets`, `targetOptions()` in
  `Shape.tsx`, exported for reuse), with the item's project's options — "All
  of <project>" and its repositories — listed first and preselected. No
  "something new" choice (an item is about a running product or its plan).
- On 409 the sheet says "<name> already started a conversation on this item:
  <title>." with "Start a new one" (resends with `replace: true`) and Cancel.
- On success navigate to `/shape/<id>` or `/investigate/<id>`.
- The item shows "Conversation started by <name>" — a link only when `mine` —
  and, once set, the issue link `owner/repo#n`.
- `Shape.tsx`: when `conversation.plannerItem` is set, show a line under the
  title "From the planner: <title>" linking to `/planner/<id>`.
- Tests: buttons by kind and role; project repositories first; 409 confirm
  flow; link back rendered on the Shape page.

## Task 9 — CSV import of a sheet tab (#217)

Depends on: the list, add and edit API task.

- Parser: `apps/api/src/planner-csv.ts`, pure functions, no dependency (D9).
  - `parseCsv(text)`: RFC 4180 — comma separator, `"` quoting, `""` escape,
    CR/LF or LF line ends, line breaks inside quoted cells; strips a UTF-8 BOM.
  - Header: the first non-empty row. Names are normalised by lowercasing and
    removing everything that is not a letter or digit, so `I No`, `I No.`,
    `INo` and `i_no` all match `ino`. Matched names: `reportedissue` → title,
    `reportedby`, `reporteddate`, `priority`, `status`, `comments`, `ino` →
    sheet number, `kind`. Other columns are ignored. No `reportedissue`
    column → 400 naming it, nothing added.
  - Row numbers in the report are the sheet's own (header row = 1), so the
    admin can find them in the sheet.
- Mapping per row (all values trimmed):
  - Empty row (every cell blank): ignored, not reported.
  - Title empty → skipped, reason "no title".
  - Date: `D-Mon-YYYY` (`16-Nov-2026`, month names in English, any case),
    also `YYYY-MM-DD` and `D/M/YYYY`. Not a real calendar date or another
    shape → skipped, reason `unreadable date "<value>"`. Empty → import day,
    note "no reported date" (D11).
  - Priority: normalised match on urgent/high/medium/low; empty or other →
    Medium, note `priority "<value>" read as Medium` (D12; empty gives no note).
  - Status: normalised (`InProgress`, `In progress`, `in_progress` all →
    `inprogress`) and matched against the five statuses; `inprogress` →
    In progress, `closed` → Closed, `new`, `shaping`, `needsconfirmation`
    likewise. Empty or other → New, note `status "<value>" read as New`
    (spec: listed with the value it could not read; empty shows `""`).
  - Kind column, when present: idea/bug/query by normalised match; empty or
    other → the admin's default kind, with a note for non-empty values.
  - Reported by: the cell, or `Sheet import` when empty.
  - Comments: split on line breaks, trim, drop empty lines; one `comment`
    entry per line with `author_kind = import`, `author_name = Sheet import`,
    the import time, and `ordinal` 0, 1, 2… in cell order.
- Route `POST /api/planner/import`: admin or owner of the target organisation
  (403 otherwise, nothing parsed). `area` is required text (the tab name);
  `kind` one of the three; `projectId` optional and checked against the
  organisation. `bodyLimit: 2 * 1024 * 1024`; more than 2 000 data rows is
  400. All items and comments are inserted in one `db.transaction` (D10).
  Existing items are never read for update: the route only inserts (spec:
  importing twice adds twice). Writes one `auditLog` row with the count.
- Tests: `apps/api/test/planner-csv.test.ts` for the parser and mapping —
  quoted multi-line Comments cell, BOM, header variants, the screenshot's
  rows (`16-Nov-2026`, `High`, `InProgress`, `Closed`), unknown status note,
  no title and bad date skipped with row numbers. Route tests: admin import
  adds N and reports; existing items unchanged; missing title column 400 and
  zero added; member and viewer 403 and zero added.

## Task 10 — Import screen for admins (#221)

Depends on: the page write-controls task and the CSV import task.

- An "Import from sheet" button on the Planner page for admins and owners only.
- A `Sheet` with: a file input (`accept=".csv,text/csv"`, read with
  `File.text()` in the browser), project select, area text (placeholder
  "the sheet tab's name, e.g. Main"), default kind select, and a short line
  "Export one tab as CSV: File → Download → Comma-separated values."
- Files over 2 MB are refused in the browser with a message before upload.
- After import: "Added N items." then two lists — skipped rows with reasons,
  and rows with notes (status or priority read differently). A 400 shows the
  API's message (e.g. the missing column). Invalidate `["planner"]`.
- Tests: hidden for member and viewer; report rendered from a stubbed
  response; missing-column message shown.

## Failure modes and edge cases

| Spec scenario | Edge case | Handling |
|---|---|---|
| Another organisation's items stay hidden | Guessing an item id | Every read and write filters on `ctx.orgIds`; foreign ids answer 404 |
| A viewer opens the planner | Viewer crafts a POST | Server role check, 403 (D3) |
| Title is required | Title of spaces | Trimmed, then 400 |
| Empty comment | Whitespace only | Trimmed, 400, nothing stored |
| Starting a second conversation | Two people press at once | Conditional update in Task 6 step 4; loser gets 409, its empty conversation is removed |
| The conversation stays private | Starter leaves the organisation | Item still shows the stored starter name; nobody else can open the messages |
| The conversation links back | Item deleted later | `planner_item_id` set null; the Shape page shows no link |
| Opened as work | Conversation was replaced before opening | Issue opens as today; item untouched |
| Opened as work | Opening fails at GitHub | Item untouched (the update runs only after the issue exists) |
| Issue closes | Duplicate or out-of-order deliveries | `issue_closed_seen_at` guard plus the projection's own last-writer-wins |
| Issue closes | Item set to Closed by hand first | Not moved; Closed is a person's decision |
| Issue closes | Issue closed before the projection knew of it | The reconciler's pass projects it closed and the hook runs then |
| Manual override | Person sets In progress after Needs confirmation | Kept until the next move; a later re-close (new `closed_at`) moves it again |
| Admin deletes an item | Linked conversation open in another tab | Conversation keeps working; it loses only the "From the planner" line |
| Unreadable rows are reported | `31-Feb-2026` | Calendar check, skipped as unreadable |
| Comments cell becomes the log | Wrapped text with no line breaks | One entry; the sheet's soft wrapping is not a line break |
| Admin imports a sheet tab | Strike-through rows in the sheet | CSV loses formatting; the row imports like any other (Open questions) |
| Admin imports a sheet tab | Same file twice | Rows added twice, as the spec says |

## Rollout and rollback

Each merge to `main` deploys production; the order in `tasks.md` keeps every
step releasable:

1. The tables task adds tables and one nullable column. Nothing reads them.
2. The API tasks add new routes only; the Shape route change (start-conversation
   task) only acts when `plannerItemId` is sent, so the Shape page is unaffected.
3. The page tasks add a new page and a nav link.
4. The status-follows-work task adds a hook in the projection. It runs a
   cheap indexed query per projected closed issue and touches only items with
   a linked issue, so it is a no-op until someone uses the feature.

Rollback: revert the task's merge. The migration is forward-only; the new
tables and the nullable column are left in place by a revert and are harmless
to older code, which never reads them. No data in existing tables changes.

## Open questions

1. **Empty Reported Date.** The spec skips rows whose date cannot be read and
   is silent on an empty cell. The design keeps those rows with the import day
   and lists them (D11). Say at design approval (G2) if they should be skipped
   instead.
2. **Strike-through rows.** The screenshot shows struck-out text (row 23). A
   CSV export loses strike-through, so those rows import as ordinary items.
   An admin can delete them after the import.
3. **Other tabs' columns.** Only the Main tab is visible in the screenshot. A
   tab without a `Reported Issue` column is refused with that message; if
   other tabs use a different title column, the admin renames the header in
   the CSV before upload.
