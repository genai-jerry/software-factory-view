## Why
Every row in the Planner looks the same. To see what is being worked on, what waits for a person, and what has sat untouched for months, a person must read each Status and Reported cell. The list is long, so old issues get lost.

## What Changes
- The Status cell shows a small coloured dot beside the status word. The word always stays, so colour is never the only signal.
  - New: hollow grey dot, dimmed word.
  - Shaping and Investigating: purple dot.
  - In progress: blue dot.
  - Needs confirmation: gold dot and word in a soft filled label. It is the only filled one, because it waits on a person.
  - Closed: green dot, and the whole row is dimmed.
- A row whose status is New and that has waited 7 days or more gets a 3px line on its left edge. The colour of the line shows how long it has waited: 7 to 29 days, 30 to 89 days, or 90 days or more.
- The wait is also written in small text under the Reported date: "2 weeks waiting", "8 weeks waiting", and in months from 90 days ("4 months waiting").
- A small key sits at the right end of the area tabs line: "Not started for", then the three line colours with "1 to 4 weeks", "1 to 3 months" and "Over 3 months".
- On a phone, where there is no Reported column, rows show the left line and the status dot, and the issue's side panel shows the waiting text.
- The colours are the exact values in the issue, for the dark and the light theme. They are added as theme tokens at the top of the stylesheet (`apps/web/src/styles.css`).

## Capabilities
### New Capabilities
- None

### Modified Capabilities
- `compass-planner`: the Planner grid colours each row by status and by how long a New issue has waited. The repo has no `openspec/specs/` folder yet; this delta adds requirements to the capability written in `openspec/changes/210-compass-planner/` and `openspec/changes/252-planner-spreadsheet-grid/`.

## Impact
- Affected repositories: genai-jerry/software-factory-view only.
- Web: the Planner grid (`apps/web/src/pages/PlannerGrid.tsx`), its side panel, and the theme tokens in `apps/web/src/styles.css`.
- API and data: none expected. The planner list already sends each item's status and Reported date.

## Data and privacy
- No new data is stored or sent. The colours and the waiting text come from the status and Reported date each person can already see.

## Non-goals
- Correcting the Reported date of imported issues. Many carry the import day because the sheet had none; they start ageing from that day.
- Any change to the status values, how status follows linked work, or who may change it.
- Any change to filtering, sorting, paging, adding a row or in-place editing.
- A filter or sort by time waiting.
- Colour for Kind or Priority.

## Interpretations taken
1. Days waiting count whole calendar days from the Reported date to today, in the viewer's own time zone.
2. The bands are: under 7 days no line; 7 to 29 days the first colour; 30 to 89 days the second; 90 days or more the third.
3. From 7 to 89 days the waiting text is in whole weeks, rounded down, so 7 to 13 days reads "1 week waiting".
4. From 90 days the waiting text is in whole months of 30 days, rounded down, so 90 days reads "3 months waiting".
5. Only the status New shows the line and the text; Shaping, Investigating, In progress, Needs confirmation and Closed never do.
6. A Closed row is dimmed as a whole, but its Status cell can still be changed in place like any other row.
7. The waiting text in the side panel shows on every screen size, not only on a phone.
8. On a phone the key may wrap under the area tabs, so the page never scrolls sideways.
9. The colours are used exactly as the issue lists them. If a text colour fails 4.5:1 contrast, the factory asks you before changing it.

## Attachments
- No images were attached. The issue's HTML mockup shows the dark theme: a dot before each status word, a filled gold label for Needs confirmation, a left line on old New rows, and the waiting text under the Reported date. I took the layout from it.
