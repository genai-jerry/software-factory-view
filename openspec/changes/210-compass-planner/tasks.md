# Tasks — Compass planner

Epic: genai-jerry/software-factory-view#210. One task is one pull request,
half a day or less. All tasks land in **software-factory-view** — this epic
touches no other repo. The home branch is `main`: this repo has no staging
branch, so task branches cut from `main` and task PRs base on it. A merge to
`main` deploys production, so every task below leaves the app releasable on
its own.

Order: the tables land first, the planner API builds on them, the Planner
page builds on the API, and the two links to the rest of Compass — starting
a conversation from an item, and the status that follows the work — come
after the page can show them. The import lands last, because it needs the
tables, the comment log and the page to show its report.

## Task order

| Lands | Task | Waits on |
|---|---|---|
| 1st | Planner tables in the database | — |
| 2nd | Planner API: list, add and edit items | Planner tables in the database |
| 3rd | Planner API: comments, status by hand and delete | Planner API: list, add and edit items |
| 3rd (parallel) | Planner page: the list and the navigation link | Planner API: list, add and edit items |
| 3rd (parallel) | Start a Shape or Investigate conversation from an item | Planner API: list, add and edit items |
| 3rd (parallel) | CSV import of a sheet tab | Planner API: list, add and edit items |
| 4th | Planner page: add, edit, comment, status and delete | Planner page: the list and the navigation link · Planner API: comments, status by hand and delete |
| 4th (parallel) | Status follows the linked work | Start a Shape or Investigate conversation from an item |
| 5th | Shape this and Investigate this on the Planner page | Planner page: add, edit, comment, status and delete · Start a Shape or Investigate conversation from an item |
| 5th (parallel) | Import screen for admins | Planner page: add, edit, comment, status and delete · CSV import of a sheet tab |

```mermaid
graph TD
  A[Planner tables in the database] --> B[Planner API: list, add and edit items]
  B --> C[Planner API: comments, status by hand and delete]
  B --> D[Planner page: the list and the navigation link]
  B --> E[Start a Shape or Investigate conversation from an item]
  B --> H[CSV import of a sheet tab]
  C --> F[Planner page: add, edit, comment, status and delete]
  D --> F
  E --> G[Status follows the linked work]
  F --> I[Shape this and Investigate this on the Planner page]
  E --> I
  F --> J[Import screen for admins]
  H --> J
```

## Task 1 — Planner tables in the database

**Repo:** software-factory-view. **Depends on:** nothing.
**Sub-issue:** #212.
**Status:** [x] implemented on branch `factory/212-planner-tables`.

Add the planner's own tables to the shared database package, as
console-native tables beside the Shape conversation tables, with a new
numbered migration:

- A **planner item**: organisation, optional project, free-text area, title,
  kind (idea, bug or query), reported by (free text, defaulting to the
  signed-in person's name), reported date, priority (Urgent, High, Medium or
  Low), status (New, Shaping, In progress, Needs confirmation or Closed),
  sheet number from the import, the linked conversation and who started it,
  the linked issue, and the usual created and updated times.
- A **planner comment**: the item it belongs to, the organisation, the
  author (a person, the import, or the linked work), the text, the date, and
  whether it is a person's comment or a logged status change.
- A Shape conversation gains an optional link to one planner item.

Tables only; no route reads them yet. The app runs exactly as before once
this merges.

**Spec scenarios served:** groundwork for every scenario. Directly: *Another
organisation's items stay hidden* (every row carries its organisation) and
*Status changes are logged* (the comment log can hold a status change).

## Task 2 — Planner API: list, add and edit items

**Repo:** software-factory-view. **Depends on:** Task 1.
**Sub-issue:** #213.
**Status:** [x] implemented on branch `factory/213-planner-api`.

Add the planner routes that list, add and edit items, scoped to the signed-in
person's organisations like every other route:

- List returns the organisation's items with their fields, grouped by project
  and then by area, sortable by priority, status and reported date. Closed
  items are left out unless the request asks for them.
- Add takes a title, kind, priority, optional project and optional area. It
  sets status New, reported by the signed-in person and today's date. An
  empty title is refused with a message that says the title is required.
- Edit changes those fields on any item of the organisation, whoever
  reported it.
- A viewer can list but every write is refused. Members, admins and owners
  can add and edit.
- No item of another organisation is ever returned or changed.

**Spec scenarios served:** *A member opens the planner*, *A viewer opens the
planner* (the refused write), *Another organisation's items stay hidden*,
*Closed items are filtered out by default*, *Adding a bug*, *Title is
required*, *Editing another member's item*.

## Task 3 — Planner API: comments, status by hand and delete

**Repo:** software-factory-view. **Depends on:** Task 2.
**Sub-issue:** #214.
**Status:** [x] implemented on branch `factory/214-planner-comments-status-delete`.

Add the routes for the comment log, the status change by hand, and delete:

