# Design — Planner colour coding

Epic: genai-jerry/software-factory-view#279. One repo: software-factory-view.
Home branch: `factory/epic-279`, cut from `main`. Every task PR bases on it.

This is web-only. There is no API change, no schema change and no migration.
The planner list already sends each row's `status`, `conversation` and
`reportedOn` (`apps/web/src/types.ts`, `PlannerRow`), and the side panel
already has the same fields on `PlannerItem`.

## Decisions

### D1 — The wait is worked out in the browser from the Reported date and the viewer's own date today
Why: the spec counts days in the viewer's time zone, and only the browser knows
it. The server sends nothing new, so the Planner list stays as it is.

### D2 — One helper turns status and Reported date into the days, the band and the words, and it takes today as an argument
Why: the grid, the phone rows and the side panel must agree. The tests can
also fix "today" without faking the clock.

### D3 — A Reported date later than today counts as 0 days, and a date that cannot be read shows no wait
Why: an imported or mistyped date must never show a negative or nonsense wait.
The cell still shows the date as today.

### D4 — Every colour is a named theme token, written three times: dark, light by choice, and light by the system setting
Why: the stylesheet's rule is "components only ever use tokens". A colour
written in only two of the three blocks shows the dark value to people whose
system is set to light.

### D5 — The new tokens do not reuse the existing warning colours
Why: the dark Needs confirmation pair matches the existing warning pair, but
the light pair in the spec is different. Separate tokens let the Planner follow
the spec without changing other pages.

### D6 — A test reads the stylesheet and checks 4.5:1 contrast for every new text colour in both themes
Why: all of the spec's text colours pass today (the table under the theme
tokens task). A test stops a later edit from breaking that without anyone
noticing.

### D7 — For a member, the dot sits before the status picker, and the Needs confirmation fill is drawn on the picker itself
Why: the Status cell stays one control that saves on pick, as today. The dot
and the fill follow the saved status, so a refused save shows the old look again.

### D8 — The left line is drawn inside the row's first cell, not as a border
Why: a shadow inside the cell adds no width and no height. A real border on
a collapsed table would widen the first column by 3px.

### D9 — Every row in the wide grid keeps room for two short lines in the Reported cell, with or without a waiting text
Why: this keeps every row one height. The two lines fit inside the height the
status picker already gives a member's row.

### D10 — The Reported column gets a fixed width, and the Reported issue column gives up the same width
Why: "11 months waiting" is wider than a date. The Reported issue column
already cuts long titles with "…", so the table stays no wider than before.

### D11 — On a phone row the wait is also written as hidden text for screen readers
Why: the phone grid has no Reported column, so the line would be the only
sign. The word "waiting" must reach a person who cannot see the colour.

### D12 — The key is plain text with three colour swatches, at the right end of the area tabs line, and it wraps below the tabs on a phone
Why: it must never make the page scroll sideways at 360px. Its words carry the
meaning, so the swatches are hidden from screen readers.

### D13 — The key shows even when there are no area tabs
Why: rows can show lines when an organisation has no areas, and the key
explains them.

## Task 1 — Time waiting: days, band and wording (#281)

Depends on nothing.

**Module.** Add `apps/web/src/lib/planner-wait.ts`, beside `planner.ts` and
`planner-filters.ts`, with a block comment citing this design (the profile's
"comments explain why" rule). Tests go in `apps/web/src/lib/planner-wait.test.ts`,
as the other `lib/*.test.ts` files do.

```ts
export type WaitBand = 1 | 2 | 3;
export interface TimeWaiting { days: number; band: WaitBand; text: string }

/** The viewer's date today as YYYY-MM-DD, read from the local clock (D1). */
export function localToday(now?: Date): string;

/** Null for any status other than "new", for under 7 days, or for an unreadable date (D3). */
export function timeWaiting(item: Pick<PlannerItem, "status" | "reportedOn">, today: string): TimeWaiting | null;

/** The three key labels, in band order: "1 to 4 weeks", "1 to 3 months", "Over 3 months". */
export const WAIT_BANDS: ReadonlyArray<{ band: WaitBand; label: string }>;
```

**Arithmetic.**
- `localToday` uses `getFullYear()`, `getMonth()` and `getDate()`, so the date
  is the viewer's own.
- Days between two calendar dates: parse both `YYYY-MM-DD` strings by hand,
  as `formatReportedOn` does, and subtract `Date.UTC(y, m - 1, d)` values,
  divided by 86 400 000. Using UTC on both sides means a summer-time change
  never makes a day 23 or 25 hours long.
- A negative result is 0 (D3). A string that is not a real date returns null.
  Reuse `isCalendarDate` from `lib/planner-filters.ts` for the check.
- Band: days under 7 give null; 7–29 give band 1; 30–89 give band 2; 90 and up
  give band 3.
