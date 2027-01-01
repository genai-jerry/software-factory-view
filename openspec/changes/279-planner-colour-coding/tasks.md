# Tasks — Planner colour coding

Epic: genai-jerry/software-factory-view#279. One task is one pull request,
half a day or less. All tasks land in **software-factory-view** — this epic
touches no other repo. The epic's home branch is `factory/epic-279`, cut from
`main`: task branches cut from it and task PRs base on it. The whole epic
reaches `main` in one merge after the release to staging (GS), so no task
below has to leave the live Planner usable on its own, but each one must
leave the test suite green and the app building.

Order: the two pieces nothing on screen depends on land first and in
parallel — the waiting-time arithmetic as a tested helper, and the colours as
theme tokens. The status dot builds on the tokens; the waiting line and text
build on the tokens and the helper. The key lands last, with the check of the
whole page in both themes, because the key only makes sense once the lines it
explains are on the rows.

There is no schema or API change. The planner list already sends each row's
status and Reported date, and the side panel already shows the Reported date.

## Task order

| Lands | Task | Waits on |
|---|---|---|
| 1st | Time waiting: days, band and wording | — |
| 1st (parallel) | Theme tokens for the status dots and waiting colours | — |
| 2nd | Status dot beside the status word | Theme tokens for the status dots and waiting colours |
| 2nd (parallel) | Waiting line and text on New rows | Time waiting: days, band and wording · Theme tokens for the status dots and waiting colours |
| 3rd | Key on the area tabs line, and the screen check in both themes | Status dot beside the status word · Waiting line and text on New rows |

```mermaid
graph TD
  A[Time waiting: days, band and wording] --> D[Waiting line and text on New rows]
  B[Theme tokens for the status dots and waiting colours] --> C[Status dot beside the status word]
  B --> D
  C --> E[Key on the area tabs line, and the screen check in both themes]
  D --> E
```

## Task 1 — Time waiting: days, band and wording

**Repo:** software-factory-view. **Depends on:** nothing.
**Sub-issue:** #281.

- [x] Done: `apps/web/src/lib/planner-wait.ts`, tests in `planner-wait.test.ts`.

Add one shared web helper, beside the other Planner helpers in
`apps/web/src/lib/`, that turns an item's status and Reported date into what
a row shows:

- The days waited: whole calendar days from the Reported date to today, in
  the viewer's own time zone. A Reported date of today is 0 days.
- The band: none under 7 days; the first band from 7 to 29 days; the second
  from 30 to 89; the third from 90 days on.
- The wording: under 90 days, whole weeks rounded down — "1 week waiting" for
  7 to 13 days, "4 weeks waiting" for 28 to 34 days, "12 weeks waiting" for
  84 to 89 days. From 90 days, whole months of 30 days rounded down — "3
  months waiting" for 90 to 119 days. One week and one month are singular.
- Any status other than New — Shaping, Investigating, In progress, Needs
  confirmation, Closed — gives no band and no wording, whatever the date.
- The helper takes "today" as an argument, so tests and the grid agree on it.

Unit tests pin 6, 7, 13, 14, 29, 30, 89 and 90 days, today, and every
status. Nothing on screen changes in this task.

**Spec scenarios served:** *Six days shows nothing*, *Seven days starts the
first band*, *Twenty-nine days stays in the first band*, *Thirty days starts
the second band*, *Eighty-nine days stays in the second band*, *Ninety days
starts the third band, in months*, *Other statuses never show the wait* —
each the arithmetic half; the rendered half is Task 4.

## Task 2 — Theme tokens for the status dots and waiting colours

**Repo:** software-factory-view. **Depends on:** nothing.
**Sub-issue:** #282. **Done:** implemented on `factory/282-theme-tokens`.

Add the spec's colours as theme tokens at the top of `apps/web/src/styles.css`,
where the other tokens live: in the dark block, and in both light blocks (the
explicit toggle and the system default), so every component only ever uses a
token:

- The five status dot colours: New, Shaping and Investigating, In progress,
  Needs confirmation, Closed.
- The Needs confirmation label pair: the text colour on its fill.
- The three waiting line colours and the three waiting text colours, one pair
  per band.

