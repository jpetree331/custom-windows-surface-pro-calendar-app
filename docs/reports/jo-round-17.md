# Jo round 17 — 2026-11-26

## 1. The sidebar ＋ editor ran off the bottom of the screen

With a long list of side buttons, the ＋ sits low on the screen. The editor
panel was placed at "screen height minus 320px" but could grow to 70% of the
screen, so its lower half (including **＋ Add side button**) ended up below the
bottom edge, out of reach.

The panel now starts no lower than 30% of the way down and stretches to just
above the bottom edge. When the list is longer than that, it scrolls inside
itself.

## 2. Strikethrough on text boxes

A new **S** button sits next to **U** on the text-box toolbar. It works the same
way as Bold, Italic and Underline:

- **While typing:** select words, tap **S**, and only those words are struck
  through.
- **With the box selected but not open for typing:** tap **S** to strike the
  whole box through. Tap again to remove it.

The line prints in the PDF export too. Underline and strikethrough can be
combined. Text written before this change is unaffected.

A ticked task already shows crossed out. Editing a ticked task does **not**
save that line into its words, so un-ticking it still brings the text back to
normal.

## Changes

- `PlannerShell.tsx`: button-editor placement and height.
- `rich-text.ts`: optional `strike` on text runs; reading struck words from the
  editor, excluding the box's own ticked-task line.
- `types.ts`: optional whole-box `strike` flag (no database migration).
- `BlocksLayer.tsx`: **S** button, whole-box toggle, resting style.
- `pdf/export.ts`: strikethrough line for formatted and plain boxes.

## Verification

141 unit tests (2 new), including struck runs in HTML (alone, with underline, and old
runs without the field) and the PDF drawing exactly one extra line for each
struck box. TypeScript passes.

Live in the dev preview with its own empty database:

- **Button editor, 24 buttons.** On a 1024×768 screen the panel ran from 218px
  to 756px and scrolled to **＋ Add side button**. The old placement would have
  ended at 986px, off-screen. On a 912×1368 portrait screen the whole list fit
  with no scrolling.
- **Selected words.** Struck "dentist" in "call dentist today". Only that word
  saved as struck, and it was still struck after a reload.
- **Whole box.** Struck the whole box, then toggled it off again.
- **Ticked task.** Edited "buy milk" into "buy milk and eggs". No word was saved
  as struck.

Not tested on the Surface itself. Pen scrolling inside the editor panel uses
the same scrolling as Settings.
