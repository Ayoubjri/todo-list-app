/**
 * The entry module. It creates the store, holds the interface state, turns the address into
 * a view, derives one plain view model per render and hands each interface module its part.
 *
 *   store (data) ─┐
 *                 ├─► buildModel() ─► nav.render(model.nav), header.render(model.header), banners.render(model.banners),
 *   interfaceState┘                     composer.render(model.composer), tasklist.render(model.list), editor.render(model.editor)
 *        ▲
 *        └── actions.js changes both, called by the interface modules' event handlers
 *
 * Data flows one way. Interface modules never read the store and never keep tasks; they get
 * their part of the model and call actions. Nothing is drawn outside render().
 *
 * This file, top to bottom:
 *   Preferences       the 'todolist:ui' conveniences in localStorage
 *   Routing           hash names and views
 *   Interface state   what is on screen, apart from the data
 *   Lingering         a toggled task keeps its place for 900 ms, and the open task while its editor is open
 *   The draft         what the add-task field would add
 *   View model        buildModel() and one function per region
 *   Render loop       invalidate(), render(), flush()
 *   Surroundings      the day, the window's width, the toast's height, how long a save has been running, what is wrong with saving
 *   Reload            interfaceSnapshot(), restoreInterface() and restoreFocus(): where the person was, kept across a reload
 *   Keys              the keyboard shortcuts: which key gives which command
 *   Boot              wiring, in the order the page needs it
 *
 * How to add to it:
 *   - A piece of interface state: a field in `interfaceState`, changed through `app.set()`
 *     from an action. If it should outlive a reload, add it to interfaceSnapshot() and
 *     restoreInterface(); if it should outlive the visit, to the preferences.
 *   - Something new on screen: a field in the view model, filled by the function for its
 *     region (navModel, headerModel, bannersModel, composerModel, listModel, editorModel) from the
 *     store's state and the interface state, and drawn by that region's module. listModel
 *     is recomputed only when one of the things named in `listInputs` changed; a new thing
 *     it reads belongs in that list.
 *   - A new region: a factory in ui/ with `render(part)`, created in the Boot section, added
 *     to `modules` (so that actions can reach its focus helpers) and called in render().
 *   - A command: in actions.js, never here. A key for it: a binding in shortcutBindings().
 */
import { createActions } from './actions.js';
import { addDays, formatDue, formatLong, isKey, msUntilNextDay, toKey, todayKey } from './dates.js';
import { LIMITS, PRIORITIES } from './model.js';
import { parseQuickAdd } from './quickadd.js';
import { createStore } from './store.js';
import { createBanners } from './ui/banners.js';
import { createComposer } from './ui/composer.js';
import { isTextField, slot } from './ui/dom.js';
import { createEditor } from './ui/editor.js';
import { createHeader } from './ui/header.js';
import { createNav } from './ui/nav.js';
import { installShortcuts, openShortcutsHelp } from './ui/shortcuts.js';
import { createTaskList } from './ui/tasklist.js';
import { createToast } from './ui/toast.js';
import { SORTS, countOpen, groupByDue, orderAtTop, progressToday, tasksForView } from './views.js';

// ---------------------------------------------------------------- constants

const VIEW_TITLES = { all: 'All tasks', today: 'Today', upcoming: 'Upcoming', completed: 'Completed' };
const SEARCH_TITLE = 'Search';
/** The orders of All tasks and of a list, as the sort button and its menu word them. */
const SORT_LABELS = { manual: 'My order', due: 'Due date', priority: 'Priority' };
const ALL_TASKS = { type: 'all' };
const EMPTY_STATES = {
  all: { title: 'No tasks yet.', text: 'Add your first one above.' },
  today: { title: 'Nothing due today.', text: null },
  upcoming: { title: 'Nothing scheduled.', text: 'Give a task a due date and it appears here.' },
  completed: { title: 'No completed tasks yet.', text: null },
  list: { title: 'No tasks in this list.', text: null },
};
/** Rows shown at first, and added by each `Show more`. */
const PAGE_SIZE = 200;
/** How long a toggled task keeps its place, so that a mis-click can be put right. */
const LINGER_MS = 900;
/** A save shorter than this never shows `Saving…`. */
const SAVING_SHOWS_AFTER_MS = 400;
/** What a draft may set aside: the kinds of chip, in the order they are shown. */
const DRAFT_KINDS = ['due', 'priority', 'list'];
/** The due date a new task starts with in these views, in days from today. */
const DUE_IN_VIEW = { today: 0, upcoming: 1 };
/** The longest text the add-task field takes (its `maxlength`). */
const DRAFT_MAX = 500;
/** The longest text the search field takes (its `maxlength`). */
const SEARCH_MAX = 200;
const PROBLEM_WORDS = {
  slow: 'Still loading your tasks. What you see may be out of date.',
  unreachable: 'Your account storage could not be reached, so tasks are being saved in this browser only.',
  'view-only': 'You have view-only access to this page, so your tasks are saved in this browser only.',
  full: 'Storage is full. Delete completed tasks to make room.',
  lost: 'The connection to your saved tasks was lost. Reload the page to keep working.',
  blocked: 'This browser is blocking storage, so tasks will be gone when you close this page.',
};
const NARROW = '(max-width: 899px)';
const PREFERENCES_KEY = 'todolist:ui';

// ---------------------------------------------------------------- preferences

