import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as views from '../../app/js/views.js';

const {
  SORTS,
  tasksForView,
  groupByDue,
  countOpen,
  progressToday,
  matchesQuery,
  orderAtTop,
  orderAtBottom,
  orderBetween,
  rebalance,
  moveInOrder,
} = views;

const TODAY = '2026-03-12'; // a Thursday
const ALL = { type: 'all' };

/** A complete, frozen Task: a function under test that tried to change it would throw. */
function task(id, fields = {}) {
  return Object.freeze({
    id,
    title: `Task ${id}`,
    notes: '',
    done: false,
    doneAt: null,
    due: null,
    priority: 0,
    listId: null,
    order: 0,
    createdAt: 1,
    updatedAt: 1,
    ...fields,
  });
}

/** A completed task. */
function done(id, doneAt, fields = {}) {
  return task(id, { done: true, doneAt, ...fields });
}

/** A frozen array, so sorting the input in place would throw. */
function frozen(items) {
  return Object.freeze([...items]);
}

function ids(tasks) {
  return tasks.map((entry) => entry.id);
}

/** The ids a view shows for the given tasks. */
function shown(tasks, view, options = {}) {
  return ids(tasksForView(frozen(tasks), view, { today: TODAY, ...options }));
}

/** Small seeded generator (mulberry32), so shuffles are the same on every run. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(items, random) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

/** Tasks with few distinct values in every field, so that most comparisons are ties. */
function mixedTasks(count, random) {
  const pick = (values) => values[Math.floor(random() * values.length)];
  return Array.from({ length: count }, (_, index) => {
    const isDone = random() < 0.3;
    return task(`t${String(index).padStart(5, '0')}`, {
      title: pick(['Call mum', 'Café run', 'Pay rent', 'Write report']),
      done: isDone,
      doneAt: isDone ? pick([null, NaN, -1, 5, 5, 700, Infinity]) : null,
      due: pick([null, null, '2026-03-01', '2026-03-11', TODAY, TODAY, '2026-03-13', '2026-03-13', '2027-01-01']),
      priority: pick([0, 1, 2, 3]),
      listId: pick([null, 'list-a', 'list-b']),
      order: pick([-1, 0, 0, 1, 1, 2.5]),
    });
  });
}

const EVERY_VIEW = [
  [ALL, 'manual'],
  [ALL, 'due'],
  [ALL, 'priority'],
  [{ type: 'list', listId: 'list-a' }, 'manual'],
  [{ type: 'list', listId: 'list-a' }, 'due'],
  [{ type: 'list', listId: 'list-a' }, 'priority'],
  [{ type: 'today' }, undefined],
  [{ type: 'upcoming' }, undefined],
  [{ type: 'completed' }, undefined],
  [{ type: 'search', query: 'a' }, undefined],
];

/** Local time on a day key's date, as a timestamp: the test reads the same in every time zone. */
function at(key, hours, minutes = 0, seconds = 0, ms = 0) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day, hours, minutes, seconds, ms).getTime();
}

/** The tasks with the given order updates applied, as the store would apply them. */
function withOrders(tasks, updates) {
  const orders = new Map(updates.map((update) => [update.id, update.order]));
  return tasks.map((entry) => (orders.has(entry.id) ? task(entry.id, { ...entry, order: orders.get(entry.id) }) : entry));
}

// ---------------------------------------------------------------- SORTS

test("SORTS: the sort modes are 'manual', 'due' and 'priority'", () => {
  assert.deepEqual(SORTS, ['manual', 'due', 'priority']);
});

// ---------------------------------------------------------------- tasksForView

test("tasksForView all: open tasks, sort 'manual' is order ascending", () => {
  const tasks = [task('a', { order: 3 }), task('b', { order: -1 }), task('c', { order: 2 }), done('d', 5, { order: 0 })];
  assert.deepEqual(shown(tasks, ALL, { sort: 'manual' }), ['b', 'c', 'a']);
});

test('tasksForView all: without a sort, or with one that is not a sort mode, the order is manual', () => {
  const tasks = [task('a', { order: 3, due: '2026-03-01' }), task('b', { order: 1 })];
  assert.deepEqual(shown(tasks, ALL), ['b', 'a']);
  assert.deepEqual(shown(tasks, ALL, { sort: 'colour' }), ['b', 'a']);
});

test("tasksForView all: sort 'due' is due ascending with undated last, ties by order", () => {
  const tasks = [
    task('a', { due: '2026-03-20', order: 1 }),
    task('b', { order: 0 }),
    task('c', { due: '2026-03-10', order: 5 }),
    task('d', { due: '2026-03-20', order: 0 }),
    task('e', { order: -4 }),
  ];
  assert.deepEqual(shown(tasks, ALL, { sort: 'due' }), ['c', 'd', 'a', 'e', 'b']);
});

