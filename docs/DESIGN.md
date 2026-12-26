# To-do list: visual design

The client's brief, in full: **"a professional and modern todolist"**. Three directions were mocked up and compared; this one, called *Instrument*, was chosen. `SPEC-ui.md` says how the interface behaves; this document says how it looks. Where this document and the mock differ, this document wins.

## The approved mock

`docs/design/mock/index.html` is a static mock of the main screen (All tasks, Thursday March 12, nine rows), and `docs/design/mock/shots/` holds its screenshots: desktop light and dark, the editor open, the add-task field in use, the phone layout in both themes, and close-ups. Open it with `?theme=light|dark&state=rest|edit|compose`.

Its stylesheet is the starting point for `app/css/app.css`: keep its tokens, measures and component styles. Drop what exists only for the mock: the stand-in host bar, the state switcher script, duplicate fields used to fake focus, classes that hold a hover.

## The idea

A to-do list drawn as a ruled sheet, not a stack of cards.

- **One text axis.** Checkboxes hang in a margin column; the view title, the date, the add-task field and every task title start on the same vertical line.
- **A 36px module.** Rows in the list and rows in the navigation have the same pitch, so their baselines line up across the divider. A title that wraps makes a taller row; nothing is truncated.
- **Ledger columns.** List, priority and due date sit in aligned columns at the end of each row when the sheet is wide enough, and fold under the title as one meta line when it is not. The sheet's own width decides (a container query), not the window's.
- **Colour reports; it does not decorate.** Blue (`--mark`) is only what the person has done or is about to do: ticks, the line through a finished title, the inked part of the day rule, focus, recognised shorthand, the single primary button. Red (`--late`) is overdue and nothing else, always beside the word `Overdue`. White (`--field`; in the dark theme a darker well) is only where the person writes or chooses: the add-task field, the open editor, checkbox interiors, menus. Everything else is ink on the sheet.
- **No cards and no shadows on the sheet.** Structure comes from hairlines and alignment. Only layers that float over the sheet (menus, the date popover, the toast, a row being dragged) are lifted: a boundary line first, and at most one soft shadow.
- **Radii by role:** 1px for marks and tallies, 4px for the checkbox and chips, 5px for controls, 8px for floating layers. Rows have none.
- **Priority is a tally:** one, two or three strokes beside its word. Never a colour.

### The one bold thing: the day rule

The rule between the header and the list is a scale. It has one division per task that counts for today (`progressToday().total`); the divisions already done are inked heavier in `--mark`, a taller index tick stands where the inked part ends, and the words `3 of 6 done today` stand at that tick. Finishing a task rules its title through in the same blue and moves the index: one gesture, read twice. Everything around it stays quiet.

- The words stand after the index while it is in the first half of the rule and before it once it passes the middle, so they never leave the sheet.
- Nothing done: nothing inked, the index at the start, the words on the text axis. Everything done: fully inked, the words at the end.
- `total` 0: a plain rule with its two end ticks; the words are `Nothing due today`.
- More than 24 divisions: no inner ticks; the inked length is the proportion done.
- Completed and Search measure nothing: a plain hairline in `--rule` (the weight of the lines between rows), with no end ticks, no divisions and no reading. It is there so that the list starts at the same height in every view.
- The rule is hidden from assistive technology (`aria-hidden`); the words are real text and carry the same information.
- The index moves with a 200 ms ease when the count changes, and not at all under reduced motion.

## Tokens

The complete light palette is in a bare `:root` block. The dark values come twice: under `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { … } }` and under `:root[data-theme="dark"]`, each with `color-scheme: dark`. Elements are styled through tokens only, never inside those blocks. `body` has an explicit background from a token.

