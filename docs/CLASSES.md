# Markup reference

What `app/index.html` and `app/css/app.css` give JavaScript to work with. The look is finished; nothing here needs a visual decision.

## Rules

- **Find** elements by `data-slot` (what you fill), `data-action` (what a person activates), `data-form` (forms), `data-view` (view links) or `id`. Never by class: classes belong to the stylesheet. The stylesheet never styles by `data-slot` or `data-action`.
- **State** is an attribute or a native property (`hidden`, `disabled`, `checked`, `aria-*`, `data-*`). There are no state classes. Presence attributes take the empty string: `el.toggleAttribute('data-open', true)`.
- **Fill** slots with `textContent` and attributes. Never `innerHTML`.
- **Clone** a template with `document.getElementById(id).content.firstElementChild.cloneNode(true)`. Every template has one root element.
- **Ids in templates are stems.** When cloning `tpl-task`, `tpl-nav-list` and `tpl-chip`, append `-` and the task id, list id or chip kind to every id inside (`task-done-42`, `list-options-7`, `chip-remove-due`). `tpl-list-name`, `tpl-editor`, `tpl-datepop`, `tpl-toast` and `tpl-show-more`: see their sections.
- `data-task-id`, `data-list-id`, `data-banner` and the like are yours to add; the stylesheet ignores them.
- `[hidden]` always wins: anything can be hidden with the `hidden` property.
- `data-shortcuts="off"` on an element turns the single-key shortcuts off inside it, as in a text field (`shortcuts.js` reads it). The editor's template has it.
- Icons: `<svg class="icon" aria-hidden="true"><use href="#i-name"></use></svg>`. All icons the app needs are already in the markup.

## Page

| Where | Attribute | Values | Set by | Effect |
|---|---|---|---|---|
| `<html>` | `data-theme` | `light`, `dark`, absent | the host | Forces a theme; absent follows the system |
| `<body>` | `data-phase` | `connecting`, `loading`, `ready` | store | The loading rows show until `ready` |
| `<body>` | `data-mode` | `account`, `browser`, `memory`, absent while connecting | store | No style reads it; tests do |
| `<html>` | `--toast-h` (inline custom property) | the height of `[data-slot="toasts"]` in px, absent while no toast shows | `app.js` | Below 900px the open lists panel ends above the toast |

Static regions, in document order:

| Element | Purpose |
|---|---|
| `#skip` (`data-action="skip"`) | A button, not a link, so that it leaves the hash alone. On activation focus `#new-task`, or `#main` where the field is hidden. Visible only while focused. |
| `#nav` | Sidebar from 900px; below that a search strip, an index bar and the lists panel. Same markup for both. |
| `#main` | The scrolling region (`tabindex="-1"`). The window itself never scrolls. |
| `[data-slot="toasts"]` | Toasts are appended here. |
| `[data-slot="layer"]` | Menus and the date popover are appended here. |
| `[data-slot="announcer"]` | The one `aria-live="polite"` region. Set its `textContent`. |
| `#shortcuts` | The shortcuts `<dialog>`. Complete; only open and close it. |

## Navigation (`#nav`)

| Hook | Notes |
|---|---|
| `[data-form="search"]`, `#search` | The search form and field. The `/` hint and the clear button swap by themselves when the field has text. |
| `#search-clear` (`clear-search`) | Clear the field, return focus to it. |
| `a[data-view="all|today|upcoming|completed"]` | Real links (`#all` …). `[data-slot="count"]` inside the first three: the open count as text. |
| `#lists-button` (`toggle-lists`) | Small screens only. Keep `aria-expanded` in step. |
| `[data-slot="list-tabs"]` | Four `.tab` spans: set `data-color` on the first n to the colours of the first n lists; remove it from the rest. |
| `[data-action="close-lists"]` | The scrim behind the open panel. |
| `#lists-panel` > `[data-slot="lists"]` | The `<ul>` of `tpl-nav-list` rows. |
| `[data-slot="new-list"]`, `#new-list` (`new-list`) | The `New list` row; the name field is appended into this row. `disabled` on the button while the store accepts no changes. |
| `#shortcuts-button` (`show-shortcuts`) | Opens the dialog. |
| `[data-slot="status"]`, `[data-slot="status-text"]` | The save status line. |

