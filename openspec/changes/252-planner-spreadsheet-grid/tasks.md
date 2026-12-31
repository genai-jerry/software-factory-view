# Tasks — Planner as a spreadsheet grid

Epic: genai-jerry/software-factory-view#252. One task is one pull request,
half a day or less. All tasks land in **software-factory-view** — this epic
touches no other repo. The epic's home branch is `factory/epic-252`, cut from
`main`: task branches cut from it and task PRs base on it. The whole epic
reaches `main` in one merge after the release to staging (GS), so no task
below has to leave the live Planner usable on its own, but each one must
leave the test suite green and the app building.

Order: the planner list learns pages, filters and search first, because the
grid is built on that list. The grid page lands next and replaces the grouped
list, the sort tabs, the status select and the Add item form. The header
filters, editing in place and the entry rows build on the grid, and the phone
layout comes last, when every grid behaviour it narrows exists. The sheet
import change is independent and can land at any time.

There is no schema change. The item create, update, comment, status and
delete routes keep their behaviour; the grid calls them as the panel does
today.

## Task order

| Lands | Task | Waits on |
|---|---|---|
| 1st | Planner list: a page of rows with filters and area counts | — |
| 1st (parallel) | Sheet import: Done as Closed, Sl No and no Next Steps | — |
| 2nd | Planner list: text search over titles and comments | Planner list: a page of rows with filters and area counts |
| 2nd (parallel) | Planner page: the grid, area tabs and pages | Planner list: a page of rows with filters and area counts |
| 3rd | Column header filters, kept in the page address | Planner list: text search over titles and comments · Planner page: the grid, area tabs and pages |
| 3rd (parallel) | Edit a cell in place | Planner page: the grid, area tabs and pages |
| 4th | Entry rows at the top and the bottom | Edit a cell in place |
| 5th | Phone grid: four columns, tap opens the panel | Column header filters, kept in the page address · Entry rows at the top and the bottom |

```mermaid
graph TD
  A[Planner list: a page of rows with filters and area counts] --> B[Planner list: text search over titles and comments]
  A --> D[Planner page: the grid, area tabs and pages]
  B --> E[Column header filters, kept in the page address]
  D --> E
  D --> F[Edit a cell in place]
  F --> G[Entry rows at the top and the bottom]
  E --> H[Phone grid: four columns, tap opens the panel]
  G --> H
  C[Sheet import: Done as Closed, Sl No and no Next Steps]
```

## Task 1 — Planner list: a page of rows with filters and area counts

**Repo:** software-factory-view. **Depends on:** nothing.
**Sub-issue:** #254. **Done:** implemented on `factory/254-planner-list-rows`.

Change the planner list route so it returns one page of flat rows instead of
groups by project and area:

- The list takes a page number and per-column filters: one or more statuses,
  kinds, priorities and reporters, an area, and a reported-date range (from,
  to, or both). Every filter is optional. With no status filter, Closed
  items are left out; a filter that names Closed lists them.
- A page holds 50 rows, newest reported first (ties by newest created). The
  answer carries the rows, the total count of matching items, and the page
  number, so the page controls can show how many pages there are.
- Each row carries what the grid shows: number, title, kind, reported by,
  reported date, priority, status, project, area, sheet number, the linked
  conversation and issue, the comment count, and the newest comment's date
  and text so the Comments cell can show it without opening the item.
- The answer also lists the organisation's areas with each area's count of
  open items, so the area tabs can show their counts. The All tab's count is
  the sum.
- The list stays scoped to the signed-in person's organisations. Filters
  only narrow inside that scope; a filter value from another organisation
  (an area name, a reporter) returns nothing of that organisation.
- A bad page number, an unknown status, kind or priority, or an unreadable
  date is refused with a message that names the parameter.
- The old grouped shape and the sort parameter go. The web page keeps
  working until Task 4 replaces it, so this task also updates the page's
  loader and types to read the new shape, with the page's current look left
  as it is.

**Spec scenarios served:** *Filter by picked values* (the list half),
*Filter by date range*, *Closed hidden by default*, *Shared address respects
the receiver's organisation*, *More than one page* (the list half), *Another
organisation's items stay hidden*, *Area tabs* (the counts), *A viewer opens
the planner* (a viewer can still list).

## Task 2 — Planner list: text search over titles and comments

**Repo:** software-factory-view. **Depends on:** Task 1.
**Sub-issue:** #255. **Done:** implemented on `factory/255-planner-text-search`.

Add a search term to the planner list:

- A term matches an item when its title or any of its comments contains the
  term, ignoring case. The match runs with the other filters, inside the same
  organisation scope.
- An empty or blank term is the same as no term. A term longer than a sane
  limit is refused with a message that says so.
- The total count and the area counts reflect the term like any other filter.

**Spec scenarios served:** *Text search* (the list half).

## Task 3 — Sheet import: Done as Closed, Sl No and no Next Steps

**Repo:** software-factory-view. **Depends on:** nothing.
**Sub-issue:** #256. **Status:** done.