/** The browser's storage, or nothing where it is missing or forbidden. */
function safeLocalStorage() {
  try {
    return window.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

const storage = safeLocalStorage();

/**
 * Conveniences remembered between visits under 'todolist:ui': `{ view, sort }`.
 * @returns {object} `{}` when nothing usable is stored
 */
function readPreferences() {
  try {
    const value = JSON.parse(storage.getItem(PREFERENCES_KEY));
    return value !== null && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/** Remember some preferences, keeping the ones not named. */
function writePreferences(patch) {
  try {
    storage.setItem(PREFERENCES_KEY, JSON.stringify({ ...readPreferences(), ...patch }));
  } catch {
    // Only a convenience: the app works without it.
  }
}

// ---------------------------------------------------------------- routing

const LIST_NAME = /^list-([A-Za-z0-9_-]{1,64})$/;
/** What a task's or a list's id may look like (model.js): one read from outside is checked before it is believed. */
const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The orders a person chose on earlier visits, keeping only what can be one.
 * @param {unknown} value  the `sort` preference
 * @returns {{ all: 'manual'|'due'|'priority', lists: { [listId: string]: 'due'|'priority' } }}
 */
function sortFrom(value) {
  const sort = { all: 'manual', lists: {} };
  if (value === null || typeof value !== 'object') return sort;
  if (SORTS.includes(value.all)) sort.all = value.all;
  if (value.lists !== null && typeof value.lists === 'object') {
    for (const [id, order] of Object.entries(value.lists)) {
      if (TASK_ID.test(id) && SORTS.includes(order) && order !== 'manual') sort.lists[id] = order;
    }
  }
  return sort;
}

/**
 * The view a hash name stands for.
 * @param {unknown} name 'all', 'today', 'upcoming', 'completed' or 'list-<id>'
 * @returns {import('./views.js').View|null} null for anything else
 */
function viewFromName(name) {
  if (typeof name !== 'string') return null;
  if (Object.hasOwn(VIEW_TITLES, name)) return { type: name };
  const list = LIST_NAME.exec(name);
  return list ? { type: 'list', listId: list[1] } : null;
}

/**
 * The hash name of a view.
 * @returns {string|null} null for a view that has no place in the address
 */
function nameOfView(view) {
  if (Object.hasOwn(VIEW_TITLES, view.type)) return view.type;
  return view.type === 'list' ? `list-${view.listId}` : null;
}

const hashName = () => window.location.hash.slice(1);

/** Whether a view is a list that the store knows it does not hold. */
function listIsGone(view, data) {
  if (view.type !== 'list' || data.phase !== 'ready') return false;
  // An answer from the account's cache is not proof that the list was deleted.
  if (data.mode === 'account' && !data.confirmed) return false;
  return !data.lists.some((list) => list.id === view.listId);
}

// ---------------------------------------------------------------- interface state

const store = createStore({ claude: window.claude, storage });
const main = document.getElementById('main');
const narrowWindow = window.matchMedia(NARROW);

/** What is on screen apart from the data. Read it anywhere; change it only with set() and show(). */
const interfaceState = {
  /** @type {import('./views.js').View} */
  view: ALL_TASKS,
  today: todayKey(),
  /** How many pages of PAGE_SIZE rows the view shows. */
  pages: 1,
  /**
   * The order of the rows in All tasks and in each list that is not in My order. Kept between visits.
   * @type {{ all: 'manual'|'due'|'priority', lists: { [listId: string]: 'due'|'priority' } }}
   */
  sort: sortFrom(readPreferences().sort),
  /** What the search field holds. The view follows it after a short pause (actions.js). */
  search: '',
  /** While the view is a search: the view to return to, how far it was scrolled and how many pages of it were shown, `{ view, scroll, pages }`. */
  searchFrom: null,
  /** The name field of the navigation: null, `{ kind: 'new' }` for a new list, or `{ kind: 'rename', id }`. */
  naming: null,
  /** The task whose editor is open. Change it with edit(). */
  editingId: null,
  /**
   * The add-task field: its text, what the person set by hand with the pick buttons, and the
   * kinds of chip the person removed. The chips are not kept: they are worked out from this,
   * the view and the lists (readDraft).
   * @type {{ text: string, picked: { due?: string, priority?: 1|2|3, list?: string }, ignore: readonly ('due'|'priority'|'list')[] }}
   */
  draft: { text: '', picked: {}, ignore: [] },
  /** The window is below 900px: the lists are in the panel that the Lists button opens. */
  narrow: narrowWindow.matches,
  listsOpen: false,
  /** An account save has been running for longer than SAVING_SHOWS_AFTER_MS. */
  savingSlowly: false,
};

function set(patch) {
  Object.assign(interfaceState, patch);
  invalidate();
}

/**
 * Open a task's editor, or none. The fields are the editor's own: whoever calls this has let
 * the editor save first (actions.js).
 * @param {string|null} id
 */
function edit(id) {
  interfaceState.editingId = id;
  pin = null;
  invalidate();
}

/**
 * Change the view.
 * @param {import('./views.js').View} view
 * @param {'push'|'replace'|'keep'} address  whether the hash gets a new step in the history,
 *   takes the place of the current one, or is left alone
 * @param {{ scroll?: number|null, pages?: number }} [place]  how far down the view opens and how many
 *   pages of rows it shows; default: at the top, with the first page
 * @returns {boolean} false when that view was already showing
 */
function show(view, address, { scroll = null, pages = 1 } = {}) {
  const current = interfaceState.view;
  const changed = view.type !== current.type || view.listId !== current.listId || view.query !== current.query;
  if (changed) {
    interfaceState.view = view;
    interfaceState.pages = pages;
    scrollToRestore = scroll;
    invalidate();
  }
  const name = nameOfView(view);
  if (name !== null) {
    if (changed) writePreferences({ view: name });
    const stale = hashName() !== name;
    // A replacement puts a wrong address right even when the view is already showing.
    if (stale && address === 'replace') window.location.replace(`#${name}`);
    else if (stale && address === 'push' && changed) window.location.hash = name;
  }
  return changed;
}

// ---------------------------------------------------------------- lingering

/**
 * Tasks whose `done` was just toggled: task id → the task as it was before, with its timer.
 * While a task is in here the view model places it as if it still had its old `done` (so it
 * keeps its position in every view) and draws it with the real one. Counts and progress
 * always use the real state.
 */
const held = new Map();
/** Counts every change to `held`, for listModel to tell that the rows may stand elsewhere. */
let heldVersion = 0;

/** Keep a task where it is for LINGER_MS although its `done` is about to change. Pass it as it is before the change. */
function hold(task) {
  const timer = setTimeout(() => {
    held.delete(task.id);
    heldVersion += 1;
    invalidate();
  }, LINGER_MS);
  held.set(task.id, { before: task, timer, task: null, placed: null });
  heldVersion += 1;
  invalidate();
}

/**
 * Let a held task go to its real place at once.
 * @returns {boolean} whether it was being held
 */
function release(id) {
  const entry = held.get(id);
  if (!entry) return false;
  clearTimeout(entry.timer);
  held.delete(id);
  heldVersion += 1;
  invalidate();
  return true;
}

/** What a view places a task by, apart from `done`. A search places it by its words. */
const PLACED_BY = ['due', 'priority', 'listId', 'title', 'notes'];

/**
 * Where the open task stood when its editor opened: its id and its PLACED_BY fields. While the
 * editor is open the views place the task by these, so that giving it another due date,
 * priority or list does not move the row away from under the person who is editing it (in
 * Today, Upcoming and a list's view it would leave at once), and neither does typing a title
 * that the search no longer matches. The row goes to its real place when the editor closes.
 * Completing is not kept back: a completed row lingers and leaves like any other, and its
 * editor closes with it.
 */
let pin = null;

/** Pin the open task as soon as the store holds it (after a reload that is later than edit()). */
function pinOpenTask(tasks) {
  if (interfaceState.editingId === null || pin !== null) return;
  const task = tasks.find((item) => item.id === interfaceState.editingId);
  if (!task) return;
  pin = { id: task.id };
  for (const field of PLACED_BY) pin[field] = task[field];
}

/** Whether a task's `done` was just toggled and the row still waits where it was. */
function lingers(task) {
  const entry = held.get(task.id);
  return entry !== undefined && entry.before.done !== task.done;
}

/**
 * The tasks as the views should place them: a held task stands in with its old `done`, the
 * open task with the due date, priority, list, title and notes it was opened with.
 * @returns {{ placed: readonly object[], real: Map<object, object> }} `real` leads from each stand-in to its task
 */
function placedTasks(tasks) {
  const real = new Map();
  if (held.size === 0 && pin === null) return { placed: tasks, real };
  const placed = tasks.map((task) => {
    const entry = held.get(task.id);
    const waits = lingers(task);
    const pinned = pin !== null && pin.id === task.id && PLACED_BY.some((field) => pin[field] !== task[field]);
    if (!waits && !pinned) return task;
    if (!pinned) {
      if (entry.task !== task) {
        entry.task = task;
        entry.placed = { ...task, done: entry.before.done, doneAt: entry.before.doneAt };
      }
      real.set(entry.placed, task);
      return entry.placed;
    }
    const standIn = { ...task, ...pin };
    if (waits) {
      standIn.done = entry.before.done;
      standIn.doneAt = entry.before.doneAt;
    }
    real.set(standIn, task);
    return standIn;
  });
  return { placed, real };
}

/**
 * Every task of the view in the order it shows them, the ones beyond `Show more` included: what
 * a task is moved among. A lingering task and the open one stand where they are shown.
 * @returns {readonly object[]}
 */
function tasksInView() {
  const data = store.getState();
  const { view, today } = interfaceState;
  return tasksForView(placedTasks(data.tasks).placed, view, { today, sort: sortOf(view), lists: data.lists });
}

/**
 * The order that puts a new task above every row that reads as open: the open tasks, and a
 * task just completed that still lingers among them.
 * @returns {number}
 */
function orderAtTopOfOpen() {
  return orderAtTop(store.getState().tasks.filter((task) => !task.done || held.get(task.id)?.before.done === false));
}

// ---------------------------------------------------------------- the draft

/**
 * What the add-task field would add now: what the person picked by hand, then the shorthand
 * in its text, then what the view gives a new task (due today in Today, tomorrow in Upcoming,
 * the list in a list view) for whatever was neither picked nor typed. A kind of chip the
 * person removed gets neither of the last two. A kind that was picked is not read from the
 * text at all: its words stay in the title, as nothing was done with them.
 * @param {import('./store.js').StoreState} data
 * @returns {{ title: string, due: string|null, priority: 1|2|3|null,
 *   list: { id: string|null, name: string, isNew: boolean }|null }}
 */
function readDraft(data) {
  const { draft, view, today } = interfaceState;
  // A list picked before it was deleted elsewhere is no pick any more.
  const pickedList = data.lists.find((item) => item.id === draft.picked.list);
  const picked = { due: draft.picked.due ?? null, priority: draft.picked.priority ?? null, list: pickedList ? { id: pickedList.id, name: pickedList.name, isNew: false } : null };
  const ignore = DRAFT_KINDS.filter((kind) => draft.ignore.includes(kind) || picked[kind] !== null);
  const typed = parseQuickAdd(draft.text, { today, lists: data.lists, ignore });
  let due = picked.due ?? typed.due;
  let list = picked.list ?? typed.list;
  if (due === null && !ignore.includes('due') && Object.hasOwn(DUE_IN_VIEW, view.type)) {
    due = addDays(today, DUE_IN_VIEW[view.type]);
  }
  if (list === null && !ignore.includes('list') && view.type === 'list') {
    const own = data.lists.find((item) => item.id === view.listId);
    if (own) list = { id: own.id, name: own.name, isNew: false };
  }
  return { title: typed.title, due, priority: picked.priority ?? typed.priority, list };
}

// ---------------------------------------------------------------- view model

/**
 * Everything the interface modules draw, as one plain object. They receive nothing else.
 * @param {import('./store.js').StoreState} data
 */
function buildModel(data) {
  const { view } = interfaceState;
  const ready = data.phase === 'ready';
  const list = view.type === 'list' ? (data.lists.find((item) => item.id === view.listId) ?? null) : null;
  pinOpenTask(data.tasks);
  const rows = listModel(data, !ready || (view.type === 'list' && list === null));
  return {
    nav: navModel(data, ready),
    header: headerModel(data, ready, list, rows.total),
    banners: bannersModel(data),
    composer: composerModel(data, ready),
    list: rows,
    // The editor stands in a row: a task that has none in this view has no editor either.
    editor: rows.openId === null ? null : editorModel(data, rows.openId),
  };
}

function statusOf(data, savingSlowly) {
  // Whatever the page still shows, nothing more will be saved.
  if (data.problem === 'lost') return { kind: 'memory', text: 'Connection lost' };
  if (data.mode === 'account') {
    return savingSlowly ? { kind: 'saving', text: 'Saving…' } : { kind: 'account', text: 'Saved to your account' };
  }
  if (data.mode === 'browser') {
    return data.problem === 'unreachable' || data.problem === 'view-only'
      ? { kind: 'browser-only', text: 'Saved in this browser only' }
      : { kind: 'browser', text: 'Saved in this browser' };
  }
  return data.mode === 'memory' ? { kind: 'memory', text: 'Not saved' } : { kind: null, text: '' };
}

/** The name field of the navigation as it is drawn: which row it stands in, and the colour tab it shows. */
function namingModel(lists) {
  const { naming } = interfaceState;
  if (naming === null) return null;
  if (naming.kind === 'new') return { key: 'new', name: '', color: 'none' };
  // A list that was deleted elsewhere in the meantime has no row for the field to stand in.
  const list = lists.find((item) => item.id === naming.id);
  return list ? { key: list.id, name: list.name, color: list.color } : null;
}

function navModel(data, ready) {
  const { view, today, narrow, listsOpen, savingSlowly } = interfaceState;
  const counts = countOpen(data.tasks, today);
  // Before the tasks are known a count would be a wrong number, so there is none.
  const shown = (count) => (ready ? String(count) : '');
  return {
    views: Object.keys(VIEW_TITLES).map((key) => ({
      key,
      count: key === 'completed' ? '' : shown(counts[key]),
      current: view.type === key,
    })),
    lists: data.lists.map((list) => ({
      id: list.id,
      name: list.name,
      color: list.color,
      count: shown(counts.lists[list.id] ?? 0),
      current: view.type === 'list' && view.listId === list.id,
    })),
    status: statusOf(data, savingSlowly),
    search: interfaceState.search,
    naming: namingModel(data.lists),
    locked: data.problem === 'lost',
    narrow,
    listsOpen,
  };
}

/** The order the rows of a view are in: the person's choice in All tasks and in a list, the view's own elsewhere. */
function sortOf(view) {
  const { sort } = interfaceState;
  if (view.type === 'all') return sort.all;
  return view.type === 'list' ? (sort.lists[view.listId] ?? 'manual') : 'manual';
}

/**
 * @param {number} shown  how many tasks the view holds
 */
function headerModel(data, ready, list, shown) {
  const { view, today } = interfaceState;
  if (view.type === 'search') {
    // With no results the empty state speaks, and the header says nothing.
    const results = shown === 1 ? '1 result' : `${shown.toLocaleString('en-US')} results`;
    return { title: SEARCH_TITLE, date: null, progress: null, count: ready && shown > 0 ? results : '', sort: null, deleteCompleted: null };
  }
  if (view.type === 'completed') {
    const count = data.tasks.filter((task) => task.done).length;
    return {
      title: VIEW_TITLES.completed,
      date: null,
      progress: null,
      count: ready ? `${count} completed` : '',
      sort: null,
      // With nothing to delete, or a store that accepts no changes, the button stays but cannot be pressed.
      deleteCompleted: { disabled: count === 0 || data.problem === 'lost' },
    };
  }
  const title = view.type === 'list' ? (list?.name ?? '') : VIEW_TITLES[view.type];
  const { done, total } = progressToday(data.tasks, today);
  let text = '';
  if (ready) text = total === 0 ? 'Nothing due today' : `${done} of ${total} done today`;
  let sort = null;
  if (view.type === 'all' || view.type === 'list') {
    const chosen = sortOf(view);
    sort = { label: SORT_LABELS[chosen], choices: SORTS.map((value) => ({ value, label: SORT_LABELS[value], checked: value === chosen })) };
  }
  return { title, date: { key: today, text: formatLong(today) }, progress: { done, total, text }, count: null, sort, deleteCompleted: null };
}

/** The banners that apply, in the order they stack. While the store accepts no changes, the buttons that would make one are disabled. */
function bannersModel(data) {
  const banners = [];
  const locked = data.problem === 'lost';
  if (data.tasks.some((task) => task.sample === true)) {
    banners.push({
      key: 'samples',
      text: 'These starter tasks show how things work.',
      actions: [{ command: 'remove-samples', label: 'Remove starter tasks', disabled: locked }],
    });
  }
  if (data.leftovers > 0) {
    const saved = data.leftovers === 1 ? '1 task was saved' : `${data.leftovers} tasks were saved`;
    banners.push({
      key: 'leftovers',
      text: `${saved} in this browser while your account could not be reached.`,
      actions: [
        { command: 'import-leftovers', label: 'Add them to my list', disabled: locked },
        { command: 'discard-leftovers', label: 'Discard', disabled: locked },
      ],
    });
  }
  if (data.problem !== null) {
    banners.push({
      key: data.problem,
      text: PROBLEM_WORDS[data.problem],
      actions: data.problem === 'full' ? [{ command: 'show-completed', label: 'Go to completed tasks', disabled: false }] : [],
    });
  }
  return banners;
}

function composerModel(data, ready) {
  const { view, draft, today } = interfaceState;
  const usable = ready && data.problem !== 'lost';
  const { title, due, priority, list } = readDraft(data);
  const chips = [];
  if (due !== null) chips.push({ kind: 'due', label: formatDue(due, today).label });
  if (priority !== null) chips.push({ kind: 'priority', label: PRIORITIES.find((item) => item.value === priority).label, priority });
  if (list !== null) {
    const color = list.isNew ? 'none' : data.lists.find((item) => item.id === list.id)?.color;
    chips.push({ kind: 'list', label: list.isNew ? `New list “${list.name}”` : list.name, color });
  }
  return {
    hidden: view.type === 'completed' || view.type === 'search',
    disabled: !usable,
    placeholder: ready ? 'Add a task' : 'Loading your tasks…',
    text: draft.text,
    chips,
    canAdd: usable && title !== '',
    lists: data.lists,
    today,
  };
}

/** The open task as its editor draws it. */
function editorModel(data, id) {
  const { today } = interfaceState;
  const task = data.tasks.find((item) => item.id === id);
  const list = data.lists.find((item) => item.id === task.listId) ?? null;
  return {
    id,
    title: task.title,
    notes: task.notes,
    due: task.due,
    dueLabel: task.due === null ? 'No due date' : formatDue(task.due, today).label,
    priority: task.priority,
    list,
    lists: data.lists,
    today,
    locked: data.problem === 'lost',
  };
}

/** The sections of a view: Overdue and Today, one per day in Upcoming, otherwise one without a heading. */
function sectionsOf(view, tasks, today) {
  if (view.type === 'today') {
    // `Overdue` shows only when it holds something; `Today` stays, so that a view of nothing
    // but overdue tasks still says that today itself is clear.
    const overdue = tasks.filter((task) => task.due < today);
    const dueToday = { key: 'today', name: 'Today', date: formatLong(today), tasks: tasks.filter((task) => task.due === today) };
    return overdue.length > 0 ? [{ key: 'overdue', name: 'Overdue', date: '', tasks: overdue }, dueToday] : [dueToday];
  }
  if (view.type === 'upcoming') {
    return groupByDue(tasks).map((day) => ({
      key: day.key,
      name: formatDue(day.key, today).label,
      date: formatLong(day.key, 'en-US', today),
      tasks: day.tasks,
    }));
  }
  return [{ key: 'tasks', name: null, date: '', tasks }];
}

/** What a view says when it holds no task. */
function emptyStateOf(view) {
  return view.type === 'search' ? { title: `No tasks match “${view.query}”.`, text: null } : EMPTY_STATES[view.type];
}

/** One row as the task list draws it. */
function rowOf(task, lingering, { view, today, listsById }) {
  const list = listsById.get(task.listId);
  const inOwnList = view.type === 'list' && view.listId === task.listId;
  let due = null;
  if (view.type === 'completed' && task.done) {
    // The day it was completed stands where the due date would; it is never drawn as overdue.
    const key = toKey(new Date(task.doneAt));
    if (key !== '') due = { key, label: formatDue(key, today).label, tone: 'later' };
  } else if (task.due !== null && !(view.type === 'upcoming' || (view.type === 'today' && task.due === today))) {
    // Under a heading that names the day (every day of Upcoming, `Today` in Today) a row does not say it again.
    due = { key: task.due, ...formatDue(task.due, today) };
  }
  return {
    id: task.id,
    title: task.title,
    done: task.done,
    lingering,
    notes: task.notes !== '',
    priority: task.priority,
    priorityLabel: task.priority > 0 ? (PRIORITIES.find((priority) => priority.value === task.priority)?.label ?? '') : '',
    list: list && !inOwnList ? { name: list.name, color: list.color } : null,
    due,
  };
}

/**
 * Rows already built, by task object. The store keeps an unchanged task's identity, so an
 * unchanged task gets the very same row again and the task list skips it. A row also
 * depends on the day, the lists and the view, so a change to any of those starts afresh.
 */
let rowCache = { today: '', lists: null, view: '', listsById: new Map(), plain: new WeakMap(), lingering: new WeakMap() };

function rowMaker(data, view, today) {
  const key = nameOfView(view) ?? view.type;
  if (rowCache.today !== today || rowCache.lists !== data.lists || rowCache.view !== key) {
    const listsById = new Map(data.lists.map((list) => [list.id, list]));
    rowCache = { today, lists: data.lists, view: key, listsById, plain: new WeakMap(), lingering: new WeakMap() };
  }
  const { listsById, plain, lingering } = rowCache;
  return (task, isLingering) => {
    const rows = isLingering ? lingering : plain;
    let row = rows.get(task);
    if (!row) {
      row = rowOf(task, isLingering, { view, today, listsById });
      rows.set(task, row);
    }
    return row;
  };
}

/** What the last list model was made from, and the model: see listModel. */
let listInputs = [];
let listMade = null;

/**
 * The task list's part of the model. It is the costly part (every task is placed and sorted),
 * so it is made again only when something it is made from changed: typing in the add-task
 * field, a save that finishes or a count that moves hand the task list the same object, and
 * the task list then does nothing.
 */
function listModel(data, loading) {
  const { view, today, pages } = interfaceState;
  const locked = data.problem === 'lost';
  const inputs = [data.tasks, data.lists, loading, locked, view, sortOf(view), today, pages, heldVersion, interfaceState.editingId, pin];
  if (listMade === null || inputs.some((input, index) => input !== listInputs[index])) {
    listInputs = inputs;
    listMade = makeListModel(data, loading, locked);
  }
  return listMade;
}

function makeListModel(data, loading, locked) {
  const { view, today, pages } = interfaceState;
  const key = nameOfView(view) ?? view.type;
  if (loading) return { key, loading, locked, sortable: false, sections: [], empty: null, more: false, total: 0, shown: 0, openId: null };

  const { placed, real } = placedTasks(data.tasks);
  const tasks = tasksForView(placed, view, { today, sort: sortOf(view), lists: data.lists });
  const makeRow = rowMaker(data, view, today);
  const toRow = (task) => (real.has(task) ? makeRow(real.get(task), lingers(real.get(task))) : makeRow(task, false));

  const limit = pages * PAGE_SIZE;
  let room = limit;
  const sections = [];
  // An empty view has no headings either: the empty state stands alone.
  for (const section of tasks.length === 0 ? [] : sectionsOf(view, tasks, today)) {
    if (room <= 0) break;
    const rows = section.tasks.slice(0, room).map(toRow);
    room -= rows.length;
    sections.push({ key: section.key, name: section.name, date: section.date, rows });
  }
  const { editingId } = interfaceState;
  const open = editingId !== null && sections.some((section) => section.rows.some((row) => row.id === editingId));
  return {
    key,
    loading,
    locked,
    /** The rows are in My order and the store takes a new one: the handles show. */
    sortable: (view.type === 'all' || view.type === 'list') && sortOf(view) === 'manual' && !locked,
    sections,
    empty: tasks.length === 0 ? emptyStateOf(view) : null,
    more: tasks.length > limit,
    /** How many tasks the view holds, and how many of them are drawn. */
    total: tasks.length,
    shown: Math.min(tasks.length, limit),
    /** The task whose editor is open, when it has a row here. */
    openId: open ? editingId : null,
  };
}

// ---------------------------------------------------------------- render loop

const modules = {};
let frame = 0;
let drawnList = null;
/** A scroll position to return to (from before a reload, or from before a search), waiting for the rows it belongs to. */
let scrollToRestore = null;
/**
 * The field the person was typing in before a reload (a key of FIELDS), waiting until that field
 * can take focus again: the add-task field once the tasks are known, the editor's once its row is drawn.
 */
let focusToRestore = null;

/**
 * Whether the open task has lost its row for good: it was deleted, here or elsewhere, or it
 * left the view (completed, and its linger is over). Not while the tasks are still arriving.
 */
function editorHasNoRow(data, model) {
  const { editingId } = interfaceState;
  if (editingId === null || model.list.openId !== null || model.list.loading) return false;
  // An answer from the account's cache is not proof that the task was deleted.
  return data.mode !== 'account' || data.confirmed || data.tasks.some((task) => task.id === editingId);
}

/** Ask for a render. However many changes arrive, the page is drawn once per animation frame. */
function invalidate() {
  if (frame === 0) frame = requestAnimationFrame(render);
}

/** Render now. For actions that must give focus to something that is about to be drawn. */
function flush() {
  cancelAnimationFrame(frame);
  render();
}

function render() {
  frame = 0;
  let model = buildModel(store.getState());
  if (editorHasNoRow(store.getState(), model)) {
    // What was typed is saved first (a task that still exists keeps it), then the editor closes with its row.
    modules.editor.letGo();
    edit(null);
    cancelAnimationFrame(frame);
    frame = 0;
    model = buildModel(store.getState());
  }

  // While the lists panel is open on a small screen, everything outside the navigation is out of
  // reach, except the layer where a list's options menu floats and the toast with its `Undo`.
  for (const element of outsideNavigation) {
    if (element.inert !== model.nav.listsOpen) element.inert = model.nav.listsOpen;
  }
  modules.nav.render(model.nav);
  modules.header.render(model.header);
  modules.banners.render(model.banners);
  modules.composer.render(model.composer);
  // The task list puts the editor's element in the open row; then the editor fills it.
  modules.tasklist.render(model.list);
  modules.editor.render(model.editor);
  if (focusToRestore !== null) restoreFocus(model);

  if (scrollToRestore !== null && !model.list.loading) {
    main.scrollTop = scrollToRestore;
    scrollToRestore = null;
  } else if (drawnList !== null && drawnList !== model.list.key) {
    main.scrollTop = 0;
  }
  drawnList = model.list.key;
}

// ---------------------------------------------------------------- surroundings

/** Keep `today` right: at local midnight, and when a page that slept through it is looked at again. */
function watchTheDay() {
  let timer = 0;
  const check = () => {
    const today = todayKey();
    if (today !== interfaceState.today) set({ today });
    clearTimeout(timer);
    timer = setTimeout(check, msUntilNextDay());
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
  check();
}

/** Follow the window's width, so that widening it puts the lists back in the sidebar. */
function watchTheWidth() {
  narrowWindow.addEventListener('change', () => {
    // Narrowing shuts the lists away in the closed panel; focus must not be shut in with them.
    const focusWasInPanel = modules.nav.panelHasFocus();
    set({ narrow: narrowWindow.matches, listsOpen: false });
    flush();
    if (focusWasInPanel && narrowWindow.matches) modules.nav.focusListsButton();
  });
}

/**
 * Tell the stylesheet how tall the toast's band is (`--toast-h`), so that the open lists panel
 * of small screens ends above it: a toast wraps, and no rule can know its height.
 */
function watchTheToast() {
  const toasts = slot(document, 'toasts');
  let height = 0;
  new ResizeObserver(() => {
    if (toasts.offsetHeight === height) return;
    height = toasts.offsetHeight;
    if (height > 0) document.documentElement.style.setProperty('--toast-h', `${height}px`);
    else document.documentElement.style.removeProperty('--toast-h');
  }).observe(toasts);
}

let savingTimer = 0;

/** `Saving…` shows only once an account save has been running for a while, so that quick saves do not flicker. */
function watchSaving(data) {
  const saving = data.mode === 'account' && data.saving;
  if (!saving) {
    clearTimeout(savingTimer);
    savingTimer = 0;
    if (interfaceState.savingSlowly) set({ savingSlowly: false });
  } else if (savingTimer === 0 && !interfaceState.savingSlowly) {
    savingTimer = setTimeout(() => {
      savingTimer = 0;
      set({ savingSlowly: true });
    }, SAVING_SHOWS_AFTER_MS);
  }
}

let problemSaid = null;

/** A banner about saving appears without being asked for, so screen readers are told what it says. */
function watchProblem(data) {
  if (data.problem === problemSaid) return;
  problemSaid = data.problem;
  if (data.problem !== null) modules.toast.announce(PROBLEM_WORDS[data.problem]);
  if (data.problem === 'lost') {
    // Nothing can be undone any more, so a toast that is showing stops offering it; and a name that could not be saved is not asked for.
    modules.toast.withdrawUndo();
    actions.cancelNaming();
  }
}

// ---------------------------------------------------------------- reload

/** The fields a reload gives focus back to, as the snapshot names them: how to tell that one holds focus. */
const FIELDS = {
  composer: () => modules.composer.hasFocus(),
  search: () => modules.nav.searchHasFocus(),
  title: () => modules.editor.focusedField() === 'title',
  notes: () => modules.editor.focusedField() === 'notes',
};

/**
 * What the person is in the middle of, as plain JSON. The host keeps it across the reload
 * that publishing a new version causes, and hands it to restoreInterface(). Add what a
 * reload should keep to both functions.
 */
function interfaceSnapshot() {
  const { view, search, searchFrom } = interfaceState;
  const searching = view.type === 'search' && searchFrom !== null;
  return {
    // A search is not a view to start in: the view it returns to is, and the text brings the results back.
    view: nameOfView(searching ? searchFrom.view : view),
    search,
    // Where that view was left when the search began, for the search to return to.
    searchFrom: searching ? { scroll: searchFrom.scroll, pages: searchFrom.pages } : null,
    scroll: main.scrollTop,
    pages: interfaceState.pages,
    draft: { text: interfaceState.draft.text, picked: { ...interfaceState.draft.picked }, ignore: [...interfaceState.draft.ignore] },
    // The open task, with what was typed in its title and notes and is not saved yet.
    editor: interfaceState.editingId === null ? null : { id: interfaceState.editingId, ...modules.editor.unsaved() },
    // The field the person is typing in.
    focus: Object.keys(FIELDS).find((field) => FIELDS[field]()) ?? null,
  };
}

/** How far down a snapshot says a view was scrolled, keeping only what can be a position. */
function scrollFrom(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** How many pages of rows a snapshot says a view showed: at least one, and no more than every task there can be. */
function pagesFrom(value) {
  return Number.isInteger(value) && value > 1 ? Math.min(value, Math.ceil(LIMITS.tasks / PAGE_SIZE)) : 1;
}

/** What a snapshot says was picked by hand for the new task, keeping only what can be a pick. */
function pickedFrom(value) {
  const picked = {};
  if (value === null || typeof value !== 'object') return picked;
  if (isKey(value.due)) picked.due = value.due;
  if ([1, 2, 3].includes(value.priority)) picked.priority = value.priority;
  if (typeof value.list === 'string') picked.list = value.list;
  return picked;
}

/**
 * Set the interface up at start: from a snapshot when there is one, otherwise from the
 * address, otherwise from the last visit.
 * @param {object} snapshot  what interfaceSnapshot() returned before the reload, or `{}`
 */
function restoreInterface(snapshot) {
  const hash = hashName();
  const fromAddress = hash === '' ? viewFromName(readPreferences().view) : viewFromName(hash);
  const view = viewFromName(snapshot.view) ?? fromAddress ?? ALL_TASKS;
  interfaceState.view = view;
  const search = typeof snapshot.search === 'string' ? snapshot.search.slice(0, SEARCH_MAX) : '';
  if (search.trim() !== '') {
    // The results show at once; clearing the search returns to the view above, where it was left.
    const from = snapshot.searchFrom !== null && typeof snapshot.searchFrom === 'object' ? snapshot.searchFrom : {};
    interfaceState.search = search;
    interfaceState.searchFrom = { view, scroll: scrollFrom(from.scroll), pages: pagesFrom(from.pages) };
    interfaceState.view = { type: 'search', query: search.trim() };
  }
  interfaceState.pages = pagesFrom(snapshot.pages);
  if (scrollFrom(snapshot.scroll) > 0) scrollToRestore = snapshot.scroll;
  const draft = snapshot.draft;
  if (draft !== null && typeof draft === 'object' && typeof draft.text === 'string') {
    const ignore = Array.isArray(draft.ignore) ? DRAFT_KINDS.filter((kind) => draft.ignore.includes(kind)) : [];
    interfaceState.draft = { text: draft.text.slice(0, DRAFT_MAX), picked: pickedFrom(draft.picked), ignore };
  }
  const { editor } = snapshot;
  if (editor !== null && typeof editor === 'object' && typeof editor.id === 'string' && TASK_ID.test(editor.id)) {
    // The task itself arrives with the store; if it is gone by then, the editor closes (render).
    interfaceState.editingId = editor.id;
    // An editor reopens with focus in its title, unless the snapshot names another field below.
    focusToRestore = 'title';
    const unsaved = { id: editor.id };
    if (typeof editor.title === 'string') unsaved.title = editor.title.slice(0, LIMITS.title);
    if (typeof editor.notes === 'string') unsaved.notes = editor.notes.slice(0, LIMITS.notes);
    modules.editor.restore(unsaved);
  }
  if (Object.hasOwn(FIELDS, snapshot.focus)) focusToRestore = snapshot.focus;

  // Make the address name the view, so that the back button has somewhere true to return to.
  // No hash at all is left alone for All tasks, and a hash this app does not know is never
  // touched: it may be the host's.
  const name = nameOfView(view);
  const ours = hash === '' ? name !== 'all' : viewFromName(hash) !== null;
  if (ours && hash !== name) window.location.replace(`#${name}`);
}

/**
 * Give focus back to the field the person was typing in before the reload, as soon as that
 * field is there to take it. It is given up when the person has put focus somewhere else in
 * the meantime, and when the tasks are known and the field is still not there (its task is
 * gone, or nothing can be added).
 */
function restoreFocus(model) {
  const field = focusToRestore;
  const elsewhere = document.activeElement !== null && document.activeElement !== document.body;
  let arrived = false;
  if (!elsewhere && field === 'search') arrived = modules.nav.focusSearch();
  else if (!elsewhere && field === 'composer') arrived = modules.composer.focus();
  else if (!elsewhere && model.editor !== null) arrived = modules.editor.focus({ field, preventScroll: true });
  const inEditor = field === 'title' || field === 'notes';
  const stillComing = model.list.loading || (inEditor && interfaceState.editingId !== null && model.editor === null);
  if (arrived || elsewhere || !stillComing) focusToRestore = null;
}

// ---------------------------------------------------------------- keys

/**
 * The keyboard shortcuts, as ui/shortcuts.js takes them: which key gives which command. That
 * module decides when a key is a shortcut at all (never while typing in a field, or inside the
 * editor, a menu, a popover or a dialog, unless a binding says `allowInFields`); a binding
 * that returns false leaves the key to the browser.
 *
 * The "focused task" is the row that holds keyboard focus (tasklist.taskAt). A binding that
 * needs one and finds none is not a shortcut: the key does what it does on any page.
 * @returns {import('./ui/shortcuts.js').Binding[]}
 */
function shortcutBindings() {
  const { tasklist } = modules;
  /** Run a command on the task whose own control (handle, checkbox, title) holds focus. */
  const onTask = (command) => (event) => {
    const task = tasklist.taskAt(event.target);
    return task !== null && task.control !== null ? command(task) : false;
  };
  /**
   * Alt+arrows move the row that holds focus, from any of its controls, the open editor's
   * buttons included. A text field and a radio group keep the key: there it moves the caret
   * (by paragraph, on a Mac) or the choice.
   */
  const move = (step) => (event) => {
    const task = tasklist.taskAt(event.target);
    if (task === null || isTextField(event.target) || event.target.type === 'radio') return false;
    return actions.moveTaskBy(task.id, step);
  };
  const view = (type) => () => actions.openView(type);

  return [
    { keys: ['n'], run: () => actions.startTask() },
    { keys: ['/'], run: () => actions.focusSearch() },
    { keys: ['1'], run: view('all') },
    { keys: ['2'], run: view('today') },
    { keys: ['3'], run: view('upcoming') },
    { keys: ['4'], run: view('completed') },
    { keys: ['ArrowUp'], alt: true, allowInFields: true, repeat: true, run: move(-1) },
    { keys: ['ArrowDown'], alt: true, allowInFields: true, repeat: true, run: move(1) },
    { keys: ['ArrowDown', 'j'], repeat: true, run: () => tasklist.focusBeside(1) },
    { keys: ['ArrowUp', 'k'], repeat: true, run: () => tasklist.focusBeside(-1) },
    // Enter on the title button is that button's own click; on the row's other controls it opens the task too.
    { keys: ['Enter'], run: onTask((task) => (task.control === 'open' ? false : actions.openTask(task.id))) },
    { keys: ['x'], run: onTask((task) => actions.toggleDone(task.id)) },
    { keys: ['Delete', 'Backspace'], run: onTask((task) => actions.deleteTask(task.id)) },
    // In a text field Ctrl+Z is the field's own undo; on the editor's buttons it is the list's.
    { keys: ['z'], mod: true, allowInFields: true, run: (event) => (isTextField(event.target) ? false : actions.undo()) },
    // The Arabic question mark is what Shift and the same key type on Persian and Arabic layouts.
    { keys: ['?', '؟'], run: () => actions.showShortcuts() },
    // A menu, a popover, the name field of the navigation and the add-task field take their own Escape first.
    { keys: ['Escape'], allowInFields: true, run: () => actions.closeInnermost() },
  ];
}

// ---------------------------------------------------------------- boot

const outsideNavigation = [document.getElementById('skip'), main];

const app = {
  get state() {
    return interfaceState;
  },
  set,
  remember: writePreferences,
  edit,
  show,
  listIsGone: (view) => listIsGone(view, store.getState()),
  scrollTop: () => main.scrollTop,
  model: () => buildModel(store.getState()),
  hold,
  release,
  draft: () => readDraft(store.getState()),
  orderAtTop: orderAtTopOfOpen,
  tasksInView,
  flush,
  focusMain: () => main.focus(),
};
const actions = createActions({ store, app, ui: modules });

modules.toast = createToast(slot(document, 'toasts'), slot(document, 'announcer'), () => actions.focusMain());
modules.nav = createNav(document.getElementById('nav'), actions);
modules.header = createHeader(main, actions);
modules.banners = createBanners(slot(main, 'banners'), actions);
modules.composer = createComposer(document.getElementById('composer'), actions);
modules.editor = createEditor(actions);
modules.tasklist = createTaskList(main, actions, modules.editor.element);
modules.help = { open: () => openShortcutsHelp(document.getElementById('shortcuts')) };

function onStoreChange(data) {
  // Styles and tests rely on these two, so they follow the store at once, not a frame later.
  document.body.dataset.phase = data.phase;
  if (data.mode === null) delete document.body.dataset.mode;
  else document.body.dataset.mode = data.mode;

  watchSaving(data);
  watchProblem(data);
  if (!data.saving) actions.savesConfirmed();
  if (listIsGone(interfaceState.view, data)) actions.navigate(ALL_TASKS, { hash: 'replace' });
  invalidate();
}

function onHashChange() {
  const view = viewFromName(hashName()) ?? ALL_TASKS;
  const { searchFrom } = interfaceState;
  // The address does not know about a search: when it comes to name the view the search will
  // return to (put right at start, or after that view's link was followed), the results stay.
  if (searchFrom !== null && nameOfView(searchFrom.view) === nameOfView(view)) return;
  // The echo of a step the app took itself (a key, or N from Completed): that view is shown
  // already, and what has been typed in the search field since must not be emptied by it.
  if (interfaceState.view.type !== 'search' && nameOfView(interfaceState.view) === nameOfView(view)) return;
  if (listIsGone(view, store.getState())) actions.navigate(ALL_TASKS, { hash: 'replace' });
  else actions.navigate(view, { hash: 'keep' });
}

/**
 * @param {object} snapshot  what the page was in the middle of before a reload, or `{}`
 */
function start(snapshot) {
  restoreInterface(snapshot !== null && typeof snapshot === 'object' ? snapshot : {});

  store.subscribe(onStoreChange);
  store.onError((error) => actions.saveFailed(error));
  window.addEventListener('storage', (event) => store.handleStorageEvent(event));
  window.addEventListener('pagehide', () => {
    // The fields first, then the store: what is still only in a field has to reach the store to be flushed.
    modules.editor.commit();
    store.flush();
  });
  window.addEventListener('hashchange', onHashChange);
  installShortcuts(shortcutBindings());
  document.getElementById('skip').addEventListener('click', () => actions.focusAddTask());
  watchTheDay();
  watchTheWidth();
  watchTheToast();

  store.start();
  flush();
}

const hot = window.claude?.hot;
hot?.snapshot?.(() => interfaceSnapshot());
if (hot?.ready) hot.ready(start);
else start(hot?.data ?? {});
