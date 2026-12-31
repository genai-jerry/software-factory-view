## Why
The team plans in a spreadsheet, and the Planner's grouped list, add form and sort tabs make the same work slower. The Planner becomes one grid in the sheet's column order, editable in place, with filters and pages.

## What Changes
- The Planner page becomes a single grid in the sheet's column order: No, Reported issue, Kind, Reported by, Reported, Priority, Status, Comments.
- **BREAKING** Grouping by project and area, the sort tabs, the status select and the Add item form are removed. Areas become tabs across the top, with an All tab when a project has more than one area.
- Members and admins edit cells in place: title as text, Kind, Priority and Status as pickers. Enter saves, Esc cancels. Viewers see the grid read-only.
- A blank entry row sits above the header and another below the last row. Typing in either adds an item. The new row stays where it was typed until the page reloads.
- Column headers filter: pick values for Kind, Priority, Status, Reported by and Area, a date range for Reported, and text search over Reported issue and Comments. Filters, page and area tab live in the page address.
- The grid shows 50 rows a page, newest reported first by default, with page controls under the grid.
- The Comments cell shows the latest dated line and a count of further lines. Clicking it opens the existing side panel with the log, comment box, Shape this, Investigate this and admin Delete.
- Under 1024px the grid shows No, Reported issue, Priority and Status only, and a tap on a row opens the side panel instead of editing in place.
- The planner list returns a page of flat rows with filters applied and a total count, instead of groups.
- The sheet import reads the status Done as Closed, reads the `Sl No` header as the sheet number, and does not store a Next Steps column.

## Capabilities
### New Capabilities
- None

### Modified Capabilities
- `compass-planner`: the Planner page lists, edits and adds items as one spreadsheet-like grid with filters and pages. Its current spec lives in `openspec/changes/210-compass-planner/specs/compass-planner/spec.md`; the repo has no `openspec/specs/` folder yet, so this change's delta is written against that file.

## Impact
- Affected repositories: genai-jerry/software-factory-view only.
- Web: the Planner page (`apps/web/src/pages/Planner.tsx`) is rebuilt as the grid. The side panel, comment log, Shape this, Investigate this, status control and delete are kept and opened from the Comments cell.
- API: the planner list (`apps/api/src/routes/planner.ts`) accepts page, filter and search parameters and returns a flat page of rows with a total count. Item create, update, comment, status and delete routes keep their behaviour. The CSV import (`apps/api/src/planner-csv.ts`) maps Done to Closed and `Sl No` to the sheet number.
- Data: no schema change. Existing items and comments are shown as they are.

## Data and privacy
- No new personal data is stored. The grid shows the same names, dates and comments the Planner already shows, to the same people.
- Filters and search terms go into the page address. A shared address shows only what the receiver's own role already lets them see.
- Each organisation still sees only its own items; the list's new filters run inside that same limit.

## Non-goals
- No Next Steps column, and no import of that sheet column.
- No new Done status. Done imports as Closed.
- No change to how status follows linked work, to Shape this or Investigate this, or to who may delete or import.
- No bulk edit, drag reordering or column reordering.
- No change to the project picker at the top of Compass.

## Attachments
- Image 1 shows the team's planning sheet: columns Sl No, Reported Issue, Next Steps, Reported By, Reported Date, Priority, Status and Comments, with a filter arrow on each header and an "Add 1000 more rows at the bottom" control. I took the column order, the filter on each header, and the `Sl No` header name for the import from it.
- Image 2 shows today's Planner page: an Add item button, Import from sheet, a Status select set to Open and sort tabs for Priority, Status and Reported date. These are the controls the grid replaces.

## Interpretations taken
1. "As close to a simple excel file" means one grid in the sheet's column order, with areas as tabs like sheet tabs, not a second copy of the sheet.
2. A page holds 50 rows, and the default order is newest reported first.
3. Filters sit on each column header, like a spreadsheet's filter arrows, and replace today's status select and sort tabs.
4. Closed items stay hidden until a person picks Closed in the Status filter, as today.
5. Filters, page number and area tab are kept in the page address, so a filtered view can be shared.
6. The top and bottom entry rows behave the same. A row added at one stays there until the page reloads, then sorts normally.
7. A new row gets Kind Idea, Priority Medium, Status New, the signed-in person as reporter, today's date and the next planner number.
8. A row added on an area tab goes into that area; a row added on the All tab has no area.
9. Viewers see exactly the same grid, read-only, with no entry rows.
10. The Comments cell shows the newest dated line and "+N" for the rest; all comment actions stay in the side panel.
11. Under 1024px the grid shows four columns, and a tap on a row opens the side panel, where editing happens.
12. The sheet's Done status imports as Closed, and its Next Steps column is dropped. These answer the issue's two open questions with their stated defaults.
13. The import reads the sheet's `Sl No` header as the sheet number, as well as `I No`, because the attached sheet uses `Sl No`.
14. The project and area of an item can still be changed in the side panel, since the grid has no Project or Area column.