test("tasksForView all: sort 'priority' is priority descending, ties by due (undated last) then order", () => {
  const tasks = [
    task('a', { priority: 1, due: '2026-03-10' }),
    task('b', { priority: 3, order: 0 }),
    task('c', { priority: 3, due: '2026-03-20', order: 9 }),
    task('d', { priority: 3, due: '2026-03-20', order: 2 }),
    task('e', { priority: 0, due: '2026-03-01' }),
    task('f', { priority: 3, due: '2026-03-19', order: 50 }),
  ];
  assert.deepEqual(shown(tasks, ALL, { sort: 'priority' }), ['f', 'd', 'c', 'b', 'a', 'e']);
});

test('tasksForView list: open tasks whose listId matches, with the same sorts as all', () => {
  const tasks = [
    task('a', { listId: 'home', order: 2, due: '2026-03-10', priority: 1 }),
    task('b', { listId: 'home', order: 1, priority: 3 }),
    task('c', { listId: 'work', order: 0 }),
    task('d', { order: 0 }),
    done('e', 5, { listId: 'home' }),
  ];
  const view = { type: 'list', listId: 'home' };
  assert.deepEqual(shown(tasks, view), ['b', 'a']);
  assert.deepEqual(shown(tasks, view, { sort: 'manual' }), ['b', 'a']);
  assert.deepEqual(shown(tasks, view, { sort: 'due' }), ['a', 'b']);
  assert.deepEqual(shown(tasks, view, { sort: 'priority' }), ['b', 'a']);
});

test('tasksForView today: open tasks with due <= today, overdue first (oldest due first), then due today by priority descending, ties by order', () => {
  const tasks = [
    task('a', { due: TODAY, priority: 1, order: 1 }),
    task('b', { due: '2026-03-11', order: 5 }),
    task('c', { due: '2025-12-31', order: 9 }),
    task('d', { due: TODAY, priority: 3, order: 9 }),
    task('e', { due: TODAY, priority: 3, order: 2 }),
    task('f', { due: '2026-03-13' }),
    task('g'),
    done('h', 5, { due: TODAY }),
  ];
  assert.deepEqual(shown(tasks, { type: 'today' }), ['c', 'b', 'e', 'd', 'a']);
});

test('tasksForView today: overdue tasks due on the same day go by priority descending, then order', () => {
  const tasks = [
    task('a', { due: '2026-03-10', priority: 1, order: 0 }),
    task('b', { due: '2026-03-10', priority: 3, order: 5 }),
    task('c', { due: '2026-03-10', priority: 3, order: 4 }),
  ];
  assert.deepEqual(shown(tasks, { type: 'today' }), ['c', 'b', 'a']);
});

test('tasksForView upcoming: open tasks with due > today, by due ascending, ties by priority descending then order', () => {
  const tasks = [
    task('a', { due: '2026-03-13', priority: 0, order: 1 }),
    task('b', { due: '2026-03-13', priority: 2, order: 9 }),
    task('c', { due: '2027-01-02', priority: 3 }),
    task('d', { due: TODAY }),
    task('e'),
    done('f', 5, { due: '2026-03-14' }),
    task('g', { due: '2026-03-13', priority: 2, order: 3 }),
  ];
  assert.deepEqual(shown(tasks, { type: 'upcoming' }), ['g', 'b', 'a', 'c']);
});

test('tasksForView today and upcoming: `sort` is ignored', () => {
  const tasks = [
    task('a', { due: TODAY, priority: 1, order: 0 }),
    task('b', { due: TODAY, priority: 3, order: 9 }),
    task('c', { due: '2026-03-14', priority: 1, order: 0 }),
    task('d', { due: '2026-03-14', priority: 3, order: 9 }),
  ];
  for (const sort of SORTS) {
    assert.deepEqual(shown(tasks, { type: 'today' }, { sort }), ['b', 'a'], sort);
    assert.deepEqual(shown(tasks, { type: 'upcoming' }, { sort }), ['d', 'c'], sort);
  }
});

test('tasksForView completed: done tasks, most recently completed first', () => {
  const tasks = [done('x', 100), done('y', 300), task('w'), done('z', 200)];
  assert.deepEqual(shown(tasks, { type: 'completed' }), ['y', 'z', 'x']);
});

test('tasksForView completed: a done task whose doneAt is not a finite number comes after the dated ones', () => {
  const tasks = [done('x', null), done('y', -50), done('z', NaN), done('w', 0)];
  assert.deepEqual(shown(tasks, { type: 'completed' }), ['w', 'y', 'x', 'z']);
});

