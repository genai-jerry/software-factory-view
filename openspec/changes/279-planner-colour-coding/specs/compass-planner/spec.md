## ADDED Requirements

### Requirement: Status dot beside the status word
The Planner grid's Status cell SHALL show a small dot beside the status word, in the colour set for that status and theme, and the word MUST always stay visible.

| Status | Look | Dark theme | Light theme |
|---|---|---|---|
| New | hollow grey dot, dimmed word | `#8a98a5` | `#6b7783` |
| Shaping, Investigating | purple dot | `#a98bd6` | `#6f4fa3` |
| In progress | blue dot | `#5b9bdc` | `#2c6cab` |
| Needs confirmation | gold dot and word in a soft filled label | `#e8c66a` on `#3a2f16` | `#6d5108` on `#fbedc4` |
| Closed | green dot, whole row dimmed | `#5fbf88` | `#1e7a44` |

#### Scenario: Each status has its look in the dark theme
- **WHEN** a member opens the Planner in the dark theme with items in each status
- **THEN** each Status cell shows the dot colour and look listed for its status in the dark theme
- **AND** the status word is shown beside the dot

#### Scenario: Each status has its look in the light theme
- **WHEN** a member opens the Planner in the light theme with items in each status
- **THEN** each Status cell shows the dot colour and look listed for its status in the light theme

#### Scenario: Needs confirmation is the only filled label
- **WHEN** the grid shows items in every status
- **THEN** only Needs confirmation items show their status in a filled label

#### Scenario: A closed row is dimmed
- **WHEN** the Status filter includes Closed and a closed item is shown
- **THEN** the whole row is dimmed and its dot is green

#### Scenario: Text keeps its contrast
- **WHEN** any status word, waiting text or key label is shown in either theme
- **THEN** its text has a contrast of at least 4.5:1 against its background

#### Scenario: Status can still be changed in the cell
- **WHEN** a member picks a new status in a row's Status cell
- **THEN** the status is saved as before
- **AND** the dot and look change to those of the new status

### Requirement: Time-waiting line for New items
A Planner row whose status is New SHALL show a 3px line on its left edge and a waiting text under its Reported date when it has waited 7 days or more. Days waiting count whole calendar days from the Reported date to today, in the viewer's time zone. Rows in any other status MUST NOT show the line or the text.

| Days waiting | Line, dark | Line, light | Text, dark | Text, light |
|---|---|---|---|---|
| under 7 | none | none | none | none |
| 7 to 29 | `#6b5443` | `#dcc3ae` | `#b8a08c` | `#77604d` |
| 30 to 89 | `#b8713f` | `#cc8a58` | `#dba273` | `#8f4d1a` |
| 90 or more | `#e8743b` | `#b2481a` | `#f59a6c` | `#9c3a0e` |

#### Scenario: Six days shows nothing
- **WHEN** a New item was reported 6 days ago
- **THEN** its row has no left line and no waiting text

#### Scenario: Seven days starts the first band
- **WHEN** a New item was reported 7 days ago
- **THEN** its row shows the 7 to 29 days line colour
- **AND** the text "1 week waiting" under the Reported date

#### Scenario: Twenty-nine days stays in the first band
- **WHEN** a New item was reported 29 days ago
- **THEN** its row shows the 7 to 29 days line colour
- **AND** the text "4 weeks waiting"

#### Scenario: Thirty days starts the second band
- **WHEN** a New item was reported 30 days ago
- **THEN** its row shows the 30 to 89 days line colour
- **AND** the text "4 weeks waiting"

#### Scenario: Eighty-nine days stays in the second band
- **WHEN** a New item was reported 89 days ago
- **THEN** its row shows the 30 to 89 days line colour
- **AND** the text "12 weeks waiting"

#### Scenario: Ninety days starts the third band, in months
- **WHEN** a New item was reported 90 days ago
- **THEN** its row shows the 90 days or more line colour
- **AND** the text "3 months waiting"

#### Scenario: Other statuses never show the wait
- **WHEN** an item reported 120 days ago has status Shaping, Investigating, In progress, Needs confirmation or Closed
- **THEN** its row shows no left line and no waiting text

#### Scenario: Leaving and returning to New
- **WHEN** a member changes a New item that has waited 40 days to In progress
- **THEN** the left line and the waiting text go away
- **AND** when the member changes it back to New, the line and the text come back in the 30 to 89 days band

### Requirement: Key for the waiting line
The Planner SHALL show a small key at the right end of the area tabs line: the words "Not started for", then the three line colours labelled "1 to 4 weeks", "1 to 3 months" and "Over 3 months".

#### Scenario: Key on a laptop
- **WHEN** a member opens the Planner on a laptop-size screen
- **THEN** the key shows at the right end of the area tabs line with the three colours and labels

#### Scenario: Key on a phone
- **WHEN** a member opens the Planner on a 360px screen
- **THEN** the key is shown and the page does not scroll sideways

### Requirement: Colour coding keeps the grid's layout
The colour coding MUST NOT change row height, table width or the grid's behaviour, and on a phone it SHALL show in the rows and the side panel.

#### Scenario: Rows and width stay the same
- **WHEN** the grid shows New items with waiting text and items in every status
- **THEN** every row has the same height
- **AND** the table is no wider than without the colour coding

#### Scenario: Status stays in view on a laptop
- **WHEN** a member hides the left menu on a laptop-size screen
- **THEN** the Status column stays in view without scrolling sideways

#### Scenario: Grid behaviour is unchanged
- **WHEN** a member filters, sorts, pages or adds a row
- **THEN** each works as before the colour coding

#### Scenario: Phone rows and side panel
- **WHEN** a member opens the Planner on a 360px screen and a New item has waited 20 days
- **THEN** its row shows the left line and the status dot
- **AND** opening its side panel shows "2 weeks waiting"
- **AND** the page does not scroll sideways
