/**
 * Everything the interface derives from the task list: which tasks a view shows and in what
 * order, counts, today's progress, search, and the arithmetic of manual ordering.
 * Pure: inputs are never changed, and the clock is read only through parameters.
 */

import { toKey } from './dates.js';
import { fold } from './text.js';

/**
 * @typedef {{ id: string, title: string, notes: string, done: boolean, doneAt: number|null, due: string|null,
 *   priority: 0|1|2|3, listId: string|null, order: number, createdAt: number, updatedAt: number, sample?: true }} Task
 * @typedef {{ id: string, name: string, color: string, order: number, createdAt: number }} List
 * @typedef {{ type: 'all' } | { type: 'today' } | { type: 'upcoming' } | { type: 'completed' }
 *   | { type: 'list', listId: string } | { type: 'search', query: string }} View
 * @typedef {(a: Task, b: Task) => number} Comparator
 */

/** Sort modes for the 'all' and 'list' views. */
export const SORTS = Object.freeze(['manual', 'due', 'priority']);

/** Gap left between neighbours by a rebalance: room for some fifty insertions into any one gap. */
const STEP = 1024;

// A value that is not a finite number would compare as equal to everything and make a sort depend
// on the order of its input, so each field read by a comparator is first brought to a comparable value.
const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);
const dueOf = (task) => (typeof task.due === 'string' ? task.due : null);
const isOpen = (task) => task.done !== true;

/** @type {Comparator} */
const byOrder = (a, b) => finiteOr(a.order, 0) - finiteOr(b.order, 0);
/** @type {Comparator} Highest priority first. */
const byPriority = (a, b) => finiteOr(b.priority, 0) - finiteOr(a.priority, 0);
/** @type {Comparator} Most recently completed first; a completion with no usable time comes last. */
const byDoneAt = (a, b) => {
  const x = finiteOr(a.doneAt, -Infinity);
  const y = finiteOr(b.doneAt, -Infinity);
  return x === y ? 0 : y > x ? 1 : -1;
};
/** @type {Comparator} Earliest first, undated last. Day keys are zero-padded, so comparing them as text compares the dates. */
const byDue = (a, b) => {
  const x = dueOf(a);
  const y = dueOf(b);
  if (x === y) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return x < y ? -1 : 1;
};
/** @type {Comparator} By code unit rather than by locale: the same answer in every browser, and no two ids are equal. */
const byId = (a, b) => (a.id === b.id ? 0 : a.id < b.id ? -1 : 1);

/**
 * One comparator out of several, each breaking the ties the ones before it leave. Id always comes
 * last, so that equal items never swap between renders.
 * @param {...Comparator} comparators
 * @returns {Comparator}
 */
function inTurn(...comparators) {
  const all = [...comparators, byId];
  return (a, b) => {
    for (const compare of all) {
      const result = compare(a, b);
      if (result !== 0) return result;
    }
    return 0;
  };
}

const MANUAL = inTurn(byOrder);
const BY_SORT = { manual: MANUAL, due: inTurn(byDue, byOrder), priority: inTurn(byPriority, byDue, byOrder) };
// Serves both dated views. In 'today' every overdue key is below today's, so sorting by due alone
// puts the overdue tasks first, oldest first.
const BY_DAY = inTurn(byDue, byPriority, byOrder);
const COMPLETED = inTurn(byDoneAt);

/**
 * The folded terms of a query.
 * @param {unknown} query
 * @returns {string[]}
 */
function termsOf(query) {
  return fold(query).split(/\s+/u).filter(Boolean);
}

/**
 * Whether every term is found in the task's title, its notes or its list's name.
 * @param {Task} task
 * @param {string[]} terms folded
 * @param {string} listName
 * @returns {boolean}
 */
function hasEveryTerm(task, terms, listName) {
  if (terms.length === 0) return false;
  // A term holds no whitespace, so the line breaks keep it from matching across two of the texts.
  const text = fold(`${task.title ?? ''}\n${task.notes ?? ''}\n${listName ?? ''}`);
  return terms.every((term) => text.includes(term));
}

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
 * @param {View} view
 * @param {{ today: string, sort?: 'manual'|'due'|'priority', lists?: List[] }} options
 * @returns {Task[]} a new array holding the same task objects
 */
export function tasksForView(tasks, view, options) {
  const { today, sort, lists } = options ?? {};
  const chosen = Object.hasOwn(BY_SORT, sort) ? BY_SORT[sort] : MANUAL;
  switch (view?.type) {
    case 'all':
      return tasks.filter(isOpen).sort(chosen);
    case 'list':
      return tasks.filter((task) => isOpen(task) && task.listId === view.listId).sort(chosen);
    case 'today':
      return tasks.filter((task) => isOpen(task) && dueOf(task) !== null && task.due <= today).sort(BY_DAY);
    case 'upcoming':
      return tasks.filter((task) => isOpen(task) && dueOf(task) !== null && task.due > today).sort(BY_DAY);
    case 'completed':
      return tasks.filter((task) => !isOpen(task)).sort(COMPLETED);
    case 'search': {
      const terms = termsOf(view.query);
      const names = new Map((lists ?? []).map((list) => [list.id, list.name]));
      const found = tasks.filter((task) => hasEveryTerm(task, terms, names.get(task.listId)));
      return [...found.filter(isOpen).sort(MANUAL), ...found.filter((task) => !isOpen(task)).sort(COMPLETED)];
    }
    default:
      return [];
  }
}