| Token | Light | Dark | Role |
|-------|-------|------|------|
| `--sheet` | `#F0F3F2` | `#1E2528` | the ground of the whole app (dark: panel grey, not black) |
| `--field` | `#FFFFFF` | `#13181A` | write-in surfaces |
| `--ink` | `#161B1A` | `#E7ECEA` | primary text, due-today and high-priority emphasis, the current view's marker |
| `--ink-2` | `#4E5957` | `#AAB5B3` | secondary text: metadata, the date |
| `--ink-3` | `#5E6967` | `#909B99` | the quietest text allowed: placeholders, counts, hints |
| `--rule` | `#D6DCDA` | `#2F383B` | hairlines (decoration only) |
| `--rule-strong` | `#7C8785` | `#6F7B79` | control boundaries, checkbox outline, scale ticks (at least 3:1) |
| `--mark` | `#2447D5` | `#82B1FF` | checking blue |
| `--mark-wash` | `#E3E9FB` | `#22304D` | chips for recognised shorthand |
| `--late` | `#C2281C` | `#FF8E7B` | overdue |
| `--hover` | `#E7ECEA` | `#273033` | hover and focus band |
| `--raised` | `#161B1A` | `#2D373B` | the toast (dark: lifted and outlined, not inverted) |

The remaining derived tokens (`--mark-ink`, `--pick`, `--pick-ink`, `--raised-ink`, `--raised-action`, `--raised-rule`) are as in the mock.

**List colours.** A list's colour is one of eight keys (`gray`, `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`), each a token `--list-<key>` used only for the small tab beside a list's name. Reuse the mock's four: teal `#0F8A8A` / `#45BFBF`, purple `#A2459B` / `#D78DCD`, orange `#B86E00` / `#E3A545`, green `#5B8C1A` / `#9BCB5A`. Add the other four in the same family. `red` must read as a different hue from `--late` (lean towards rose) and `blue` as different from `--mark` (lean towards sky). Each is at least 3:1 on `--sheet`, `--field` and `--hover` in its theme.

**Type.** One family, Encode Sans (variable, from Google Fonts, with the font link exactly as in the mock), and the mock's fallback stack. The view title is the only display text: 84% width, weight 600, 28/36. Everything else is 92% width at 14/20, with 13 for metadata and 12 for key hints and the index bar's labels. Fields are 16px on coarse pointers, so that phones do not zoom. Tabular figures for counts and dates. Sentence case everywhere. If the web font fails the fallbacks are wider: nothing may depend on the narrow width to fit.

**Icons.** Drawn on one 16px grid with one 1.5px stroke, round caps, no fills; in a sprite, never remote.

## From mock to app: what changes

1. **No top bar.** The host draws its own bar above the page, so the app adds none: the mock's stand-in bar with its `Comment` and `Share` buttons goes. Its two controls move into the navigation. The search field becomes the first row of the sidebar, in the place the mock already shows it. `Keyboard shortcuts` becomes a quiet button at the foot of the sidebar, directly above the status line.
2. **The viewport meta** is exactly `width=device-width, initial-scale=1`. (The mock adds `viewport-fit`, which the host does not allow.)
3. **Small screens (below 900px)** follow the mock's phone layout with these changes:
   - The search field is a strip across the top of the window, in place of the mock's phone top bar.
   - The four views are the index bar fixed at the bottom, each with its count as a readout above its label (Completed shows a tick), a heavy segment over the current one. The fifth slot, `Lists`, opens a panel above the bar: the lists with their counts and options, `New list`, `Keyboard shortcuts`, the status line. The panel is a sheet in the same voice: `--field` surface, a `--rule-strong` line along its top edge, rows on the module, no rounded card. The list behind it is dimmed by a scrim. The `Lists` slot carries the heavy segment while a list is the current view.
   - The add-task field stays the first line of the sheet. Rows are two lines (the title, then one meta line: due, priority, list). Checkboxes and handles are 44px targets; the handle sits at the end of the row.