- Words: under 90 days, `Math.floor(days / 7)` weeks; from 90 days,
  `Math.floor(days / 30)` months. A count of 1 gives "week" or "month", anything
  else the plural, then " waiting".
- Status: only `"new"` gives a result. `shaping` (both Shaping and
  Investigating), `in_progress`, `needs_confirmation` and `closed` give null.

**Tests.** 0 (today), 6, 7, 13, 14, 29, 30, 89, 90, 119 and 120 days; a future
date; a bad date; every status at 120 days; `localToday` with a fixed `Date`
late in the evening, showing the local date and not the UTC date. Use a
`today` near a summer-time change for one case.

Nothing on screen changes.

## Task 2 — Theme tokens for the status dots and waiting colours (#282)

Depends on nothing.

**Where.** The three token blocks at the top of `apps/web/src/styles.css`:
`:root` (dark), `:root[data-theme="light"]`, and the
`@media (prefers-color-scheme: light)` block (D4). Add the same names to each,
after the existing tokens, under one comment line naming this epic.

| Token | Dark | Light |
|---|---|---|
| `--status-new` | `#8a98a5` | `#6b7783` |
| `--status-shaping` | `#a98bd6` | `#6f4fa3` |
| `--status-progress` | `#5b9bdc` | `#2c6cab` |
| `--status-confirm` (the dot) | `#e8c66a` | `#6d5108` |
| `--status-confirm-fg` (the word) | `#e8c66a` | `#6d5108` |
| `--status-confirm-bg` (the fill) | `#3a2f16` | `#fbedc4` |
| `--status-closed` | `#5fbf88` | `#1e7a44` |
| `--wait-1-line` | `#6b5443` | `#dcc3ae` |
| `--wait-2-line` | `#b8713f` | `#cc8a58` |
| `--wait-3-line` | `#e8743b` | `#b2481a` |
| `--wait-1-fg` | `#b8a08c` | `#77604d` |
| `--wait-2-fg` | `#dba273` | `#8f4d1a` |
| `--wait-3-fg` | `#f59a6c` | `#9c3a0e` |

The dot and the word for Needs confirmation have one value in the spec. They
are still two tokens, so either can change alone later. The New word uses the
existing `--text-dim`, as the plan says: no new token for it.

**Contrast, measured for this design** (WCAG ratio, against the grid's page
background `--bg`, the hover background `--bg-raised` and the side panel
`--bg-panel`):

| Text | Dark | Light |
|---|---|---|
| Needs confirmation word on its fill | 7.96 | 6.36 |
| `--wait-1-fg` | 7.42 / 5.82 / 6.66 | 5.34 / 5.04 / 5.89 |
| `--wait-2-fg` | 8.28 / 6.50 / 7.43 | 5.87 / 5.54 / 6.47 |
| `--wait-3-fg` | 8.54 / 6.70 / 7.67 | 6.29 / 5.94 / 6.94 |
| `--text-dim` (New word, key labels) | 6.25 / 4.91 / 5.61 | 5.24 / 4.95 / 5.78 |

Every pair is 4.5:1 or more, so no colour goes back to the product owner. If
the implementer measures a pair under 4.5:1, they stop and ask on the task
(`factory:blocked`), as the proposal says, and do not change the colour.

**Test (D6).** Extend `apps/web/src/styles.test.ts`, which already reads the
stylesheet as text:
- each new token is present, with the table's value, in all three blocks;
- the contrast of each text token against `--bg` and `--bg-raised` of the same
  block is 4.5:1 or more. The ratio code is about ten lines in the test file.
  It needs no new dependency.

Nothing uses the tokens yet, so nothing on screen changes.

## Task 3 — Status dot beside the status word (#283)

Depends on the theme tokens task.

**Files.** `apps/web/src/pages/PlannerGrid.tsx` (`GridRow`, `PickerCell`),
`apps/web/src/lib/planner.ts`, `apps/web/src/styles.css`, tests in
`apps/web/src/pages/Planner.test.tsx`.

**The look, one place.** Add to `lib/planner.ts`:

```ts
/** The dot a status shows (design D7). Shaping and Investigating share one. */
export type StatusTone = "new" | "shaping" | "progress" | "confirm" | "closed";
export function statusTone(status: PlannerStatus): StatusTone;
```

Add a small component in `PlannerGrid.tsx`:

```tsx
function StatusDot({ status }: { status: PlannerStatus }) {
  return <span className={`planner-dot planner-dot-${statusTone(status)}`} aria-hidden="true" />;
}
```

The dot is hidden from screen readers, because the word beside it already says
the status.

**Wide grid.**
- A viewer's Status cell: `<span className="planner-status planner-status-is-<tone>"><StatusDot/>{itemStatusLabel(row)}</span>`.
- A member's Status cell: the same wrapper, holding the dot and the existing
  `PickerCell` select (D7). The dot and the wrapper class use the **saved**
  `row.status`, not the value being saved. So a refused save puts back the
  old dot with the old word.
