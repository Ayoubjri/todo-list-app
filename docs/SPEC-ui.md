# To-do list: interface specification

A personal to-do list web app. The client's brief, in full: **"a professional and modern todolist"**. This document says how the interface behaves. `DESIGN.md` in the same folder says how it looks. `SPEC-core.md` in the same folder defines the data and logic modules the interface is built on (`app/js/text.js`, `dates.js`, `quickadd.js`, `views.js`, `model.js`, `store.js`). Read all three before writing code.

## Where it runs

The app is published as a static page inside a host viewer (a sandboxed frame on claude.ai). The host draws its own bar above the page with the page's title and its Comment and Share controls; the app starts below that and owns the rest of the window. The same files also run on any plain static web server with no host at all.

Hard rules of the host (breaking one makes the page fail silently):

- **No build step.** Plain HTML, one stylesheet, ES modules loaded by relative path (`<script type="module" src="js/app.js">`). No bundler, no minifier, no framework, no dependencies, no CDN scripts.
- **Network:** the only outside resource allowed is one Google Fonts stylesheet `<link>` (fonts.googleapis.com, which pulls font files from fonts.gstatic.com). No other remote request of any kind: no remote images, no fetch, no analytics. Icons are inline SVG.
- **Not available in the frame, so never call them:** `alert`, `confirm`, `prompt`, `window.print`, `window.open`, file downloads (`<a download>` or script), clipboard reads. Dialogs are built into the page. A form has nowhere to submit: handle `submit` in script with `preventDefault()`.
- `navigator.clipboard.writeText`, fullscreen and audio only from a click handler, with the refusal caught. (This app needs none of them.)
- **Sizing:** `height: 100%` on `html` and `body` for the one-screen app, never `100vh`. The viewport meta is exactly `<meta name="viewport" content="width=device-width, initial-scale=1">` (no `viewport-fit`).
- **Head:** `<title>To-do list</title>` followed immediately by `<meta name="claude:search" content="...">` (two to four plain sentences, under 600 characters, on what the page is, what a person does in it, how it looks, and other names for it; it must name no person and no one's saved data).
- **Themes:** the host sets `data-theme="dark"` or `data-theme="light"` on the root element, or nothing, in which case only `prefers-color-scheme` decides. The stylesheet follows the exact token structure in `DESIGN.md`. The app has no theme switch of its own.
- **Location hash:** only a plain `#name` survives between the host's address bar and the page: ASCII letters, digits and hyphens. Never `#/path`, `#key=value`, a query string or `pushState`. Never use the names `settings`, `sidebar`, `customize`, `upgrade`, `downloads` or anything starting with `comment-`.
- **`localStorage`** may be missing or throw: every access is inside try/catch and the app works without it. It is used directly by the interface only for conveniences (the last view, sort choices); tasks go through `store.js`.
- **Reloads:** publishing a new version reloads the page for everyone who has it open. The app keeps what the person was in the middle of (see "Surviving a reload").
- **Untrusted text:** task titles, notes and list names are data. They reach the DOM only through `textContent`, `value` or `setAttribute` on safe attributes. Never `innerHTML`, `insertAdjacentHTML`, `outerHTML` or `document.write` with anything that is not a literal in the source. List colours are keys from `LIST_COLORS` mapped to classes, never raw CSS from data.
- Keyboard focus is always visible. `prefers-reduced-motion` is respected. Every form control has a stable `id` and a label.

## Files

```
app/                 the published site: nothing but the files the page needs goes in here
  index.html         the shell: landmarks, the icon sprite, <template> elements, the help dialog
  css/app.css        every style; tokens first
  js/app.js          entry: creates the store, holds interface state, routing, the render loop, time
  js/actions.js      every command a person can give (add, complete, delete, move, undo...), in one place
  js/store.js, model.js, views.js, dates.js, quickadd.js, text.js   the core modules: data, rules, dates and the shorthand (docs/SPEC-core.md)
  js/ui/dom.js       small DOM helpers (cloning a <template>, finding slots and controls, setters that write only what changed, focus helpers)
  js/ui/nav.js       navigation: views, lists, counts, search field, status line, the index bar and lists panel on small screens
  js/ui/header.js    the main header: title, date, today's progress, the Completed count
  js/ui/banners.js   the banners above the add-task field
  js/ui/tasklist.js  the task list: sections, rows, empty and loading states
  js/ui/editor.js    the in-place task editor that a row expands into
  js/ui/composer.js  the add-task field with shorthand chips
  js/ui/popover.js   popovers and menus (due date with its calendar, priority, list, list options, sort)
  js/ui/toast.js     toasts and the live region for announcements
  js/ui/dragsort.js  drag to reorder
  js/ui/shortcuts.js keyboard shortcuts and their help dialog
tests/
  support/serve.mjs     tiny static server
  support/harness.cjs   shared set-up for browser tests (read it before writing one)
  support/fake-claude.cjs   stand-in for the host's window.claude
  support/widgets/      a page that shows the popover, calendar, drag and shortcut modules on their own, for the widget-*.test.cjs files
  unit/*.test.mjs       unit tests of the core modules and of the stand-in
  e2e/*.test.cjs        browser tests: node:test + the harness, CommonJS
```

## How the code is organised

Small modules with one job each, wired together in `app.js`. Keep to this shape so that several people can work on it in turn:

- **One direction of data.** `store` (data) and the interface state in `app.js` are the only sources of truth. `app.js` derives a plain view model from them (using `views.js`, `dates.js`) and hands it to each interface module's `render(model)`. Interface modules never read the store and never keep their own copy of tasks.
- **Commands go through `actions.js`.** Interface modules receive the `actions` object and call it from event handlers (`actions.toggleDone(id)`, `actions.addTask(draft)`, `actions.openTask(id)`, `actions.navigate(view)`...). An action does the store mutation, registers the undo, shows the toast, makes the announcement and settles focus. That keeps every consequence of a command in one place and makes the keyboard shortcut, the button and the menu item behave identically.
- **Interface modules are factories**: `createNav(root, actions)`, `createTaskList(root, actions)`, `createComposer(root, actions)` and so on, each returning an object with `render(model)` and whatever focus helpers the others need. No module-level mutable state; no module reaches into another module's DOM.
- **Events are delegated**: one listener per event type on each module's root, finding the row through `closest('[data-task-id]')`. No listeners per row.
- **Rendering is incremental.** `render` is scheduled at most once per animation frame. Rows are keyed by task id and patched in place; text is written only when it changed (compare before assigning). Unchanged tasks keep their object identity in the store's state, so `previousTask === task` means the row needs no work.
- **Markup comes from `<template>` elements in `index.html`** (cloned with `cloneTemplate` from `dom.js`, then filled through `textContent` and attributes). Never from HTML strings.
- Every module starts with a short comment saying what it owns and listing its exports. JSDoc on exports.
- `document.body.dataset.phase` always equals the store's `phase` (`connecting`, `loading`, `ready`), and `document.body.dataset.mode` its `mode` (absent while it is null). Styles and tests rely on it.

## Tests

`tests/support/harness.cjs` gives browser tests one server and browser per file and `openApp(options)`, which opens the app in a fresh context with the clock starting at Thursday 12 March 2026, 10:00 UTC, optionally inside a stand-in for the host (`host: {...}`), optionally with saved browser data. `app.close()` fails the test if the page logged an error or warning, made a request to another site, or got a 4xx/5xx. Read the file before writing tests.

- Run with `npm run test:e2e` from the project root (all files) or `node --test tests/e2e/<file>.test.cjs` (one file). `npm test` runs the unit tests of the core modules; both must stay green.
- Find elements the way a person does: by role and accessible name (`page.getByRole('checkbox', { name: 'Complete “Buy milk”' })`), by label, by placeholder, by text. Use a CSS selector only where no such handle exists. The names in this document are the contract.
- Time: the page clock runs naturally from the start moment. Jump with `page.clock.fastForward(ms)` (fires timers on the way) instead of waiting; set a new date with `page.clock.setSystemTime(...)`.
- Playwright is the only development dependency (`npm install`, then `npx playwright install chromium`). The app itself has none.

## Interface state

Kept in `app.js`, separate from the store's data:

```js
{
  view: { type: 'all' | 'today' | 'upcoming' | 'completed' | 'list' | 'search', listId?, query? },
  pages: number,                 // how many pages of 200 rows the view shows: 1, and one more with each `Show more`
  sort: { all: 'manual' | 'due' | 'priority', lists: { [listId]: 'due' | 'priority' } },   // remembered in localStorage key 'todolist:ui', as is the last view
  search: string,                // what the search field holds; the view follows it after a short pause
  searchFrom: null | { view, scroll, pages },   // while the view is a search: where to return to
  naming: null | { kind: 'new' } | { kind: 'rename', id },   // the in-place name field of the navigation
  editingId: string | null,      // the task whose editor is open
  draft: { text, picked: { due?, priority?, list? }, ignore: [] },   // the composer
  today: 'YYYY-MM-DD',           // recomputed at local midnight and when the page becomes visible again
  narrow: boolean,               // the window is below 900px
  listsOpen: boolean,            // the lists panel of small screens is open
  savingSlowly: boolean          // an account save has been running for more than 400 ms: the status line says `Saving…`
}
```

Tasks whose `done` was just toggled (they keep their place for 900 ms) and the undo entries are kept beside it, in `app.js` and `actions.js`.

Rendering is a function of (store state, interface state). The task list reconciles by task id: existing row elements are kept and patched, never rebuilt, so focus, text selection and scroll position survive every update. A field that has focus is never overwritten by an update that came from storage.

## Routing

`#all` (also the default and the fallback for an unknown hash), `#today`, `#upcoming`, `#completed`, `#list-<id>`. Navigation items are real links (`<a href="#today">`), so the back button works. On load and on `hashchange` show the view the hash names (a `hashchange` that names the view already shown changes nothing: it is the echo of a navigation the app made itself, and must not end a search typed since); a list that no longer exists falls back to `#all`. With no hash, start in the last view used (from `todolist:ui`) or All tasks. Search is not in the hash.

## Navigation

- Views: `All tasks`, `Today`, `Upcoming`, `Completed`. Each shows its count of open tasks except Completed. The current one has `aria-current="page"`.
- Lists: colour mark, name (`dir="auto"`), count of open tasks. An options button on each, with the accessible name `List options for “Work”` (visible on hover and focus, always visible on touch layouts), opens a menu: `Rename`, a row of colour choices (radio group over `LIST_COLORS`), `Delete list`. On layouts under 520px the colour choices sit in two rows of four, so that each is at least 44px wide.
- `New list` turns into a text field in place (accessible name `List name`, `maxlength` 40). Enter, or leaving the field with a name in it, creates the list (the next colour in `LIST_COLORS` not yet in use) and opens it; Escape or an empty name cancels. A name that matches an existing list (`store.addList` then returns that list's id) just opens that list.
- Rename edits the name in place in the same way: Enter or leaving the field saves, Escape cancels, an empty name keeps the old one.
- Deleting a list keeps its tasks (they lose their list). It happens at once with a toast `Deleted list “Work”` and `Undo`; focus goes to the same control of the next list, else the previous one, else `New list`. Undo gives the list back with its colour and position, on the tasks that had it and still have no list.
- While `problem` is `lost`, `New list` and the options buttons are disabled. Sort and search stay usable: they change the view, not the data.
- Search field with placeholder `Search`. Typing shows results live (after a 120 ms pause) as a temporary view; clearing the field or Escape returns to the view the person was in. While the field has text it holds a `Clear search` button, which empties it and keeps focus in it.
- `Keyboard shortcuts` button opens the help dialog.
- Status line, from the store's `mode`, `saving` and `problem`:
  - account: `Saved to your account`, or `Saving…` while `saving` is true for longer than 400 ms
  - browser, no host: `Saved in this browser`
  - browser with problem `unreachable` or `view-only`: `Saved in this browser only`
  - memory: `Not saved`
  - any mode with problem `lost`: `Connection lost` (`data-status` `memory`)

  The status element also takes `data-status` for its icon: `account`, `saving`, `browser`, `browser-only` or `memory`, in the same order as the texts above.
- The first control in the page is a `Skip to tasks` button, visible only while it has focus. It moves focus to the add-task field, or to the main region in views that have no add-task field.
- Below 900px the same `nav` is laid out in three pieces. The search field is a strip across the top of the window. The four views are an index bar fixed at the bottom, each with its count, followed by a `Lists` button (`aria-expanded`, `aria-controls`). That button opens the lists panel above the bar: the lists with their options, `New list`, `Keyboard shortcuts` and the status line. Opening the panel moves focus to its first control; Escape, a tap outside it, or choosing a list closes it, and focus returns to the `Lists` button. While closed the panel is `inert`; while open, everything outside the navigation is `inert`, except the floating layer (so that a list's options menu works there) and the toast (so that its `Undo` stays within reach). While a list is the current view the `Lists` button is marked `data-current`. Follow the width with `matchMedia` so that widening the window puts everything back in the sidebar, never inert.

## Main header

- Title: the view's name, the list's name, or `Search`.
- All tasks, Today, Upcoming and list views: today's date (`formatLong`) and today's progress from `progressToday`: `3 of 6 done today` with a visual measure (the day rule in `DESIGN.md`), or `Nothing due today` when total is 0. The measure is hidden from assistive technology; the words are real text and carry the same information.
- All tasks and list views: a sort button whose accessible name is `Sort: My order` (it shows the current choice) opening a menu of `menuitemradio` items `My order`, `Due date`, `Priority`. The choice is remembered per view (All tasks, and each list separately).
- Completed: the number of completed tasks and a `Delete completed tasks` button (acts at once, toast `Deleted 23 completed tasks` with `Undo`; disabled while nothing is completed).
- Search: the number of results in the date's place (`3 results`, `1 result`; nothing while there are none, where the empty state speaks); no date, no measure, no sort.
- In Completed and Search the measure's line stays as a plain hairline without ticks, so that the list starts at the same height in every view.

## Banners (above the composer; several can stack)

| When | Text | Actions |
|------|------|---------|
| any task has the `sample` flag | `These starter tasks show how things work.` | `Remove starter tasks` (toast `Removed starter tasks`, `Undo`) |
| `leftovers > 0` | `3 tasks were saved in this browser while your account could not be reached.` (singular: `1 task was saved…`) | `Add them to my list`, `Discard` |
| `problem: 'slow'` | `Still loading your tasks. What you see may be out of date.` | none |
| `problem: 'unreachable'` | `Your account storage could not be reached, so tasks are being saved in this browser only.` | none |
| `problem: 'view-only'` | `You have view-only access to this page, so your tasks are saved in this browser only.` | none |
| `problem: 'full'` | `Storage is full. Delete completed tasks to make room.` | `Go to completed tasks` |
| `problem: 'lost'` | `The connection to your saved tasks was lost. Reload the page to keep working.` | none (changes are disabled) |
| `problem: 'blocked'` | `This browser is blocking storage, so tasks will be gone when you close this page.` | none |

Individual save failures from `store.onError` show a toast: `Could not save “<title>”. Check your connection and try again.` The title is that of the task or the name of the list; a failure that names nothing still on the page (a delete, a group of changes) reads `Could not save your changes.` Code `limit`: `You have reached 5,000 tasks. Delete completed tasks to make room.`, or for lists `You have reached 100 lists. Delete a list to make room.` When the connection is lost, the toast ends `Reload the page to keep working.` in place of the advice to try again: for every failure reported while `problem` is `lost`, whatever its code, and for the changes that were on their way when the connection went (the store reports those with the host's own code, a moment before `problem` changes).

## Composer

A `<form>` with the accessible name `New task` holding one single-line field: accessible name and placeholder `Add a task`, `dir="auto"`, `maxlength` 500 (a title's limit, so that nothing typed is ever cut when the task is saved), `enterkeyhint="done"`, `autocomplete="off"`. Hidden in Completed and Search.

- While the person types, `parseQuickAdd(text, { today, lists, ignore })` runs on every input event and each recognition is shown as a chip: the due date (`formatDue` label), the priority (`High`), the list (its name, or `New list “name”` when it does not exist yet). Each chip has a remove button (`Remove due date`, `Remove priority`, `Remove list`).
- Three small buttons set the same things by hand: `Due date` (opens the date popover), `Priority` (a menu of `menuitemradio` items `None`, `Low`, `Medium`, `High`), `List` (a menu of `menuitemradio` items `No list` and each list). A value picked by hand wins over a typed one, and from then on typed words of that kind stay in the title as ordinary text. After a pick, focus goes to the field. Picks stay when the text is emptied by hand and are reset after adding.
- Context defaults, shown as chips like any other: in Today the due date is today; in Upcoming it is tomorrow; in a list view the list is that list. Typed or picked values win.
- Removing a chip means "none of that": the type is added to `ignore` (so the typed word stays in the title as ordinary text) and any picked value or default for it is dropped.
- Enter adds the task (never while `event.isComposing`). An `Add task` button does the same for touch and pointer; it is disabled while the title would be empty. After adding: the field is cleared and keeps focus, picks and ignores reset, the new task is at the top in My order, and `Added “<title>”` is announced politely. If the list is new it is created first. If the new task is not shown in the current view (its due date or list puts it elsewhere), a toast says `Added “<title>”` as well, so that a sighted person sees where it went.
- An empty or whitespace-only title adds nothing.
- If the save of a task that was just added fails and the field is still empty, the text goes back into the field as it was typed (shorthand, removed chips and picks included), and the toast ends `It is back in the add-task field.` (When it failed because the connection was lost the text goes back all the same, into the field that is now disabled, and the toast ends `Reload the page to keep working.`)
- Escape blurs the field and keeps the text.
- While the store is `connecting` or `loading`, and when `problem` is `lost`, the field is disabled, and the pick buttons, `Add task` and the remove buttons of its chips with it (what was typed stays to be read); while connecting or loading its placeholder is `Loading your tasks…`.
- A hint `Enter to add` is visible while the field has text. While the field is empty, the hint `Type a date, !priority or #list` is shown instead where there is room.
- Chips, the three pick buttons, the hint and `Add task` share one line under the field, which is shown while the field has focus or text (see `DESIGN.md`). Chips come first, then the pick buttons. A pick button is shown only while its value is not set.

## Task rows

Each row is a list item in a `<ul>`:

- Drag handle button (My order in All tasks and list views only; visible on hover and focus, always visible on touch layouts): `Reorder “<title>”`.
- Checkbox: a real `<input type="checkbox">` with a visually styled mark. Its accessible name is `Complete “<title>”` in every view and state; whether the task is done is the checkbox's checked state, not its name.
- Title (`dir="auto"`), as a button that opens the editor. Its visible text is the title and its accessible name is `Edit “<title>”`. Long titles wrap; nothing is truncated.
- Due date: `formatDue` label, with the tone in `data-tone` (`overdue`, `today`, `soon`, `later`). Overdue and today differ in more than colour (an icon or shape).
- Priority marker for 1 to 3, distinguishable without colour, with accessible text (`High priority`).
- List tag (colour mark and name), except in that list's own view.
- A notes indicator when notes are not empty (`Has notes`).
- In Completed: the completion date in place of the due date.

Clicking anywhere on the row that is not a control opens the editor.

**Completing.** Checking the box calls `store.updateTask(id, { done: true })` at once (never delay the save: the page may close). The row then *lingers*: it stays exactly where it is for 900 ms in its new look (mark drawn, title struck through) and only then leaves the view or moves to its new place; the delay lets a mis-click be put right by clicking again, which reverses the change and ends the lingering. A toast `Completed “<title>”` offers `Undo`. Un-completing (in Completed or Search) works the same way in reverse: toast `Marked “<title>” as not done`, `Undo`.

How to linger: `app.js` keeps a map of task id to the task as it was before the toggle, with a timer per entry. While an id is in the map, the view model is computed as if the task still had its old `done` value (so it keeps its position in every view), but the row is drawn with the real one. Navigation counts and today's progress always use the real state, so they change at once. When the row finally leaves and it holds keyboard focus, focus moves to the same control in the next row (or the previous one, or the main region when the view is now empty: not the add-task field, which would bring up the on-screen keyboard on a phone and take `Ctrl+Z` for itself). Under reduced motion the row still lingers, then disappears without animation.

**Sections.** Today shows `Overdue` (when not empty) and `Today`. Upcoming groups by day (`groupByDue`): heading `Tomorrow`, a weekday name for the next six days, otherwise the date; each heading carries the full date. Completed and the other views are flat. A row does not repeat its section's heading: in Upcoming, and under `Today` in the Today view, rows show no due date; rows under `Overdue` keep theirs. More than 200 rows in a view: show the first 200 and a `Show more` button that adds 200 at a time.

**Empty states** (an invitation to act, in the interface's voice):
- All tasks: `No tasks yet.` / `Add your first one above.`
- Today: `Nothing due today.`
- Upcoming: `Nothing scheduled.` / `Give a task a due date and it appears here.`
- Completed: `No completed tasks yet.`
- A list: `No tasks in this list.`
- Search: `No tasks match “<query>”.`

**Loading.** While `phase` is `connecting` or `loading`: placeholder rows (no animation loop under reduced motion) with `aria-busy` on the list.

## Editor (in place)

Opening a task expands its row into an editor; no modal and no side panel. One editor at a time: opening another closes the first. The editor is a `role="group"` with the accessible name `Edit task`; focus moves to its title field with the caret at the end.

- Title: a field that grows with its text (a `textarea` whose height follows its content: set `height` from `scrollHeight` on input and on open). It is single-line data: Enter closes the editor, pasted line breaks become spaces. `maxlength` 500.
- Notes: a multi-line field that grows the same way up to about twelve lines and then scrolls, placeholder `Notes`, `dir="auto"`, `maxlength` 5000.
- `Due date`: a button showing the current label or `No due date` (accessible name `Due date: Tomorrow`); opens the date popover.
- `Priority`: a radio group `None`, `Low`, `Medium`, `High`.
- `List`: a button showing the current list (accessible name `List: Work`, or `List: No list`) that opens the same kind of menu as the composer's, with one more item at the end, `New list…`, which swaps the menu's content for a name field (`List name`); Enter creates the list and assigns it, Escape goes back.
- `Delete task`: deletes at once (toast `Deleted “<title>”`, `Undo`) and moves focus to the next row.
- `Done`: closes the editor.

Saving: due date, priority and list are saved the moment they change. Title and notes are saved when the field loses focus, when the editor closes, and after 800 ms without typing. An empty title is not saved (the old one stays). Escape, `Done`, Enter in the title, clicking outside the row, or opening another task all close the editor and save. When it closes, focus returns to the row's title button. The editor closes on the click outside the row, not on the press, so that the click still lands where it was aimed.

While its editor is open, a row keeps the place that its due date, priority and list gave it when it was opened, so that changing them does not move or remove the row under the person; it goes to its new place when the editor closes. In search results it also stays when its title or notes stop matching. Completing is not held back this way.

If the task is deleted elsewhere while its editor is open, the editor closes. If it changes elsewhere, fields that do not have focus update. If it is completed elsewhere, what was typed is saved and the row leaves at once, without lingering.

While `problem` is `lost`, title and notes are read-only, so that what was typed can still be read and copied; the due date, priority, list and `Delete task` controls are disabled; `Done` still closes the editor.

## Date popover

A dialog (`role="dialog"`, accessible name `Due date`) with two parts. Choosing anything applies it, closes the popover and returns focus to the button that opened it. Escape or a click outside closes it without changing anything.

1. Quick choices, each a button showing what it means on the right: `Today` (`Thu`), `Tomorrow` (`Fri`), `Next week` (`Mon, Mar 16`: the Monday after today), `No date`.
2. A one-month calendar (no native date input: it behaves too differently between browsers and commits half-typed dates).
   - Header: the month and year (`March 2026`, in an element with `aria-live="polite"`), buttons `Previous month` and `Next month`.
   - A grid (`role="grid"`, labelled by the month heading) with a header row of weekday initials (`M T W T F S S`, each with its full name as `abbr`/accessible name; weeks start on Monday) and one button per day in the cells. A day button's accessible name is the full date (`Friday, March 20, 2026`); today has `aria-current="date"`; the task's current due date has `aria-pressed="true"`. Days of the neighbouring months are not shown (empty cells).
   - Opens on the month of the current due date, or of today when there is none. Focus starts on the current due date, else today.
   - Keys inside the grid (roving `tabindex`, one day button in the tab order): arrows move by a day or a week, `Home`/`End` to the start/end of the week, `PageUp`/`PageDown` by a month (staying on the same day number where it exists, else the month's last day), Enter or Space picks. Moving past the edge of the month shows the neighbouring month.
   - Past days can be picked (they simply read as overdue).

## Popovers and menus

One implementation. Opens next to its anchor and stays inside the window (flips above when there is no room below; on narrow screens a menu spans the width with 16px gutters, while the date popover keeps its own width). Focus moves to the checked item if there is one, else the first; in a menu that mixes commands with a row of choices (a list's options) it starts on the first command; Up, Down, Home and End move between menu items (wrapping), and typing a letter jumps to the next item starting with it; Escape closes and returns focus to the anchor; a click outside closes. Menus use `role="menu"` with `menuitem` or `menuitemradio`; the date popover is a `role="dialog"` with an accessible name. Only one is open at a time.

## Toasts, undo and announcements

- One toast at a time, at the bottom of the window (above the index bar on small screens). It stays 6 seconds; the countdown pauses while the pointer is over it or focus is inside it. A new toast replaces the old one. It never covers the add-task field or takes focus. While the lists panel is open on a small screen the toast lies above the panel and stays usable.
- Titles quoted inside toasts and announcements are shortened to 40 characters followed by `…`.
- Undo is offered for: completing and un-completing, deleting a task, deleting a list, deleting completed tasks, removing starter tasks. Each undo restores exactly what its action changed and nothing else. `Ctrl+Z` / `Cmd+Z` outside a text field performs the most recent undo that has not been used yet (the last 20 are kept, even after their toast has gone). Using an undo closes its toast and announces `Undone`. While `problem` is `lost` nothing can be undone: toasts show no `Undo` and `Ctrl+Z` does nothing.
- Whenever the control that held focus goes away and this document names no other place, focus goes to the main region (never to the add-task field: on a phone that would bring up the keyboard).
- Announcements for screen readers go through one visually hidden `aria-live="polite"` region that is in the page from the start (the toast's text is announced through it too, so the toast itself needs no live role): added (`Added “<title>”`), completed, deleted, moved (`Moved to position 3 of 8`), undone, view changes (`Today, 3 tasks`), a problem banner's text when it appears, and the result of the leftovers banner (`Added 3 tasks to your list`, `Discarded 3 tasks`). Write the same text twice in a row by clearing the region first, so that it is announced again.

## Reordering

In My order in All tasks and list views:

- Drag the handle with mouse, pen or touch (pointer events; the handle has `touch-action: none`). The row lifts, the others make room, the list scrolls when the pointer nears its top or bottom edge. Dropping calls `store.reorder(moveInOrder(orderedTasks, id, toIndex))`, where `orderedTasks` are all the tasks of the view, those beyond `Show more` included, and announces the new position (`Moved to position 3 of 8`). A list view reorders among its own tasks; the tasks of other lists keep their places. Escape during a drag cancels it.
- The row whose editor is open has no handle. A drop is not a click: it opens nothing, and an editor open in another row stays open with its text. A drag ends without a move when the rows, their order, the open row or the right to reorder change under it; any other redraw leaves it alone.
- Keyboard: with focus on a row's checkbox, title button or handle, or on a button of its open editor, `Alt+ArrowUp` and `Alt+ArrowDown` move it one place; focus stays on the same control and the new position is announced. At the top and at the bottom nothing happens and nothing is said. On the last row shown, while more rows wait behind `Show more`, `Alt+ArrowDown` moves the task among those and shows the next 200, so that the row stays under its focus. While nothing may change (`problem: 'lost'`, or the tasks are still loading) the keys do nothing and say nothing, and a drag that is under way is dropped back where it began. In the editor's text fields and radio groups the keys keep their own meaning (the caret, the choice).
- In other sorts and views there is no handle, and Alt+arrows announce `Switch to My order to reorder`.

## Keyboard shortcuts

Letter shortcuts also work on keyboard layouts without Latin letters (Persian, Arabic, Cyrillic and others): when the key typed is not a Latin letter, the physical key decides (`event.code`). The digits `1` to `4` follow the same rule, and `؟` opens the help like `?`. A layout that types other Latin letters or signs on those keys (Dvorak, AZERTY) goes by what it types. Single-key shortcuts are ignored while focus is in a text field or select, or anywhere inside the editor, a popover, a menu or a dialog, and whenever Ctrl, Cmd or Alt is held (except the combinations listed). Never use Alt plus a letter (the host uses those). Escape always works.

The "focused task" is the row that contains keyboard focus. Rows are not focusable themselves: Tab moves through each row's own controls as in any page, and the arrow keys are a faster way down the list. `ArrowDown`/`J` and `ArrowUp`/`K` move to the same kind of control in the next or previous row (checkbox to checkbox, otherwise the title button); when focus is not in the list at all, `ArrowDown`/`J` goes to the first row's title button. On the last row `ArrowDown`/`J`, and on the first row `ArrowUp`/`K`, do nothing of their own. Enter on a row's checkbox opens the task too (Space toggles it, as on any checkbox).

| Keys | Action |
|------|--------|
| `N` | Focus the add-task field (from Completed or Search: go to All tasks first) |
| `/` | Focus search |
| `1` `2` `3` `4` | All tasks, Today, Upcoming, Completed |
| `ArrowDown` / `J`, `ArrowUp` / `K` | Move focus to the next / previous task |
| `Enter` | Open the focused task |
| `X` (or Space on the checkbox) | Complete or un-complete the focused task |
| `Delete` or `Backspace` | Delete the focused task |
| `Alt+ArrowUp`, `Alt+ArrowDown` | Move the focused task up / down |
| `Ctrl+Z` / `Cmd+Z` | Undo (either key on every platform; in a text field it is the field's own undo) |
| `?` | Show keyboard shortcuts |
| `Escape` | Close what is open, innermost first: a menu or popover, then the editor, then the lists panel, then a search (clearing it); in the add-task field it leaves the field |

The help dialog is a native `<dialog>` opened with `showModal()`, with a `Close` button; focus returns to where it was. It lists the same keys with short labels: `New task`, `Search`, `Go to All tasks, Today, Upcoming, Completed`, `Next task, previous task`, `Open task`, `Complete task`, `Delete task`, `Move task up, move task down`, `Undo`, `Keyboard shortcuts`, `Close or go back`. Keys are drawn as key caps; the arrow keys are arrow glyphs with the hidden names `Down arrow` and `Up arrow`.

## Time

`today` comes from `todayKey()`. A timer set with `msUntilNextDay()` and a `visibilitychange` listener update it and re-render, so a page left open overnight shows the right day. Nothing derived from the clock is ever written to storage.

## Surviving a reload

The host exposes `window.claude.hot` on hosted pages. Boot like this, exactly:

```js
const hot = window.claude?.hot;
hot?.snapshot?.(() => interfaceSnapshot());   // plain JSON: view, search query, composer text, the open editor's id with its unsaved title and notes, list scroll position, pages shown, the field that had focus
if (hot?.ready) hot.ready(start); else start(hot?.data ?? {});
```

`start(data)` restores from `data` when it has content, otherwise starts normally. The snapshot is

```js
{
  view: 'all' | 'today' | 'upcoming' | 'completed' | 'list-<id>',   // the hash name; during a search, the view the search returns to
  search: string,                 // the search text; not empty = the results are showing
  searchFrom: null | { scroll, pages },   // during a search: how far the view to return to was scrolled, and its pages
  scroll: number,                 // the list's scroll position (of the results, during a search)
  pages: number,                  // pages of 200 rows shown (of the results, during a search)
  draft: { text, picked, ignore },   // the composer
  editor: null | { id, title?, notes? },   // title and notes only while they are unsaved
  focus: null | 'composer' | 'search' | 'title' | 'notes'   // the field the person was typing in
}
```

Every part is checked before it is used, and a part that is missing or malformed is ignored. After a reload the editor reopens and the restored text is saved like anything typed. Focus returns to the field the snapshot names, once that field can take it (the add-task field is disabled until the tasks have loaded): the add-task field, the search field, or the editor's title or notes, with the caret at the end. A restored editor with no field named gets focus in its title. Focus that the person has moved elsewhere in the meantime is left alone, and nothing but these four fields is given focus. Ending a restored search returns to the view it was started from, scrolled and paged as it was; so does ending a search without a reload. If the task of a restored editor is not shown in the restored view, its unsaved title and notes are saved at once instead of being dropped. Also call `store.flush()` on `pagehide`.

## Wiring the store

```js
const store = createStore({ claude: window.claude, storage: safeLocalStorage() });
store.subscribe(render);
store.onError(showSaveError);
window.addEventListener('storage', (e) => store.handleStorageEvent(e));
store.start();
```

`window.claude` exists only on a hosted page. Never read any other member of it than `use` and `hot`.

## Quality floor

- Works from 320px to very wide windows; no horizontal scrolling at any width; at least 16px side gutters; touch targets at least 44px on touch layouts.
- Everything reachable and operable by keyboard alone, in a sensible order; focus is never lost (after deleting, completing, closing, moving).
- Usable by screen reader: landmarks (`nav`, `main`), one `h1`, headings for sections, names on every control, state changes announced.
- Text contrast at least 4.5:1, UI boundaries at least 3:1, in both themes.
- No layout shift when counts change or rows arrive; digits that sit in columns use tabular numerals.
- 1,000 open tasks: typing in the composer and toggling a task stay responsive (no full re-render per keystroke).
- No console errors or warnings in normal use.