| State | On | Set by | Effect |
|---|---|---|---|
| `aria-current="page"` | the current view link or list link (remove it everywhere else) | router | Heavy text and the heavy rule beside it |
| `data-current` | `#lists-button`, while the current view is a list | router | Same mark on the index bar |
| `data-lists-open` | `#nav` | lists button, scrim, Escape, choosing a list | Shows the panel and the scrim below 900px; no effect above. The closed panel is `visibility: hidden`, so it is out of the tab order by itself. |
| `data-status` | `[data-slot="status"]`: `account`, `saving`, `browser`, `browser-only`, `memory` | store | Picks the icon; the last two read stronger. With no value no icon shows. The words go in `status-text`. |
| `data-editing` | a `.nav__row` (a list row, or the `new-list` row) | name field | Hides the row's link and options button while the field appended to the row stands in |
| `inert` | `#lists-panel`, while it is closed below 900px | `nav.js` | Out of reach while it fades out |

While the panel is open below 900px, `app.js` sets `inert` on the skip link and `#main`, and not on `[data-slot="layer"]` (a list's options menu floats there) or on the toasts (their `Undo` has to stay in reach: the toast lies over the scrim, and the panel ends above it).

### `tpl-nav-list`: a list row (`<li>`)

- Slots: `link` (set `href="#list-<id>"`), `name`, `count`.
- Action: `list-options` on the options button (`id` stem `list-options`; set its `aria-label` to `List options for “<name>”`; `popover.js` keeps `aria-expanded` in step while its menu is open, which also keeps the button visible). `disabled` while the store accepts no changes.
- `data-list-id` on the `<li>`: the list's id, for the delegated listeners.
- `data-color` on the `<li>`: one of `gray red orange yellow green teal blue purple`.
- With a mouse the options button replaces the count on hover or focus; on touch both show.

### `tpl-list-name`: the in-place name field (`<form data-form="list-name">`)

Used three ways: appended to a list row (rename), appended to the `new-list` row, and appended into the list menu after `New list…`. The input's id stem is `list-name`; use it as it is, since only one exists at a time. Set `data-color` on the form to show the list's colour tab (`none` for a list that does not exist yet). Submit on Enter comes from the form.

## Header

| Slot or id | Notes |
|---|---|
| `title` | The `<h1>`: view name, list name or `Search` |
| `date` | A `<time>`: today's date as text; set `datetime` too. Empty in Completed and Search. |
| `completed-count` | The count that stands in the date's place: `23 completed` in Completed, `3 results` in Search (empty while nothing matches). `hidden` in the other views. |
| `#sort` (`sort`), slot `sort` | The slot takes the current order's name (`My order`); the `Sort: ` prefix is already there for screen readers. `popover.js` keeps `aria-expanded` in step. `hidden` except in All tasks and a list. |
| `#delete-completed` (`delete-completed`) | `hidden` except in Completed. `disabled` there while nothing is completed or the store accepts no changes. |

## Banners (`[data-slot="banners"]`)

Append `tpl-banner` clones; remove them when they no longer apply. An empty container takes no room.

- `tpl-banner`: slots `text`, `actions`.
- `tpl-banner-action`: a button (`banner-action`); set its `textContent` and append it to `actions`. An empty `actions` takes no room.
- `banners.js` adds `data-banner` to each banner (`samples`, `leftovers`, or the store's `problem`) and `data-command` to each button (`remove-samples`, `import-leftovers`, `discard-leftovers`, `show-completed`); no style reads them. A button that would change data is `disabled` while the store accepts no changes (`problem: 'lost'`).

## Day rule (`[data-slot="dayrule"]`)

| What | Set by | Notes |
|---|---|---|
| `--p` (inline custom property) | view | done / total for tasks due today, `0` to `1`. Drives the inked length, the index and which side the reading stands on. |
| `data-measured` | view | Present when total > 0. Without it only the plain rule shows. |
| `data-plain` | view | Present in Completed and Search, where nothing is measured: the rule is a hairline without its end ticks. |
| `[data-slot="divisions"]` | view | When 1 ≤ total ≤ 24: one `tpl-division` per task, the first `done` of them with `data-done`. Otherwise empty. |
| `[data-slot="progress"]` | view | The reading as text (`3 of 6 done today`, `Nothing due today`). `hidden` in Completed and Search. |

The measure is `aria-hidden`; the reading carries the information.

## Add-task field (`#composer`, `data-form="composer"`)

| Hook | Notes |
|---|---|
| `#new-task` | Starts `disabled`; enable it when the store is ready. While loading set `placeholder` to `Loading your tasks…`, then back to `Add a task`. |
| `#new-task-hint` | Shows while the field is empty; no script needed |
| `[data-slot="chips"]` | Append `tpl-chip` clones, in the order due, priority, list |
| `#pick-due` (`pick-due`), `#pick-priority` (`pick-priority`), `#pick-list` (`pick-list`) | Set `hidden` on a button while its chip exists, and `disabled` together with the field. Keep `aria-expanded` in step (`popover.js` does). |
| `#add-task` | The submit button. Starts `disabled`; enable it when the field has text. |

The whole form is `hidden` in Completed and Search.

The second line (chips, pick buttons, `Add task`) shows while focus is inside the form or the field has text. Set `data-open` on the form to hold it open while a menu or popover anchored to it is open. `composer.js` holds it open in the same way with `data-pressed`, from any press (`pointerdown`, anywhere in the page) that begins while the line is open until the click is over: the press takes focus from the field, and without the hold the line would close and the list would move up under the pointer before the click lands (and some browsers do not focus a button on click).

### `tpl-chip`

- `data-kind` on the root: `due`, `priority` or `list` (shows the matching mark).
- `data-priority="1|2|3"` on a priority chip; `data-color` on a list chip (`none` for a list that will be created).
- Slots: `kind` (hidden prefix for screen readers: `Due `, `Priority `, `List `), `label`.
- Action: `remove-chip` (`id` stem `chip-remove`, suffix the kind). Give the button its `aria-label`.

## Task list (`#tasks`, `data-slot="tasks"`)

One `<ul>` holds rows and, in Today and Upcoming, section headings, as siblings in display order.

| State | On | Set by | Effect |
|---|---|---|---|
| `aria-busy="true"` | `#tasks` | store | Present at start; remove it when `data-phase` is `ready` |
| `data-sortable` | `#tasks` | view | Shows the drag handles. Set only where reordering is allowed: My order in All tasks and in a list, while the store accepts changes. |
| `data-sorting` | `#tasks` | drag | During a drag: rows move through `--shift`, text selection is off |
| `disabled` | every row's checkbox | store | While `problem` is `lost`: the box reads as part of the sheet and cannot be changed |

### `tpl-task`: a row (`<li>`)

| Hook | Notes |
|---|---|
| `[data-action="drag"]` (stem `task-grip`) | The handle. `aria-label`: `Reorder “<title>”`. It has `touch-action: none`. |
| `[data-action="toggle"]` (stem `task-done`) | The checkbox. `aria-label`: `Complete “<title>”`. Set `checked`. |
| `[data-action="open"]` (stem `task-open`) | The title button. `aria-label`: `Edit “<title>”`; `aria-expanded` follows the editor. |
| slot `title` | The title text |
| slot `list` + `list-name` | Remove `hidden` and set `data-color` on `list` when the task has a list |
| slot `priority` + `priority-label` | Remove `hidden` and set `data-priority="1|2|3"` when priority > 0; the label is `Low`, `Medium` or `High` |
| slot `due` + `due-label` | Remove `hidden`, set `data-tone` to `overdue`, `today`, `soon` or `later`, and put the label in the `<time>` (with `datetime`). The word `Overdue` appears by itself for that tone. |

| State on the `<li>` | Set by | Effect |
|---|---|---|
| `data-notes` | view | Shows the notes mark after the title and the hidden words `Has notes` |
| `data-done` | view | Rules the title through and quietens the row. Also set `checked` on the checkbox. |
| `data-lingering` | view | With `data-done`: a just-completed row waiting to leave an open view |
| `data-leaving` + `--row-h` | view | Closes the row up over 180 ms. Set `--row-h` to the row's measured height in px first; remove the row on `animationend`. Under reduced motion there is no animation and no event: remove the row at once. |
| `data-open` | editor | Hides the title, meta and handle; the editor appended to the `<li>` takes their place |
| `data-dragging` | drag | The lifted row. It follows `--drag-y` (px from its resting place). |

Drag variables (inline, in px): `--drag-y` on the lifted row; `--shift` on each other row that makes room (plus or minus the lifted row's height); `--gap-y` on the lifted row, the offset from its resting place to the gap, which keeps a hairline there. Clear all of them, `data-dragging` and `data-sorting` when the drag ends.

On touch screens the whole text column of a row opens it; that is done in the stylesheet and needs nothing from you.

### `tpl-section`: a section heading (`<li>`)

Slots `name` (`Overdue`, `Today`, `Tomorrow`, `Monday`, `Mar 24`) and `date` (the long date, or empty).

### `tpl-editor`: the open task

Append the clone to the row's `<li>` and set `data-open` on the row. Only one editor exists at a time, so its ids are used as they are. `editor.js` clones it once and keeps it; `tasklist.js` puts that one element into the open row and takes it out again before the row is patched or leaves.

| Hook | Notes |
|---|---|
| `#edit-title`, `#edit-notes` | Textareas. After filling and on every `input`: `style.height = 'auto'`, then `style.height = scrollHeight + 'px'`. The stylesheet caps the notes and scrolls them. |
| `#edit-due` (`pick-due`), slot `due` | The value as text (`No due date`, `Tomorrow`). `aria-label`: `Due date: <value>`. Keep `aria-expanded` in step. |
| `#edit-priority-0` … `-3` | Radios named `edit-priority`, values `0` to `3`. Set `checked`; listen for `change`. |
| `#edit-list` (`pick-list`), slot `list` | The list name or `No list`. `aria-label`: `List: <value>`. `data-color` on the button: the list's colour, or `none` for no list. Keep `aria-expanded` in step. |
| `#edit-delete` (`delete-task`), `#edit-done` (`close-editor`) | |

The lower part unfolds over 180 ms when the editor is inserted. Do not move focus by waiting for it; focus `#edit-title` at once.

While the store accepts no changes (`problem` is `lost`): `readOnly` on the two textareas, so that what was typed can still be read, selected and copied, and `disabled` on `#edit-due`, the radios, `#edit-list` and `#edit-delete`. `#edit-done` stays enabled. The stylesheet quietens a disabled `.picker` and disabled `.seg` options.

## Menus and the date popover

Append to `[data-slot="layer"]` and place with two inline custom properties, `--x` and `--y`: px from the top left of the window. Below 520px of width a layer spans the window with 16px margins and ignores `--x`. A layer is never taller than the window minus 32px and scrolls inside. Remove the element to close it.

### `tpl-menu` (`role="menu"`)

Give it an `aria-label`, then append items:

| Template | Use |
|---|---|
| `tpl-menu-item` | A plain command (`Rename`, `Delete list`, `New list…`). Slot `label`. |
| `tpl-menu-radio` | One of a set (sort orders, priorities, lists). Slot `label`; `aria-checked="true"` on the chosen one. `data-color` shows a list's tab (`none` for `No list`); `data-priority="0|1|2|3"` shows the tally. |
| `tpl-menu-colors` | The eight colours as radio items, already labelled. Set `aria-checked="true"` on the list's colour; read the choice from `data-color`. One row; below 520px two rows of four. |
| `tpl-menu-separator` | A dividing line |
| `tpl-list-name` | The name field after `New list…` is chosen |

Items have `tabindex="-1"` and no `data-action`: add your own identifying attribute, and move focus with the arrow keys (roving focus).

`popover.js` builds menus from these templates (`openMenu`), so normally nothing else touches them. What it adds:

| State | On | Effect |
|---|---|---|
| `data-menu-item` | every item it builds | Its own hook (the item's place in the list it was given); no style reads it |
| `disabled` | a `menu__item` | Quiet text, no hover band; the arrow keys skip it |
| `data-danger` | a `menu__item` that destroys something | None: `Delete list` is plain ink (`DESIGN.md`). It is there for whoever needs to tell such an item apart. |
| `role="dialog"` in place of `menu` | the menu, while the name field stands in for its items | The items are `hidden` meanwhile |

### `tpl-datepop` (`role="dialog"`, name `Due date`)

| Hook | Notes |
|---|---|
| `[data-action="pick-date"]` with `data-choice="today|tomorrow|next-week|none"` | The quick choices. Slot `hint` in the first three: the day it means (`Thu`, `Fri`, `Mon, Mar 16`). |
| slot `month` (`#cal-month`) | `March 2026`. It is `aria-live`, so changing month is announced. |
| `#cal-prev` (`prev-month`), `#cal-next` (`next-month`) | |
| slot `weeks` | Six rows of seven `[data-action="pick-day"]` buttons, all present and `hidden`. Weeks start on Monday. |

For each day of the month: remove `hidden`, set `textContent` to the day number and `aria-label` to the full date. Leave the other buttons `hidden`, and set `hidden` on a week row with no visible day. `aria-current="date"` marks today; `aria-pressed="true"` marks the chosen day. Exactly one visible day has `tabindex="0"` (the chosen day, else today, else the 1st); the arrow keys move it.

## Toasts (`[data-slot="toasts"]`)

`tpl-toast`: slot `text`; the `Undo` button (`undo`, id `toast-action`) is `hidden` until you show it. Show one toast at a time, or suffix the id.

## Empty state, loading, show more

| Container | Fill |
|---|---|
| `[data-slot="empty"]` | A `tpl-empty` clone when the view has no rows: slot `title`; slot `text` is `hidden` until you give it a second line. Clear the container otherwise. |
| `[data-slot="loading"]` | Six placeholder rows, shown by the stylesheet until `data-phase="ready"`. Nothing to do. `tpl-loading-row` is one more such row, should you want a different number. |
| `[data-slot="more"]` | A `tpl-show-more` clone (`show-more`, id `show-more`) when there are more than 200 rows. Clear the container otherwise. |

## Shortcuts dialog (`#shortcuts`)

Open with `showModal()` (`openShortcutsHelp` in `shortcuts.js`, from the `?` key and `#shortcuts-button`); `#shortcuts-close` (`close-shortcuts`), Escape and a click on the backdrop close it. Focus returns to what had it.

## What the styles assume

- Motion is in the stylesheet (120 to 200 ms, plus the slow pulse of the loading rows) and all of it is off under `prefers-reduced-motion`. Do not animate from JavaScript, and do not wait on `transitionend` or `animationend` without the reduced-motion fallback described for `data-leaving`.
- The ledger layout (list, priority and due date in columns) appears by itself when the sheet is at least 680px wide and the pointer is a mouse; otherwise rows have two lines. Never measure for it.
- Hover-only controls (a list's options button, a row's handle) are always visible on touch screens.
- Titles, names and notes carry `dir="auto"`; leave it in place.
- Focus is never styled from JavaScript. Every control shows its own `:focus-visible` ring.

## Icons

`i-search`, `i-keys`, `i-plus`, `i-sort`, `i-chevron`, `i-chevron-left`, `i-chevron-right`, `i-grip`, `i-more`, `i-notes`, `i-calendar`, `i-check`, `i-close`, `i-saved`, `i-saving`, `i-unsaved`.

## Classes worth knowing

You should not need to add classes. If a new piece of markup is unavoidable, these are the shared ones:

| Class | Use |
|---|---|
| `btn` + `data-variant="quiet|outline|primary|text"`, optional `data-size="small"` | Buttons |
| `icon` | An icon from the sprite |
| `kbd` | A key cap |
| `tab` | A list's colour tab; takes its colour from `data-color` on itself or an ancestor |
| `tally` > three `tally__stroke` | The priority mark; reads `data-priority` from an ancestor |
| `vh` | Visually hidden, still read by screen readers |
