# To-do list: core modules specification

This is the data and logic layer of a personal to-do list web app. The user interface is built separately on top of these modules, so the exports below are a contract: keep the names and signatures exactly.

## Project

```
todo-list-app/
  package.json            "type": "module"; `npm test` runs node --test "tests/unit/**/*.test.mjs"
  app/                    the published site (static files only, no build step)
    js/text.js            pure text folding helpers (fold, listSlug)
    js/dates.js           pure date helpers
    js/quickadd.js        pure parser for the composer's shorthand
    js/views.js           pure filtering, sorting, grouping, counting, ordering, search
    js/model.js           data shapes: constants, ids, validation, starter tasks
    js/store.js           persistence and sync (account storage or this browser)
  tests/unit/*.test.mjs   node:test suites, one per module
  tests/support/fake-claude.cjs   test double for the host page's `window.claude`
```

Rules for all code:
- Plain modern JavaScript ES modules that run unbundled in current browsers and in Node 22. No dependencies, no TypeScript, no build step.
- Modules are pure where marked pure: no DOM, no `window`, no `localStorage`, no reading the clock except through parameters.
- JSDoc on every export (types and one line of purpose). Comments explain why, not what.
- Every user-supplied value is untrusted data: never build HTML from it (this layer builds no HTML at all), and validate anything read from storage.
- Tests are written first, fail first, then pass (red, green). Use `node:test` and `node:assert/strict`. No test may depend on the real date: pass `today` and `now` explicitly.

Day keys: a calendar date is always a local-calendar string `YYYY-MM-DD` (a "day key"). Timestamps are epoch milliseconds (numbers).

---

## app/js/dates.js (pure)

```js
/** Local calendar date of a Date as 'YYYY-MM-DD'. */
export function toKey(date)
/** Today's day key in local time. */
export function todayKey(now = new Date())
/** True only for a well-formed key that names a real date ('2026-02-30' is false). */
export function isKey(value)
/** Local-midnight Date for a key, or null if the key is invalid. */
export function fromKey(key)
/** Key n days after (or before, n negative) the given key. Must be correct across DST changes and month/year ends. */
export function addDays(key, n)
/** Whole days from a to b (b - a). Correct across DST. */
export function diffDays(a, b)
/** 0 (Sunday) to 6 (Saturday). */
export function weekdayOf(key)
/** The Monday strictly after the given key. */
export function nextMonday(key)
/** First day of the month after the key's month. */
export function firstOfNextMonth(key)
/**
 * How a due date reads next to a task.
 * Returns { label, tone } where tone is 'overdue' | 'today' | 'soon' | 'later'.
 *   key < today:  tone 'overdue'; label 'Yesterday' for exactly one day ago, else 'Tue, Mar 10' (weekday, month, day), plus the year when it differs from today's year ('Tue, Mar 10, 2025').
 *   key == today: tone 'today'; label 'Today'.
 *   key == today+1: tone 'soon'; label 'Tomorrow'.
 *   today+2 .. today+6: tone 'soon'; label is the weekday name ('Monday').
 *   later: tone 'later'; label 'Mar 24', or 'Mar 24, 2027' when the year differs from today's.
 * Invalid key: { label: '', tone: 'later' }.
 */
export function formatDue(key, today, locale = 'en-US')
/** 'Thursday, March 12' (add the year only when it differs from today's year, if today is given). */
export function formatLong(key, locale = 'en-US', today = undefined)
/** Milliseconds from now until the next local midnight (always > 0). */
export function msUntilNextDay(now = new Date())
```

Use `Intl.DateTimeFormat` with the given locale for names. Never use `Date.parse` on a key or `toISOString()` for local dates (both go through UTC and break near midnight).

---

## app/js/quickadd.js (pure)

The composer accepts shorthand. `parseQuickAdd` reports what it recognised so the interface can show each recognition as a removable chip before the task is added.

