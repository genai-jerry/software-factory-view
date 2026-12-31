## ADDED Requirements

### Requirement: Column filters
Each column header of the Planner grid SHALL offer a filter, and the active filters MUST be kept in the page address.

#### Scenario: Filter by picked values
- **WHEN** a member opens the Status header filter and picks "In progress" and "Needs confirmation"
- **THEN** only items with one of those statuses are listed
- **AND** the page address carries the filter, so the same view opens from the shared address

#### Scenario: Filter by date range
- **WHEN** a member sets the Reported filter to 1 Dec 2026 to 15 Dec 2026
- **THEN** only items reported in that range are listed

#### Scenario: Text search
- **WHEN** a member types "WhatsApp" in the search box
- **THEN** only items whose Reported issue or any comment contains "WhatsApp" are listed

#### Scenario: Closed hidden by default
- **WHEN** a member opens the Planner with no filter set
- **THEN** items with status Closed are not listed
- **AND** picking Closed in the Status filter lists them

#### Scenario: Shared address respects the receiver's organisation
- **WHEN** a member of another organisation opens a shared filtered Planner address
- **THEN** no item of the sender's organisation is listed

### Requirement: Pages
The Planner grid SHALL show 50 items a page, newest reported first by default, with page controls under the grid.

#### Scenario: More than one page
- **WHEN** an area has 120 items matching the filters
- **THEN** the grid shows the first 50, newest first, and the controls show three pages
- **AND** choosing page 2 shows the next 50 and puts the page number in the address

#### Scenario: Filters reset the page
- **WHEN** a member on page 3 changes a filter
- **THEN** the grid returns to page 1 of the filtered items

### Requirement: Entry rows at the top and the bottom
The Planner grid SHALL show a blank entry row above the header and one below the last row to members and admins, and typing a title in either and pressing Enter MUST add an item.

#### Scenario: Add from the top
- **WHEN** a member types a title in the top entry row and presses Enter
- **THEN** an item is created with that title, Kind Idea, Priority Medium, Status New, reported by that member today, and the next number
- **AND** the row stays at the top of the grid until the page reloads
- **AND** a fresh blank entry row appears above it

#### Scenario: Add from the bottom
- **WHEN** a member types a title in the bottom entry row and presses Enter
- **THEN** the item is created the same way and stays at the bottom until the page reloads

#### Scenario: New row takes the open area tab
- **WHEN** a member adds a row while the Usability tab is open
- **THEN** the item's area is Usability
- **AND** a row added on the All tab has no area

#### Scenario: Escape discards
- **WHEN** a member types in an entry row and presses Esc
- **THEN** no item is created and the row is blank again

#### Scenario: Empty title is not saved
- **WHEN** a member presses Enter in an entry row with no title
- **THEN** no item is created

#### Scenario: Viewers see no entry rows
- **WHEN** a viewer opens the Planner
- **THEN** no entry row is shown

### Requirement: Phone grid
Under 1024px the Planner grid SHALL show only No, Reported issue, Priority and Status, and a tap on a row MUST open the item's side panel.

#### Scenario: Open on a phone
- **WHEN** a member opens the Planner on a 360px screen
- **THEN** the grid shows four columns and does not scroll sideways
- **AND** tapping a row opens the side panel, where Kind, Priority, Status, comments and actions can be changed

## MODIFIED Requirements

### Requirement: Planner page lists the team's items
The Planner page SHALL show the organisation's planner items to any signed-in member or viewer as one grid with the columns No, Reported issue, Kind, Reported by, Reported, Priority, Status and Comments, with an area tab for each area and an All tab when there is more than one. Items of another organisation MUST NOT be shown.

#### Scenario: A member opens the planner
- **WHEN** a member of the organisation opens the Planner page
- **THEN** they see the open items of the first area tab as rows in the sheet's column order
- **AND** items added by other members are included

#### Scenario: Area tabs
- **WHEN** the organisation has items in the areas Main, Usability and Queries
- **THEN** tabs named All, Main, Usability and Queries appear above the grid, each with its open count
- **AND** choosing a tab lists only that area's items and keeps the choice in the page address

#### Scenario: A viewer opens the planner
- **WHEN** a person with the viewer role opens the Planner page
- **THEN** they see the same grid with no editable cell, entry row, comment, status, shape, investigate or delete control
- **AND** a write request from them is refused

#### Scenario: Another organisation's items stay hidden
- **WHEN** a member of one organisation lists or opens planner items
- **THEN** no item of another organisation is returned

#### Scenario: Navigation link
- **WHEN** a signed-in person opens the main navigation
- **THEN** a Planner link sits beside Shape and Investigate and opens the Planner page

### Requirement: Members add and edit items
Members, admins and owners SHALL change an item's title, Kind, Priority and Status in the grid cell itself, with Enter saving and Esc cancelling, and SHALL change its project and area in the item's side panel.