Change the CSV import of a sheet tab so it reads the team's sheet as it is
today. Image 1 attached to the epic shows that sheet: its number column is
headed `Sl No`, it has a Next Steps column, and its Status column holds Done
beside Closed.

- A row whose Status is Done is created with status Closed. The import report
  the admin sees says that Done was read as Closed, once, with the count of
  such rows.
- The number column may be headed `Sl No` as well as `I No`; either becomes
  the item's sheet number.
- A Next Steps column is accepted and not stored. The import does not fail or
  warn because it is there.
- Everything else about the import stays: the column mapping by header,
  dates and priorities, unknown statuses to New with the row listed, the
  comment lines into the log, unreadable rows reported, the missing title
  column refused, existing items untouched, members refused.

**Spec scenarios served:** *Done rows*, *Sl No header*, *Next Steps column*,
and the kept import scenarios: *Admin imports a sheet tab*, *Sheet values are
mapped*, *Unknown status*, *Comments cell becomes the log*, *Unreadable rows
are reported*, *Missing title column*, *Existing items are kept*, *Member
tries to import*.

## Task 4 — Planner page: the grid, area tabs and pages

**Repo:** software-factory-view. **Depends on:** Task 1.
**Sub-issue:** #257. **Done:** implemented on `factory/257-planner-grid`.

Rebuild the Planner page as one grid in the sheet's column order. Image 1
attached to the epic is the sheet the grid follows; image 2 is today's page,
whose Add item button, Status select and sort tabs this task removes.

- The grid's columns are No, Reported issue, Kind, Reported by, Reported,
  Priority, Status and Comments. No is the sheet number when the item has
  one. The grouping by project and area, the sort tabs, the status select and
  the Add item form go. The Import from sheet control stays for admins.
- Area tabs sit across the top: one tab per area the organisation uses,
  plus an All tab when there is more than one area, each with its open
  count. The first tab is open by default; the chosen tab is kept in the
  page address.
- The grid shows 50 rows a page, newest reported first, with page controls
  under it. The page number is kept in the page address, and the controls
  show how many pages the filtered list has.
- The Comments cell shows the newest comment's date and text and "+N" for
  the rest, or nothing when the item has no comment. Clicking the cell, or
  the row's number, opens the existing side panel at `/planner/:id` with
  the full log oldest first, the comment box, Shape this, Investigate this
  and, for an admin, Delete.
- The side panel keeps its edit form, and that form still lets a member
  change the item's project and area, because the grid has no column for
  them. An item moved to another area is listed under that area's tab.
- Viewers see the same grid, read-only, with the same panel minus its
  write controls, as today.
- The Planner link in the main navigation is unchanged. The page's tests are
  rebuilt around the grid.

Cells are not editable yet; that is Task 6. The header filters are Task 5.

**Spec scenarios served:** *A member opens the planner*, *Area tabs*, *A
viewer opens the planner* (the read-only grid), *Navigation link*, *More
than one page* (the page controls), *Comments cell*, *Open the log*, *Add a
comment* (the cell shows the new comment as the latest line), *Empty
comment* (kept), *Move an item to another area*, *Imported rows appear in
the grid*.

## Task 5 — Column header filters, kept in the page address

**Repo:** software-factory-view. **Depends on:** Task 2, Task 4.
**Sub-issue:** #258. **Done:** implemented on `factory/258-planner-header-filters`.

Give each column header of the grid a filter, like the sheet's filter
arrows in image 1:

- Kind, Reported by, Priority and Status headers open a list of values to
  pick, more than one at a time. The Status list offers Closed; with
  nothing picked, Closed items stay hidden.
- The Reported header takes a date range: a from date, a to date, or both.
- A search box over the grid takes a term that matches the Reported issue
  and Comments columns, as the list's text search does.
- Area is filtered by the tab row; the headers do not repeat it.
- Every active filter and the search term live in the page address, so
  opening a shared address shows the same view. A header with an active
  filter shows that it is filtering, and each filter can be cleared.
- Changing any filter, the term or the tab returns the grid to page 1.

**Spec scenarios served:** *Filter by picked values*, *Filter by date
range*, *Text search*, *Closed hidden by default*, *Filters reset the page*,
*Shared address respects the receiver's organisation* (the shared address
opens the same filters; the list scopes the rows).

## Task 6 — Edit a cell in place

**Repo:** software-factory-view. **Depends on:** Task 4.
**Sub-issue:** #259. **Done:** implemented on `factory/259-edit-cell-in-place`.

Let members, admins and owners change an item in the grid cell itself:

- A Reported issue cell becomes a text field on click. Enter saves the new
  title and the cell shows it; Esc puts the previous text back and saves
  nothing. A cleared title is not saved: the cell shows its previous value
  and the member is told the title is required.
- Kind and Priority cells are pickers; choosing a value saves it at once.
- The Status cell is a picker that uses the same status change as the side
  panel's status control, so the same rules apply and the same line is
  written to the comment log.
- A member can edit an item reported by someone else, and the saved value
  shows for everyone on their next load.