test('tasksForView search: matching tasks, open ones first (by order), then done ones (most recent first)', () => {
  const tasks = [
    task('a', { title: 'Buy milk', order: 2 }),
    task('b', { title: 'Milk the cow', order: 1 }),
    done('c', 10, { title: 'Milk run', order: -5 }),
    done('d', 20, { title: 'A milkshake' }),
    task('e', { title: 'Bread', order: 0 }),
  ];
  assert.deepEqual(shown(tasks, { type: 'search', query: 'milk' }), ['b', 'a', 'd', 'c']);
});

test("tasksForView search: a task is matched by its list's name, looked up in options.lists", () => {
  const lists = frozen([Object.freeze({ id: 'l1', name: 'Épicerie' }), Object.freeze({ id: 'l2', name: 'Work' })]);
  const tasks = [task('a', { title: 'Bread', listId: 'l1' }), task('b', { title: 'Report', listId: 'l2' }), task('c', { title: 'Nap' })];
  assert.deepEqual(shown(tasks, { type: 'search', query: 'epicerie' }, { lists }), ['a']);
  assert.deepEqual(shown(tasks, { type: 'search', query: 'epicerie bread' }, { lists }), ['a']);
  assert.deepEqual(shown(tasks, { type: 'search', query: 'epicerie' }), []);
});

test('tasksForView search: an empty query matches nothing', () => {
  const tasks = [task('a'), done('b', 5)];
  for (const query of ['', '   ', '\t\n', undefined, null]) {
    assert.deepEqual(shown(tasks, { type: 'search', query }), [], JSON.stringify(query));
  }
});

test('tasksForView: the final tie-breaker is always id', () => {
  const open = ['m', 'b', 'z', 'a'].map((id) => task(id, { due: TODAY, priority: 2, order: 7, listId: 'l', title: 'same' }));
  const later = ['y', 'c', 'x'].map((id) => task(id, { due: '2026-04-01', priority: 2, order: 7, listId: 'l', title: 'same' }));
  const finished = ['q', 'd', 'p'].map((id) => done(id, 500, { title: 'same', order: 7 }));
  const tasks = [...open, ...later, ...finished];
  const byDue = ['a', 'b', 'm', 'z', 'c', 'x', 'y'];
  const expected = { manual: ['a', 'b', 'c', 'm', 'x', 'y', 'z'], due: byDue, priority: byDue };
  for (const sort of SORTS) {
    assert.deepEqual(shown(tasks, ALL, { sort }), expected[sort], sort);
    assert.deepEqual(shown(tasks, { type: 'list', listId: 'l' }, { sort }), expected[sort], sort);
  }
  assert.deepEqual(shown(tasks, { type: 'today' }), ['a', 'b', 'm', 'z']);
  assert.deepEqual(shown(tasks, { type: 'upcoming' }), ['c', 'x', 'y']);
  assert.deepEqual(shown(tasks, { type: 'completed' }), ['d', 'p', 'q']);
  assert.deepEqual(shown(tasks, { type: 'search', query: 'same' }), ['a', 'b', 'c', 'm', 'x', 'y', 'z', 'd', 'p', 'q']);
});

test('tasksForView: every sort is total and stable, so the same tasks in any input order give the same output', () => {
  const random = seeded(20260312);
  const tasks = mixedTasks(120, random);
  for (const [view, sort] of EVERY_VIEW) {
    const expected = shown(tasks, view, { sort });
    for (let round = 0; round < 40; round += 1) {
      assert.deepEqual(shown(shuffled(tasks, random), view, { sort }), expected, `${JSON.stringify(view)} ${sort}`);
    }
  }
});

test('tasksForView: every view shows something of the mixed fixture and never the same task twice', () => {
  const tasks = mixedTasks(120, seeded(7));
  for (const [view, sort] of EVERY_VIEW) {
    const result = shown(tasks, view, { sort });
    assert.ok(result.length > 0, JSON.stringify(view));
    assert.equal(new Set(result).size, result.length, JSON.stringify(view));
  }
});

test('tasksForView: the result holds the very task objects it was given, in a new array', () => {
  const tasks = frozen([task('a', { order: 2 }), task('b', { order: 1 })]);
  const result = tasksForView(tasks, ALL, { today: TODAY });
  assert.notEqual(result, tasks);
  assert.equal(result[0], tasks[1]);
  assert.equal(result[1], tasks[0]);
});

test('tasksForView: an unknown view, a missing view or missing options show nothing and never throw', () => {
  const tasks = frozen([task('a', { due: TODAY }), done('b', 5)]);
  for (const view of [undefined, null, {}, { type: 'archive' }, 'all', 7]) {
    assert.deepEqual(tasksForView(tasks, view, { today: TODAY }), [], JSON.stringify(view));
  }
  assert.deepEqual(ids(tasksForView(tasks, ALL)), ['a']);
  assert.deepEqual(tasksForView(tasks, { type: 'today' }), []);
  assert.deepEqual(tasksForView(tasks, { type: 'list' }, { today: TODAY }), []);
});