The values are exactly the spec's two tables, per theme. The PR records the
contrast of each text colour (the Needs confirmation word on its fill, the
three waiting texts on the grid's row backgrounds) in both themes, and names
any pair under 4.5:1: the proposal says such a colour is put to the product
owner before it is changed, not changed by the factory. Nothing uses the
tokens yet, so nothing on screen changes.

A note for the design: the spec's New colour is the hollow dot's colour. The
"dimmed word" beside it is the existing dim text token, which already meets
4.5:1 on both themes, so no new text colour is needed for New.

**Spec scenarios served:** *Each status has its look in the dark theme* and
*Each status has its look in the light theme* (the colour values themselves),
*Text keeps its contrast*.

## Task 3 — Status dot beside the status word

**Repo:** software-factory-view. **Depends on:** Task 2.
**Sub-issue:** #283. **Done:** implemented on `factory/283-status-dot`.

Every Planner row's Status cell shows a small dot before the status word, in
the status's token colour from Task 2:

- New: a hollow grey dot and the word in dim text.
- Shaping and Investigating: a filled purple dot. Both words keep the one
  purple, since they are the one stored status.
- In progress: a filled blue dot.
- Needs confirmation: a gold dot and the word inside a soft filled label, in
  the label's text-on-fill pair. It is the only filled one.
- Closed: a green dot, and the whole row dimmed as it already is today.

The word always stays beside the dot, so colour is never the only signal.
The dot shows in the wide grid and in the four-column phone grid. For a
member the status is still changed in the cell as today, and the dot and look
follow the saved status. For a viewer the cell is read-only as today. Row
height and table width do not change.

Tests pin the dot for each status in both grids, that only Needs
confirmation is a filled label, and that picking a status in the cell saves
it and changes the dot.

**Spec scenarios served:** *Each status has its look in the dark theme*,
*Each status has its look in the light theme*, *Needs confirmation is the
only filled label*, *A closed row is dimmed*, *Status can still be changed in
the cell*, *Text keeps its contrast* (the status words), *Rows and width stay
the same*, *Status stays in view on a laptop*, *Grid behaviour is unchanged*,
*Phone rows and side panel* (the dot on a phone row).

## Task 4 — Waiting line and text on New rows

**Repo:** software-factory-view. **Depends on:** Task 1, Task 2.
**Sub-issue:** #284. **Done:** implemented on `factory/284-waiting-line`.

A Planner row whose status is New and has waited 7 days or more, by the Task
1 helper, shows the wait two ways, in the band's token colours from Task 2:

- A 3px line on the row's left edge, in the band's line colour.
- The wording ("2 weeks waiting", "4 months waiting") in small text under the
  Reported date, in the band's text colour, inside the same cell, so the row
  keeps its height.
- Rows in any other status show neither. When a member changes a New row to
  another status in the cell, the line and the text go away on the refreshed
  row; when they change it back to New, both come back in the row's band.
- The four-column phone grid has no Reported column, so it shows the line on
  the row only. The item's side panel shows the wording under its Reported
  date, on every screen size.
- Row height and table width do not change.

Tests pin a rendered row at 6, 7, 29, 30, 89 and 90 days, a 120-day row in
each other status, the change away from New and back, the phone row, and the
side panel text.

**Spec scenarios served:** *Six days shows nothing*, *Seven days starts the
first band*, *Twenty-nine days stays in the first band*, *Thirty days starts
the second band*, *Eighty-nine days stays in the second band*, *Ninety days
starts the third band, in months*, *Other statuses never show the wait*,
*Leaving and returning to New*, *Text keeps its contrast* (the waiting
text), *Rows and width stay the same*, *Status stays in view on a laptop*,
*Grid behaviour is unchanged*, *Phone rows and side panel* (the line on a
phone row, and the panel's wording).

## Task 5 — Key on the area tabs line, and the screen check in both themes

**Repo:** software-factory-view. **Depends on:** Task 3, Task 4.
**Sub-issue:** #285. **Done:** implemented on `factory/285-colour-key`.

A small key sits at the right end of the area tabs line: the words "Not
started for", then the three waiting line colours from Task 2, labelled "1 to
4 weeks", "1 to 3 months" and "Over 3 months", in text that meets 4.5:1. On a
phone the key wraps under the tabs, so the page never scrolls sideways.

This task also closes the epic on screen. With the dot, the line and the key
all in place, it checks and fixes where needed that:

- every row is one height and the table is no wider than before the epic;
- on a laptop-size screen with the left menu hidden, the Status column stays
  in view without scrolling sideways;
- filtering, sorting, paging and adding a row work as before;
- on a 360px screen nothing scrolls sideways.

The PR carries desktop and phone screenshots of the Planner in the dark and
the light theme, with rows in every status and New rows in every band, as the
issue asks. Tests pin the key's words and its three colours.

**Spec scenarios served:** *Key on a laptop*, *Key on a phone*, *Text keeps
its contrast* (the key labels), *Rows and width stay the same*, *Status stays
in view on a laptop*, *Grid behaviour is unchanged*, *Phone rows and side
panel* (no sideways scroll).

## Scenario coverage

Every scenario in `specs/compass-planner/spec.md` has at least one task.

| Scenario | Tasks |
|---|---|
| Each status has its look in the dark theme | Theme tokens · Status dot |
| Each status has its look in the light theme | Theme tokens · Status dot |
| Needs confirmation is the only filled label | Status dot |
| A closed row is dimmed | Status dot |
| Text keeps its contrast | Theme tokens · Status dot · Waiting line · Key |
| Status can still be changed in the cell | Status dot |
| Six days shows nothing | Time waiting · Waiting line |
| Seven days starts the first band | Time waiting · Waiting line |
| Twenty-nine days stays in the first band | Time waiting · Waiting line |
| Thirty days starts the second band | Time waiting · Waiting line |
| Eighty-nine days stays in the second band | Time waiting · Waiting line |
| Ninety days starts the third band, in months | Time waiting · Waiting line |
| Other statuses never show the wait | Time waiting · Waiting line |
| Leaving and returning to New | Waiting line |
| Key on a laptop | Key |
| Key on a phone | Key |
| Rows and width stay the same | Status dot · Waiting line · Key |
| Status stays in view on a laptop | Status dot · Waiting line · Key |
| Grid behaviour is unchanged | Status dot · Waiting line · Key |
| Phone rows and side panel | Status dot · Waiting line · Key |

## Out of this change

From the proposal's non-goals: no correction of imported Reported dates; no
change to status values or who may change them; no change to filtering,
sorting, paging, adding or editing; no filter or sort by time waiting; no
colour for Kind or Priority.