- A member, admin or owner adds a comment to an item; it is stored with the
  author and the date and listed oldest first. An empty comment adds nothing.
- A member, admin or owner sets the status by hand to any of the five
  statuses. Every status change writes a line into the comment log with the
  date and who made it. The status stays until the next change.
- Only an admin or owner deletes an item. The item and its comments go; a
  linked conversation or issue is left as it is. A member's delete is
  refused.
- A viewer's comment, status change or delete is refused.

**Spec scenarios served:** *Adding a comment*, *Empty comment*, *Closing by
hand*, *Manual override*, *Status changes are logged* (the by-hand part),
*Member tries to delete* (the refused request), *Admin deletes an item*.

## Task 4 — Planner page: the list and the navigation link

**Repo:** software-factory-view. **Depends on:** Task 2.
**Sub-issue:** #215.
**Status:** [x] implemented on branch `factory/215-planner-page`.

Add the Planner page to the web app and put a Planner link in the main
navigation beside Shape and Investigate, on the desktop nav and the phone
nav alike:

- The page lists the organisation's items grouped by project, then by area,
  each with title, kind, reported by, reported date, priority and status.
- Sort controls for priority, status and reported date.
- A status filter. By default closed items are hidden; choosing "Closed"
  shows them.
- The page is read-only in this task: no add, edit, comment or status
  controls yet. A viewer sees the same page.
- Follows the repo's phone layout rules, so the list is usable on a phone.

**Spec scenarios served:** *A member opens the planner*, *A viewer opens the
planner* (the read-only view), *Closed items are filtered out by default*,
*Navigation link*.

## Task 5 — Planner page: add, edit, comment, status and delete

**Repo:** software-factory-view. **Depends on:** Task 3 and Task 4.
**Sub-issue:** #218.
**Status:** [x] implemented on branch `factory/218-planner-writing`.

Give the Planner page its writing controls, shown to members, admins and
owners and hidden from viewers:

- An add form with title, kind, priority, optional project and optional
  area. An empty title shows the "title is required" message.
- Edit of those fields on any item, including items other members reported.
- The item's comment log, oldest first, with a box to add a comment. An
  empty comment sends nothing.
- A status control for the five statuses. Status changes appear in the
  comment log.
- A delete control, offered only to admins and owners.

**Spec scenarios served:** *A viewer opens the planner* (controls hidden),
*Adding a bug*, *Title is required*, *Editing another member's item*,
*Adding a comment*, *Empty comment*, *Closing by hand*, *Manual override*,
*Status changes are logged* (shown in the log), *Member tries to delete*
(no control), *Admin deletes an item*.

## Task 6 — Start a Shape or Investigate conversation from an item

**Repo:** software-factory-view. **Depends on:** Task 2.
**Sub-issue:** #216.
**Status:** [x] implemented on branch `factory/216-start-conversation-from-item`.

Let a conversation be started from a planner item, on the API side:

- Starting a Shape or Investigate conversation accepts a planner item. The
  conversation opens in the repository the person picked, in the lane that
  matches the item's kind (Shape for an idea or query, Investigate for a
  bug), and starts from the item's title and its comments as context.
- The item records the conversation and who started it, its status becomes
  Shaping, and the comment log records the change.
- An item holds one linked conversation at a time. Starting another is
  refused with who holds the current link, unless the request confirms the
  replacement; then the new conversation takes the link and the old one is
  left unchanged.
- Reading an item returns the linked conversation's title and who started
  it, to everyone in the organisation. Reading the conversation's messages
  stays with its author, as today.
- Reading a conversation returns the planner item it started from, so the
  page can link back.

**Spec scenarios served:** *Shaping an idea*, *Investigating a bug*, *The
conversation stays private*, *Starting a second conversation*, *The
conversation links back* (the data), *Status changes are logged* (the
automatic Shaping move).

## Task 7 — Status follows the linked work

**Repo:** software-factory-view. **Depends on:** Task 6.
**Sub-issue:** #219.
**Status:** [x] implemented on branch `factory/219-status-follows-work`.

Move the item's status from the work its conversation opened:

- When a linked conversation is opened as work, the item records the issue,
  its status becomes In progress, and the comment log says so. The issue
  body carries a link back to the planner item.
- When that issue is closed on GitHub, the item's status becomes Needs
  confirmation and the comment log says which issue closed. The move happens
  from the Compass's own view of GitHub, whichever way the close arrives
  (webhook or the reconciler), and happens once per close.
- A status set by hand afterwards stays until the next automatic or manual
  change. Closed is never set automatically.

**Spec scenarios served:** *Opened as work*, *Issue closes*, *Manual
override*, *Status changes are logged* (the automatic moves).

## Task 8 — Shape this and Investigate this on the Planner page

**Repo:** software-factory-view. **Depends on:** Task 5 and Task 6.
**Sub-issue:** #220.
**Status:** [x] implemented on branch `factory/220-shape-this-on-planner`.