test('tasksForView: 5,000 tasks are sorted in well under 50 ms, in every view', () => {
  const tasks = frozen(mixedTasks(5000, seeded(99)));
  for (const [view, sort] of EVERY_VIEW) {
    // The best of a few runs: a pause of the machine is not the sort being slow.
    let best = Infinity;
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      tasksForView(tasks, view, { today: TODAY, sort });
      best = Math.min(best, performance.now() - started);
    }
    assert.ok(best < 50, `${JSON.stringify(view)} ${sort}: ${best.toFixed(1)} ms`);
  }
});

// ---------------------------------------------------------------- groupByDue

test('groupByDue: tasks grouped by day as [{ key, tasks }], in date order', () => {
  const a = task('a', { due: '2026-03-14' });
  const b = task('b', { due: '2026-03-13' });
  const c = task('c', { due: '2026-03-14' });
  const d = task('d', { due: '2027-01-01' });
  assert.deepEqual(groupByDue(frozen([a, b, c, d])), [
    { key: '2026-03-13', tasks: [b] },
    { key: '2026-03-14', tasks: [a, c] },
    { key: '2027-01-01', tasks: [d] },
  ]);
});

test('groupByDue: tasks keep the order they were given in within a day, so the upcoming view groups as displayed', () => {
  const tasks = [
    task('a', { due: '2026-03-13', priority: 0 }),
    task('b', { due: '2026-03-13', priority: 3 }),
    task('c', { due: '2026-03-20', priority: 1 }),
  ];
  const groups = groupByDue(tasksForView(frozen(tasks), { type: 'upcoming' }, { today: TODAY }));
  assert.deepEqual(groups.map((group) => [group.key, ids(group.tasks)]), [['2026-03-13', ['b', 'a']], ['2026-03-20', ['c']]]);
});

test('groupByDue: a task without a due date belongs to no day and is left out; no tasks give no groups', () => {
  assert.deepEqual(groupByDue(frozen([task('a')])), []);
  assert.deepEqual(groupByDue(frozen([])), []);
});

// ---------------------------------------------------------------- countOpen

test('countOpen: open-task counts for all, today (due <= today), upcoming (due > today) and each list', () => {
  const tasks = frozen([
    task('a', { due: TODAY, listId: 'home' }),
    task('b', { due: '2026-03-01', listId: 'home' }),
    task('c', { due: '2026-03-13', listId: 'work' }),
    task('d'),
    done('e', 5, { due: TODAY, listId: 'home' }),
    done('f', 5, { due: '2026-03-13', listId: 'done-only' }),
  ]);
  const counts = countOpen(tasks, TODAY);
  assert.deepEqual({ ...counts, lists: { ...counts.lists } }, { all: 4, today: 2, upcoming: 1, lists: { home: 2, work: 1 } });
});

test('countOpen: no tasks count as zero everywhere', () => {
  const counts = countOpen(frozen([]), TODAY);
  assert.deepEqual({ ...counts, lists: { ...counts.lists } }, { all: 0, today: 0, upcoming: 0, lists: {} });
});

test('countOpen at the day boundary: a task due tomorrow is upcoming until midnight and counts for today after it', () => {
  const tasks = frozen([task('a', { due: '2026-03-11' }), task('b', { due: '2026-03-12' }), task('c', { due: '2026-03-13' })]);
  const before = countOpen(tasks, '2026-03-12');
  const after = countOpen(tasks, '2026-03-13');
  assert.deepEqual([before.all, before.today, before.upcoming], [3, 2, 1]);
  assert.deepEqual([after.all, after.today, after.upcoming], [3, 3, 0]);
});

test('countOpen at a year boundary: keys compare as dates', () => {
  const tasks = frozen([task('a', { due: '2026-12-31' }), task('b', { due: '2027-01-01' })]);
  assert.deepEqual([countOpen(tasks, '2026-12-31').today, countOpen(tasks, '2026-12-31').upcoming], [1, 1]);
});

test('countOpen: a list id that names a built-in property is counted like any other, and an unused one reads as undefined', () => {
  const counts = countOpen(frozen([task('a', { listId: 'constructor' }), task('b', { listId: '__proto__' })]), TODAY);
  assert.equal(counts.lists.constructor, 1);
  assert.equal(counts.lists['__proto__'], 1);
  assert.equal(counts.lists.toString, undefined);
  assert.deepEqual(Object.keys(counts.lists).sort(), ['__proto__', 'constructor']);
});

// ---------------------------------------------------------------- progressToday

