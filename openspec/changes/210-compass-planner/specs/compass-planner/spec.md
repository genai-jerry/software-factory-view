## Purpose

Gives the team one visible place in Compass to plan and track ideas, bugs and queries from report to closure, replacing the shared spreadsheet.

## ADDED Requirements

### Requirement: Planner page lists the team's items
The Planner page SHALL show every planner item of the organisation to any signed-in member or viewer of it, grouped by project and then by area, and sortable by priority, status and reported date. Items of another organisation MUST NOT be shown.

#### Scenario: A member opens the planner
- **WHEN** a member of the organisation opens the Planner page
- **THEN** they see the open items grouped by project and area, each with title, kind, reported by, reported date, priority and status
- **AND** items added by other members are included

#### Scenario: A viewer opens the planner
- **WHEN** a person with the viewer role opens the Planner page
- **THEN** they see the items but no add, edit, comment, status, shape or investigate controls
- **AND** a write request from them is refused

#### Scenario: Another organisation's items stay hidden
- **WHEN** a member of one organisation lists or opens planner items
- **THEN** no item of another organisation is returned

#### Scenario: Closed items are filtered out by default
- **WHEN** a member opens the Planner page without a status filter
- **THEN** items with status "Closed" are not listed
- **AND** choosing the "Closed" filter lists them

#### Scenario: Navigation link
- **WHEN** a signed-in person opens the main navigation
- **THEN** a Planner link sits beside Shape and Investigate and opens the Planner page

### Requirement: Members add and edit items
Any member, admin or owner SHALL be able to add a planner item with a title, kind (idea, bug or query), priority (Urgent, High, Medium or Low), an optional project and an optional free-text area, and to edit those fields on any item of the organisation.

#### Scenario: Adding a bug
- **WHEN** a member adds an item with kind "bug" and priority "High"
- **THEN** the item appears in the list with status "New", reported by the member and today's reported date

#### Scenario: Title is required
- **WHEN** a member adds an item with an empty title
- **THEN** the item is not saved and the member is told the title is required

#### Scenario: Editing another member's item
- **WHEN** a member changes the priority of an item reported by someone else
- **THEN** the change is saved and shown to everyone

### Requirement: Dated comment log
Each planner item SHALL carry a comment log where members, admins and owners add comments, each shown with its author and date, oldest first.

#### Scenario: Adding a comment
- **WHEN** a member writes a comment on an item
- **THEN** the comment appears under the item with the member's name and the date
- **AND** other members see it on their next view

#### Scenario: Empty comment
- **WHEN** a member sends an empty comment
- **THEN** no comment is added

### Requirement: Shape or investigate from an item
A planner item SHALL offer "Shape this" when its kind is idea or query and "Investigate this" when its kind is bug. Each SHALL start a new conversation in that lane, in a repository the person picks, linked to the item and starting from the item's title and comments. An item SHALL have at most one linked conversation at a time.

#### Scenario: Shaping an idea
- **WHEN** a member presses "Shape this" on an idea and picks a repository
- **THEN** a Shape conversation opens with the item's title and comments as its starting context
- **AND** the item shows that a conversation is linked, who started it, and its status becomes "Shaping"

#### Scenario: Investigating a bug
- **WHEN** a member presses "Investigate this" on a bug and picks a repository
- **THEN** an Investigate conversation opens linked to the item
- **AND** the item's status becomes "Shaping"

#### Scenario: The repository picker suggests the item's project
- **WHEN** a member presses "Shape this" on an item that belongs to a project
- **THEN** the repository picker offers the repositories of that project first

#### Scenario: The conversation stays private
- **WHEN** a member other than the conversation's author opens the item
- **THEN** they see that a conversation is linked and who started it
- **AND** they cannot read the conversation's messages

#### Scenario: Starting a second conversation
- **WHEN** a member presses "Shape this" on an item that already has a linked conversation
- **THEN** the member is told a conversation is already linked and by whom
- **AND** on confirming, the new conversation becomes the linked one and the old conversation is left unchanged

#### Scenario: The conversation links back
- **WHEN** the author opens a conversation started from a planner item
- **THEN** the Shape or Investigate page shows the item's title as a link to the item

### Requirement: Status follows the linked work
A planner item's status MUST move automatically: to "Shaping" when a linked conversation starts, to "In progress" when that conversation is opened as work, and to "Needs confirmation" when the issue it opened is closed. The status MUST also be changeable by hand at any time to New, Shaping, In progress, Needs confirmation or Closed. Only a person sets "Closed".

#### Scenario: Opened as work
- **WHEN** the linked conversation is opened as work and an issue is created
- **THEN** the item shows a link to the issue and its status becomes "In progress"
- **AND** the issue body links back to the planner item

#### Scenario: Issue closes
- **WHEN** the linked issue is closed on GitHub
- **THEN** the item's status becomes "Needs confirmation"

#### Scenario: Closing by hand
- **WHEN** a member sets an item in "Needs confirmation" to "Closed"
- **THEN** the item shows "Closed" and leaves the default list view

#### Scenario: Manual override
- **WHEN** a member sets a status by hand on any item
- **THEN** that status is kept until the next automatic move or manual change

#### Scenario: Status changes are logged
- **WHEN** an item's status changes, by hand or automatically
- **THEN** the item's comment log records the change, its date, and the person or the linked work that caused it

### Requirement: Admin-only delete and import
Only admins and owners SHALL delete planner items or run the CSV import. Members and viewers MUST be refused both.

#### Scenario: Member tries to delete
- **WHEN** a member who is not an admin or owner opens an item
- **THEN** no delete control is offered
- **AND** a delete request from them is refused

#### Scenario: Admin deletes an item
- **WHEN** an admin deletes an item
- **THEN** the item and its comments leave the planner for everyone
- **AND** any conversation or issue linked to it is left unchanged

### Requirement: One-time CSV import of the planning sheet
An admin or owner SHALL be able to upload one CSV file exported from one tab of the planning sheet, choosing the project, the area and the kind for rows that carry no kind. The import SHALL map columns by header name, ignoring case and spacing: `Reported Issue` to title, `Reported By` to reported by, `Reported Date` to reported date, `Priority`, `Status`, `Comments` to the comment log, `I No` to the sheet number, and `Kind` when present. It MUST NOT update or remove any existing item.

#### Scenario: Admin imports a sheet tab
- **WHEN** an admin uploads a CSV of the sheet's "Main" tab, choosing a project, area "Main" and kind "bug"
- **THEN** each readable row becomes a planner item with its title, kind, reported by, reported date, priority, status, sheet number and comments
- **AND** the admin sees how many items were added

#### Scenario: Sheet values are mapped
- **WHEN** a row has Reported Date "16-Nov-2026", Priority "High" and Status "InProgress"
- **THEN** the item has reported date 16 November 2026, priority "High" and status "In progress"

#### Scenario: Unknown status
- **WHEN** a row's status is empty or not one of the planner's statuses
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
