// model.js decides what a task and a list are. Everything read from storage passes through
// it, so each rule of the data shapes has a test here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA_VERSION,
  LIMITS,
  PRIORITIES,
  LIST_COLORS,
  newId,
  normalizeTask,
  normalizeList,
  taskBody,
  listBody,
  sampleTasks,
} from '../../app/js/model.js';

const NOW = 1_773_309_600_000; // 2026-03-12T10:00:00Z, the moment every test here runs at

/** A stored task body with every field set to something that is not the default. */
function fullBody() {
  return {
    title: 'Send invoice to Northwind',
    notes: 'Net 30.\nAsk for the PO number.',
    done: true,
    doneAt: 1_773_300_000_000,
    due: '2026-03-13',
    priority: 3,
    listId: 'list_work-1',
    order: -2.5,
    createdAt: 1_773_200_000_000,
    updatedAt: 1_773_250_000_000,
  };
}

// ---------------------------------------------------------------- constants

test('the constants are the ones the specification gives', () => {
  assert.equal(SCHEMA_VERSION, 1);
  assert.deepEqual(LIMITS, { title: 500, notes: 5000, listName: 40, tasks: 5000, lists: 100 });
  assert.deepEqual(PRIORITIES, [
    { value: 0, key: 'none', label: 'None' },
    { value: 1, key: 'low', label: 'Low' },
    { value: 2, key: 'medium', label: 'Medium' },
    { value: 3, key: 'high', label: 'High' },
  ]);
  assert.deepEqual(LIST_COLORS, ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple']);
});

test('the constants cannot be changed by the code that imports them', () => {
  assert.throws(() => { LIMITS.title = 1; }, TypeError);
  assert.throws(() => { PRIORITIES[0].label = 'Nope'; }, TypeError);
  assert.throws(() => { LIST_COLORS.push('pink'); }, TypeError);
});

// ---------------------------------------------------------------- newId

test('newId returns 20 characters from [a-z0-9]', () => {
  for (let i = 0; i < 200; i += 1) assert.match(newId(), /^[a-z0-9]{20}$/);
});

test('newId does not repeat', () => {
  const seen = new Set();
  for (let i = 0; i < 10_000; i += 1) seen.add(newId());
  assert.equal(seen.size, 10_000);
});

test('newId takes its randomness from crypto.getRandomValues', (t) => {
  const fillWith = (value) => (bytes) => bytes.fill(value);
  const source = t.mock.method(globalThis.crypto, 'getRandomValues', fillWith(0));
  const fromZeros = newId();
  assert.ok(source.mock.callCount() >= 1);
  assert.match(fromZeros, /^([a-z0-9])\1{19}$/, 'the same byte every time gives the same character every time');
  source.mock.mockImplementation(fillWith(1));
  const fromOnes = newId();
  assert.match(fromOnes, /^([a-z0-9])\1{19}$/);
  assert.notEqual(fromOnes, fromZeros);
});

test('newId gives every character the same chance: bytes that would favour some are drawn again', (t) => {
  // 256 is not a multiple of 36, so the top four byte values must be skipped, not folded in.
  t.mock.method(globalThis.crypto, 'getRandomValues', (bytes) => {
    bytes.fill(7);
    bytes.set([255, 254, 253, 252].slice(0, bytes.length));
    return bytes;
  });
  assert.match(newId(), /^([a-z0-9])\1{19}$/);
});

// ---------------------------------------------------------------- normalizeTask

test('normalizeTask keeps a complete, valid task as it is', () => {
  assert.deepEqual(normalizeTask('t_1-A', fullBody(), NOW), {
    id: 't_1-A',
    title: 'Send invoice to Northwind',
    notes: 'Net 30.\nAsk for the PO number.',
    done: true,
    doneAt: 1_773_300_000_000,
    due: '2026-03-13',
    priority: 3,
    listId: 'list_work-1',
    order: -2.5,
    createdAt: 1_773_200_000_000,
    updatedAt: 1_773_250_000_000,
  });
});

test('normalizeTask fills every missing field with its default', () => {
  assert.deepEqual(normalizeTask('t1', { title: 'Buy milk' }, NOW), {
    id: 't1',
    title: 'Buy milk',
    notes: '',
    done: false,
    doneAt: null,
    due: null,
    priority: 0,
    listId: null,
    order: 0,
    createdAt: NOW,
    updatedAt: NOW,
  });
});

test('normalizeTask id: 1 to 64 characters of [A-Za-z0-9_-], anything else is no task', () => {
  const raw = { title: 'Buy milk' };
  assert.equal(normalizeTask('a', raw, NOW).id, 'a');
  assert.equal(normalizeTask('A-z_0', raw, NOW).id, 'A-z_0');
  assert.equal(normalizeTask('x'.repeat(64), raw, NOW).id, 'x'.repeat(64));
  for (const bad of ['', 'x'.repeat(65), 'has space', 'slash/y', 'dot.dot', 'caf\u00e9', 42, null, undefined, {}, ['a']]) {
    assert.equal(normalizeTask(bad, raw, NOW), null, String(bad));
  }
});

test('normalizeTask returns null for a raw value that is not an object', () => {
  for (const bad of [null, undefined, 'Buy milk', 42, true, ['Buy milk'], () => ({ title: 'x' })]) {
    assert.equal(normalizeTask('t1', bad, NOW), null, String(bad));
  }
  assert.equal(normalizeTask('t1', Object.assign(Object.create(null), { title: 'Buy milk' }), NOW).title, 'Buy milk');
});

test('normalizeTask title: trimmed', () => {
  assert.equal(normalizeTask('t1', { title: '  Buy milk \t' }, NOW).title, 'Buy milk');
});

test('normalizeTask title: newlines collapse to single spaces', () => {
  assert.equal(normalizeTask('t1', { title: 'Buy\nmilk' }, NOW).title, 'Buy milk');
  assert.equal(normalizeTask('t1', { title: 'Buy \r\n\r\n  milk\rand\u2028eggs' }, NOW).title, 'Buy milk and eggs');
  assert.equal(normalizeTask('t1', { title: '\nBuy milk\n' }, NOW).title, 'Buy milk');
});

test('normalizeTask title: longer than 500 characters is cut to 500', () => {
  assert.equal(normalizeTask('t1', { title: 'a'.repeat(500) }, NOW).title.length, 500);
  assert.equal(normalizeTask('t1', { title: 'a'.repeat(501) }, NOW).title, 'a'.repeat(500));
  assert.equal(normalizeTask('t1', { title: `${'a'.repeat(499)} b` }, NOW).title, 'a'.repeat(499), 'no trailing space after the cut');
});

test('normalizeTask title: the cut never splits a character in two', () => {
  const title = normalizeTask('t1', { title: `${'a'.repeat(499)}\u{1F600}\u{1F600}` }, NOW).title;
  assert.equal(title, 'a'.repeat(499));
});

test('normalizeTask title: empty after trimming, or not a string, is no task', () => {
  for (const bad of ['', '   ', '\n\t ', undefined, null, 42, ['Buy milk'], { text: 'Buy milk' }]) {
    assert.equal(normalizeTask('t1', { title: bad }, NOW), null, JSON.stringify(bad));
  }
  assert.equal(normalizeTask('t1', { title: '.' }, NOW).title, '.', 'one character is enough');
});

test('normalizeTask notes: a string of at most 5000 characters, newlines kept, default empty', () => {
  assert.equal(normalizeTask('t1', { title: 'x', notes: ' line one\nline two ' }, NOW).notes, ' line one\nline two ');
  assert.equal(normalizeTask('t1', { title: 'x', notes: 'n'.repeat(5001) }, NOW).notes, 'n'.repeat(5000));
  for (const bad of [undefined, null, 42, ['a'], {}]) {
    assert.equal(normalizeTask('t1', { title: 'x', notes: bad }, NOW).notes, '', JSON.stringify(bad));
  }
});

test('normalizeTask done: only true is true', () => {
  assert.equal(normalizeTask('t1', { title: 'x', done: true }, NOW).done, true);
  for (const other of [false, undefined, null, 1, 'true', 'yes', {}]) {
    assert.equal(normalizeTask('t1', { title: 'x', done: other }, NOW).done, false, JSON.stringify(other));
  }
});

test('normalizeTask doneAt: forced to null when the task is not done', () => {
  assert.equal(normalizeTask('t1', { title: 'x', done: false, doneAt: 123 }, NOW).doneAt, null);
  assert.equal(normalizeTask('t1', { title: 'x', doneAt: 123 }, NOW).doneAt, null);
});

test('normalizeTask doneAt: kept when the task is done and it is a finite number', () => {
  assert.equal(normalizeTask('t1', { title: 'x', done: true, doneAt: 123, updatedAt: 456 }, NOW).doneAt, 123);
  assert.equal(normalizeTask('t1', { title: 'x', done: true, doneAt: 0, updatedAt: 456 }, NOW).doneAt, 0);
});

test('normalizeTask doneAt: when the task is done and doneAt is missing, updatedAt is used', () => {
  assert.equal(normalizeTask('t1', { title: 'x', done: true, updatedAt: 456 }, NOW).doneAt, 456);
  assert.equal(normalizeTask('t1', { title: 'x', done: true, createdAt: 99 }, NOW).doneAt, 99, 'updatedAt itself defaults to createdAt');
  assert.equal(normalizeTask('t1', { title: 'x', done: true }, NOW).doneAt, NOW);
  for (const bad of [null, Number.NaN, Number.POSITIVE_INFINITY, '123', {}]) {
    assert.equal(normalizeTask('t1', { title: 'x', done: true, doneAt: bad, updatedAt: 456 }, NOW).doneAt, 456, String(bad));
  }
});

test('normalizeTask due: a valid day key or null', () => {
  assert.equal(normalizeTask('t1', { title: 'x', due: '2026-03-12' }, NOW).due, '2026-03-12');
  assert.equal(normalizeTask('t1', { title: 'x', due: '2028-02-29' }, NOW).due, '2028-02-29');
  for (const bad of ['2026-02-30', '2026-13-01', '2026-3-12', 'tomorrow', '', 20260312, null, undefined, new Date(0)]) {
    assert.equal(normalizeTask('t1', { title: 'x', due: bad }, NOW).due, null, String(bad));
  }
});

test('normalizeTask priority: 0, 1, 2 or 3; anything else becomes 0', () => {
  for (const good of [0, 1, 2, 3]) assert.equal(normalizeTask('t1', { title: 'x', priority: good }, NOW).priority, good);
  for (const bad of [4, -1, 1.5, '2', null, undefined, Number.NaN, true]) {
    assert.equal(normalizeTask('t1', { title: 'x', priority: bad }, NOW).priority, 0, String(bad));
  }
});

test('normalizeTask listId: a valid id or null', () => {
  assert.equal(normalizeTask('t1', { title: 'x', listId: 'list_1-A' }, NOW).listId, 'list_1-A');
  for (const bad of ['', 'has space', 'a/b', 'x'.repeat(65), 7, null, undefined, {}]) {
    assert.equal(normalizeTask('t1', { title: 'x', listId: bad }, NOW).listId, null, String(bad));
  }
});

test('normalizeTask order: a finite number, default 0', () => {
  assert.equal(normalizeTask('t1', { title: 'x', order: -1024.5 }, NOW).order, -1024.5);
  for (const bad of [undefined, null, '3', Number.NaN, Number.POSITIVE_INFINITY, {}]) {
    assert.equal(normalizeTask('t1', { title: 'x', order: bad }, NOW).order, 0, String(bad));
  }
});

test('normalizeTask createdAt: a finite number, default now', () => {
  assert.equal(normalizeTask('t1', { title: 'x', createdAt: 5 }, NOW).createdAt, 5);
  for (const bad of [undefined, null, '5', Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.equal(normalizeTask('t1', { title: 'x', createdAt: bad }, NOW).createdAt, NOW, String(bad));
  }
});

test('normalizeTask updatedAt: a finite number, default createdAt', () => {
  assert.equal(normalizeTask('t1', { title: 'x', createdAt: 5, updatedAt: 9 }, NOW).updatedAt, 9);
  for (const bad of [undefined, null, '9', Number.NaN]) {
    assert.equal(normalizeTask('t1', { title: 'x', createdAt: 5, updatedAt: bad }, NOW).updatedAt, 5, String(bad));
  }
});

test('normalizeTask sample: true only when the raw value is exactly true, otherwise the property is absent', () => {
  assert.equal(normalizeTask('t1', { title: 'x', sample: true }, NOW).sample, true);
  for (const other of [false, undefined, null, 1, 'true', {}]) {
    const task = normalizeTask('t1', { title: 'x', sample: other }, NOW);
    assert.equal('sample' in task, false, JSON.stringify(other));
  }
});

test('normalizeTask drops unknown properties, including an id inside the body', () => {
  const task = normalizeTask('t1', { ...fullBody(), id: 'other', color: 'red', __proto__: { inherited: 1 }, nested: { a: 1 } }, NOW);
  assert.deepEqual(Object.keys(task), [
    'id', 'title', 'notes', 'done', 'doneAt', 'due', 'priority', 'listId', 'order', 'createdAt', 'updatedAt',
  ]);
  assert.equal(task.id, 't1');
});

test('normalizeTask never throws, whatever it is given', () => {
  const hostile = {
    get title() {
      throw new Error('boom');
    },
  };
  const proxy = new Proxy({}, {
    get() {
      throw new Error('boom');
    },
  });
  const unread = {
    title: 'fine',
    get surprise() {
      throw new Error('boom');
    },
  };
  assert.equal(normalizeTask('t1', hostile, NOW), null);
  assert.equal(normalizeTask('t1', proxy, NOW), null);
  assert.equal(normalizeTask(proxy, { title: 'x' }, NOW), null);
  assert.equal(normalizeTask(Symbol('id'), { title: 'x' }, NOW), null);
  assert.equal(normalizeTask('t1', unread, NOW).title, 'fine', 'properties that are not part of a task are never read');
});

test('normalizeTask with a `now` that is not a finite number still gives finite timestamps', () => {
  for (const bad of [undefined, Number.NaN, 'now', null]) {
    const task = normalizeTask('t1', { title: 'x' }, bad);
    assert.equal(task.createdAt, 0, String(bad));
    assert.equal(task.updatedAt, 0, String(bad));
  }
});

test('normalizeTask does not change the object it reads', () => {
  const raw = Object.freeze({ ...fullBody(), title: '  padded  ' });
  assert.equal(normalizeTask('t1', raw, NOW).title, 'padded');
  assert.equal(raw.title, '  padded  ');
});

// ---------------------------------------------------------------- normalizeList

test('normalizeList keeps a complete, valid list as it is', () => {
  assert.deepEqual(normalizeList('l_1', { name: 'Side projects', color: 'teal', order: 3, createdAt: 77 }, NOW), {
    id: 'l_1',
    name: 'Side projects',
    color: 'teal',
    order: 3,
    createdAt: 77,
  });
});

test('normalizeList fills every missing field with its default', () => {
  assert.deepEqual(normalizeList('l1', { name: 'Work' }, NOW), {
    id: 'l1',
    name: 'Work',
    color: 'gray',
    order: 0,
    createdAt: NOW,
  });
});

test('normalizeList name: trimmed, kept on one line, cut to 40 characters', () => {
  assert.equal(normalizeList('l1', { name: '  Work  ' }, NOW).name, 'Work');
  assert.equal(normalizeList('l1', { name: 'Side\nprojects' }, NOW).name, 'Side projects');
  assert.equal(normalizeList('l1', { name: 'n'.repeat(41) }, NOW).name, 'n'.repeat(40));
  assert.equal(normalizeList('l1', { name: '\u06a9\u0627\u0631' }, NOW).name, '\u06a9\u0627\u0631');
});

test('normalizeList returns null when there is no usable name', () => {
  for (const bad of ['', '   ', '\n', undefined, null, 42, ['Work']]) {
    assert.equal(normalizeList('l1', { name: bad }, NOW), null, JSON.stringify(bad));
  }
  assert.equal(normalizeList('l1', { name: 'W' }, NOW).name, 'W', 'one character is enough');
});

test('normalizeList color: one of LIST_COLORS, anything else is gray', () => {
  for (const color of ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple']) {
    assert.equal(normalizeList('l1', { name: 'Work', color }, NOW).color, color);
  }
  for (const bad of ['pink', 'RED', '', '#ff0000', 'red; background: url(x)', null, undefined, 3, 'toString', '__proto__']) {
    assert.equal(normalizeList('l1', { name: 'Work', color: bad }, NOW).color, 'gray', String(bad));
  }
});

test('normalizeList order and createdAt: finite numbers, defaulting to 0 and now', () => {
  for (const bad of [undefined, null, '3', Number.NaN, Number.POSITIVE_INFINITY]) {
    const list = normalizeList('l1', { name: 'Work', order: bad, createdAt: bad }, NOW);
    assert.equal(list.order, 0, String(bad));
    assert.equal(list.createdAt, NOW, String(bad));
  }
});

test('normalizeList id and raw value follow the same rules as for a task', () => {
  for (const bad of ['', 'has space', 'x'.repeat(65), 7, null]) {
    assert.equal(normalizeList(bad, { name: 'Work' }, NOW), null, String(bad));
  }
  for (const bad of [null, undefined, 'Work', ['Work'], 7]) {
    assert.equal(normalizeList('l1', bad, NOW), null, String(bad));
  }
  assert.equal(normalizeList('A-z_0', { name: 'Work' }, NOW).id, 'A-z_0');
  assert.equal(normalizeList('x'.repeat(64), { name: 'Work' }, NOW).id, 'x'.repeat(64));
});

test('normalizeList drops unknown properties and never throws', () => {
  const list = normalizeList('l1', { name: 'Work', color: 'red', order: 1, createdAt: 2, id: 'other', tasks: ['t1'] }, NOW);
  assert.deepEqual(Object.keys(list), ['id', 'name', 'color', 'order', 'createdAt']);
  const hostile = {
    get name() {
      throw new Error('boom');
    },
  };
  assert.equal(normalizeList('l1', hostile, NOW), null);
});

// ---------------------------------------------------------------- bodies

test('taskBody is the task without its id', () => {
  const task = normalizeTask('t1', fullBody(), NOW);
  assert.deepEqual(taskBody(task), fullBody());
  assert.equal('id' in taskBody(task), false);
});

test('taskBody carries the sample flag only when the task has it', () => {
  const plain = normalizeTask('t1', { title: 'x' }, NOW);
  const starter = normalizeTask('t2', { title: 'x', sample: true }, NOW);
  assert.equal('sample' in taskBody(plain), false);
  assert.equal(taskBody(starter).sample, true);
});

test('taskBody holds only the fields of a task, and reads back as the same task', () => {
  const task = normalizeTask('t1', { ...fullBody(), sample: true }, NOW);
  const body = taskBody({ ...task, selected: true, element: {} });
  assert.deepEqual(Object.keys(body), [
    'title', 'notes', 'done', 'doneAt', 'due', 'priority', 'listId', 'order', 'createdAt', 'updatedAt', 'sample',
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(body)), body, 'plain JSON: nothing is lost in storage');
  assert.deepEqual(normalizeTask('t1', body, 0), task);
});

test('listBody is the list without its id, and reads back as the same list', () => {
  const list = normalizeList('l1', { name: 'Work', color: 'blue', order: 2, createdAt: 5 }, NOW);
  const body = listBody({ ...list, open: true });
  assert.deepEqual(body, { name: 'Work', color: 'blue', order: 2, createdAt: 5 });
  assert.deepEqual(normalizeList('l1', body, 0), list);
});

// ---------------------------------------------------------------- starter tasks

test('sampleTasks returns the six starter tasks in order, with ids sample-1 to sample-6', () => {
  const blank = { notes: '', done: false, doneAt: null, due: null, priority: 0, listId: null, createdAt: NOW, updatedAt: NOW, sample: true };
  assert.deepEqual(sampleTasks({ today: '2026-03-12', tomorrow: '2026-03-13', now: NOW }), [
    { ...blank, id: 'sample-1', title: 'Tick the circle to complete a task', due: '2026-03-12', order: 1 },
    {
      ...blank,
      id: 'sample-2',
      title: 'Open a task to add notes, a due date or a priority',
      notes: 'Notes hold the details: a link, a phone number, the thing you will need when you get to it.',
      due: '2026-03-12',
      priority: 2,
      order: 2,
    },
    {
      ...blank,
      id: 'sample-3',
      title: 'Add tasks with shorthand, like: Pay rent friday !high #home',
      due: '2026-03-13',
      priority: 3,
      order: 3,
    },
    { ...blank, id: 'sample-4', title: 'Drag the handle to put tasks in your own order', order: 4 },
    { ...blank, id: 'sample-5', title: 'Press ? to see the keyboard shortcuts', priority: 1, order: 5 },
    { ...blank, id: 'sample-6', title: 'Open your new to-do list', done: true, doneAt: NOW, order: 6 },
  ]);
});

test('sampleTasks: every starter task is a valid task that storage would give back unchanged', () => {
  const tasks = sampleTasks({ today: '2026-12-31', tomorrow: '2027-01-01', now: 5 });
  assert.equal(tasks.length, 6);
  for (const task of tasks) assert.deepEqual(normalizeTask(task.id, taskBody(task), 0), task);
});

test('sampleTasks is deterministic and gives fresh objects each time', () => {
  const when = { today: '2026-03-12', tomorrow: '2026-03-13', now: NOW };
  const first = sampleTasks(when);
  const second = sampleTasks(when);
  assert.deepEqual(first, second);
  assert.notEqual(first[0], second[0]);
});