test('progressToday: done = completed today, remaining = open with due <= today, total = done + remaining', () => {
  const tasks = frozen([
    done('a', at(TODAY, 9), { due: TODAY }),
    done('b', at(TODAY, 18), { due: '2026-04-01' }),
    done('c', at('2026-03-11', 12), { due: TODAY }),
    task('d', { due: TODAY }),
    task('e', { due: '2026-03-02' }),
    task('f', { due: '2026-03-13' }),
    task('g'),
  ]);
  assert.deepEqual(progressToday(tasks, TODAY), { done: 2, total: 4 });
});

test('progressToday: nothing done and nothing due is 0 of 0', () => {
  assert.deepEqual(progressToday(frozen([]), TODAY), { done: 0, total: 0 });
  assert.deepEqual(progressToday(frozen([task('a'), task('b', { due: '2026-03-13' })]), TODAY), { done: 0, total: 0 });
});

test('progressToday at the day boundary: doneAt counts from local midnight to the last millisecond of the day', () => {
  // Days on which clocks change in the zones the suite runs under are included: their local days are 23 or 25 hours long.
  for (const day of [TODAY, '2026-03-08', '2026-11-01', '2026-04-05', '2026-09-27', '2026-12-31', '2028-02-29']) {
    const [year, month, date] = day.split('-').map(Number);
    const midnight = new Date(year, month - 1, date).getTime();
    const nextMidnight = new Date(year, month - 1, date + 1).getTime();
    const count = (doneAt) => progressToday(frozen([done('a', doneAt)]), day).done;
    assert.equal(count(midnight - 1), 0, `${day}: the last millisecond of the day before`);
    assert.equal(count(midnight), 1, `${day}: midnight`);
    assert.equal(count(midnight + 1), 1, `${day}: just after midnight`);
    assert.equal(count(nextMidnight - 1), 1, `${day}: the last millisecond of the day`);
    assert.equal(count(nextMidnight), 0, `${day}: the next midnight`);
    assert.equal(count(nextMidnight + 1), 0, `${day}: just after the next midnight`);
  }
});

test('progressToday at the day boundary: a task completed late yesterday stops counting once today is the next day', () => {
  const tasks = frozen([done('a', at(TODAY, 23, 59, 59, 999)), task('b', { due: '2026-03-13' })]);
  assert.deepEqual(progressToday(tasks, TODAY), { done: 1, total: 1 });
  assert.deepEqual(progressToday(tasks, '2026-03-13'), { done: 0, total: 1 });
});

test('progressToday: a done task without a usable doneAt was not completed today', () => {
  const tasks = frozen([done('a', null), done('b', NaN), done('c', Infinity), done('d', undefined)]);
  assert.deepEqual(progressToday(tasks, TODAY), { done: 0, total: 0 });
});

// ---------------------------------------------------------------- matchesQuery

test('matchesQuery: a term matches anywhere in the title, the notes or the list name', () => {
  const entry = task('a', { title: 'Renew passport', notes: 'Bring two photos' });
  assert.equal(matchesQuery(entry, 'pass'), true);
  assert.equal(matchesQuery(entry, 'photo'), true);
  assert.equal(matchesQuery(entry, 'paper', 'Paperwork'), true);
  assert.equal(matchesQuery(entry, 'paper'), false);
  assert.equal(matchesQuery(entry, 'visa', 'Paperwork'), false);
});

test('matchesQuery: case-insensitive', () => {
  const entry = task('a', { title: 'Call the BANK', notes: 'Ask about Fees' });
  assert.equal(matchesQuery(entry, 'bank'), true);
  assert.equal(matchesQuery(entry, 'FEES'), true);
  assert.equal(matchesQuery(entry, 'wOrK', 'Work'), true);
});

test('matchesQuery: diacritic-insensitive, whichever side has the accents', () => {
  const accented = task('a', { title: 'Réserver le café', notes: 'Jalapeño, Zürich' });
  assert.equal(matchesQuery(accented, 'reserver cafe'), true);
  assert.equal(matchesQuery(accented, 'jalapeno zurich'), true);
  assert.equal(matchesQuery(accented, 'CAFÉ'), true);
  // The same letter written as a base letter plus a combining mark.
  assert.equal(matchesQuery(accented, 'cafe\u0301'), true);
  const unaccented = task('b', { title: 'Reserver le cafe' });
  assert.equal(matchesQuery(unaccented, 'réserver café'), true);
  assert.equal(matchesQuery(unaccented, 'thé'), false);
  assert.equal(matchesQuery(task('c', { title: 'Tâche' }), 'ecole', 'École'), true);
});

test('matchesQuery: every whitespace-separated term must match, each in any of the three texts, in any order', () => {
  const entry = task('a', { title: 'Buy oat milk', notes: 'The barista kind' });
  assert.equal(matchesQuery(entry, 'milk buy'), true);
  assert.equal(matchesQuery(entry, '  oat \t barista\n groc  ', 'Groceries'), true);
  assert.equal(matchesQuery(entry, 'milk soy'), false);
  assert.equal(matchesQuery(entry, 'buy milk barista groceries'), false);
});