- `PickerCell` gets an optional `className` prop, added to the select's class.
  The Status cell passes `planner-status-confirm` when the saved status is
  Needs confirmation. The Kind and Priority cells pass nothing and do not change.

**Phone grid.** `.planner-status-cell` gets the same viewer markup: dot and
word. The cell is 6.25rem wide today. The dot (0.55rem plus a 0.35rem gap)
fits in it, and "Needs confirmation" already wraps onto two lines there.

**CSS** (one block after `.planner-status-closed`):
- `.planner-status { display: inline-flex; align-items: center; gap: 0.35rem; }`
- `.planner-dot { flex: none; width: 0.55rem; height: 0.55rem; border-radius: 50%; background: currentColor; }`,
  with one colour rule per tone (`color: var(--status-shaping)` and so on).
  The dot's colour is set on the dot only, so the word keeps its own colour.
- New: `.planner-dot-new { background: transparent; border: 1.5px solid var(--status-new); }`,
  and `.planner-status-is-new` sets the word in `--text-dim`.
- Needs confirmation, for a viewer and on a phone: `.planner-status-is-confirm`
  gets `background: var(--status-confirm-bg); color: var(--status-confirm-fg); border-radius: 999px; padding: 0 0.45rem;`.
  For a member, the same fill and colour go on `.planner-cell-select.planner-status-confirm`.
  Vertical padding stays as today, so the row does not grow.
- Closed: the row keeps `.planner-status-closed { opacity: 0.75; }`, which
  already exists. The dot is green inside that dimmed row.

**Side panel.** Not in this task. The panel's Status line stays as it is (the
spec puts the dot in the grid only).

**Tests.** Use the fixtures already in `Planner.test.tsx` and add rows in every
status. Check that:
- each row's Status cell has a `.planner-dot-<tone>` element and the status
  word, in the wide grid and the phone grid;
- an investigation row shows "Investigating" with the Shaping tone;
- only a Needs confirmation row carries the filled class;
- a member picking Needs confirmation in the cell posts to `/status` as
  today, and after the save the dot tone and the fill change;
- a refused save keeps the old tone.

Colours are not tested in jsdom. The token test in the theme tokens task covers
them.

## Task 4 — Waiting line and text on New rows (#284)

Depends on the time waiting task and the theme tokens task.

**Files.** `apps/web/src/pages/PlannerGrid.tsx`, `apps/web/src/pages/Planner.tsx`
(`ItemDetails`), `apps/web/src/styles.css`, tests in `Planner.test.tsx`.

**Today, once.** `PlannerGrid` calls `localToday()` once per render and passes
`today` to every `GridRow`. The Planner is not left open past midnight often
enough to need a timer. The next list refresh or re-render picks up the new
date.

**Row.** `GridRow` calls `timeWaiting(row, today)`. When the result is not
null, the `<tr>` gets `planner-wait planner-wait-<band>` and
`data-wait-band="<band>"`. The data attribute lets tests check the band without
reading CSS. The row keeps its status class.

**The line (D8).**
```css
.planner-grid tr.planner-wait > td:first-child { box-shadow: inset 3px 0 0 var(--wait-line, transparent); }
.planner-wait-1 { --wait-line: var(--wait-1-line); --wait-fg: var(--wait-1-fg); }
/* …and the same for bands 2 and 3 */
```
The same rule serves the wide grid and the phone grid, because both start with
the No cell.

**The text, wide grid (D9, D10).** The Reported cell becomes:
```tsx
<td className="planner-date">
  <span className="planner-date-on">{formatReportedOn(row.reportedOn)}</span>
  <span className="planner-wait-text">{wait?.text ?? ""}</span>
</td>
```
The empty second span is always there, so every row has the same shape.
- `.planner-date { width: 8rem; line-height: 1.15; }`, and each span
  `display: block`.
- `.planner-wait-text { font-size: 0.72rem; min-height: 1.15em; color: var(--wait-fg); }`.
- `.planner-grid .planner-issue` max-width goes from 28rem to 26rem. The
  Reported column used about 6rem before and now uses 8rem, so the Reported
  issue column gives up those 2rem (D10).
- Two lines at this size are about 30px tall. A member's row is already 32px
  plus padding, because of `.planner-cell-select { min-height: 2rem }`, so a
  member's rows keep their height. A viewer's rows grow by about 9px, the same
  for every row, so every row is still one height (D9). The key task measures
  this.

**Phone grid (D11).** No Reported column. The row gets the line. Add
`<span className="sr-only">, {wait.text}</span>` at the end of the title link,
so a screen reader says "…, 2 weeks waiting".

