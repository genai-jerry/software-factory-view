## Why

The team tracks fixes, ideas and queries in a Google Sheet ("BeaconImprovement (Ideas/Reqts/Bugs)") because Compass has no team-visible backlog with priority, status and comments. Shape and Investigate conversations are private to one person, so nobody can see the team's backlog or follow an item from "reported" to "closed" in one place. Bringing that sheet into Compass lets anyone shape or investigate an item in place and lets the team follow its status.

## What Changes

- Add a **Planner** page, reachable from the main navigation beside Shape and Investigate, listing the organisation's planner items grouped by project, then by area.
- Add **planner items** stored in Compass's own database with title, kind (idea, bug, query), reported by, reported date, priority, status, project, area and a dated comment log.
- Add **"Shape this"** (ideas and queries) and **"Investigate this"** (bugs) on an item. Each starts a new conversation in that lane, linked to the item.
- Link the issue opened from a linked conversation back to the item, and move the item's status from that issue.
- Add a one-time **CSV import** of the sheet, for admins and owners.
- Members add, edit, comment and change status; only admins and owners delete or import; viewers read only.

## Capabilities

### New Capabilities

- `compass-planner`: team-visible planner items with a status lifecycle, linked Shape and Investigate conversations, and a CSV import of the planning sheet.

### Modified Capabilities

- None. There is no `openspec/specs/` baseline in this repo yet; the Shape page's new link to its planner item is specified inside `compass-planner`.

## Impact

- **Affected repositories:** genai-jerry/software-factory-view only (database package, API, web app).
- **Database:** new console-native tables for planner items and planner comments; a Shape conversation gains an optional link to one planner item. No GitHub projection table changes.
- **API:** new planner routes for list, create, edit, comment, status change, delete and import, scoped to the person's organisation with the existing owner, admin, member and viewer roles. Starting a Shape or Investigate conversation accepts a planner item; opening it as work updates the item.
- **Web:** new Planner page and navigation link; the Shape and Investigate pages show and link the originating item.
- **GitHub:** no change. An item becomes a GitHub issue only when its linked conversation is opened as work, as today.

## Non-goals

- Storing planner items as GitHub issues.
- Access by email domain; access stays GitHub-affiliation based.
- Ongoing two-way sync with the Google Sheet; the import is one-time per uploaded file.
- Changing the privacy of Shape and Investigate conversations, existing or new.
- Attaching an existing Shape or Investigate conversation to an item (see Interpretation 8).
- Reading the Google Sheet directly through a Google sign-in; the admin uploads a CSV export.

## Data and privacy

- Planner items and comments are organisation data, visible to every signed-in member and viewer of that organisation and to no other organisation.
- "Reported by" on imported rows is free text from the sheet (for example "Internal", "Uability"); no new personal data is collected.
- The CSV upload is parsed and discarded; only the rows that become items are kept.
- Imported comments can carry links (for example to Compass work pages); they are stored as text and shown as links, never fetched.

## Attachments

- `115379.jpg`: a phone screenshot of the "BeaconImprovement (Ideas/Reqts/Bugs)" sheet. It shows the columns `I No`, `Reported Issue`, `Reported By`, `Reported Date`, `Priority`, `Status` and `Comments`; tabs named Main, Uability_Not…, Queries, CallingRules and AI Calling D…; dates like `16-Nov-2026`; statuses `Closed` and `InProgress`; and several dated comments in one cell. I took the import's column mapping, date format, status mapping and the tab-to-area reading from it (Interpretations 2, 6 and 7). It also answers open question 1 on the issue.

## Interpretations taken

1. Statuses move automatically like this: New when created, Shaping when a linked conversation starts, In progress when an issue is opened from it, Needs confirmation when that issue closes, and Closed only by hand.
2. Items are grouped by Compass project, then by a free-text area; the sheet's tabs (Main, Queries, CallingRules and others) become areas, not projects.
3. Any member can add, edit, comment and change status on any item, not only their own.
4. "Reported by" is the signed-in person when an item is added in Compass, and the sheet's free-text name when it is imported.
5. Priority has four fixed values: Urgent, High, Medium, Low.
6. The import reads one CSV file per sheet tab; the admin picks the project, the area (the tab name), and the kind to use when the file has no kind column.
7. The import maps the sheet's columns by header name: `Reported Issue` is the title, `Reported By`, `Reported Date`, `Priority` and `Status` keep their meaning, `I No` is kept as the sheet number, and the `Comments` cell becomes the item's comment log.
8. Only a conversation started from an item is linked to it; attaching an existing conversation later is left out of this change.
9. A conversation started from an item stays private to its author, like today; the item shows everyone that a conversation is linked and who started it.
10. One item has at most one linked conversation at a time; starting another from the same item replaces the link and keeps the old conversation unchanged.
11. "Shape this" and "Investigate this" ask for the repository, as starting a conversation does today, and suggest a repository of the item's project.
12. Sheet status `InProgress` imports as In progress and `Closed` as Closed; any other or empty status imports as New, and the import report says so.
13. Importing the same file twice adds the rows twice; the import never updates or removes an existing item.
14. Closed items leave the default list view, and a filter shows them again.