test('matchesQuery: a term never matches across the seam between two texts', () => {
  assert.equal(matchesQuery(task('a', { title: 'ab', notes: 'cd' }), 'bc'), false);
  assert.equal(matchesQuery(task('a', { title: 'ab', notes: '' }), 'bc', 'cd'), false);
});

test('matchesQuery: text in other scripts is matched as typed', () => {
  assert.equal(matchesQuery(task('a', { title: 'خرید نان' }), 'نان'), true);
  assert.equal(matchesQuery(task('a', { title: '牛乳を買う' }), '牛乳'), true);
});

test('matchesQuery: an empty query, or one with nothing but whitespace or accents in it, matches nothing', () => {
  const entry = task('a', { title: 'Anything', notes: 'at all' });
  for (const query of ['', ' ', '\t \n', '\u0301', undefined, null]) {
    assert.equal(matchesQuery(entry, query, 'List'), false, JSON.stringify(query));
  }
});

// ---------------------------------------------------------------- orderAtTop, orderAtBottom

test('orderAtTop: the minimum order minus 1, or 0 for none', () => {
  assert.equal(orderAtTop(frozen([task('a', { order: 4 }), task('b', { order: -2.5 }), task('c', { order: 9 })])), -3.5);
  assert.equal(orderAtTop(frozen([])), 0);
});

test('orderAtBottom: the maximum order plus 1, or 0 for none', () => {
  assert.equal(orderAtBottom(frozen([task('a', { order: 4 }), task('b', { order: -2.5 }), task('c', { order: 9 })])), 10);
  assert.equal(orderAtBottom(frozen([])), 0);
});

// ---------------------------------------------------------------- orderBetween

test('orderBetween: a value strictly between the two neighbours', () => {
  assert.equal(orderBetween(1024, 2048), 1536);
  assert.equal(orderBetween(-3, -2), -2.5);
  const value = orderBetween(0.1, 0.2);
  assert.ok(value > 0.1 && value < 0.2);
});

test('orderBetween: null at an end means above the first or below the last, and 0 when there are no neighbours', () => {
  assert.equal(orderBetween(null, 5), 4);
  assert.equal(orderBetween(5, null), 6);
  assert.equal(orderBetween(null, null), 0);
});

test('orderBetween: null when no distinct value fits between the neighbours', () => {
  assert.equal(orderBetween(3, 3), null);
  assert.equal(orderBetween(4, 3), null);
  assert.equal(orderBetween(1, 1 + Number.EPSILON), null);
  assert.equal(orderBetween(0, Number.MIN_VALUE), null);
  // So large that adding or taking 1 changes nothing.
  assert.equal(orderBetween(2 ** 60, null), null);
  assert.equal(orderBetween(null, -(2 ** 60)), null);
});

test('orderBetween: order values that are not finite numbers have nothing between them', () => {
  assert.equal(orderBetween(NaN, 5), null);
  assert.equal(orderBetween(1, Infinity), null);
  assert.equal(orderBetween(-Infinity, null), null);
  assert.equal(orderBetween(Number.MAX_VALUE, null), null);
});

test('orderBetween: very large neighbours do not overflow', () => {
  const value = orderBetween(Number.MAX_VALUE / 2, Number.MAX_VALUE);
  assert.ok(value > Number.MAX_VALUE / 2 && value < Number.MAX_VALUE);
});

test('orderBetween: inserting again and again between the same two neighbours gives distinct values until it returns null', () => {
  for (const [first, last] of [[1024, 2048], [0, 1], [-1, 0]]) {
    // Always just below the upper neighbour, then always just above the lower one.
    for (const side of ['after-first', 'before-last']) {
      let low = first;
      let high = last;
      const seen = new Set([first, last]);
      let steps = 0;
      for (;;) {
        const value = orderBetween(low, high);
        if (value === null) break;
        assert.ok(value > low && value < high, `${value} is not between ${low} and ${high}`);
        assert.ok(!seen.has(value));
        seen.add(value);
        if (side === 'after-first') high = value;
        else low = value;
        steps += 1;
        assert.ok(steps < 5000, 'never ran out of room');
      }
      assert.ok(steps >= 40, `only ${steps} insertions fitted between ${first} and ${last}`);
    }
  }
});

// ---------------------------------------------------------------- rebalance

test('rebalance: evenly spaced order values, step 1024 starting at 1024, for tasks already in display order', () => {
  const tasks = frozen([task('a', { order: 5 }), task('b', { order: 5 }), task('c', { order: 5.000001 })]);
  assert.deepEqual(rebalance(tasks), [{ id: 'a', order: 1024 }, { id: 'b', order: 2048 }, { id: 'c', order: 3072 }]);
});