/**
 * Upcoming tasks grouped by day, in date order (labels are the interface's job). Within a day the
 * tasks keep the order they were given in; a task without a due date belongs to no day and is left out.
 * @param {Task[]} tasks
 * @returns {{ key: string, tasks: Task[] }[]}
 */
export function groupByDue(tasks) {
  const days = new Map();
  for (const task of tasks) {
    const key = dueOf(task);
    if (key === null) continue;
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(task);
  }
  return [...days.keys()].sort().map((key) => ({ key, tasks: days.get(key) }));
}

/**
 * Open-task counts for navigation. `lists` holds an entry only for lists with at least one open
 * task, and has no prototype: a list id may be any word, 'constructor' included.
 * @param {Task[]} tasks
 * @param {string} today
 * @returns {{ all: number, today: number, upcoming: number, lists: { [listId: string]: number } }}
 */
export function countOpen(tasks, today) {
  const counts = { all: 0, today: 0, upcoming: 0, lists: Object.create(null) };
  for (const task of tasks) {
    if (!isOpen(task)) continue;
    counts.all += 1;
    const due = dueOf(task);
    if (due !== null && due <= today) counts.today += 1;
    if (due !== null && due > today) counts.upcoming += 1;
    if (typeof task.listId === 'string') counts.lists[task.listId] = (counts.lists[task.listId] ?? 0) + 1;
  }
  return counts;
}

/**
 * Today's progress: done = tasks completed today (doneAt falls on `today` in local time); remaining = open tasks with due <= today; total = done + remaining.
 * @param {Task[]} tasks
 * @param {string} today
 * @returns {{ done: number, total: number }}
 */
export function progressToday(tasks, today) {
  let done = 0;
  let remaining = 0;
  for (const task of tasks) {
    if (isOpen(task)) {
      const due = dueOf(task);
      if (due !== null && due <= today) remaining += 1;
    } else if (Number.isFinite(task.doneAt) && toKey(new Date(task.doneAt)) === today) {
      done += 1;
    }
  }
  return { done, total: done + remaining };
}

/**
 * Case- and diacritic-insensitive match of every whitespace-separated query term against the task's title, notes or its list's name.
 * An empty query matches nothing.
 * @param {Task} task
 * @param {string} query
 * @param {string} [listName]
 * @returns {boolean}
 */
export function matchesQuery(task, query, listName = '') {
  return hasEveryTerm(task, termsOf(query), listName);
}

/**
 * Order value that puts a new task before all the given tasks.
 * @param {{ order: number }[]} tasks
 * @returns {number} the lowest order minus 1, or 0 when there are none
 */
export function orderAtTop(tasks) {
  let lowest = null;
  for (const task of tasks) {
    if (lowest === null || task.order < lowest) lowest = task.order;
  }
  return lowest === null ? 0 : lowest - 1;
}

/**
 * Order value that puts a new task after all the given tasks.
 * @param {{ order: number }[]} tasks
 * @returns {number} the highest order plus 1, or 0 when there are none
 */
export function orderAtBottom(tasks) {
  let highest = null;
  for (const task of tasks) {
    if (highest === null || task.order > highest) highest = task.order;
  }
  return highest === null ? 0 : highest + 1;
}

/**
 * Order value strictly between two neighbours. `before`/`after` are the order values of the items
 * that will sit above and below (null at an end).
 * @param {number|null} before
 * @param {number|null} after
 * @returns {number|null} null when no distinct value fits between them (the caller then rebalances)
 */
export function orderBetween(before, after) {
  const above = before ?? null;
  const below = after ?? null;
  let value = 0;
  // Half the gap added to the lower neighbour, not half the sum: the sum of two large values overflows.
  if (above !== null && below !== null) value = above + (below - above) / 2;
  else if (above !== null) value = above + 1;
  else if (below !== null) value = below - 1;
  // Written so that a neighbour that is not a finite number fails the test too. Between neighbours
  // too close together, or beside one too large, the arithmetic rounds back onto a neighbour.
  const fits = Number.isFinite(value) && (above === null || value > above) && (below === null || value < below);
  return fits ? value : null;
}

/**
 * New evenly spaced order values (step 1024, starting at 1024) for tasks already in display order.
 * @param {Task[]} orderedTasks
 * @returns {{ id: string, order: number }[]} only for tasks whose order would change
 */
export function rebalance(orderedTasks) {
  const updates = [];
  orderedTasks.forEach((task, index) => {
    const order = (index + 1) * STEP;
    if (task.order !== order) updates.push({ id: task.id, order });
  });
  return updates;
}

/**
 * The updates needed to move one task to a new position within a displayed sequence.
 * @param {Task[]} ordered   the displayed sequence in manual order (including the moving task)
 * @param {string} id        the task being moved
 * @param {number} toIndex   its index in the sequence after the move (0-based, clamped)
 * @returns {{ id: string, order: number }[]}  usually one entry; several when a rebalance was needed; [] when nothing moves
 */
export function moveInOrder(ordered, id, toIndex) {
  const from = ordered.findIndex((task) => task.id === id);
  const target = Math.min(Math.max(Math.trunc(toIndex), 0), ordered.length - 1);
  if (from === -1 || Number.isNaN(target) || target === from) return [];
  const moved = ordered.filter((task) => task.id !== id);
  const order = orderBetween(moved[target - 1]?.order ?? null, moved[target]?.order ?? null);
  if (order !== null) return [{ id, order }];
  moved.splice(target, 0, ordered[from]);
  return rebalance(moved);
}