- A failed save puts the previous value back and says why.
- Viewers see no editable cell: every cell is plain text for them.

**Spec scenarios served:** *Edit a title in place*, *Title is required*,
*Pick a priority in place*, *Cancel an edit*, *Status in place follows the
same rules*, *Editing another member's item*, *A viewer opens the planner*
(no editable cell).

## Task 7 — Entry rows at the top and the bottom

**Repo:** software-factory-view. **Depends on:** Task 6.
**Sub-issue:** #260. **Done:** implemented on `factory/260-entry-rows`.

Add the two blank entry rows that add an item by typing:

- Members, admins and owners see one blank entry row above the header and
  one below the last row of the page. Viewers see neither.
- Typing a title in either row and pressing Enter creates an item with that
  title, Kind Idea, Priority Medium, Status New, the signed-in person as
  reporter, today's date and the next planner number. On an area tab the
  item takes that area; on the All tab it has no area.
- The new row stays where it was typed, at the top or the bottom, until the
  page reloads, when it sorts with the rest. A fresh blank entry row appears
  in its place.
- Esc clears the entry row and creates nothing. Enter with no title creates
  nothing.
- A refused create (for example, a title the list rejects) leaves the typed
  text in the row and says why.

**Spec scenarios served:** *Add from the top*, *Add from the bottom*, *New
row takes the open area tab*, *Escape discards*, *Empty title is not saved*,
*Viewers see no entry rows*.

## Task 8 — Phone grid: four columns, tap opens the panel

**Repo:** software-factory-view. **Depends on:** Task 5, Task 7.
**Sub-issue:** #261. **Done:** implemented on `factory/261-phone-grid`.

Narrow the grid for screens under 1024px:

- The grid shows only No, Reported issue, Priority and Status, and does not
  scroll sideways on a 360px screen.
- Tapping a row opens the item's side panel instead of editing a cell in
  place. The panel is where Kind, Priority, Status, comments and the
  actions are changed on a phone.
- The area tabs, the filters and the page controls stay usable at that
  width. The entry rows are not shown; adding an item on a phone is outside
  this epic.
- Above 1024px nothing changes.

**Spec scenarios served:** *Open on a phone*.

## Scenario coverage

| Requirement | Scenario | Tasks |
|---|---|---|
| Column filters | Filter by picked values | 1, 5 |
| Column filters | Filter by date range | 1, 5 |
| Column filters | Text search | 2, 5 |
| Column filters | Closed hidden by default | 1, 5 |
| Column filters | Shared address respects the receiver's organisation | 1, 5 |
| Pages | More than one page | 1, 4 |
| Pages | Filters reset the page | 5 |
| Entry rows at the top and the bottom | Add from the top | 7 |
| Entry rows at the top and the bottom | Add from the bottom | 7 |
| Entry rows at the top and the bottom | New row takes the open area tab | 7 |
| Entry rows at the top and the bottom | Escape discards | 7 |
| Entry rows at the top and the bottom | Empty title is not saved | 7 |
| Entry rows at the top and the bottom | Viewers see no entry rows | 7 |
| Phone grid | Open on a phone | 8 |
| Planner page lists the team's items | A member opens the planner | 4 |
| Planner page lists the team's items | Area tabs | 1, 4 |
| Planner page lists the team's items | A viewer opens the planner | 1, 4, 6, 7 |
| Planner page lists the team's items | Another organisation's items stay hidden | 1 |
| Planner page lists the team's items | Navigation link | 4 |
| Members add and edit items | Edit a title in place | 6 |
| Members add and edit items | Title is required | 6 |
| Members add and edit items | Pick a priority in place | 6 |
| Members add and edit items | Cancel an edit | 6 |
| Members add and edit items | Status in place follows the same rules | 6 |
| Members add and edit items | Editing another member's item | 6 |
| Members add and edit items | Move an item to another area | 4 |
| Dated comment log | Comments cell | 4 |
| Dated comment log | Open the log | 4 |
| Dated comment log | Add a comment | 4 |
| Dated comment log | Empty comment | 4 |
| One-time CSV import of the planning sheet | Admin imports a sheet tab | 3 |
| One-time CSV import of the planning sheet | Sheet values are mapped | 3 |
| One-time CSV import of the planning sheet | Done rows | 3 |
| One-time CSV import of the planning sheet | Sl No header | 3 |
| One-time CSV import of the planning sheet | Next Steps column | 3 |
| One-time CSV import of the planning sheet | Unknown status | 3 |
| One-time CSV import of the planning sheet | Comments cell becomes the log | 3 |
| One-time CSV import of the planning sheet | Unreadable rows are reported | 3 |
| One-time CSV import of the planning sheet | Missing title column | 3 |
| One-time CSV import of the planning sheet | Existing items are kept | 3 |
| One-time CSV import of the planning sheet | Member tries to import | 3 |
| One-time CSV import of the planning sheet | Imported rows appear in the grid | 3, 4 |

Every scenario in `specs/compass-planner/spec.md` has at least one task.