test('rebalance: only tasks whose order would change are reported', () => {
  const tasks = frozen([task('a', { order: 1024 }), task('b', { order: 1500 }), task('c', { order: 3072 })]);
  assert.deepEqual(rebalance(tasks), [{ id: 'b', order: 2048 }]);
  assert.deepEqual(rebalance(frozen([task('a', { order: 1024 }), task('b', { order: 2048 })])), []);
  assert.deepEqual(rebalance(frozen([])), []);
});

// ---------------------------------------------------------------- moveInOrder

/** The manual order of the tasks once the updates of a move are applied. */
function afterMove(tasks, id, toIndex) {
  const ordered = tasksForView(frozen(tasks), ALL, { today: TODAY });
  return shown(withOrders(tasks, moveInOrder(frozen(ordered), id, toIndex)), ALL);
}

const ROW = [task('a', { order: 10 }), task('b', { order: 20 }), task('c', { order: 30 }), task('d', { order: 40 })];

test('moveInOrder: one update that puts the task between its new neighbours', () => {
  assert.deepEqual(moveInOrder(frozen(ROW), 'd', 1), [{ id: 'd', order: 15 }]);
  assert.deepEqual(moveInOrder(frozen(ROW), 'a', 2), [{ id: 'a', order: 35 }]);
  assert.deepEqual(afterMove(ROW, 'd', 1), ['a', 'd', 'b', 'c']);
  assert.deepEqual(afterMove(ROW, 'a', 2), ['b', 'c', 'a', 'd']);
});

test('moveInOrder: toIndex is the index after the move, so a neighbouring index swaps two tasks either way', () => {
  assert.deepEqual(afterMove(ROW, 'b', 2), ['a', 'c', 'b', 'd']);
  assert.deepEqual(afterMove(ROW, 'c', 1), ['a', 'c', 'b', 'd']);
});

test('moveInOrder: to the first index', () => {
  assert.deepEqual(moveInOrder(frozen(ROW), 'c', 0), [{ id: 'c', order: 9 }]);
  assert.deepEqual(afterMove(ROW, 'c', 0), ['c', 'a', 'b', 'd']);
});

test('moveInOrder: to the last index', () => {
  assert.deepEqual(moveInOrder(frozen(ROW), 'b', 3), [{ id: 'b', order: 41 }]);
  assert.deepEqual(afterMove(ROW, 'b', 3), ['a', 'c', 'd', 'b']);
});

test('moveInOrder: to the same index nothing moves', () => {
  ROW.forEach((entry, index) => assert.deepEqual(moveInOrder(frozen(ROW), entry.id, index), [], entry.id));
  assert.deepEqual(moveInOrder(frozen([task('only', { order: 3 })]), 'only', 0), []);
});

test('moveInOrder: an out-of-range index is clamped to the first or the last', () => {
  assert.deepEqual(afterMove(ROW, 'c', -1), ['c', 'a', 'b', 'd']);
  assert.deepEqual(afterMove(ROW, 'c', -Infinity), ['c', 'a', 'b', 'd']);
  assert.deepEqual(afterMove(ROW, 'b', 4), ['a', 'c', 'd', 'b']);
  assert.deepEqual(afterMove(ROW, 'b', 1e9), ['a', 'c', 'd', 'b']);
  assert.deepEqual(afterMove(ROW, 'b', Infinity), ['a', 'c', 'd', 'b']);
  // Clamped onto the place it already has.
  assert.deepEqual(moveInOrder(frozen(ROW), 'a', -5), []);
  assert.deepEqual(moveInOrder(frozen(ROW), 'd', 99), []);
});

test('moveInOrder: an id that is not in the sequence, an empty sequence or an index that is not a number move nothing', () => {
  assert.deepEqual(moveInOrder(frozen(ROW), 'zz', 1), []);
  assert.deepEqual(moveInOrder(frozen([]), 'a', 0), []);
  assert.deepEqual(moveInOrder(frozen(ROW), 'a', NaN), []);
  assert.deepEqual(moveInOrder(frozen(ROW), 'a', undefined), []);
});

test('moveInOrder: when no value fits between the new neighbours the whole sequence is rebalanced', () => {
  const tied = [task('a', { order: 7 }), task('b', { order: 7 }), task('c', { order: 8 })];
  assert.deepEqual(moveInOrder(frozen(tied), 'c', 1), [
    { id: 'a', order: 1024 },
    { id: 'c', order: 2048 },
    { id: 'b', order: 3072 },
  ]);
  assert.deepEqual(afterMove(tied, 'c', 1), ['a', 'c', 'b']);
});