4. **The add-task field's second line.** When the field has focus or text, a second line opens under it, as in the mock's compose state. It holds, in this order: a chip for each value that is set (due date, priority, list), a quiet text button for each that is not (`Due date`, `Priority`, `List`), and at the end the `Enter to add` hint (hidden on coarse pointers) and the `Add task` button. `Add task` is outlined, not filled: the filled `--mark` button is kept for `Done` in the editor. While the field is empty and the sheet is wide, the hint `Type a date, !priority or #list` stands at the end of the first line.
5. **The toast** on small screens sits above the index bar, the full width less 16px gutters, and may wrap to two lines. No sliver of a row may show between it and the bar (the mock has one): the toast stands on a band of the sheet with a hairline along its top. While the lists panel is open the toast and its band lie over the panel and its scrim, not under them, so that `Undo` stays within reach after a list is deleted there.
6. **Touch targets.** Chip remove buttons, the sort button and every other control reach 44px on coarse pointers through padding, not by enlarging the mark.
7. **Words.** Every label, message and accessible name comes from `SPEC-ui.md`. Where the mock's wording differs, `SPEC-ui.md` wins.

## Parts the mock does not show

Design them in the same voice: the module, the text axis, hairlines, ink first.

- **Banners** (above the add-task field): a band of the sheet between hairlines with a heavy ink rule on its inline-start edge; text in `--ink`; actions as text buttons in weight 600. No fill colours and no red (red means overdue only). Several banners stack as consecutive bands.
- **Section headings** (Today, Upcoming): 13px, weight 600, on the text axis, in a module-high row; the full date follows in `--ink-3`. No capitals, no fills.
- **Menus:** `--field` surface, a 1px `--rule-strong` boundary, 8px radius, items on the module (44px on coarse pointers). The checked item has a tick in `--mark` in the margin column. Hover and keyboard focus are the `--hover` band. `Delete list` is plain ink, not red.
- **Date popover:** the same surface. Quick choices are menu rows with their meaning at the end in `--ink-3`. The calendar sits on the module (seven 36px columns): weekday initials in `--ink-3`; today marked by a short heavy underline in `--ink` (a scale tick, not a circle); the chosen day filled `--pick` with `--pick-ink` text.
- **Colour choices** in a list's options: the eight colours as tabs in the list mark's shape, enlarged (12 by 20px inside a 36px target); the chosen one carries the tick. They stand in one row; below 520px in two rows of four, each a quarter of the menu's width and at least 44px wide, so that every colour is a thumb's target down to 320px.
- **Shortcuts dialog:** a native `<dialog>` on `--field` with an 8px radius and a `--rule-strong` boundary; a two-column ledger of keys and actions on the module; keys drawn as small outlined caps like the mock's `/` hint. Its backdrop dims the sheet.
- **Empty states:** text only, on the text axis; the first line `--ink` in weight 600, the second `--ink-2`. No illustration.
- **Loading rows:** the checkbox outline and a grey bar of varying width where each title will be, between hairlines; a slow pulse that stops under reduced motion.
- **Show more:** a text button on the text axis in a module-high row.
- **New-list and rename fields:** an in-place field on `--field` with a `--rule-strong` boundary, in the row it replaces.
- **The add-task field while disabled:** the `--sheet` surface instead of `--field`, text in `--ink-3`.
- **Dragging:** the lifted row takes the `--field` surface, a `--rule-strong` line above and below, and one soft shadow; the gap it leaves keeps its hairlines.
- **Completed rows** in the Completed view: the tick drawn, the title in `--ink-2` with the blue line through it, the completion date in the due column.

## Motion

Only where it shows what changed; 120 to 220 ms, ease-out, no bounce: the tick drawing itself and the line running through the title; the row closing up after its 900 ms linger; the editor opening; a menu, the lists panel or the toast appearing; the day rule's index moving; rows making room during a drag. All of it off under `prefers-reduced-motion: reduce`.

## Limits to respect

- Hairlines (`--rule`) are decoration at about 1.2:1. Anything a person must find in order to operate it (a checkbox outline, a field or button boundary) uses `--rule-strong`.
- Text is at least 4.5:1 on every surface it can sit on, including the hover band, in both themes.
- A visible `:focus-visible` ring in `--mark` on every interactive element, 2px, offset so that it is never clipped by a scrolling container.