**Side panel.** In `ItemDetails` (`Planner.tsx`), the Reported `<dd>` becomes
the date, then, when `timeWaiting(item, localToday())` is not null, a
`<span className="planner-wait-text planner-wait-<band>">` on its own line.
This shows on every screen size, as the proposal says. Against the panel
background the text passes 4.5:1 (see the theme tokens task).

**Status changes.** Nothing extra is needed. `storeSaved` already puts the
saved item into the cached pages, and the row re-renders with the new status.
`timeWaiting` then gives null for In progress, and the band again for New.

**Tests** (fake `today` by passing rows whose `reportedOn` is a set number of
days before `localToday()`; a small `daysAgo(n)` helper in the test file):
- rows at 6, 7, 29, 30, 89 and 90 days: the band attribute and the exact words;
- a 120-day row in each other status: no band, empty wait text;
- a 40-day New row changed to In progress in the cell: the band goes; changed
  back: band 2 again;
- phone grid: the band attribute on a 20-day row and the hidden "2 weeks waiting";
- side panel of a 20-day New item: "2 weeks waiting" under the Reported date.

## Task 5 — Key on the area tabs line, and the screen check in both themes (#285)

Depends on the status dot task and the waiting line task.

**Key.** In `PlannerGrid`, inside `.planner-bar`, after the tabs block and
before the toolbar. It is drawn whether or not there are tabs (D13):

```tsx
<p className="planner-key">
  <span className="planner-key-title">Not started for</span>
  {WAIT_BANDS.map((b) => (
    <span key={b.band} className={`planner-key-item planner-wait-${b.band}`}>
      <span className="planner-key-swatch" aria-hidden="true" />
      {b.label}
    </span>
  ))}
</p>
```

- `.planner-key { margin: 0 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 0.2rem 0.6rem; font-size: 0.8rem; color: var(--text-dim); }`
- `.planner-key-swatch { display: inline-block; width: 3px; height: 0.9rem; margin-right: 0.3rem; background: var(--wait-line); vertical-align: middle; }`.
  It reuses the band's `--wait-line` variable from the waiting line task, so
  the key and the rows cannot drift apart.
- At `@media (max-width: 1023px)`, the existing block where
  `.planner-bar .planner-tabs` already takes `flex-basis: 100%`: add
  `.planner-key { margin-left: 0; flex-basis: 100%; }`, so the key wraps below
  the tabs (D12). This uses an allowed width, so the media query test in
  `styles.test.ts` stays green.
- The key's text is `--text-dim`, which passes 4.5:1 in both themes.

**Screen check.** With all five pieces in place:
- The route checks in `apps/web/e2e/phone.spec.ts` and `ux.spec.ts` already
  open `/planner` at 360px and fail on sideways scroll. Give the e2e fixture
  (`apps/web/e2e/fixtures/api.ts`, `plannerItems`) rows in every status and
  New rows at 10, 45 and 120 days, so those checks cover the new looks. Their
  `reportedOn` is computed from today in the fixture, so the bands do not
  drift as time passes.
- Add one Playwright case at 1280×800 with the left menu hidden. It checks
  that every `tbody tr` has the same height, the Status column's right edge is
  inside the grid's box, and the table's `scrollWidth` is no more than the box's
  `clientWidth`.
- Take screenshots with `page.emulateMedia({ colorScheme: "dark" | "light" })`
  at 1280px and at 360px, four in all. Attach them to the PR, as the issue
  asks.
- If the width check fails, fix it in CSS. First narrow `.planner-issue`, then
  the `.planner-date` width. Do not change the spec's words or font sizes
  below 0.72rem.

**Tests (vitest).** The key shows "Not started for" and the three labels in
order, each with a band class. It shows with no area tabs too.

## Failure modes and edge cases

| Case | What happens |
|---|---|
| Reported date today | 0 days, no line, no text |
| Reported date in the future (bad import) | 0 days, no line (D3) |
| Reported date not a real date | No wait; the cell shows the raw string, as `formatReportedOn` does today |
| Viewer in a time zone far from UTC | Counted from their own date today (D1); two people in different zones can see a different count for one day. The spec accepts this |
| Status save refused | The dot, fill and line stay those of the saved status (D7) |
| Investigating item | Purple, like Shaping; never a line (status is `shaping`) |
| Closed rows hidden by default | The green dot shows only when the Status filter includes Closed, as the spec says |
| 100 months or more | "100 months waiting" fits in 8rem at 0.72rem |
| Pinned rows just typed in | Reported today, so no line; the light "new row" background stays |

## Rollout and rollback

- The tasks merge onto `factory/epic-279` in the order in `tasks.md`. The whole
  epic reaches `main` in one merge after the release to staging (GS), and that
  merge is the production deploy (the repo has no staging branch).
- No data, API or migration, so rollback is reverting that one merge commit.
  No stored state depends on the change.
