# Jo's requested editing and calendar fixes — 2026-10-10

## Changes

1. Selected/editing text boxes now stack above ordinary boxes, including their toolbars. The old selected z-index was 45 while ordinary boxes could have values up to 99,999.
2. Selected words support bold, italic, underline, color and size. Existing plain-text boxes continue to work, including removing formatting from individual words in an older fully formatted box. Whole-box controls remain available when the box is selected; size controls without selected words still resize the whole box.
3. The notes menu fits within the viewport, scrolls, and adjusts on viewport resize. The sidebar itself can also scroll when its buttons exceed the available height.
4. Bulleted and numbered lists are available in calendar text boxes and floating notes.
5. Text has a small internal margin (six logical units horizontally, three vertically).
6. Wheel paging pauses while any text box is open and resumes after editing. Text saves on input. A device-local pending-save journal protects final keystrokes if a reload interrupts an IndexedDB transaction; recovery merges text only into an existing row. Consecutive autosaves within an edit session share an undo entry.
7. Built-in holiday labels disappear when a matching imported holiday exists on that day, including common Google naming variants. This is display filtering: imported events are not deleted. Offline holiday labels remain when no matching import exists.
8. Calendar colors refresh from Google on every sync, with individual event overrides taking precedence. Existing imported category assignments no longer mask Google colors. Birthday styling is retained. Reimports preserve chip positions and done flags. Failed color requests retain the last known colors. Google Tasks retain the app's To-Do category color; this change reads colors from Calendar event/calendar resources.

## Compatibility and scope

- Optional `richText`, `googleColor` and `googleTextColor` fields; no database schema migration, reset, or rewrite of existing planners.
- Plain `content` remains populated, including list markers, for titles and plain clipboard text.
- Rich formatting survives block copy, page duplication, backup/restore, and undo/redo. Area-selection recoloring also updates formatted runs.
- PDF export renders formatted runs/list markers and uses imported chip colors and holiday deduplication. Browser printing uses the rendered rich text.
- Rich text is stored as structured paragraphs/runs. Rendering escapes text and restricts styling rather than accepting arbitrary saved HTML. External paste inserts plain text.
- No runtime dependencies added. Playwright is development-only, using installed Microsoft Edge and isolated temporary browser profiles.
- No live user database, Google account, or cloud data was used for testing.

## Validation

Baseline: 129 unit tests and TypeScript passed before edits.

Final checks:

- 139 unit tests, including calendar-color refresh and override removal, color-fetch failure, holiday deduplication, rich-text escaping, autosave geometry preservation/deleted-row handling, undo coalescing, copy/duplicate/backup round trips, and PDF text/list output.
- Nine Edge browser scenarios: selected-word formatting and size changes; immediate reload during typing; persisted lists; wheel paging pause/resume; overlapping high-z boxes; 40-note menu near the viewport bottom and after resize; older whole-box formatting; colored Google fixture chips/holiday labels in both month and week views; floating notes; size controls before typing and lists from a closed box. Some scenarios combine multiple checks.
- TypeScript, production build, and Git whitespace checks.
- Inspected the floating-note browser screenshot. PDF checks validate generated content and successful export; a full visual PDF comparison was not performed.

Commands: `npm test`, `npm run test:browser`, `npm run typecheck`, `npm run build`.
This machine's npm launcher referenced a missing user-level npm installation, so validation used the equivalent local Node entrypoints. Dependency installation used the bundled npm CLI under Program Files.

## Remaining real-device verification

The Google integration was tested with mocked API responses, not Jo's live account. Once the deployed update is loaded, run Google sync to refresh the saved colors, including Stephie Jo's calendar. Surface pen/touch behavior and the deployed PWA update path were not exercised; browser checks used desktop Edge.

Google API field references: [CalendarList](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList), [Colors](https://developers.google.com/workspace/calendar/api/v3/reference/colors).