```js
/**
 * @param {string} text  what the person typed
 * @param {{ today: string, lists?: {id: string, name: string}[], ignore?: ('due'|'priority'|'list')[] }} options
 * @returns {{
 *   title: string,                       // text with recognised tokens removed, inner whitespace collapsed, trimmed
 *   due: string|null,                    // day key
 *   priority: 1|2|3|null,                // null when none was typed
 *   list: { id: string|null, name: string, isNew: boolean }|null,
 *   tokens: { type: 'due'|'priority'|'list', text: string, start: number, end: number }[]   // in input order; start/end index into the original text
 * }}
 */
export function parseQuickAdd(text, options)
```

`listSlug(name)` and `fold(text)` already exist in `app/js/text.js` (lower case, diacritics stripped; `listSlug` also removes everything that is not a letter or digit). Import them from there wherever names or text are compared; do not write a second version.

Recognition rules (all matching is case-insensitive; a "token" is a run of non-whitespace delimited by whitespace or the ends of the text):

1. **Priority**: a whole token `!low`, `!med`, `!medium` or `!high`, anywhere in the text. Values: low 1, medium 2, high 3. If several appear, the last one wins and all of them are removed from the title. Anything else starting with `!` is ordinary text.
2. **List**: a whole token `#` followed by 1 to 40 characters that are Unicode letters, digits, `_` or `-`, anywhere in the text. A token that is only digits after the `#` (like `#42`) is ordinary text, as is a bare `#`. Matching against `lists`, using `listSlug` on both sides: an exact slug match wins; otherwise a unique prefix match wins (`#pers` matches `Personal` if no other list's slug starts with `pers`); otherwise it is a new list: `{ id: null, name: <the characters after # exactly as typed>, isNew: true }`. If several list tokens appear, the last wins and all are removed.
3. **Due date**: only as a phrase at the **end** of the text that remains after removing priority and list tokens. The phrase may be preceded by exactly one of the words `on`, `by`, `due`, `for`, `until`, `till`, which is removed with it. Phrases:
   - `today`, `tod`; `tomorrow`, `tmr`, `tmrw`
   - a weekday name or its common abbreviation: `mon`, `monday`, `tue`, `tues`, `tuesday`, `wed`, `weds`, `wednesday`, `thu`, `thur`, `thurs`, `thursday`, `fri`, `friday`, `sat`, `saturday`, `sun`, `sunday`: the next such day strictly after today (typing today's weekday means a week from today)
   - `next week`: the Monday after today; `next month`: the first day of next month
   - `in N day(s)` and `in N week(s)`, N from 1 to 365
   - a month and day in either order, month as a full English name or 3-letter abbreviation (`sept` also accepted), with an optional `st`/`nd`/`rd`/`th` on the day: `mar 24`, `March 24th`, `24 mar`, `24 March`. An invalid day for the month is not a date. It means the next such date on or after today (this year, or next year if already past).
   - an ISO date `YYYY-MM-DD` that is a real date (past dates allowed).
   A due phrase is recognised only if a non-empty title remains. `tomorrow` alone is a task titled "tomorrow" with no due date.
4. A type listed in `ignore` is not recognised at all: its text stays in the title.
5. Recognition never throws. Empty or whitespace-only text returns an empty title and nulls.
6. `tokens[].start`/`end` must index the original string exactly (the due token covers the preposition too).

Examples to cover in tests (today = `2026-03-12`, a Thursday; lists = Work, Personal, Side projects):
- `Send invoice to Northwind friday !high #work` gives title `Send invoice to Northwind`, due `2026-03-13`, priority 3, list Work.
- `Plan trip for tomorrow` gives `Plan trip`, due `2026-03-13`.
- `Call Friday's client` gives the whole text as title, no due.
- `Read "Tomorrow and tomorrow and tomorrow"` gives no due (the last token is `tomorrow"`, not `tomorrow`).
- `thursday` after text means `2026-03-19`.
- `Renew passport mar 24`, `Renew passport 24 March`, `Renew passport on march 24th` all give `2026-03-24`; `Taxes jan 5` gives `2027-01-05`.
- `Buy milk #side` matches Side projects by unique prefix; `#p` with lists Personal and Projects present is a new list named `p`.
- `Fix bug #42` keeps `#42` in the title.
- `Pay rent !HIGH` gives priority 3; `Wow!` and `!important thing` are plain text.
- `Meeting in 3 days`, `Report in 2 weeks`, `Review next week` (Monday `2026-03-16`), `Invoice next month` (`2026-04-01`).
- With `ignore: ['due']`, `Plan trip for tomorrow` keeps its whole text as the title.
- Right-to-left and non-Latin titles pass through untouched: `خرید نان tomorrow` gives title `خرید نان`, due tomorrow; `#کار` is a valid list token.

---

## app/js/model.js

Data shapes shared by storage and interface. Pure except `newId` (uses `crypto.getRandomValues`, present in browsers and Node 22).

```js
export const SCHEMA_VERSION = 1
export const LIMITS = { title: 500, notes: 5000, listName: 40, tasks: 5000, lists: 100 }
/** Priority values, lowest first. */
export const PRIORITIES = [
  { value: 0, key: 'none', label: 'None' },
  { value: 1, key: 'low', label: 'Low' },
  { value: 2, key: 'medium', label: 'Medium' },
  { value: 3, key: 'high', label: 'High' },
]
/** Colour keys a list may have; the stylesheet maps each to a colour. */
export const LIST_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple']

/** 20 characters from [a-z0-9], cryptographically random. */
export function newId()

/**
 * Turn anything read from storage into a valid Task, or null if it cannot be one.
 * A Task is: { id, title, notes, done, doneAt, due, priority, listId, order, createdAt, updatedAt, sample? }
 *   id         string, 1..64 chars of [A-Za-z0-9_-]        (passed separately: the document id)
 *   title      string, trimmed, newlines collapsed to spaces, 1..LIMITS.title chars (longer is cut); empty after trimming means null
 *   notes      string, at most LIMITS.notes chars; default ''
 *   done       boolean; default false
 *   doneAt     finite number or null; forced to null when done is false; when done is true and doneAt is missing, use updatedAt
 *   due        valid day key or null
 *   priority   0|1|2|3; anything else becomes 0
 *   listId     string id or null
 *   order      finite number; default 0
 *   createdAt  finite number; default `now`
 *   updatedAt  finite number; default createdAt
 *   sample     true only when the raw value is exactly true; otherwise the property is absent
 * Unknown properties are dropped. Never throws.
 */
export function normalizeTask(id, raw, now)

/** A List is { id, name, color, order, createdAt }. name trimmed, 1..LIMITS.listName chars; color one of LIST_COLORS (else 'gray'). Null if no usable name. */
export function normalizeList(id, raw, now)

/** The stored body of a task or list: the object without its id (ids live in the document path). */
export function taskBody(task)
export function listBody(list)

/**
 * Starter tasks shown on a person's first visit. Deterministic ids 'sample-1'..'sample-6', each with sample: true.
 * @param {{ today: string, tomorrow: string, now: number }} when
 */
export function sampleTasks(when)
```

Starter tasks, in this order (order values 1..6):
1. `Tick the box to complete a task`, due today
2. `Open a task to add notes, a due date or a priority`, due today, priority 2, notes `Notes hold the details: a link, a phone number, the thing you will need when you get to it.`
3. `Add tasks with shorthand, like: Pay rent friday !high #home`, due tomorrow, priority 3
4. `Drag the handle to put tasks in your own order`, no due date
5. `Press ? to see the keyboard shortcuts`, no due date, priority 1
6. `Open your new to-do list`, done: true, doneAt: now

---

## app/js/views.js (pure)

Everything the interface derives from the task list. Inputs are arrays of Task and List objects as defined above; never mutate them.

```js
/** View descriptors: { type: 'all' } | { type: 'today' } | { type: 'upcoming' } | { type: 'completed' } | { type: 'list', listId } | { type: 'search', query } */

/** Sort modes for the 'all' and 'list' views. */
export const SORTS = ['manual', 'due', 'priority']

/**
 * The tasks a view shows, in display order.
 *   all        open tasks. sort 'manual': order ascending. 'due': due ascending with undated last, ties by order. 'priority': priority descending, ties by due (undated last) then order.
 *   list       open tasks whose listId matches; same sorts as all.
 *   today      open tasks with due <= today: overdue first (oldest due first), then due today by priority descending, ties by order. `sort` is ignored.
 *   upcoming   open tasks with due > today, by due ascending, ties by priority descending then order. `sort` is ignored.
 *   completed  done tasks, most recently completed first.
 *   search     tasks matching the query (see matchesQuery), open ones first (by order), then done ones (most recent first). An empty query matches nothing.
 * Every sort is total and stable: the final tie-breaker is always id, so equal items never swap between renders.
 * @param {Task[]} tasks
 * @param {object} view
 * @param {{ today: string, sort?: 'manual'|'due'|'priority', lists?: List[] }} options
 */
export function tasksForView(tasks, view, options)

/** Upcoming tasks grouped by day: [{ key, tasks }] in date order (labels are the interface's job). */
export function groupByDue(tasks)

/** Open-task counts for navigation: { all, today, upcoming, lists: { [listId]: number } }. */
export function countOpen(tasks, today)

/**
 * Today's progress: done = tasks completed today (doneAt falls on `today` in local time); remaining = open tasks with due <= today; total = done + remaining.
 * @returns {{ done: number, total: number }}
 */
export function progressToday(tasks, today)

/** Case- and diacritic-insensitive match of every whitespace-separated query term against the task's title, notes or its list's name. */
export function matchesQuery(task, query, listName = '')

/** Order value that puts a new task before all the given tasks (minimum order - 1, or 0 for none). */
export function orderAtTop(tasks)
/** Order value after all the given tasks (maximum order + 1, or 0 for none). */
export function orderAtBottom(tasks)
/**
 * Order value strictly between two neighbours. `before`/`after` are the order values of the items that will sit above and below (null at an end).
 * Returns null when no distinct value fits between them (the caller then rebalances).
 */
export function orderBetween(before, after)
/** New evenly spaced order values (step 1024, starting at 1024) for tasks already in display order: [{ id, order }], only for tasks whose order would change. */
export function rebalance(orderedTasks)
/**
 * The updates needed to move one task to a new position within a displayed sequence.
 * @param {Task[]} ordered   the displayed sequence in manual order (including the moving task)
 * @param {string} id        the task being moved
 * @param {number} toIndex   its index in the sequence after the move (0-based, clamped)
 * @returns {{ id: string, order: number }[]}  usually one entry; several when a rebalance was needed; [] when nothing moves
 */
export function moveInOrder(ordered, id, toIndex)
```

---

## app/js/store.js

One store object the interface talks to. It keeps tasks and lists in memory, persists them, and reports changes. Two back ends:

- **account**: the host page provides `window.claude`, an object with `use(name)`; `await claude.use('db')` gives a document store and `await claude.use('user')` gives the viewer. Data lives in the viewer's private subtree. Details below.
- **browser**: `localStorage`. Used when there is no host, when the host has no store for this viewer, or when the viewer may not write.

```js
/**
 * @param {{
 *   claude?: object,                 // window.claude, if any
 *   storage?: Storage,               // localStorage-like, may be undefined or may throw
 *   now?: () => number,              // default Date.now
 *   today?: () => string,            // default todayKey()
 *   setTimeout?: Function, clearTimeout?: Function,   // injectable timers
 *   random?: () => number            // default Math.random; used only for retry jitter
 * }} options
 */
export function createStore(options)
```

### State

`store.getState()` returns the current immutable snapshot (a new object whenever something changed; unchanged tasks keep their object identity so the interface can compare with `===`):

```js
{
  phase: 'connecting' | 'loading' | 'ready',
  mode: 'account' | 'browser' | 'memory' | null,   // null only while connecting
  confirmed: boolean,        // account: the server has answered in full at least once; browser/memory: always true once ready
  tasks: Task[],             // every task, unordered (views.js orders them)
  lists: List[],             // ordered by `order`, then id
  samplePreview: boolean,    // starter tasks are being shown but nothing is stored yet
  saving: boolean,           // at least one write has not been confirmed
  problem: null | 'slow' | 'view-only' | 'unreachable' | 'full' | 'lost' | 'blocked',
  leftovers: number          // tasks stored in this browser from a visit when the account store could not be used
}
```

`problem` meanings (the interface words them):
- `slow`: a host exists and 10 s have passed since `start()` without a full answer from the server, whether the store is still connecting (`claude.use` alone can take more than 60 s) or already loading; what is shown may be out of date or empty. Cleared by the first confirmed tasks snapshot, and when the store settles on the browser back end instead.
- `view-only`: there is an account store but this viewer may not write to it; the store is in browser mode.
- `unreachable`: a host exists (`claude` was given) but no account store could be used (`use('db')` or `use('user')` resolved null, or the viewer has no id); the store is in browser mode.
- `full`: a write was refused with `quota_exceeded` (account) or the browser's storage is full.
- `lost`: the account store ended this page's access (a terminal error on a listener, or `revoked`/`not_granted`/`capability_disabled`/`capability_removed`). The store keeps showing what it has, accepts no further changes (mutations become no-ops that emit an error event), and never switches back end mid-session.
- `blocked`: `localStorage` is missing or throws; mode is `memory` and nothing outlives the page.

```js
store.subscribe(listener)   // listener(state) after every state change; returns an unsubscribe function. Notifications are coalesced: at most one per microtask.
store.onError(listener)     // listener({ op, id, code, message }) when a single change could not be saved; returns unsubscribe
store.start()               // begin loading; safe to call more than once
store.flush()               // Promise that resolves when no write is pending or in flight (also writes the browser blob immediately)
store.handleStorageEvent(event)   // browser mode: the interface forwards window 'storage' events here; a change to our key from another tab reloads the state
store.destroy()             // unsubscribe from everything, cancel timers
```

### Mutations

All mutations are synchronous, optimistic and never throw: the state changes at once, persistence follows, and a failure is reported through `onError` and `problem`. Before `phase` is past `connecting`, and when `problem` is `lost`, mutations do nothing and return null/undefined.

```js
store.addTask(fields)            // fields: { title, notes?, due?, priority?, listId?, order? }; order defaults to top (orderAtTop of open tasks). Returns the new id, or null if the title is empty after normalisation.
store.updateTask(id, patch)      // patch may hold title, notes, due, priority, listId, order, done. Sets updatedAt. Setting done true sets doneAt = now; false clears it. A finite `doneAt` given together with `done: true` is kept instead of now (the undo of un-completing uses it); `doneAt` in any other patch is ignored. An empty title is ignored (the old title stays). Changing title, notes, due, priority or listId on a task with `sample` removes the sample flag; changing done or order does not. Unknown id: no-op.
store.reorder(updates)           // [{ id, order }] applied together (one notification)
store.removeTask(id)             // returns the removed Task (for undo) or null
store.restoreTask(task)          // puts back a removed task under the same id with the same fields
store.clearCompleted()           // removes every done task; returns the removed Task[] (for undo)
store.restoreTasks(tasks)        // puts back several
store.addList(fields)            // { name, color? }; order defaults to after the last list; returns id or null for an empty name. If a list whose listSlug equals the new name's already exists, returns that list's id and creates nothing.
store.updateList(id, patch)      // name, color, order
store.removeList(id)             // removes the list and clears listId on its tasks (tasks are kept). Returns { list, taskIds } for undo, or null.
store.restoreList(removed)       // recreates the list and sets listId back on those tasks that still exist and still have no list
store.removeSamples()            // removes every task that still has the sample flag and records that the starter tasks have been dealt with. Returns the removed Task[].
store.dismissSamples()           // while samplePreview: drop the preview and record that starter tasks have been dealt with. Otherwise no-op.
store.importLeftovers()          // account mode: copy the leftover browser tasks (and the lists they use) into the account, then clear them from the browser. Resolves when done.
store.discardLeftovers()         // forget the leftover browser tasks
```

Enforce `LIMITS.tasks` and `LIMITS.lists`: past the limit `addTask`/`addList` return null and emit an error event with code `limit`.

### Starter tasks

On a first visit the interface should not be empty, but nothing may be written to storage just because the page loaded.

- When the store becomes ready and knows for certain that it holds no tasks and that starter tasks were never dealt with (see `meta` below), it sets `samplePreview: true` and `tasks` to `sampleTasks(...)`. Nothing is stored.
- The first mutation of any kind while `samplePreview` is true (other than `dismissSamples`) first stores all starter tasks under their deterministic ids and records `onboarded`, then applies the mutation. From then on they are ordinary tasks that happen to carry `sample: true`.
- "Certain" in account mode means: both the tasks snapshot and the meta snapshot have arrived with `metadata.fromCache === false`. A cached or missing answer is never proof that the store is empty. If tasks arrive later (another device), the preview ends by itself.
- In browser mode: no saved data at all means first visit.

### Browser back end

- One key, `todolist:v1`, holding JSON `{ schema: 1, onboarded: boolean, tasks: { [id]: body }, lists: { [id]: body } }`.
- Read once at start through `normalizeTask`/`normalizeList`. Unreadable JSON or a wrong shape counts as no data. Before the first write that would overwrite an unreadable value, copy the raw string to `todolist:v1:unreadable` so nothing is silently destroyed.
- Writes are coalesced: at most one `setItem` per 150 ms, plus an immediate write in `flush()`. The interface calls `flush()` on `pagehide`.
- A `storage` event for the key from another tab (the interface forwards it via `store.handleStorageEvent(event)`) reloads the state from the new value.
- `setItem` throwing: if nothing has ever been written successfully and storage is unusable, mode is `memory`, problem `blocked`. If it starts throwing later (quota), problem `full`, keep the state in memory and retry on the next change.
- Leftovers: when a host exists and the store falls back to browser mode (`unreachable` or `view-only`), it uses the same key. When a later visit is in account mode and the key holds at least one task without the sample flag, `leftovers` is that count. `importLeftovers()` adds each such task to the account (keeping its fields; a new id if the id is already taken there, or whenever the server's own answer has not been seen yet, so that it can never write over a document; a leftover that equals a task the account already holds under the same id is not copied), mapping its list to an account list with the same `listSlug` or creating that list, then removes the key. `discardLeftovers()` removes the key. Both set `leftovers` to 0.

### Account back end

Facts about the host's store, verified against the real runtime:

- `claude.use(name)` returns a promise of the capability namespace, or `null` when this view cannot use it. It usually resolves within a few hundred milliseconds but **can take more than 60 s**, and it never rejects. Call it once per name.
- `user.id()` resolves the viewer's opaque id (a string like `u_` followed by 22 letters, digits, `-` or `_`) or null. `user.can('data.write')` resolves `true`, `false`, or `null` (unknown).
- Paths: a document path has an even number of `/`-separated segments, a collection path an odd number. `db.doc(path)` and `db.collection(path)` throw a `TypeError` synchronously on a malformed path. Use:
  - meta document: `data/users/<uid>/todo`  holding `{ schema: 1, onboarded: true }`
  - tasks: `db.doc('data/users/<uid>/todo').collection('tasks')`, one document per task, document id = task id, body = `taskBody(task)`
  - lists: `db.doc('data/users/<uid>/todo').collection('lists')`, one document per list
- `ref.get()` resolves a snapshot; `ref.set(body)` replaces the whole document (creates it if absent); `ref.update(patch)` merges and **rejects `invalid_argument` if the document does not exist**; `ref.delete()` is idempotent. `collection.doc(id)` gives a document ref.
- `ref.onSnapshot(next, error)` returns an unsubscribe function. For a collection, `next` receives `{ docs, size, empty, metadata, docChanges() }`; each doc is `{ id, exists, data(), metadata }`. For a document, `next` receives `{ id, exists, data(), metadata }`. `data()` returns a **frozen** object (clone before changing). `metadata` is `{ fromCache, hasPendingWrites }`.
- Your own writes appear in the next snapshot immediately with `hasPendingWrites: true`, then again confirmed. Observed order for a successful `set`: snapshot (pending) → snapshot (confirmed) → the promise resolves. Observed order for a refused `set` (a view-only viewer): snapshot showing the document added (pending) → snapshot showing it removed → the promise rejects with `{ code: 'invalid_argument' }`.
- Snapshots with `fromCache: true` can arrive at any time, including after a confirmed one. Only `fromCache === false` proves the content.
- `error` on a listener is terminal for that listener (codes `invalid_argument`, `resource_exhausted`, `revoked`, `unavailable`).
- Rejections are objects `{ code, message }` with codes `invalid_argument`, `resource_exhausted`, `quota_exceeded`, `unavailable`, `revoked`, `not_granted`, `capability_disabled`, `capability_removed`, `transform_error`. Unknown codes are treated as `unavailable`.

Rules the host imposes (each one must hold, and each has tests):

1. **Subscribe once.** Exactly one `onSnapshot` each for meta, tasks and lists per page load. Never re-subscribe to recover; never subscribe from a notification path.
2. **One write at a time per document.** Never start a `set`/`update`/`delete` on a document while another on the same document is in flight. Queue per document. While a write is in flight, later changes to that document are merged into a single follow-up write (latest value per field; a delete supersedes pending updates; an update after a pending delete of a restored task becomes a `set` of the full body).
3. **Only write on a real change.** Never write from a snapshot callback, a timer that rewrites unchanged data, or at load. A patch that changes nothing produces no write.
4. **Never store starter data at load, and never treat a cached or missing answer as an empty store** (see Starter tasks).
5. **Create with `set` (full body), change with `update` (only the changed fields plus `updatedAt`).** If an `update` rejects `invalid_argument` because the document vanished (deleted on another device), drop it silently.
6. `unavailable` on a write: retry once after a random delay of 300 to 1200 ms; if it fails again, report it (`onError`) and let the state fall back to what the server holds.
7. `quota_exceeded`: report it and set `problem: 'full'`.
8. `invalid_argument` on a `set` of a new, well-formed task means this viewer may not write. If `can('data.write')` was `false` at start, do not try at all: go to browser mode with `problem: 'view-only'` before showing anything. If it was `true` or `null` and the first write is refused this way, switch to browser mode with `problem: 'view-only'`, carrying the current in-memory tasks and lists (including the change that was refused) into the browser back end so nothing the person typed is lost. Tasks and lists an earlier visit left under the browser key are kept; of two versions of one task, a change of this session that was not saved yet wins, otherwise the one with the later `updatedAt`, and a task removed in this session stays removed. This is the only permitted mid-session switch.
9. `revoked`, `not_granted`, `capability_disabled`, `capability_removed` on any call, or a terminal listener error: `problem: 'lost'`.
10. **Loading is time-limited.** Start one 10 s timer when `start()` is called and a host exists (`claude` was given): before `claude.use` resolves, because connecting alone can take more than 60 s. If it fires before a confirmed tasks snapshot, set `problem: 'slow'`, whatever phase the store is in. A confirmed tasks snapshot clears it; a listener error or falling back to the browser back end replaces it with their own problem (or none) and cancels the timer. Never reload or re-subscribe.

What the interface sees while writes are pending: for a document with a queued or in-flight local change, show the local version; otherwise show the latest snapshot's version. When a document's last pending write settles, its state is whatever the latest snapshot says (after a refusal that is the server's version, and `onError` fires).

Start-up sequence in account mode:
1. `phase: 'connecting'`, `mode: null`. Start the 10 s timer (rule 10). Call `claude.use('db')` and `claude.use('user')` together.
2. If either is null, or `user.id()` is null: browser mode, `problem: 'unreachable'`, `phase: 'ready'`.
3. If `user.can('data.write')` is `false`: browser mode, `problem: 'view-only'`.
4. Otherwise `mode: 'account'`, `phase: 'loading'`; subscribe to the three listeners.
5. On the first tasks snapshot (cached or not): `phase: 'ready'`. `confirmed` becomes true when tasks, lists and meta have each delivered a snapshot with `fromCache: false`.
6. Without `claude` at all: browser mode, no problem.

Documents read from the account store go through `normalizeTask`/`normalizeList`; documents that normalise to null are ignored (and never deleted).

---

## tests/support/fake-claude.cjs

A faithful stand-in for `window.claude`, used by unit tests (required from Node) and later injected into the page by browser tests (`page.addInitScript({ path })`), so it must be one classic script with no imports that works in both:

```js
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.createFakeClaude = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () { /* ... */ return createFakeClaude; });
```

`createFakeClaude(options)` returns `{ claude, control }`:
- `claude.use(name)`: promise of the namespace after `options.useDelay` ms (default 0), `null` for unknown names, for `db` when `options.db === false`, for `user` when `options.user === false`; never settles when `options.hang === true`.
- `claude.hot`: `{ data: options.hotData || {}, snapshot(fn), ready(fn) }` (ready calls `fn(data)` asynchronously). `control.hotSnapshot()` returns what the registered function returns.
- `user`: `id()` resolves `options.uid` (default `'u_test'`; `null` allowed), `can(name)` resolves `options.canWrite` (default `true`; `false` or `null` allowed) for `'data.write'`, `isOwner()`, `canEdit()`, `me()`.
- `db`: `doc`, `collection` with the path grammar (segments of letters, digits and `_ - . ~ : @ +`, parity checked, `TypeError` on violations); document refs with `id`, `path`, `get`, `set`, `update`, `delete`, `onSnapshot`, `collection`; collection refs with `path`, `doc(id?)` (random id when omitted), `add`, `get`, `onSnapshot`, `orderBy`, `where`, `limit` (simple implementations are enough).
- Behaviour to reproduce exactly: frozen `data()`; unchanged documents keep object identity between snapshots; `docChanges()`; writes show at once with `hasPendingWrites: true` and are confirmed after `options.latency` ms (default 5), in the observed order above; `update` on a missing document rejects `{ code: 'invalid_argument' }`; writing under another user's `data/users/<other>/` rejects `invalid_argument`; when `options.canWrite === false` or `control.refuseWrites(code)` is active, a write shows as pending, then is rolled back in a snapshot, then rejects with that code.
- Controls for tests: `control.seed(path, body)` (before start), `control.dump()` (all documents by path), `control.writes` (log of `{ op, path, startedAt, settledAt }` so tests can assert no two writes to one document overlap), `control.subscriptions` (count of active and total `onSnapshot` calls per path), `control.remoteSet(path, body)` / `control.remoteDelete(path)` (another device), `control.failNext(code, times = 1)`, `control.refuseWrites(code)`, `control.cacheFirst()` (the next first snapshots are delivered with `fromCache: true` and no confirmed one follows until `control.goOnline()`), `control.listenerError(code)` (terminal error to every listener).

The fake uses real timers by default and accepts `options.setTimeout`/`options.clearTimeout`.

---

## Definition of done for each module

- The exports exist exactly as specified, with JSDoc.
- `npm test` passes, and the suite covers every rule and example in this document (name tests after the rule they check).
- No lint-level sloppiness: no unused code, no `console.log`, no commented-out code.