test('moveInOrder: a rebalance reports only the tasks whose order changes', () => {
  const tasks = [task('a', { order: 1024 }), task('b', { order: 1024 }), task('c', { order: 3072 }), task('d', { order: 4096 })];
  assert.deepEqual(moveInOrder(frozen(tasks), 'd', 1), [{ id: 'd', order: 2048 }, { id: 'b', order: 3072 }, { id: 'c', order: 4096 }]);
});

test('ordering: after insertions between the same two neighbours run out of room, moveInOrder rebalances and there is room again', () => {
  // Every new task is dropped between the first task and the one below it, as a person filing at the top would.
  let tasks = [task('first', { order: 1024 }), task('last', { order: 2048 })];
  let count = 0;
  for (;;) {
    const ordered = tasksForView(frozen(tasks), ALL, { today: TODAY });
    const order = orderBetween(ordered[0].order, ordered[1].order);
    if (order === null) break;
    count += 1;
    tasks = [...tasks, task(`n${String(count).padStart(4, '0')}`, { order })];
    assert.ok(count < 5000, 'never ran out of room');
  }
  const before = shown(tasks, ALL);
  assert.equal(before.length, count + 2);
  assert.equal(new Set(tasks.map((entry) => entry.order)).size, tasks.length, 'every order value is distinct');

  // The bottom task is dragged into the gap with no room left: second place.
  const ordered = tasksForView(frozen(tasks), ALL, { today: TODAY });
  const updates = moveInOrder(frozen(ordered), 'last', 1);
  assert.ok(updates.length > 1, 'a rebalance, not a single update');
  tasks = withOrders(tasks, updates);
  const expected = [before[0], 'last', ...before.slice(1, -1)];
  assert.deepEqual(shown(tasks, ALL), expected);
  assert.deepEqual(tasksForView(frozen(tasks), ALL, { today: TODAY }).map((entry) => entry.order), expected.map((_, index) => (index + 1) * 1024));

  // Room again: the same insertion now fits, and so does a single-update move.
  assert.equal(orderBetween(1024, 2048), 1536);
  const again = tasksForView(frozen(tasks), ALL, { today: TODAY });
  assert.deepEqual(moveInOrder(frozen(again), expected.at(-1), 1), [{ id: expected.at(-1), order: 1536 }]);
});

test('ordering: rebalance alone recovers a sequence with no room left, keeping its display order', () => {
  const tasks = [task('a', { order: 1 }), task('b', { order: 1 + Number.EPSILON }), task('c', { order: 1 + 2 * Number.EPSILON })];
  assert.equal(orderBetween(tasks[0].order, tasks[1].order), null);
  const ordered = tasksForView(frozen(tasks), ALL, { today: TODAY });
  const spaced = withOrders(tasks, rebalance(frozen(ordered)));
  assert.deepEqual(shown(spaced, ALL), ['a', 'b', 'c']);
  assert.deepEqual(spaced.map((entry) => entry.order), [1024, 2048, 3072]);
  assert.equal(orderBetween(spaced[0].order, spaced[1].order), 1536);
});

test('ordering: every move of every task to every index lands where asked, also when order values are tied', () => {
  for (const orders of [[10, 20, 30, 40, 50], [0, 0, 0, 0, 0], [1, 1, 2, 2, 3], [-2, -1, 0, 1, 1]]) {
    const tasks = orders.map((order, index) => task(`t${index}`, { order }));
    const sequence = shown(tasks, ALL);
    for (const id of sequence) {
      for (let toIndex = 0; toIndex < sequence.length; toIndex += 1) {
        const expected = sequence.filter((other) => other !== id);
        expected.splice(toIndex, 0, id);
        assert.deepEqual(afterMove(tasks, id, toIndex), expected, `${orders}: ${id} to ${toIndex}`);
      }
    }
  }
});

// ---------------------------------------------------------------- purity

test('views: inputs are never changed (every fixture above is frozen) and the module exports exactly the contract', () => {
  assert.deepEqual(Object.keys(views).sort(), [
    'SORTS',
    'countOpen',
    'groupByDue',
    'matchesQuery',
    'moveInOrder',
    'orderAtBottom',
    'orderAtTop',
    'orderBetween',
    'progressToday',
    'rebalance',
    'tasksForView',
  ]);
  const lists = frozen([Object.freeze({ id: 'l', name: 'List' })]);
  const tasks = frozen(mixedTasks(30, seeded(3)));
  const snapshot = JSON.stringify(tasks);
  for (const [view, sort] of EVERY_VIEW) tasksForView(tasks, view, { today: TODAY, sort, lists });
  groupByDue(tasks);
  countOpen(tasks, TODAY);
  progressToday(tasks, TODAY);
  rebalance(tasks);
  moveInOrder(tasks, tasks[3].id, 0);
  assert.equal(JSON.stringify(tasks), snapshot);
});