Show the conversation link on the Planner page and on the Shape and
Investigate pages:

- An idea or query offers "Shape this"; a bug offers "Investigate this".
  Viewers see neither.
- Pressing one asks for the repository, as starting a conversation does
  today. When the item belongs to a project, that project's repositories are
  offered first.
- When the item already has a linked conversation, the person is told so
  and by whom, and can confirm to start a new one.
- The item shows that a conversation is linked, who started it, and the
  issue once there is one. Only the author can open the conversation itself.
- The Shape and Investigate pages show the item's title as a link back to
  the item, on a conversation started from one.

**Spec scenarios served:** *Shaping an idea*, *Investigating a bug*, *The
repository picker suggests the item's project*, *The conversation stays
private*, *Starting a second conversation*, *The conversation links back*,
*Opened as work* (the issue link shown on the item).

## Task 9 — CSV import of a sheet tab

**Repo:** software-factory-view. **Depends on:** Task 2.
**Sub-issue:** #217.
**Status:** [x] implemented on branch `factory/217-csv-import`.

Add the import route, for admins and owners only. It takes one CSV file
exported from one tab of the planning sheet, with the project, the area and
the kind to use for rows without a kind. The sheet screenshot attached to the
epic (`115379.jpg`) shows the columns and values it must read:

- Columns are matched by header name, ignoring case and spacing: `Reported
  Issue` is the title, `Reported By`, `Reported Date`, `Priority`, `Status`
  and `Comments` keep their meaning, `I No` is the sheet number, and `Kind`
  is used when present.
- Dates like `16-Nov-2026` are read. `InProgress` becomes In progress and
  `Closed` stays Closed; any other or empty status becomes New and is listed
  in the report with the value it could not read.
- A `Comments` cell with several lines, such as "16-Nov: …" and "17-Nov: …",
  becomes that many log entries attributed to the import, in their order.
- A row with no title or an unreadable date is skipped and listed in the
  report with its row number and the reason.
- A file with no `Reported Issue` column imports nothing and the response
  names the missing column.
- Existing items are never updated or removed; the import only adds. The
  report says how many items were added.
- A member's or viewer's import is refused and adds nothing.

**Spec scenarios served:** *Admin imports a sheet tab*, *Sheet values are
mapped*, *Unknown status*, *Comments cell becomes the log*, *Unreadable rows
are reported*, *Missing title column*, *Existing items are kept*, *Member
tries to import*.

## Task 10 — Import screen for admins

**Repo:** software-factory-view. **Depends on:** Task 5 and Task 9.
**Sub-issue:** #221.
**Status:** [x] implemented on branch `factory/221-import-screen`.

Give admins and owners an import control on the Planner page, hidden from
members and viewers:

- Choose a CSV file, the project, the area (the sheet tab's name) and the
  kind for rows without one, then import.
- Show the report: how many items were added, the rows that were skipped
  with their reasons, and the rows whose status could not be read.
- When the file has no `Reported Issue` column, show which column is
  missing.
- The list refreshes with the imported items beside the existing ones.

**Spec scenarios served:** *Admin imports a sheet tab* (the admin sees how
many were added), *Unknown status* and *Unreadable rows are reported* (the
report shown), *Missing title column*, *Existing items are kept*, *Member
tries to import* (no control).

## Scenario coverage

| Requirement | Scenario | Tasks |
|---|---|---|
| Planner page lists the team's items | A member opens the planner | 2, 4 |
| | A viewer opens the planner | 2, 4, 5 |
| | Another organisation's items stay hidden | 1, 2 |
| | Closed items are filtered out by default | 2, 4 |
| | Navigation link | 4 |
| Members add and edit items | Adding a bug | 2, 5 |
| | Title is required | 2, 5 |
| | Editing another member's item | 2, 5 |
| Dated comment log | Adding a comment | 3, 5 |
| | Empty comment | 3, 5 |
| Shape or investigate from an item | Shaping an idea | 6, 8 |
| | Investigating a bug | 6, 8 |
| | The repository picker suggests the item's project | 8 |
| | The conversation stays private | 6, 8 |
| | Starting a second conversation | 6, 8 |
| | The conversation links back | 6, 8 |
| Status follows the linked work | Opened as work | 7, 8 |
| | Issue closes | 7 |
| | Closing by hand | 3, 5 |
| | Manual override | 3, 5, 7 |
| | Status changes are logged | 1, 3, 5, 6, 7 |
| Admin-only delete and import | Member tries to delete | 3, 5 |
| | Admin deletes an item | 3, 5 |
| One-time CSV import of the planning sheet | Admin imports a sheet tab | 9, 10 |
| | Sheet values are mapped | 9 |
| | Unknown status | 9, 10 |
| | Comments cell becomes the log | 9 |
| | Unreadable rows are reported | 9, 10 |
| | Missing title column | 9, 10 |
| | Existing items are kept | 9, 10 |
| | Member tries to import | 9, 10 |