#### Scenario: Edit a title in place
- **WHEN** a member clicks a Reported issue cell, changes the text and presses Enter
- **THEN** the item's title is saved and the cell shows the new text
- **AND** the change appears for other members on their next load

#### Scenario: Title is required
- **WHEN** a member clears a Reported issue cell and presses Enter
- **THEN** the title is not saved and the cell shows its previous value
- **AND** the member is told the title is required

#### Scenario: Pick a priority in place
- **WHEN** a member clicks a Priority cell and picks High
- **THEN** the item's priority is saved at once

#### Scenario: Cancel an edit
- **WHEN** a member edits a cell and presses Esc
- **THEN** the cell shows its previous value and nothing is saved

#### Scenario: Status in place follows the same rules
- **WHEN** a member picks a status in a Status cell
- **THEN** the item's status changes with the same rules and log entry as the status control had before

#### Scenario: Editing another member's item
- **WHEN** a member changes the priority of an item reported by someone else
- **THEN** the change is saved and shown to everyone

#### Scenario: Move an item to another area
- **WHEN** a member changes an item's area in the side panel
- **THEN** the item is listed under the new area's tab

### Requirement: Dated comment log
Each item SHALL keep a dated comment log, shown in the grid's Comments cell as the latest dated line with a count of the rest, and in full in the item's side panel, oldest first, each comment with its author and date.

#### Scenario: Comments cell
- **WHEN** an item has three comments
- **THEN** its Comments cell shows the newest comment's date and text and "+2"

#### Scenario: Open the log
- **WHEN** a member clicks an item's Comments cell
- **THEN** the side panel opens with the full log oldest first, a comment box, Shape this, Investigate this and, for an admin, Delete

#### Scenario: Add a comment
- **WHEN** a member writes a comment in the panel and saves it
- **THEN** the comment is added with today's date and the member's name
- **AND** the Comments cell shows it as the latest line

#### Scenario: Empty comment
- **WHEN** a member sends an empty comment
- **THEN** no comment is added

### Requirement: One-time CSV import of the planning sheet
An admin or owner SHALL be able to upload one CSV file exported from one tab of the planning sheet, choosing the project, the area and the kind for rows that carry no kind. The import SHALL map columns by header name, ignoring case and spacing: `Reported Issue` to title, `Reported By` to reported by, `Reported Date` to reported date, `Priority`, `Status`, `Comments` to the comment log, `I No` or `Sl No` to the sheet number, and `Kind` when present. It MUST read the sheet status Done as Closed, MUST NOT store a Next Steps column, and MUST NOT update or remove any existing item.

#### Scenario: Admin imports a sheet tab
- **WHEN** an admin uploads a CSV of the sheet's "Main" tab, choosing a project, area "Main" and kind "bug"
- **THEN** each readable row becomes a planner item with its title, kind, reported by, reported date, priority, status, sheet number and comments
- **AND** the admin sees how many items were added

#### Scenario: Sheet values are mapped
- **WHEN** a row has Reported Date "16-Nov-2026", Priority "High" and Status "InProgress"
- **THEN** the item has reported date 16 November 2026, priority "High" and status "In progress"

#### Scenario: Done rows
- **WHEN** an admin imports a tab with rows whose Status is Done
- **THEN** those rows are created with status Closed
- **AND** the import report notes that Done was read as Closed

#### Scenario: Sl No header
- **WHEN** the imported tab's number column is headed "Sl No"
- **THEN** each item keeps that row's number as its sheet number

#### Scenario: Next Steps column
- **WHEN** the imported tab has a Next Steps column
- **THEN** the import succeeds and that column is not stored

#### Scenario: Unknown status
- **WHEN** a row's status is empty or not one of the planner's statuses or Done
- **THEN** the item is added with status "New"
- **AND** the import report lists the row with the status it could not read

#### Scenario: Comments cell becomes the log
- **WHEN** a row's Comments cell holds several lines such as "16-Nov: …" and "17-Nov: …"
- **THEN** the item's comment log holds those lines, attributed to the import and kept in their order

#### Scenario: Unreadable rows are reported
- **WHEN** a row has no title or an unreadable date
- **THEN** that row is not added
- **AND** the import report lists its row number and the reason

#### Scenario: Missing title column
- **WHEN** the uploaded file has no `Reported Issue` column
- **THEN** nothing is imported and the admin is told which column is missing

#### Scenario: Existing items are kept
- **WHEN** an admin imports a file into an organisation that already has planner items
- **THEN** every existing item is unchanged and the imported rows are added beside them

#### Scenario: Member tries to import
- **WHEN** a member who is not an admin or owner sends an import request
- **THEN** the request is refused and no item is added

#### Scenario: Imported rows appear in the grid
- **WHEN** the import finishes
- **THEN** the rows appear in the area's tab in the grid with their sheet numbers, comments and dates
