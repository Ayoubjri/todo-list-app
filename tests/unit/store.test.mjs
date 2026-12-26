// The store is where a mistake loses someone's tasks, so the failure cases get the same care
// as the happy path. Every test passes `now` and `today` explicitly and moves time by hand.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import createFakeClaude from '../support/fake-claude.cjs';
import { createStore } from '../../app/js/store.js';
import { LIMITS, sampleTasks } from '../../app/js/model.js';

const NOW = 1_773_309_600_000; // 2026-03-12T10:00:00Z
const TODAY = '2026-03-12';
const TOMORROW = '2026-03-13';
const KEY = 'todolist:v1';
const UID = 'u_test';
const META = `data/users/${UID}/todo`;
const TASKS = `${META}/tasks`;
const LISTS = `${META}/lists`;

const realSetImmediate = setImmediate;
/** Let every queued promise reaction run. */
const drain = () => new Promise((resolve) => realSetImmediate(resolve));

/** A clock the test moves by hand; `now()` is the store's only source of time. */
function createClock(start = NOW) {
  let now = start;
  let lastId = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms = 0) {
      lastId += 1;
      timers.set(lastId, { id: lastId, at: now + Math.max(0, Number(ms) || 0), fn });
      return lastId;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pending: () => timers.size,
    /** Run every timer due within the next `ms`, oldest first, letting promises settle in between. */
    async advance(ms) {
      const until = now + ms;
      await drain();
      for (;;) {
        let next = null;
        for (const timer of timers.values()) {
          if (timer.at > until) continue;
          if (!next || timer.at < next.at || (timer.at === next.at && timer.id < next.id)) next = timer;
        }
        if (!next) break;
        timers.delete(next.id);
        now = next.at;
        next.fn();
        await drain();
      }
      now = until;
    },
  };
}

/** A localStorage that can be made to fail, and remembers what was written to it. */
function createStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  const storage = {
    items,
    writes: [],
    reads: 0,
    failReads: false,
    failWrites: false,
    getItem(key) {
      storage.reads += 1;
      if (storage.failReads) throw new Error('SecurityError: storage is disabled');
      return items.has(key) ? items.get(key) : null;
    },
    setItem(key, value) {
      if (storage.failWrites) throw new Error('QuotaExceededError');
      storage.writes.push([key, String(value)]);
      items.set(key, String(value));
    },
    removeItem(key) {
      if (storage.failWrites) throw new Error('SecurityError: storage is disabled');
      items.delete(key);
    },
  };
  return storage;
}

/** What is saved under the app's key, parsed; null when nothing is. */
function saved(storage) {
  return storage.items.has(KEY) ? JSON.parse(storage.items.get(KEY)) : null;
}

const writesTo = (storage, key = KEY) => storage.writes.filter(([written]) => written === key);

/** A stored task body; every field can be overridden. */
function body(overrides = {}) {
  return {
    title: 'Task',
    notes: '',
    done: false,
    doneAt: null,
    due: null,
    priority: 0,
    listId: null,
    order: 0,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function listBodyOf(overrides = {}) {
  return { name: 'Work', color: 'gray', order: 0, createdAt: 1000, ...overrides };
}

/** The JSON a browser holds for a person who has used the app before. */
function blob({ tasks = {}, lists = {}, onboarded = true } = {}) {
  return JSON.stringify({ schema: 1, onboarded, tasks, lists });
}

const STARTERS = sampleTasks({ today: TODAY, tomorrow: TOMORROW, now: NOW });
const STARTER_IDS = ['sample-1', 'sample-2', 'sample-3', 'sample-4', 'sample-5', 'sample-6'];

const taskOf = (store, id) => store.getState().tasks.find((task) => task.id === id);
const listOf = (store, id) => store.getState().lists.find((list) => list.id === id);
const titles = (store) => store.getState().tasks.map((task) => task.title).sort();
const ids = (store) => store.getState().tasks.map((task) => task.id).sort();

/** A store with no host: tasks live in this browser. Started unless `start: false`. */
function browser(options = {}) {
  const clock = createClock();
  const storage = 'storage' in options ? options.storage : createStorage();
  const store = createStore({
    storage,
    now: clock.now,
    today: () => TODAY,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: () => 0.5,
  });
  const errors = [];
  store.onError((error) => errors.push(error));
  if (options.start !== false) store.start();
  return { clock, storage, store, errors };
}

/** A browser store holding the given saved data, so no starter tasks are involved. */
function returning(data = {}) {
  return browser({ storage: createStorage({ [KEY]: blob(data) }) });
}

// ================================================================= state and notifications

describe('state', () => {
  test('before start() the state is connecting, with mode null and nothing in it', () => {
    const { store } = browser({ start: false });
    assert.deepEqual(store.getState(), {
      phase: 'connecting',
      mode: null,
      confirmed: false,
      tasks: [],
      lists: [],
      samplePreview: false,
      saving: false,
      problem: null,
      leftovers: 0,
    });
  });

  test('getState() returns the same object until something changes, and a new one when it does', () => {
    const { store } = returning();
    const before = store.getState();
    assert.equal(store.getState(), before);
    store.addTask({ title: 'Buy milk' });
    const after = store.getState();
    assert.notEqual(after, before);
    assert.equal(store.getState(), after);
  });

  test('unchanged tasks keep their object identity when another task changes', () => {
    const { store } = returning({ tasks: { a: body({ title: 'A' }), b: body({ title: 'B' }) } });
    const a = taskOf(store, 'a');
    const b = taskOf(store, 'b');
    store.updateTask('b', { title: 'B2' });
    assert.equal(taskOf(store, 'a'), a);
    assert.notEqual(taskOf(store, 'b'), b);
    assert.equal(b.title, 'B', 'the old snapshot is not changed under the reader');
  });

  test('the state, its arrays and its tasks and lists are immutable', () => {
    const { store } = returning({ tasks: { a: body() }, lists: { l: listBodyOf() } });
    const state = store.getState();
    assert.throws(() => { state.phase = 'loading'; }, TypeError);
    assert.throws(() => { state.tasks.push({}); }, TypeError);
    assert.throws(() => { state.tasks[0].title = 'changed'; }, TypeError);
    assert.throws(() => { state.lists[0].name = 'changed'; }, TypeError);
  });

  test('lists are ordered by order, then id', () => {
    const { store } = returning({
      lists: {
        b: listBodyOf({ name: 'Second', order: 1 }),
        z: listBodyOf({ name: 'First', order: 0 }),
        a: listBodyOf({ name: 'Third', order: 1 }),
      },
    });
    assert.deepEqual(store.getState().lists.map((list) => list.id), ['z', 'a', 'b']);
    store.updateList('z', { order: 5 });
    assert.deepEqual(store.getState().lists.map((list) => list.id), ['a', 'b', 'z']);
  });

  test('subscribe: the listener is called with the state after a change, not within the caller\'s own turn', async () => {
    const { store } = returning();
    const seen = [];
    store.subscribe((state) => seen.push(state));
    await drain();
    seen.length = 0;
    store.addTask({ title: 'Buy milk' });
    assert.equal(seen.length, 0);
    await drain();
    assert.equal(seen.length, 1);
    assert.equal(seen[0], store.getState());
  });

  test('subscribe: notifications are coalesced, at most one per microtask', async () => {
    const { store } = returning();
    const seen = [];
    store.subscribe((state) => seen.push(state));
    await drain();
    seen.length = 0;
    store.addTask({ title: 'One' });
    store.addTask({ title: 'Two' });
    store.addList({ name: 'Work' });
    await drain();
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].tasks.map((task) => task.title).sort(), ['One', 'Two']);
    assert.equal(seen[0].lists.length, 1);
  });

  test('subscribe: a call that changes nothing notifies no one', async () => {
    const { store } = returning({ tasks: { a: body({ title: 'A' }) } });
    const seen = [];
    store.subscribe((state) => seen.push(state));
    await drain();
    seen.length = 0;
    store.updateTask('a', { title: 'A' });
    store.updateTask('nope', { title: 'B' });
    store.addTask({ title: '   ' });
    await drain();
    assert.equal(seen.length, 0);
  });

  test('subscribe returns an unsubscribe function', async () => {
    const { store } = returning();
    const seen = [];
    const unsubscribe = store.subscribe((state) => seen.push(state));
    await drain();
    seen.length = 0;
    unsubscribe();
    unsubscribe();
    store.addTask({ title: 'Buy milk' });
    await drain();
    assert.equal(seen.length, 0);
  });

  test('onError returns an unsubscribe function', () => {
    const { store } = returning();
    const seen = [];
    const unsubscribe = store.onError((error) => seen.push(error));
    unsubscribe();
    for (let i = 0; i < LIMITS.lists + 1; i += 1) store.addList({ name: `List ${i}` });
    assert.equal(seen.length, 0);
  });

  test('before phase is past connecting, mutations do nothing and return null or undefined', async () => {
    const { store, storage } = browser({ start: false });
    const before = store.getState();
    const task = { id: 't1', ...body() };
    assert.equal(store.addTask({ title: 'Buy milk' }), null);
    assert.equal(store.updateTask('t1', { title: 'x' }) ?? null, null);
    assert.equal(store.reorder([{ id: 't1', order: 1 }]) ?? null, null);
    assert.equal(store.removeTask('t1'), null);
    assert.equal(store.restoreTask(task) ?? null, null);
    assert.equal(store.clearCompleted() ?? null, null);
    assert.equal(store.restoreTasks([task]) ?? null, null);
    assert.equal(store.addList({ name: 'Work' }), null);
    assert.equal(store.updateList('l1', { name: 'x' }) ?? null, null);
    assert.equal(store.removeList('l1'), null);
    assert.equal(store.restoreList({ list: { id: 'l1', ...listBodyOf() }, taskIds: [] }) ?? null, null);
    assert.equal(store.removeSamples() ?? null, null);
    assert.equal(store.dismissSamples() ?? null, null);
    assert.equal(store.discardLeftovers() ?? null, null);
    assert.equal(await store.importLeftovers() ?? null, null);
    await store.flush();
    assert.equal(store.getState(), before);
    assert.equal(storage.writes.length, 0);
  });

  test('mutations never throw, whatever they are given', () => {
    const { store } = returning({ tasks: { a: body() }, lists: { l: listBodyOf() } });
    const hostile = new Proxy({}, {
      get() {
        throw new Error('boom');
      },
    });
    // Labelled by position: turning the hostile value into text for a message would itself throw.
    for (const [index, junk] of [undefined, null, 42, 'text', [], {}, hostile, Symbol('x')].entries()) {
      assert.doesNotThrow(() => {
        store.addTask(junk);
        store.updateTask(junk, junk);
        store.updateTask('a', junk);
        store.reorder(junk);
        store.reorder([junk]);
        store.removeTask(junk);
        store.restoreTask(junk);
        store.restoreTasks(junk);
        store.restoreTasks([junk]);
        store.addList(junk);
        store.updateList(junk, junk);
        store.updateList('l', junk);
        store.removeList(junk);
        store.restoreList(junk);
        store.restoreList({ list: junk, taskIds: junk });
        store.handleStorageEvent(junk);
      }, `junk value ${index}`);
    }
    assert.equal(taskOf(store, 'a').title, 'Task');
    assert.equal(listOf(store, 'l').name, 'Work');
  });

  test('a listener that throws does not stop the store or the listeners after it', async (t) => {
    const { store } = returning();
    // The store hands a listener's error to the platform's reporter, as browsers provide. Node has
    // none, and there the error would be an uncaught exception, which fails the whole test run.
    const reported = [];
    globalThis.reportError = (error) => reported.push(error);
    t.after(() => {
      delete globalThis.reportError;
    });
    const seen = [];
    store.subscribe(() => {
      throw new Error('listener bug');
    });
    store.subscribe((state) => seen.push(state));
    await drain();
    seen.length = 0;
    const id = store.addTask({ title: 'Buy milk' });
    await drain();
    assert.equal(seen.length, 1);
    assert.equal(taskOf(store, id).title, 'Buy milk');
    assert.deepEqual(reported.map((error) => error.message), ['listener bug'], 'the listener\'s own error still surfaces');
  });
});

// ================================================================= browser back end

describe('browser back end', () => {
  test('start-up step 6: without claude the store is in browser mode, ready at once, with no problem', () => {
    const { store } = returning({ tasks: { a: body({ title: 'Buy milk' }) } });
    const state = store.getState();
    assert.equal(state.phase, 'ready');
    assert.equal(state.mode, 'browser');
    assert.equal(state.problem, null);
    assert.equal(state.confirmed, true);
    assert.equal(state.leftovers, 0);
    assert.deepEqual(state.tasks.map((task) => task.title), ['Buy milk']);
  });

  test('start() is safe to call more than once: saved data is read once', () => {
    const { store, storage } = returning({ tasks: { a: body() } });
    const state = store.getState();
    store.start();
    store.start();
    assert.equal(storage.reads, 1);
    assert.equal(store.getState(), state);
  });

  test('one key, todolist:v1, holds { schema, onboarded, tasks, lists } with one body per id', async () => {
    const { store, storage, clock } = returning();
    const listId = store.addList({ name: 'Work', color: 'blue' });
    const taskId = store.addTask({ title: 'Send invoice', notes: 'Net 30', due: TOMORROW, priority: 3, listId });
    await store.flush();
    assert.deepEqual([...storage.items.keys()], [KEY]);
    assert.deepEqual(saved(storage), {
      schema: 1,
      onboarded: true,
      tasks: {
        [taskId]: {
          title: 'Send invoice',
          notes: 'Net 30',
          done: false,
          doneAt: null,
          due: TOMORROW,
          priority: 3,
          listId,
          order: 0,
          createdAt: clock.now(),
          updatedAt: clock.now(),
        },
      },
      lists: { [listId]: { name: 'Work', color: 'blue', order: 0, createdAt: clock.now() } },
    });
  });

  test('saved data is read through normalizeTask and normalizeList', () => {
    const { store } = returning({
      tasks: {
        good: body({ title: '  Buy\nmilk  ', priority: 9, due: '2026-02-30', extra: 'dropped' }),
        'bad id': body({ title: 'unreachable id' }),
        untitled: body({ title: '   ' }),
      },
      lists: {
        l1: listBodyOf({ name: '  Work  ', color: 'neon' }),
        l2: { color: 'red' },
      },
    });
    assert.deepEqual(store.getState().tasks, [{ id: 'good', ...body({ title: 'Buy milk' }) }]);
    assert.deepEqual(store.getState().lists, [{ id: 'l1', ...listBodyOf() }]);
  });

  test('what was saved reads back the same in the next visit', async () => {
    const first = returning();
    const listId = first.store.addList({ name: 'Home', color: 'green' });
    const openId = first.store.addTask({ title: 'Water plants', listId, due: TODAY });
    const doneId = first.store.addTask({ title: 'Call plumber', priority: 2 });
    first.store.updateTask(doneId, { done: true });
    await first.store.flush();

    const second = browser({ storage: createStorage({ [KEY]: first.storage.items.get(KEY) }) });
    assert.deepEqual(second.store.getState().lists, first.store.getState().lists);
    assert.deepEqual(taskOf(second.store, openId), taskOf(first.store, openId));
    assert.deepEqual(taskOf(second.store, doneId), taskOf(first.store, doneId));
    assert.equal(second.store.getState().samplePreview, false);
  });

  test('nothing is written to storage just because the page loaded', async () => {
    for (const initial of [{}, { [KEY]: blob({ tasks: { a: body() } }) }, { [KEY]: '{not json' }]) {
      const { clock, storage } = browser({ storage: createStorage(initial) });
      await clock.advance(60_000);
      assert.equal(storage.writes.length, 0);
      assert.deepEqual(Object.fromEntries(storage.items), initial);
    }
  });

  test('unreadable JSON counts as no data', () => {
    const { store } = browser({ storage: createStorage({ [KEY]: '{"schema":1,"tasks":{' }) });
    assert.equal(store.getState().phase, 'ready');
    assert.equal(store.getState().mode, 'browser');
    assert.equal(store.getState().samplePreview, true, 'no data: a first visit');
  });

  test('a wrong shape counts as no data', () => {
    const wrong = [
      'null',
      '42',
      '"text"',
      '[]',
      '{}',
      JSON.stringify({ schema: 2, onboarded: true, tasks: { a: body() }, lists: {} }),
      JSON.stringify({ onboarded: true, tasks: { a: body() }, lists: {} }),
      JSON.stringify({ schema: 1, onboarded: true, tasks: [body()], lists: {} }),
      JSON.stringify({ schema: 1, onboarded: true, tasks: 'none', lists: {} }),
      JSON.stringify({ schema: 1, onboarded: true, tasks: { a: body() }, lists: [] }),
    ];
    for (const raw of wrong) {
      const { store } = browser({ storage: createStorage({ [KEY]: raw }) });
      assert.deepEqual(ids(store), STARTER_IDS, raw);
      assert.equal(store.getState().samplePreview, true, raw);
    }
  });

  test('before the first write that would overwrite an unreadable value, the raw string is copied to todolist:v1:unreadable', async () => {
    const raw = '{"schema":1,"tasks":{"a":{"title":"half a file';
    const { store, storage, clock } = browser({ storage: createStorage({ [KEY]: raw }) });
    await clock.advance(1000);
    assert.equal(storage.items.has(`${KEY}:unreadable`), false, 'not at load: nothing has been overwritten yet');
    store.addTask({ title: 'Buy milk' });
    await clock.advance(150);
    assert.equal(storage.items.get(`${KEY}:unreadable`), raw);
    assert.equal(saved(storage).schema, 1);
    assert.deepEqual(storage.writes.map(([key]) => key), [`${KEY}:unreadable`, KEY], 'the copy is made before the overwrite');
    store.addTask({ title: 'Buy eggs' });
    await clock.advance(150);
    assert.equal(writesTo(storage, `${KEY}:unreadable`).length, 1, 'copied once');
  });

  test('an unreadable value is not overwritten when the copy cannot be made', async () => {
    const raw = '{"broken';
    const storage = createStorage({ [KEY]: raw });
    const original = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === `${KEY}:unreadable`) throw new Error('QuotaExceededError');
      original(key, value);
    };
    const { store, clock } = browser({ storage });
    store.addTask({ title: 'Buy milk' });
    await clock.advance(150);
    assert.equal(storage.items.get(KEY), raw);
    assert.deepEqual(titles(store).includes('Buy milk'), true, 'the change is still in memory');
  });

  test('saved entries that cannot be read as a task or a list are copied aside before they are overwritten', async () => {
    const raw = JSON.stringify({
      schema: 1,
      onboarded: true,
      tasks: { ok: body({ title: 'Readable' }), broken: { notes: 'a task from a newer version, with no title' } },
      lists: {},
    });
    const { store, storage, clock } = browser({ storage: createStorage({ [KEY]: raw }) });
    assert.deepEqual(titles(store), ['Readable']);
    store.updateTask('ok', { done: true });
    await clock.advance(150);
    assert.equal(storage.items.get(`${KEY}:unreadable`), raw);
    assert.deepEqual(Object.keys(saved(storage).tasks), ['ok']);
  });

  test('writes are coalesced: at most one setItem per 150 ms', async () => {
    const { store, storage, clock } = returning();
    store.addTask({ title: 'One' });
    store.addTask({ title: 'Two' });
    store.addTask({ title: 'Three' });
    assert.equal(storage.writes.length, 0);
    await clock.advance(149);
    assert.equal(storage.writes.length, 0);
    await clock.advance(1);
    assert.equal(storage.writes.length, 1);
    assert.deepEqual(Object.values(saved(storage).tasks).map((task) => task.title).sort(), ['One', 'Three', 'Two']);

    store.addTask({ title: 'Four' });
    await clock.advance(149);
    assert.equal(storage.writes.length, 1);
    await clock.advance(1);
    assert.equal(storage.writes.length, 2);
    await clock.advance(60_000);
    assert.equal(storage.writes.length, 2, 'no timer rewrites unchanged data');
  });

  test('flush() writes the browser blob immediately and resolves', async () => {
    const { store, storage, clock } = returning();
    store.addTask({ title: 'Buy milk' });
    const flushed = store.flush();
    assert.equal(storage.writes.length, 1, 'written before flush() returns, as pagehide needs');
    await flushed;
    await clock.advance(1000);
    assert.equal(storage.writes.length, 1, 'the coalesced write does not repeat it');
    await store.flush();
    assert.equal(storage.writes.length, 1, 'nothing to write, nothing written');
  });

  test('saving is true from a change until it is written', async () => {
    const { store, clock } = returning();
    assert.equal(store.getState().saving, false);
    store.addTask({ title: 'Buy milk' });
    assert.equal(store.getState().saving, true);
    await clock.advance(150);
    assert.equal(store.getState().saving, false);
  });

  test('a storage event for the key from another tab reloads the state from the new value', async () => {
    const { store, storage, clock } = returning({ tasks: { a: body({ title: 'Old' }) } });
    const seen = [];
    store.subscribe((state) => seen.push(state));
    const newValue = blob({
      tasks: { a: body({ title: 'Renamed elsewhere' }), b: body({ title: 'Added elsewhere' }) },
      lists: { l: listBodyOf() },
    });
    store.handleStorageEvent({ key: KEY, oldValue: storage.items.get(KEY), newValue, storageArea: storage });
    assert.deepEqual(titles(store), ['Added elsewhere', 'Renamed elsewhere']);
    assert.deepEqual(store.getState().lists.map((list) => list.name), ['Work']);
    await drain();
    assert.equal(seen.length, 1);
    await clock.advance(1000);
    assert.equal(storage.writes.length, 0, 'reloading is not a change of ours: nothing is written back');
  });

  test('a storage event keeps the identity of tasks the other tab did not change', () => {
    const { store } = returning({ tasks: { a: body({ title: 'Same' }), b: body({ title: 'Old' }) } });
    const a = taskOf(store, 'a');
    store.handleStorageEvent({
      key: KEY,
      newValue: blob({ tasks: { a: body({ title: 'Same' }), b: body({ title: 'New' }) } }),
    });
    assert.equal(taskOf(store, 'a'), a);
    assert.equal(taskOf(store, 'b').title, 'New');
  });

  test('a storage event for another key, or for another storage area, is ignored', () => {
    const { store, storage } = returning({ tasks: { a: body({ title: 'Mine' }) } });
    const state = store.getState();
    const newValue = blob({ tasks: { z: body({ title: 'Other' }) } });
    store.handleStorageEvent({ key: 'theme', newValue, storageArea: storage });
    store.handleStorageEvent({ key: `${KEY}:unreadable`, newValue, storageArea: storage });
    store.handleStorageEvent({ key: KEY, newValue, storageArea: createStorage() });
    assert.equal(store.getState(), state);
  });

  test('a storage event that clears the key from another tab leaves a first visit', () => {
    for (const event of [{ key: KEY, newValue: null }, { key: null, newValue: null }]) {
      const { store } = returning({ tasks: { a: body({ title: 'Mine' }) } });
      store.handleStorageEvent(event);
      assert.deepEqual(ids(store), STARTER_IDS);
      assert.equal(store.getState().samplePreview, true);
    }
  });

  test('a storage event does not let this tab\'s older pending write overwrite the other tab\'s newer data', async () => {
    const { store, storage, clock } = returning({ tasks: { a: body({ title: 'Old' }) } });
    store.updateTask('a', { title: 'Mine, not yet written' });
    const newValue = blob({ tasks: { a: body({ title: 'Theirs' }) } });
    storage.items.set(KEY, newValue);
    store.handleStorageEvent({ key: KEY, newValue, storageArea: storage });
    await clock.advance(1000);
    assert.equal(storage.items.get(KEY), newValue);
    assert.equal(taskOf(store, 'a').title, 'Theirs');
    assert.equal(store.getState().saving, false);
  });

  test('a storage event clears problem full: nothing of this tab is waiting to be saved any more', async () => {
    const { store, storage, clock } = returning({ tasks: { a: body() } });
    storage.failWrites = true;
    store.updateTask('a', { title: 'Does not fit' });
    await clock.advance(150);
    assert.equal(store.getState().problem, 'full');
    storage.failWrites = false;
    const other = blob({ tasks: { a: body({ title: 'From the other tab' }) } });
    storage.items.set(KEY, other);
    store.handleStorageEvent({ key: KEY, newValue: other, storageArea: storage });
    assert.deepEqual(titles(store), ['From the other tab']);
    assert.equal(store.getState().saving, false);
    assert.equal(store.getState().problem, null, 'what is shown is what is stored');
  });

  test('localStorage missing: mode is memory, problem blocked, and the store still works', async () => {
    const { store, clock } = browser({ storage: undefined });
    assert.equal(store.getState().phase, 'ready');
    assert.equal(store.getState().mode, 'memory');
    assert.equal(store.getState().problem, 'blocked');
    assert.equal(store.getState().confirmed, true);
    const id = store.addTask({ title: 'Buy milk' });
    await clock.advance(1000);
    await store.flush();
    assert.equal(taskOf(store, id).title, 'Buy milk');
    assert.equal(store.getState().saving, false, 'nothing can be saved, so nothing is waiting to be');
  });

  test('localStorage that throws when read: mode is memory, problem blocked, and it is never written', async () => {
    const storage = createStorage({ [KEY]: blob({ tasks: { a: body({ title: 'Unseen' }) } }) });
    storage.failReads = true;
    const { store, clock } = browser({ storage });
    assert.equal(store.getState().mode, 'memory');
    assert.equal(store.getState().problem, 'blocked');
    storage.failReads = false;
    store.addTask({ title: 'Buy milk' });
    await clock.advance(1000);
    await store.flush();
    assert.equal(storage.writes.length, 0, 'data that could not be read must not be overwritten');
    assert.equal(saved(storage).tasks.a.title, 'Unseen');
  });

  test('setItem throwing when nothing has ever been written: mode is memory, problem blocked, state kept', async () => {
    const storage = createStorage();
    storage.failWrites = true;
    const { store, clock } = browser({ storage });
    assert.equal(store.getState().mode, 'browser', 'reading worked: nothing is wrong yet');
    const id = store.addTask({ title: 'Buy milk' });
    await clock.advance(150);
    assert.equal(store.getState().mode, 'memory');
    assert.equal(store.getState().problem, 'blocked');
    assert.equal(taskOf(store, id).title, 'Buy milk');
  });

  test('blocked storage that starts to work is used again on the next change', async () => {
    const storage = createStorage();
    storage.failWrites = true;
    const { store, clock } = browser({ storage });
    store.addTask({ title: 'One' });
    await clock.advance(150);
    assert.equal(store.getState().problem, 'blocked');
    storage.failWrites = false;
    store.addTask({ title: 'Two' });
    await clock.advance(150);
    assert.equal(store.getState().mode, 'browser');
    assert.equal(store.getState().problem, null);
    assert.deepEqual(Object.values(saved(storage).tasks).map((task) => task.title).filter((title) => /One|Two/.test(title)).sort(), ['One', 'Two']);
  });

  test('setItem starting to throw later: problem full, the state stays in memory, and the next change retries', async () => {
    const { store, storage, clock } = returning();
    store.addTask({ title: 'One' });
    await clock.advance(150);
    assert.equal(store.getState().problem, null);

    storage.failWrites = true;
    const second = store.addTask({ title: 'Two' });
    await clock.advance(150);
    assert.equal(store.getState().problem, 'full');
    assert.equal(store.getState().mode, 'browser');
    assert.equal(taskOf(store, second).title, 'Two');
    assert.equal(store.getState().saving, true, 'there are changes that are not saved');
    await clock.advance(60_000);
    assert.equal(store.getState().problem, 'full', 'no timer retries on its own');

    storage.failWrites = false;
    store.addTask({ title: 'Three' });
    await clock.advance(150);
    assert.equal(store.getState().problem, null);
    assert.equal(store.getState().saving, false);
    assert.deepEqual(Object.values(saved(storage).tasks).map((task) => task.title).sort(), ['One', 'Three', 'Two']);
  });

  test('saved data from an earlier visit counts as a successful write: a failing first write is full, not blocked', async () => {
    const storage = createStorage({ [KEY]: blob({ tasks: { a: body() } }) });
    const { store, clock } = browser({ storage });
    storage.failWrites = true;
    store.addTask({ title: 'Buy milk' });
    await clock.advance(150);
    assert.equal(store.getState().mode, 'browser');
    assert.equal(store.getState().problem, 'full');
  });

  test('flush() resolves even when the write fails', async () => {
    const { store, storage } = returning();
    storage.failWrites = true;
    store.addTask({ title: 'Buy milk' });
    await store.flush();
    assert.equal(store.getState().problem, 'full');
  });

  test('destroy() writes what is still unsaved, cancels timers and stops notifying', async () => {
    const { store, storage, clock } = returning();
    const seen = [];
    store.subscribe((state) => seen.push(state));
    store.addTask({ title: 'Buy milk' });
    store.destroy();
    assert.deepEqual(Object.values(saved(storage).tasks).map((task) => task.title), ['Buy milk']);
    assert.equal(clock.pending(), 0);
    assert.equal(store.addTask({ title: 'After the end' }), null);
    await clock.advance(1000);
    assert.equal(storage.writes.length, 1);
    assert.equal(seen.length, 0);
    store.destroy();
  });
});

// ================================================================= starter tasks

describe('starter tasks in the browser', () => {
  test('no saved data at all means first visit: samplePreview with the starter tasks, and nothing stored', async () => {
    const { store, storage, clock } = browser();
    const state = store.getState();
    assert.equal(state.samplePreview, true);
    assert.deepEqual(state.tasks, STARTERS);
    assert.equal(state.tasks[0].due, TODAY);
    assert.equal(state.tasks[2].due, TOMORROW);
    assert.equal(state.tasks[5].doneAt, NOW);
    assert.equal(state.saving, false);
    await clock.advance(60_000);
    await store.flush();
    assert.equal(storage.writes.length, 0);
    assert.equal(storage.items.size, 0);
  });

  test('saved data means no preview, even with no tasks left', () => {
    const { store } = returning();
    assert.equal(store.getState().samplePreview, false);
    assert.deepEqual(store.getState().tasks, []);
  });

  test('saved data with no tasks whose starter tasks were never dealt with shows the preview', () => {
    const { store } = returning({ onboarded: false });
    assert.equal(store.getState().samplePreview, true);
    assert.deepEqual(ids(store), STARTER_IDS);
  });

  test('saved tasks mean no preview, whatever the onboarded flag says', () => {
    const { store } = returning({ onboarded: false, tasks: { a: body({ title: 'Mine' }) } });
    assert.equal(store.getState().samplePreview, false);
    assert.deepEqual(titles(store), ['Mine']);
  });

  const firstMutations = {
    addTask: (store) => store.addTask({ title: 'Buy milk' }),
    updateTask: (store) => store.updateTask('sample-1', { done: true }),
    reorder: (store) => store.reorder([{ id: 'sample-4', order: -5 }]),
    removeTask: (store) => store.removeTask('sample-2'),
    restoreTask: (store) => store.restoreTask({ id: 'old', ...body({ title: 'Put back' }) }),
    clearCompleted: (store) => store.clearCompleted(),
    restoreTasks: (store) => store.restoreTasks([{ id: 'old', ...body({ title: 'Put back' }) }]),
    addList: (store) => store.addList({ name: 'Work' }),
  };
  for (const [name, mutate] of Object.entries(firstMutations)) {
    test(`the first mutation while samplePreview (${name}) first stores all starter tasks and records onboarded, then applies itself`, async () => {
      const { store, storage } = browser();
      mutate(store);
      assert.equal(store.getState().samplePreview, false);
      await store.flush();
      const stored = saved(storage);
      assert.equal(stored.onboarded, true);
      const touched = { updateTask: 'sample-1', reorder: 'sample-4', removeTask: 'sample-2', clearCompleted: 'sample-6' }[name];
      for (const starter of STARTERS) {
        if (starter.id === touched) continue;
        const { id, ...starterBody } = starter;
        assert.deepEqual(stored.tasks[id], starterBody, id);
      }
      if (name === 'addTask') assert.equal(Object.values(stored.tasks).filter((task) => task.title === 'Buy milk').length, 1);
      if (name === 'updateTask') assert.equal(stored.tasks['sample-1'].done, true);
      if (name === 'reorder') assert.equal(stored.tasks['sample-4'].order, -5);
      if (name === 'removeTask') assert.equal('sample-2' in stored.tasks, false);
      if (name === 'clearCompleted') assert.equal('sample-6' in stored.tasks, false);
      if (name.startsWith('restore')) assert.equal(stored.tasks.old.title, 'Put back');
      if (name === 'addList') assert.deepEqual(Object.values(stored.lists).map((list) => list.name), ['Work']);
    });
  }

  test('once stored, starter tasks are ordinary tasks that happen to carry sample: true', async () => {
    const first = browser();
    first.store.addTask({ title: 'Buy milk' });
    await first.store.flush();
    const second = browser({ storage: createStorage({ [KEY]: first.storage.items.get(KEY) }) });
    assert.equal(second.store.getState().samplePreview, false);
    assert.equal(second.store.getState().tasks.length, 7);
    assert.equal(taskOf(second.store, 'sample-3').sample, true);
    assert.equal(taskOf(second.store, 'sample-3').title, STARTERS[2].title);
  });

  test('a call that changes nothing does not end the preview', async () => {
    const { store, storage } = browser();
    const state = store.getState();
    store.addTask({ title: '   ' });
    store.updateTask('nope', { title: 'x' });
    store.updateTask('sample-1', { title: STARTERS[0].title });
    store.removeTask('nope');
    store.reorder([]);
    store.restoreTasks([]);
    store.updateList('nope', { name: 'x' });
    store.removeList('nope');
    store.discardLeftovers();
    assert.equal(store.getState(), state);
    await store.flush();
    assert.equal(storage.writes.length, 0);
  });

  test('dismissSamples drops the preview and records that starter tasks have been dealt with', async () => {
    const first = browser();
    first.store.dismissSamples();
    assert.equal(first.store.getState().samplePreview, false);
    assert.deepEqual(first.store.getState().tasks, []);
    await first.store.flush();
    assert.deepEqual(saved(first.storage), { schema: 1, onboarded: true, tasks: {}, lists: {} });

    const second = browser({ storage: createStorage({ [KEY]: first.storage.items.get(KEY) }) });
    assert.equal(second.store.getState().samplePreview, false);
    assert.deepEqual(second.store.getState().tasks, []);
  });

  test('dismissSamples outside the preview is a no-op', async () => {
    const { store, storage } = returning({ tasks: { 'sample-1': body({ sample: true }), a: body() } });
    const state = store.getState();
    store.dismissSamples();
    assert.equal(store.getState(), state);
    await store.flush();
    assert.equal(storage.writes.length, 0);
  });

  test('removeSamples removes every task that still has the sample flag, records onboarded, and returns the removed tasks', async () => {
    const { store, storage } = browser();
    const mine = store.addTask({ title: 'Buy milk' });
    store.updateTask('sample-2', { title: 'Made my own' });
    store.updateTask('sample-6', { done: false });
    const removed = store.removeSamples();
    assert.deepEqual(removed.map((task) => task.id).sort(), ['sample-1', 'sample-3', 'sample-4', 'sample-5', 'sample-6']);
    assert.deepEqual(ids(store), [mine, 'sample-2'].sort());
    await store.flush();
    assert.equal(saved(storage).onboarded, true);
    assert.deepEqual(Object.keys(saved(storage).tasks).sort(), [mine, 'sample-2'].sort());
    assert.deepEqual(store.removeSamples(), [], 'none left');
  });

  test('removeSamples while previewing ends the preview, returns the starter tasks, and stores only that they were dealt with', async () => {
    const { store, storage } = browser();
    const removed = store.removeSamples();
    assert.deepEqual(removed, STARTERS);
    assert.equal(store.getState().samplePreview, false);
    assert.deepEqual(store.getState().tasks, []);
    await store.flush();
    assert.deepEqual(saved(storage), { schema: 1, onboarded: true, tasks: {}, lists: {} });
    assert.equal(writesTo(storage).length, 1);

    store.restoreTasks(removed);
    assert.deepEqual(store.getState().tasks, STARTERS, 'undo puts them back, now as stored tasks');
    assert.equal(store.getState().samplePreview, false);
  });

  test('removeSamples records onboarded even when there is nothing to remove', async () => {
    const { store, storage } = returning({ onboarded: false, tasks: { a: body({ title: 'Mine' }) } });
    assert.deepEqual(store.removeSamples(), []);
    await store.flush();
    assert.equal(saved(storage).onboarded, true);
    assert.deepEqual(titles(store), ['Mine']);
  });

  test('changing title, notes, due, priority or listId on a task with sample removes the flag', () => {
    const patches = {
      title: { title: 'My own words' },
      notes: { notes: 'A note' },
      due: { due: '2026-04-01' },
      priority: { priority: 1 },
      listId: { listId: 'l' },
    };
    for (const [field, patch] of Object.entries(patches)) {
      const { store } = returning({ tasks: { 'sample-4': body({ sample: true }) }, lists: { l: listBodyOf() } });
      store.updateTask('sample-4', patch);
      assert.equal('sample' in taskOf(store, 'sample-4'), false, field);
    }
  });

  test('changing done or order on a task with sample keeps the flag', async () => {
    const { store, storage } = returning({ tasks: { 'sample-4': body({ sample: true }) } });
    store.updateTask('sample-4', { done: true });
    store.updateTask('sample-4', { order: 99 });
    store.reorder([{ id: 'sample-4', order: 12 }]);
    assert.equal(taskOf(store, 'sample-4').sample, true);
    assert.equal(taskOf(store, 'sample-4').done, true);
    await store.flush();
    assert.equal(saved(storage).tasks['sample-4'].sample, true);
  });

  test('a patch that leaves title, notes, due, priority and listId as they are keeps the flag', () => {
    const { store } = returning({ tasks: { 'sample-4': body({ sample: true, title: 'Same' }) } });
    store.updateTask('sample-4', { title: 'Same', notes: '', due: null, priority: 0, listId: null, done: true });
    assert.equal(taskOf(store, 'sample-4').sample, true);
  });
});

// ================================================================= mutations

describe('mutations', () => {
  test('addTask returns the new id and adds a normalised, open task created now', () => {
    const { store, clock } = returning({ lists: { l: listBodyOf() } });
    const id = store.addTask({ title: '  Send\ninvoice ', notes: 'Net 30', due: TOMORROW, priority: 3, listId: 'l', done: true, id: 'chosen' });
    assert.match(id, /^[a-z0-9]{20}$/);
    assert.deepEqual(taskOf(store, id), {
      id,
      title: 'Send invoice',
      notes: 'Net 30',
      done: false,
      doneAt: null,
      due: TOMORROW,
      priority: 3,
      listId: 'l',
      order: 0,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
  });

  test('addTask returns null and adds nothing when the title is empty after normalisation', () => {
    const { store } = returning();
    const state = store.getState();
    for (const title of ['', '   ', '\n', undefined, null, 42]) assert.equal(store.addTask({ title }), null);
    assert.equal(store.getState(), state);
  });

  test('addTask: order defaults to the top, one below the lowest order among open tasks', () => {
    const { store } = returning({
      tasks: {
        a: body({ order: 4 }),
        b: body({ order: -3 }),
        finished: body({ order: -50, done: true, doneAt: 5 }),
      },
    });
    assert.equal(taskOf(store, store.addTask({ title: 'Top' })).order, -4);
    assert.equal(taskOf(store, store.addTask({ title: 'Above that' })).order, -5);
  });

  test('addTask: order is 0 when there are no open tasks, and a given order is kept', () => {
    const { store } = returning({ tasks: { finished: body({ order: 7, done: true, doneAt: 5 }) } });
    assert.equal(taskOf(store, store.addTask({ title: 'First' })).order, 0);
    assert.equal(taskOf(store, store.addTask({ title: 'Placed', order: 512.5 })).order, 512.5);
  });

  test('addTask past LIMITS.tasks returns null and emits an error event with code limit', () => {
    const tasks = {};
    for (let i = 0; i < LIMITS.tasks; i += 1) tasks[`t${i}`] = body({ order: i });
    const { store, errors } = returning({ tasks });
    assert.equal(store.getState().tasks.length, 5000);
    assert.equal(store.addTask({ title: 'One too many' }), null);
    assert.equal(store.getState().tasks.length, 5000);
    assert.equal(errors.length, 1);
    assert.deepEqual({ op: errors[0].op, id: errors[0].id, code: errors[0].code }, { op: 'addTask', id: null, code: 'limit' });
    assert.equal(typeof errors[0].message, 'string');

    store.removeTask('t0');
    assert.notEqual(store.addTask({ title: 'Room again' }), null);
    assert.equal(errors.length, 1);
  });

  test('updateTask changes title, notes, due, priority, listId and order, and sets updatedAt', async () => {
    const { store, clock } = returning({ tasks: { a: body() }, lists: { l: listBodyOf() } });
    await clock.advance(1000);
    store.updateTask('a', { title: ' New title ', notes: 'New notes', due: TODAY, priority: 2, listId: 'l', order: 9 });
    assert.deepEqual(taskOf(store, 'a'), {
      id: 'a',
      ...body({ title: 'New title', notes: 'New notes', due: TODAY, priority: 2, listId: 'l', order: 9, updatedAt: NOW + 1000 }),
    });
  });

  test('updateTask: setting done true sets doneAt to now, and false clears it', async () => {
    const { store, clock } = returning({ tasks: { a: body() } });
    await clock.advance(1000);
    store.updateTask('a', { done: true });
    assert.equal(taskOf(store, 'a').done, true);
    assert.equal(taskOf(store, 'a').doneAt, NOW + 1000);
    await clock.advance(1000);
    store.updateTask('a', { done: true });
    assert.equal(taskOf(store, 'a').doneAt, NOW + 1000, 'already done: the completion time stays');
    store.updateTask('a', { done: false });
    assert.equal(taskOf(store, 'a').done, false);
    assert.equal(taskOf(store, 'a').doneAt, null);
    assert.equal(taskOf(store, 'a').updatedAt, NOW + 2000);
  });

  test('updateTask: a finite doneAt given with done true is kept, so that undoing an un-complete restores the completion time', async () => {
    const { store, storage, clock } = returning({ tasks: { a: body(), b: body(), c: body({ done: true, doneAt: 5 }) } });
    await clock.advance(1000);
    store.updateTask('a', { done: true, doneAt: 77 });
    assert.equal(taskOf(store, 'a').done, true);
    assert.equal(taskOf(store, 'a').doneAt, 77);
    assert.equal(taskOf(store, 'a').updatedAt, NOW + 1000);
    for (const junk of [null, undefined, NaN, Infinity, '77', {}]) {
      store.updateTask('b', { done: false });
      store.updateTask('b', { done: true, doneAt: junk });
      assert.equal(taskOf(store, 'b').doneAt, NOW + 1000, `doneAt ${String(junk)} is not a time: now is used`);
    }
    const state = store.getState();
    store.updateTask('c', { done: true, doneAt: 99 });
    store.updateTask('b', { doneAt: 99 });
    store.updateTask('a', { done: false, doneAt: 99 });
    assert.equal(store.getState().tasks.find((task) => task.id === 'c'), state.tasks.find((task) => task.id === 'c'), 'already done: nothing changes');
    assert.equal(taskOf(store, 'b').doneAt, NOW + 1000, 'doneAt alone is not a field a patch may hold');
    assert.equal(taskOf(store, 'a').doneAt, null, 'not done has no completion time');
    await clock.advance(150);
    assert.equal(saved(storage).tasks.c.doneAt, 5);
  });

  test('updateTask: an empty title is ignored, the old title stays and the rest of the patch applies', () => {
    const { store } = returning({ tasks: { a: body({ title: 'Keep me' }) } });
    store.updateTask('a', { title: '   ', priority: 3 });
    assert.equal(taskOf(store, 'a').title, 'Keep me');
    assert.equal(taskOf(store, 'a').priority, 3);
    const state = store.getState();
    store.updateTask('a', { title: '' });
    assert.equal(store.getState(), state);
  });

  test('updateTask: clearing a due date or a list with null works', () => {
    const { store } = returning({ tasks: { a: body({ due: TODAY, listId: 'l', priority: 2 }) }, lists: { l: listBodyOf() } });
    store.updateTask('a', { due: null, listId: null, priority: 0 });
    assert.equal(taskOf(store, 'a').due, null);
    assert.equal(taskOf(store, 'a').listId, null);
    assert.equal(taskOf(store, 'a').priority, 0);
  });

  test('updateTask: an unknown id is a no-op', () => {
    const { store } = returning({ tasks: { a: body() } });
    const state = store.getState();
    store.updateTask('nope', { title: 'x' });
    assert.equal(store.getState(), state);
  });

  test('updateTask: a patch that changes nothing changes nothing, not even updatedAt', async () => {
    const { store, clock, storage } = returning({ tasks: { a: body({ title: 'Same', due: TODAY }) } });
    await clock.advance(1000);
    const state = store.getState();
    store.updateTask('a', { title: 'Same', due: TODAY, done: false, order: 0 });
    store.updateTask('a', {});
    assert.equal(store.getState(), state);
    await clock.advance(1000);
    assert.equal(storage.writes.length, 0);
  });

  test('updateTask: only the fields a patch may hold are applied', () => {
    const { store } = returning({ tasks: { a: body() } });
    store.updateTask('a', { id: 'b', createdAt: 5, updatedAt: 6, doneAt: 7, sample: true, color: 'red', notes: 'applied' });
    assert.deepEqual(taskOf(store, 'a'), { id: 'a', ...body({ notes: 'applied', updatedAt: NOW }) });
  });

  test('reorder applies [{ id, order }] together, in one notification, skipping what it cannot apply', async () => {
    const { store, clock } = returning({ tasks: { a: body({ order: 1 }), b: body({ order: 2 }), c: body({ order: 3 }) } });
    const seen = [];
    store.subscribe((state) => seen.push(state));
    await clock.advance(1000);
    store.reorder([{ id: 'a', order: 3072 }, { id: 'nope', order: 1 }, { id: 'b', order: 'first' }, { id: 'c', order: 1024 }]);
    await drain();
    assert.equal(seen.length, 1);
    assert.deepEqual(
      store.getState().tasks.map((task) => [task.id, task.order, task.updatedAt]).sort(),
      [['a', 3072, NOW + 1000], ['b', 2, 1000], ['c', 1024, NOW + 1000]],
    );
  });

  test('removeTask returns the removed task, or null for an unknown id', () => {
    const { store } = returning({ tasks: { a: body({ title: 'Gone' }), b: body() } });
    const a = taskOf(store, 'a');
    assert.equal(store.removeTask('a'), a);
    assert.deepEqual(ids(store), ['b']);
    assert.equal(store.removeTask('a'), null);
    assert.equal(store.removeTask('nope'), null);
  });

  test('restoreTask puts back a removed task under the same id with the same fields', async () => {
    const { store, storage, clock } = returning({ tasks: { a: body({ title: 'Back again', done: true, doneAt: 77, due: TODAY, order: 3 }) } });
    const removed = store.removeTask('a');
    await clock.advance(5000);
    store.restoreTask(removed);
    assert.deepEqual(taskOf(store, 'a'), removed);
    await store.flush();
    assert.deepEqual(saved(storage).tasks.a, body({ title: 'Back again', done: true, doneAt: 77, due: TODAY, order: 3 }));
  });

  test('restoreTask does not overwrite a task that exists, and ignores what is not a task', () => {
    const { store } = returning({ tasks: { a: body({ title: 'Current' }) } });
    const state = store.getState();
    store.restoreTask({ id: 'a', ...body({ title: 'Stale copy' }) });
    store.restoreTask({ id: 'b', title: '   ' });
    store.restoreTask({ title: 'No id' });
    assert.equal(store.getState(), state);
  });

  test('clearCompleted removes every done task and returns the removed tasks', () => {
    const { store } = returning({
      tasks: { a: body({ title: 'Open' }), b: body({ title: 'Done 1', done: true, doneAt: 5 }), c: body({ title: 'Done 2', done: true, doneAt: 6 }) },
    });
    const removed = store.clearCompleted();
    assert.deepEqual(removed.map((task) => task.title).sort(), ['Done 1', 'Done 2']);
    assert.deepEqual(titles(store), ['Open']);
    assert.deepEqual(store.clearCompleted(), []);
  });

  test('restoreTasks puts back several, in one notification', async () => {
    const { store } = returning({
      tasks: { a: body({ title: 'Open' }), b: body({ title: 'Done 1', done: true, doneAt: 5 }), c: body({ title: 'Done 2', done: true, doneAt: 6 }) },
    });
    const removed = store.clearCompleted();
    const seen = [];
    store.subscribe((state) => seen.push(state));
    await drain();
    seen.length = 0;
    store.restoreTasks(removed);
    await drain();
    assert.equal(seen.length, 1);
    assert.deepEqual(titles(store), ['Done 1', 'Done 2', 'Open']);
    assert.deepEqual(taskOf(store, 'b'), removed.find((task) => task.id === 'b'));
  });

  test('addList returns the new id; colour defaults to gray and order to after the last list', () => {
    const { store, clock } = returning({ lists: { l1: listBodyOf({ name: 'Home', order: 4 }) } });
    const id = store.addList({ name: '  Work  ' });
    assert.match(id, /^[a-z0-9]{20}$/);
    assert.deepEqual(listOf(store, id), { id, name: 'Work', color: 'gray', order: 5, createdAt: clock.now() });
    const coloured = store.addList({ name: 'Side projects', color: 'teal' });
    assert.equal(listOf(store, coloured).color, 'teal');
    assert.equal(listOf(store, coloured).order, 6);
  });

  test('addList: the first list gets order 0, and an empty name returns null', () => {
    const { store } = returning();
    for (const name of ['', '   ', undefined, null, 7]) assert.equal(store.addList({ name }), null);
    assert.equal(listOf(store, store.addList({ name: 'Work' })).order, 0);
  });

  test('addList: when a list with the same listSlug exists, its id is returned and nothing is created', () => {
    const { store } = returning({ lists: { l1: listBodyOf({ name: 'Side projects' }) } });
    const state = store.getState();
    assert.equal(store.addList({ name: 'side-projects' }), 'l1');
    assert.equal(store.addList({ name: 'SIDE  PROJECTS!' }), 'l1');
    assert.equal(store.addList({ name: 'S\u00efde Projects', color: 'red' }), 'l1');
    assert.equal(store.getState(), state);
    assert.notEqual(store.addList({ name: 'Side project' }), 'l1');
  });

  test('addList: names with no letters or digits are the same list only when they are the same name', () => {
    const { store } = returning();
    const party = store.addList({ name: '\u{1F389}' });
    const fire = store.addList({ name: '\u{1F525}' });
    assert.notEqual(fire, party);
    assert.equal(store.addList({ name: ' \u{1F389} ' }), party);
    assert.equal(store.getState().lists.length, 2);
  });

  test('addList past LIMITS.lists returns null and emits an error event with code limit', () => {
    const lists = {};
    for (let i = 0; i < LIMITS.lists; i += 1) lists[`l${i}`] = listBodyOf({ name: `List ${i}`, order: i });
    const { store, errors } = returning({ lists });
    assert.equal(store.addList({ name: 'One too many' }), null);
    assert.equal(store.getState().lists.length, 100);
    assert.deepEqual(errors.map(({ op, id, code }) => ({ op, id, code })), [{ op: 'addList', id: null, code: 'limit' }]);
    assert.equal(store.addList({ name: 'list 7' }), 'l7', 'an existing list is still found at the limit');
    assert.equal(errors.length, 1);
  });

  test('updateList changes name, colour and order; an empty name is ignored; an unknown id is a no-op', () => {
    const { store } = returning({ lists: { l1: listBodyOf() } });
    store.updateList('l1', { name: ' Office ', color: 'purple', order: 3 });
    assert.deepEqual(listOf(store, 'l1'), { id: 'l1', ...listBodyOf({ name: 'Office', color: 'purple', order: 3 }) });
    store.updateList('l1', { name: '  ', color: 'red' });
    assert.equal(listOf(store, 'l1').name, 'Office');
    assert.equal(listOf(store, 'l1').color, 'red');
    const state = store.getState();
    store.updateList('l1', { name: 'Office', color: 'red', order: 3 });
    store.updateList('nope', { name: 'x' });
    assert.equal(store.getState(), state);
  });

  test('removeList removes the list, clears listId on its tasks and keeps the tasks; returns { list, taskIds }', async () => {
    const { store, storage, clock } = returning({
      tasks: { a: body({ listId: 'l1' }), b: body({ listId: 'l2' }), c: body({ listId: 'l1', done: true, doneAt: 5 }), d: body() },
      lists: { l1: listBodyOf({ name: 'Work' }), l2: listBodyOf({ name: 'Home', order: 1 }) },
    });
    const list = listOf(store, 'l1');
    await clock.advance(1000);
    const removed = store.removeList('l1');
    assert.equal(removed.list, list);
    assert.deepEqual([...removed.taskIds].sort(), ['a', 'c']);
    assert.deepEqual(store.getState().lists.map((entry) => entry.id), ['l2']);
    assert.deepEqual(store.getState().tasks.map((task) => [task.id, task.listId]).sort(), [['a', null], ['b', 'l2'], ['c', null], ['d', null]]);
    assert.equal(taskOf(store, 'a').updatedAt, NOW + 1000);
    await store.flush();
    assert.deepEqual(Object.keys(saved(storage).lists), ['l2']);
    assert.equal(saved(storage).tasks.a.listId, null);
    assert.equal(store.removeList('l1'), null);
    assert.equal(store.removeList('nope'), null);
  });

  test('restoreList recreates the list and sets listId back on those tasks that still exist and still have no list', () => {
    const { store } = returning({
      tasks: { a: body({ listId: 'l1' }), b: body({ listId: 'l1' }), c: body({ listId: 'l1' }), d: body() },
      lists: { l1: listBodyOf({ name: 'Work', color: 'blue', order: 2 }), l2: listBodyOf({ name: 'Home', order: 1 }) },
    });
    const removed = store.removeList('l1');
    store.removeTask('b');
    store.updateTask('c', { listId: 'l2' });
    store.restoreList(removed);
    assert.deepEqual(listOf(store, 'l1'), { id: 'l1', ...listBodyOf({ name: 'Work', color: 'blue', order: 2 }) });
    assert.deepEqual(store.getState().tasks.map((task) => [task.id, task.listId]).sort(), [['a', 'l1'], ['c', 'l2'], ['d', null]]);
  });

  test('restoreList does not overwrite a list that exists', () => {
    const { store } = returning({ tasks: { a: body() }, lists: { l1: listBodyOf({ name: 'Current' }) } });
    const state = store.getState();
    store.restoreList({ list: { id: 'l1', ...listBodyOf({ name: 'Stale' }) }, taskIds: ['a'] });
    assert.equal(store.getState(), state);
  });
});

// ================================================================= account back end

const ONBOARDED = { [META]: { schema: 1, onboarded: true } };
const LATENCY = 5;

const writesOn = (control, path) => control.writes.filter((write) => write.path === path);
const sent = (control, path) => writesOn(control, path).map((write) => [write.op, write.data]);
const subscribed = (control) => Object.fromEntries(Object.entries(control.subscriptions).map(([path, counts]) => [path, counts.total]));

/**
 * What the host demands of every page, whatever else a test is about: per document no write
 * starts before the one before it has settled (rule 2), no write starts inside a listener
 * callback (rule 3), and no path is ever subscribed to twice (rule 1).
 */
function assertHostRules(control) {
  const last = new Map();
  for (const write of control.writes) {
    assert.equal(write.fromListener, false, `${write.op} of ${write.path} was started from a listener callback`);
    const before = last.get(write.path);
    if (before) {
      assert.ok(before.settledAt !== null && before.settledAt < write.startedAt, `two writes to ${write.path} overlap`);
    }
    last.set(write.path, write);
  }
  for (const [path, counts] of Object.entries(control.subscriptions)) {
    assert.equal(counts.total, 1, `${path} was subscribed to ${counts.total} times`);
  }
}

/**
 * A store inside a stand-in for the host page, both on one hand-moved clock. `docs` are in the
 * account before the page starts. The host's rules are checked when the test ends.
 */
function hosted(t, options = {}) {
  const clock = createClock();
  const { claude, control } = createFakeClaude({
    latency: LATENCY,
    ...options.host,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  for (const [path, document] of Object.entries(options.docs ?? {})) control.seed(path, document);
  if (options.cacheFirst) control.cacheFirst();
  const storage = 'storage' in options ? options.storage : createStorage();
  const store = createStore({
    claude,
    storage,
    now: clock.now,
    today: () => TODAY,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: options.random ?? (() => 0.5),
  });
  const errors = [];
  store.onError((error) => errors.push(error));
  t.after(() => assertHostRules(control));
  if (options.start !== false) store.start();
  return { clock, claude, control, storage, store, errors };
}

/** The same, after the host has connected and the store has answered every listener. */
async function loaded(t, options = {}) {
  const page = hosted(t, options);
  await page.clock.advance(2 * LATENCY);
  return page;
}

describe('account back end: start-up sequence', () => {
  test('step 1: connecting with mode null, and claude.use is called once each for db and user, together', async (t) => {
    const { store, claude, clock } = hosted(t, { start: false, host: { useDelay: 100 } });
    const asked = [];
    const use = claude.use;
    claude.use = (name) => {
      asked.push(name);
      return use.call(claude, name);
    };
    store.start();
    store.start();
    assert.deepEqual(asked.sort(), ['db', 'user'], 'both asked for before either has answered');
    assert.equal(store.getState().phase, 'connecting');
    assert.equal(store.getState().mode, null);
    await clock.advance(99);
    assert.equal(store.getState().phase, 'connecting');
    await clock.advance(60_000);
    assert.deepEqual(asked, ['db', 'user'], 'never asked again');
  });

  for (const [name, host] of Object.entries({ 'use(db) resolves null': { db: false }, 'use(user) resolves null': { user: false }, 'user.id() resolves null': { uid: null } })) {
    test(`step 2: ${name}: browser mode, problem unreachable, ready, using the browser key`, async (t) => {
      const storage = createStorage({ [KEY]: blob({ tasks: { a: body({ title: 'Kept in this browser' }) } }) });
      const { store, control, clock } = await loaded(t, { host, storage });
      const state = store.getState();
      assert.deepEqual(
        { phase: state.phase, mode: state.mode, problem: state.problem, confirmed: state.confirmed, leftovers: state.leftovers },
        { phase: 'ready', mode: 'browser', problem: 'unreachable', confirmed: true, leftovers: 0 },
      );
      assert.deepEqual(titles(store), ['Kept in this browser']);
      const id = store.addTask({ title: 'Typed while unreachable' });
      await clock.advance(150);
      assert.equal(saved(storage).tasks[id].title, 'Typed while unreachable');
      assert.deepEqual(control.subscriptions, {});
      assert.equal(control.writes.length, 0);
    });
  }

  test('step 2: a viewer id that makes no valid path counts as no usable store', async (t) => {
    const { store } = await loaded(t, { host: { uid: 'not a segment' } });
    assert.equal(store.getState().mode, 'browser');
    assert.equal(store.getState().problem, 'unreachable');
  });

  test('step 3 and rule 8: can(data.write) false: browser mode with view-only before anything is shown, and no write is tried', async (t) => {
    const storage = createStorage();
    const { store, control, clock } = hosted(t, { host: { canWrite: false }, docs: { [`${TASKS}/a`]: body({ title: 'In the account' }) }, storage });
    const modes = [];
    store.subscribe((state) => modes.push(state.mode));
    await clock.advance(2 * LATENCY);
    assert.deepEqual(modes, ['browser'], 'the account back end was never shown');
    assert.equal(store.getState().phase, 'ready');
    assert.equal(store.getState().problem, 'view-only');
    assert.equal(store.getState().samplePreview, true, 'this browser holds nothing yet');
    const id = store.addTask({ title: 'Mine' });
    await clock.advance(150);
    assert.equal(saved(storage).tasks[id].title, 'Mine');
    assert.deepEqual(control.subscriptions, {});
    assert.equal(control.writes.length, 0);
  });

  test('steps 4 and 5: account mode and loading once the host answers; ready on the first tasks snapshot; confirmed when all three have answered', async (t) => {
    const { store, control, clock } = hosted(t, {
      host: { useDelay: 100 },
      docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Buy milk' }), [`${LISTS}/l`]: listBodyOf({ name: 'Home' }) },
    });
    await clock.advance(100);
    let state = store.getState();
    assert.deepEqual([state.phase, state.mode, state.confirmed], ['loading', 'account', false]);
    assert.deepEqual(state.tasks, []);
    assert.deepEqual(subscribed(control), { [META]: 1, [TASKS]: 1, [LISTS]: 1 });
    await clock.advance(LATENCY);
    state = store.getState();
    assert.deepEqual([state.phase, state.mode, state.confirmed, state.problem], ['ready', 'account', true, null]);
    assert.deepEqual(state.tasks, [{ id: 'a', ...body({ title: 'Buy milk' }) }]);
    assert.deepEqual(state.lists, [{ id: 'l', ...listBodyOf({ name: 'Home' }) }]);
    assert.equal(state.samplePreview, false);
    assert.equal(state.saving, false);
  });

  test('step 5: a first tasks snapshot from cache makes the store ready but not confirmed', async (t) => {
    const { store, control, clock } = await loaded(t, { cacheFirst: true, docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Cached' }) } });
    assert.equal(store.getState().phase, 'ready');
    assert.equal(store.getState().confirmed, false);
    assert.deepEqual(titles(store), ['Cached']);
    control.goOnline();
    await clock.advance(LATENCY);
    assert.equal(store.getState().confirmed, true);
  });

  test('documents that do not normalise are ignored, and never deleted', async (t) => {
    const docs = {
      ...ONBOARDED,
      [`${TASKS}/good`]: body({ title: '  Buy\nmilk ', priority: 9, extra: 'dropped' }),
      [`${TASKS}/untitled`]: { notes: 'from a newer version' },
      [`${LISTS}/nameless`]: { color: 'red' },
    };
    const { store, control, clock } = await loaded(t, { docs });
    assert.deepEqual(store.getState().tasks, [{ id: 'good', ...body({ title: 'Buy milk' }) }]);
    assert.deepEqual(store.getState().lists, []);
    assert.equal(store.getState().samplePreview, false, 'a store with unreadable documents is not an empty store');
    store.updateTask('good', { done: true });
    store.clearCompleted();
    await clock.advance(60_000);
    assert.deepEqual(control.dump()[`${TASKS}/untitled`], { notes: 'from a newer version' });
    assert.deepEqual(control.dump()[`${LISTS}/nameless`], { color: 'red' });
  });
});

describe('account back end: the host\'s rules', () => {
  test('rule 1: exactly one onSnapshot each for meta, tasks and lists, whatever happens afterwards', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body() } });
    const seen = [];
    store.subscribe((state) => seen.push(state));
    control.failNext('unavailable', 2);
    store.updateTask('a', { title: 'Fails twice' });
    await clock.advance(5000);
    control.remoteSet(`${TASKS}/b`, body({ title: 'From another device' }));
    control.cacheFirst();
    control.goOnline();
    store.addTask({ title: 'Mine' });
    await clock.advance(60_000);
    assert.ok(seen.length > 0);
    assert.deepEqual(control.subscriptions, {
      [META]: { active: 1, total: 1 },
      [TASKS]: { active: 1, total: 1 },
      [LISTS]: { active: 1, total: 1 },
    });
  });

  for (const echo of ['sync', 'microtask']) {
    test(`rule 2: one write at a time per document; later changes merge into a single follow-up, latest value per field (echo ${echo})`, async (t) => {
      const { store, control, clock } = await loaded(t, { host: { echo }, docs: { ...ONBOARDED, [`${TASKS}/a`]: body(), [`${TASKS}/b`]: body() } });
      const at = clock.now();
      store.updateTask('a', { title: 'First' });
      store.updateTask('a', { notes: 'draft' });
      store.updateTask('b', { priority: 1 });
      store.updateTask('a', { notes: 'final', priority: 2 });
      assert.equal(writesOn(control, `${TASKS}/a`).length, 1, 'the second change waits for the first write');
      assert.equal(writesOn(control, `${TASKS}/b`).length, 1, 'another document does not wait');
      assert.deepEqual(taskOf(store, 'a'), { id: 'a', ...body({ title: 'First', notes: 'final', priority: 2, updatedAt: at }) });
      await clock.advance(LATENCY);
      assert.deepEqual(sent(control, `${TASKS}/a`), [
        ['update', { title: 'First', updatedAt: at }],
        ['update', { notes: 'final', priority: 2, updatedAt: at }],
      ]);
      assert.equal(writesOn(control, `${TASKS}/a`)[1].settledAt, null, 'the follow-up is in flight');
      await clock.advance(LATENCY);
      assert.deepEqual(control.dump()[`${TASKS}/a`], body({ title: 'First', notes: 'final', priority: 2, updatedAt: at }));
      assert.equal(store.getState().saving, false);
    });
  }

  test('rule 2: changes to different fields that wait behind a write all go out in the one follow-up', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body() } });
    const at = clock.now();
    store.updateTask('a', { title: 'In flight' });
    store.updateTask('a', { due: TODAY });
    store.updateTask('a', { priority: 3 });
    store.updateTask('a', { notes: 'last' });
    await clock.advance(60_000);
    assert.deepEqual(sent(control, `${TASKS}/a`), [
      ['update', { title: 'In flight', updatedAt: at }],
      ['update', { due: TODAY, priority: 3, notes: 'last', updatedAt: at }],
    ]);
    assert.deepEqual(control.dump()[`${TASKS}/a`], body({ title: 'In flight', due: TODAY, priority: 3, notes: 'last', updatedAt: at }));
  });

  test('rule 2: a delete supersedes pending updates', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body() } });
    store.updateTask('a', { title: 'In flight' });
    store.updateTask('a', { notes: 'never sent' });
    store.removeTask('a');
    await clock.advance(60_000);
    assert.deepEqual(writesOn(control, `${TASKS}/a`).map((write) => write.op), ['update', 'delete']);
    assert.equal(`${TASKS}/a` in control.dump(), false);
    assert.deepEqual(store.getState().tasks, []);
  });

  test('rule 2: an update after a pending delete of a restored task becomes a set of the full body', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'A' }), [`${TASKS}/b`]: body({ title: 'B' }) } });
    const at = clock.now();
    const a = store.removeTask('a');
    store.restoreTask(a);
    store.updateTask('a', { title: 'A again' });
    store.updateTask('b', { notes: 'in flight' });
    const b = store.removeTask('b');
    store.restoreTask(b);
    store.updateTask('b', { priority: 3 });
    await clock.advance(60_000);
    assert.deepEqual(sent(control, `${TASKS}/a`), [['delete', null], ['set', body({ title: 'A again', updatedAt: at })]]);
    assert.deepEqual(sent(control, `${TASKS}/b`), [
      ['update', { notes: 'in flight', updatedAt: at }],
      ['set', body({ title: 'B', notes: 'in flight', priority: 3, updatedAt: at })],
    ]);
    assert.deepEqual(control.dump()[`${TASKS}/a`], body({ title: 'A again', updatedAt: at }));
    assert.deepEqual(taskOf(store, 'b'), { id: 'b', ...body({ title: 'B', notes: 'in flight', priority: 3, updatedAt: at }) });
  });

  test('rule 3: nothing is written at load, from a snapshot callback, or by a timer', async (t) => {
    const { store, control, clock } = await loaded(t, {
      docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: '  needs\ntrimming ', priority: 9 }), [`${LISTS}/l`]: listBodyOf({ color: 'neon' }) },
    });
    control.remoteSet(`${TASKS}/b`, body({ title: 'From another device' }));
    control.remoteDelete(`${TASKS}/a`);
    control.cacheFirst();
    control.goOnline();
    await clock.advance(60_000);
    assert.deepEqual(titles(store), ['From another device']);
    assert.equal(control.writes.length, 0);
    assert.equal(store.getState().saving, false);
  });

  test('rule 3: a patch that changes nothing produces no write', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Same', due: TODAY }), [`${LISTS}/l`]: listBodyOf() } });
    const state = store.getState();
    store.updateTask('a', { title: 'Same', due: TODAY, done: false, order: 0 });
    store.updateTask('a', {});
    store.reorder([{ id: 'a', order: 0 }]);
    store.updateList('l', { name: 'Work', color: 'gray' });
    store.addList({ name: 'work' });
    store.restoreTask(taskOf(store, 'a'));
    store.dismissSamples();
    store.removeSamples();
    await clock.advance(60_000);
    assert.equal(store.getState(), state);
    assert.equal(control.writes.length, 0);
  });

  test('rule 5: create with set (the full body), change with update (only the changed fields plus updatedAt)', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${LISTS}/l`]: listBodyOf() } });
    const created = clock.now();
    const id = store.addTask({ title: 'Send invoice', due: TOMORROW, listId: 'l' });
    await clock.advance(1000);
    const changed = clock.now();
    store.updateTask(id, { done: true });
    await clock.advance(1000);
    store.reorder([{ id, order: 2048 }]);
    await clock.advance(1000);
    assert.deepEqual(sent(control, `${TASKS}/${id}`), [
      ['set', body({ title: 'Send invoice', due: TOMORROW, listId: 'l', createdAt: created, updatedAt: created })],
      ['update', { done: true, doneAt: changed, updatedAt: changed }],
      ['update', { order: 2048, updatedAt: changed + 1000 }],
    ]);
    assert.deepEqual(taskOf(store, id), {
      id,
      ...body({ title: 'Send invoice', due: TOMORROW, listId: 'l', done: true, doneAt: changed, order: 2048, createdAt: created, updatedAt: changed + 1000 }),
    });
  });

  test('rule 5: lists are created with set and changed with update; removing a list updates its tasks', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body() } });
    const at = clock.now();
    const listId = store.addList({ name: 'Work', color: 'blue' });
    store.updateTask('a', { listId });
    await clock.advance(1000);
    store.updateList(listId, { color: 'red' });
    await clock.advance(1000);
    const removed = store.removeList(listId);
    await clock.advance(1000);
    assert.deepEqual(sent(control, `${LISTS}/${listId}`), [
      ['set', { name: 'Work', color: 'blue', order: 0, createdAt: at }],
      ['update', { color: 'red' }],
      ['delete', null],
    ]);
    assert.deepEqual(sent(control, `${TASKS}/a`), [
      ['update', { listId, updatedAt: at }],
      ['update', { listId: null, updatedAt: at + 2000 }],
    ]);
    store.restoreList(removed);
    await clock.advance(1000);
    assert.deepEqual(control.dump()[`${LISTS}/${listId}`], { name: 'Work', color: 'red', order: 0, createdAt: at });
    assert.equal(control.dump()[`${TASKS}/a`].listId, listId);
  });

  test('rule 5: changing a starter task\'s content stores that it is no longer a sample', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/sample-4`]: body({ sample: true }) } });
    store.updateTask('sample-4', { title: 'My own words' });
    await clock.advance(1000);
    assert.equal('sample' in taskOf(store, 'sample-4'), false);
    assert.deepEqual(sent(control, `${TASKS}/sample-4`), [['update', { title: 'My own words', sample: false, updatedAt: clock.now() - 1000 }]]);
    assert.deepEqual(store.removeSamples(), []);
  });

  test('rule 5: an update refused because the document vanished on another device is dropped silently', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body(), [`${TASKS}/b`]: body() } });
    store.updateTask('a', { title: 'Too late' });
    store.updateTask('a', { notes: 'queued behind it' });
    control.remoteDelete(`${TASKS}/a`);
    assert.equal(taskOf(store, 'a').title, 'Too late', 'the local version shows while its write is pending');
    await clock.advance(60_000);
    assert.equal(writesOn(control, `${TASKS}/a`)[0].code, 'invalid_argument');
    assert.equal(writesOn(control, `${TASKS}/a`).length, 1, 'nothing more is sent to a document that is gone');
    assert.deepEqual(errors, []);
    assert.deepEqual(ids(store), ['b']);
    assert.equal(store.getState().mode, 'account');
    assert.equal(store.getState().problem, null);
    assert.equal(store.getState().saving, false);
  });

  test('rule 5: an update refused while the document is still there is reported, and the server\'s version shows', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Server' }) } });
    control.failNext('invalid_argument');
    store.updateTask('a', { title: 'Refused' });
    await clock.advance(LATENCY);
    assert.deepEqual(errors.map(({ op, id, code }) => ({ op, id, code })), [{ op: 'updateTask', id: 'a', code: 'invalid_argument' }]);
    assert.equal(taskOf(store, 'a').title, 'Server');
    assert.equal(store.getState().mode, 'account', 'only a refused set means view-only');
  });

  test('rule 6: unavailable is retried once after a random delay of 300 to 1200 ms', async (t) => {
    for (const [random, delay] of [[0, 300], [0.5, 750], [0.999, 1199.1]]) {
      const { store, control, clock, errors } = await loaded(t, { docs: ONBOARDED, random: () => random });
      control.failNext('unavailable');
      const id = store.addTask({ title: 'Buy milk' });
      await clock.advance(LATENCY);
      assert.equal(control.writes[0].code, 'unavailable');
      assert.equal(taskOf(store, id).title, 'Buy milk', 'still shown while the retry waits');
      assert.equal(store.getState().saving, true);
      await clock.advance(delay - 1);
      assert.equal(control.writes.length, 1, `no retry before ${delay} ms`);
      await clock.advance(1);
      assert.equal(control.writes.length, 2, `retried after ${delay} ms`);
      await clock.advance(LATENCY);
      assert.deepEqual(errors, []);
      assert.equal(control.dump()[`${TASKS}/${id}`].title, 'Buy milk');
      assert.equal(store.getState().saving, false);
      assert.equal(store.getState().problem, null);
    }
  });

  test('rule 6: a write that fails twice is reported, is not tried a third time, and the state falls back to what the server holds', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Server' }) } });
    const server = taskOf(store, 'a');
    const id = store.addTask({ title: 'Saved' });
    control.failNext('unavailable', 2);
    store.updateTask('a', { title: 'Never saved' });
    await clock.advance(LATENCY + 750);
    assert.equal(taskOf(store, 'a').title, 'Never saved');
    assert.equal(store.getState().saving, true);
    await clock.advance(LATENCY);
    assert.deepEqual(errors.map(({ op, id: failed, code }) => ({ op, id: failed, code })), [{ op: 'updateTask', id: 'a', code: 'unavailable' }]);
    assert.equal(typeof errors[0].message, 'string');
    assert.deepEqual(taskOf(store, 'a'), server, 'back to the server\'s version');
    assert.equal(taskOf(store, id).title, 'Saved', 'other documents are not affected');
    assert.equal(store.getState().saving, false);
    assert.equal(store.getState().problem, null);
    await clock.advance(60_000);
    assert.equal(writesOn(control, `${TASKS}/a`).length, 2);
    assert.equal(control.dump()[`${TASKS}/a`].title, 'Server');
  });

  test('rule 6: changes made while a retry waits go out with the retry, and a failed create that fails again disappears', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: ONBOARDED });
    const at = clock.now();
    control.failNext('unavailable');
    const kept = store.addTask({ title: 'Draft' });
    await clock.advance(LATENCY);
    store.updateTask(kept, { title: 'Final' });
    assert.equal(control.writes.length, 1, 'the change waits for the retry instead of starting a second write');
    await clock.advance(750 + LATENCY);
    assert.deepEqual(sent(control, `${TASKS}/${kept}`)[1], ['set', body({ title: 'Final', createdAt: at, updatedAt: at + LATENCY })]);
    assert.deepEqual(errors, []);

    control.failNext('unavailable', 2);
    const gone = store.addTask({ title: 'Never saved' });
    await clock.advance(5000);
    assert.deepEqual(errors.map(({ op, id, code }) => ({ op, id, code })), [{ op: 'addTask', id: gone, code: 'unavailable' }]);
    assert.deepEqual(ids(store), [kept]);
  });

  test('rule 6: a create that fails while a change waits behind it is tried again as a set of the full body', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: ONBOARDED });
    const at = clock.now();
    control.failNext('unavailable');
    const id = store.addTask({ title: 'New' });
    store.updateTask(id, { notes: 'Typed while the create was on its way' });
    await clock.advance(60_000);
    assert.deepEqual(writesOn(control, `${TASKS}/${id}`).map((write) => [write.op, write.code]), [['set', 'unavailable'], ['set', null]]);
    const stored = body({ title: 'New', notes: 'Typed while the create was on its way', createdAt: at, updatedAt: at });
    assert.deepEqual(control.dump()[`${TASKS}/${id}`], stored);
    assert.deepEqual(taskOf(store, id), { id, ...stored });
    assert.deepEqual(errors, []);
  });

  test('rule 6: an unknown rejection code is treated as unavailable', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: ONBOARDED });
    control.failNext('something_new');
    const id = store.addTask({ title: 'Buy milk' });
    await clock.advance(5000);
    assert.deepEqual(writesOn(control, `${TASKS}/${id}`).map((write) => write.code), ['something_new', null]);
    control.failNext('something_new', 2);
    store.updateTask(id, { title: 'Twice' });
    await clock.advance(5000);
    assert.deepEqual(errors.map(({ code }) => code), ['unavailable']);
  });

  test('rule 7: quota_exceeded is reported, sets problem full, and is not retried', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body() } });
    control.failNext('quota_exceeded');
    const id = store.addTask({ title: 'One too many' });
    await clock.advance(LATENCY);
    assert.deepEqual(errors.map(({ op, id: failed, code }) => ({ op, id: failed, code })), [{ op: 'addTask', id, code: 'quota_exceeded' }]);
    assert.equal(store.getState().problem, 'full');
    assert.equal(store.getState().mode, 'account');
    assert.deepEqual(ids(store), ['a'], 'the state is what the server holds');
    await clock.advance(60_000);
    assert.equal(control.writes.length, 1);
    assert.equal(store.getState().problem, 'full');

    store.removeTask('a');
    await clock.advance(LATENCY);
    assert.equal(store.getState().problem, null, 'a write that succeeds shows there is room again');
  });

  for (const canWrite of [null, true]) {
    test(`rule 8: can(data.write) ${canWrite}, first write refused: browser mode with view-only, keeping everything the person typed`, async (t) => {
      const storage = createStorage();
      const { store, control, clock, errors } = await loaded(t, { host: { canWrite }, storage });
      assert.equal(store.getState().mode, 'account');
      assert.equal(store.getState().samplePreview, true);
      control.refuseWrites('invalid_argument');
      const listId = store.addList({ name: 'Home' });
      const id = store.addTask({ title: 'Typed by a viewer', listId });
      store.updateTask('sample-1', { done: true });
      await clock.advance(LATENCY);

      const state = store.getState();
      assert.deepEqual([state.phase, state.mode, state.problem, state.confirmed, state.leftovers], ['ready', 'browser', 'view-only', true, 0]);
      assert.deepEqual(ids(store), [...STARTER_IDS, id].sort());
      assert.equal(taskOf(store, id).title, 'Typed by a viewer');
      assert.equal(taskOf(store, 'sample-1').done, true);
      assert.deepEqual(state.lists.map((list) => list.name), ['Home']);
      assert.deepEqual(errors, [], 'nothing was lost, so nothing is reported as unsaved');
      assert.equal(state.saving, true);

      await clock.advance(150);
      assert.equal(store.getState().saving, false);
      assert.equal(saved(storage).onboarded, true);
      assert.deepEqual(Object.keys(saved(storage).tasks).sort(), [...STARTER_IDS, id].sort());
      assert.equal(saved(storage).tasks[id].listId, listId);
      assert.deepEqual(Object.values(saved(storage).lists).map((list) => list.name), ['Home']);

      const attempts = control.writes.length;
      const later = store.addTask({ title: 'Typed afterwards' });
      store.removeTask('sample-2');
      await clock.advance(60_000);
      assert.equal(saved(storage).tasks[later].title, 'Typed afterwards');
      assert.equal('sample-2' in saved(storage).tasks, false);
      assert.equal(control.writes.length, attempts, 'the account store is left alone from then on');
      assert.deepEqual(Object.values(control.subscriptions).map((counts) => counts.active), [0, 0, 0]);
      assert.deepEqual(control.dump(), {});
      assert.equal(store.getState().mode, 'browser');
      assert.equal(store.getState().problem, 'view-only');
    });
  }

  test('rule 8: the switch keeps tasks an earlier visit left in this browser', async (t) => {
    const storage = createStorage({
      [KEY]: blob({ tasks: { old: body({ title: 'Left here last time', listId: 'bl' }) }, lists: { bl: listBodyOf({ name: 'Errands' }) } }),
    });
    const { store, control, clock } = await loaded(t, { host: { canWrite: null }, docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'In the account' }) }, storage });
    assert.equal(store.getState().leftovers, 1);
    control.refuseWrites('invalid_argument');
    const id = store.addTask({ title: 'Typed now' });
    await clock.advance(LATENCY + 150);
    assert.equal(store.getState().mode, 'browser');
    assert.equal(store.getState().leftovers, 0);
    assert.deepEqual(titles(store), ['In the account', 'Left here last time', 'Typed now']);
    assert.deepEqual(Object.keys(saved(storage).tasks).sort(), ['a', id, 'old'].sort());
    assert.deepEqual(Object.keys(saved(storage).lists), ['bl']);
  });

  test('rule 8: of two versions of one task the switch keeps the later one, and a task removed just before stays removed', async (t) => {
    const storage = createStorage({
      [KEY]: blob({
        tasks: {
          a: body({ title: 'Ticked off here last time', done: true, doneAt: 5000, updatedAt: 5000 }),
          b: body({ title: 'An older copy', updatedAt: 500 }),
          c: body({ title: 'Removed a moment ago' }),
        },
      }),
    });
    const docs = {
      ...ONBOARDED,
      [`${TASKS}/a`]: body({ title: 'As the account has it' }),
      [`${TASKS}/b`]: body({ title: 'Changed since on another device', updatedAt: 9000 }),
      [`${TASKS}/c`]: body({ title: 'Removed a moment ago' }),
    };
    const { store, control, clock, errors } = await loaded(t, { host: { canWrite: null }, docs, storage });
    control.refuseWrites('invalid_argument');
    const id = store.addTask({ title: 'Typed now' });
    store.removeTask('c');
    await clock.advance(LATENCY + 150);
    assert.equal(store.getState().mode, 'browser');
    assert.deepEqual(titles(store), ['Changed since on another device', 'Ticked off here last time', 'Typed now']);
    assert.equal(taskOf(store, 'a').done, true);
    assert.deepEqual(errors, [], 'nothing was lost, so nothing is reported');
    assert.deepEqual(Object.keys(saved(storage).tasks).sort(), ['a', 'b', id].sort());
    assert.equal(saved(storage).tasks.a.title, 'Ticked off here last time');
  });

  test('rule 8: an import cut short by the switch leaves every leftover task in this browser exactly once', async (t) => {
    const storage = createStorage({
      [KEY]: blob({
        tasks: {
          a: body({ title: 'Changed here last time', updatedAt: 5000 }),
          b: body({ title: 'The same in both' }),
          x: body({ title: 'Left here last time', listId: 'bl' }),
        },
        lists: { bl: listBodyOf({ name: 'Errands' }) },
      }),
    });
    const docs = { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'As the account has it' }), [`${TASKS}/b`]: body({ title: 'The same in both' }) };
    const { store, control, clock } = await loaded(t, { host: { canWrite: null }, docs, storage });
    assert.equal(store.getState().leftovers, 3);
    control.refuseWrites('invalid_argument');
    const importing = store.importLeftovers();
    await clock.advance(LATENCY + 150);
    await importing;
    const state = store.getState();
    assert.deepEqual([state.mode, state.problem, state.leftovers], ['browser', 'view-only', 0]);
    assert.deepEqual(titles(store), ['Changed here last time', 'Left here last time', 'The same in both']);
    assert.deepEqual(ids(store), ['a', 'b', 'x']);
    assert.deepEqual(state.lists.map((list) => [list.id, list.name]), [['bl', 'Errands']]);
    assert.equal(taskOf(store, 'x').listId, 'bl');
    assert.deepEqual(Object.keys(saved(storage).tasks).sort(), ['a', 'b', 'x']);
    assert.deepEqual(Object.keys(saved(storage).lists), ['bl']);
    assert.deepEqual(control.dump(), docs);
  });

  test('rule 8: an imported copy the person changed before the refusal arrived stands for its original', async (t) => {
    const storage = createStorage({ [KEY]: blob({ tasks: { x: body({ title: 'Left here last time' }), y: body({ title: 'Also left here' }) } }) });
    const { store, control, clock, errors } = await loaded(t, { host: { canWrite: null }, docs: ONBOARDED, storage });
    control.refuseWrites('invalid_argument');
    const importing = store.importLeftovers();
    store.updateTask('x', { title: 'Renamed while the import was on its way' });
    store.removeTask('y');
    await clock.advance(LATENCY + 150);
    await importing;
    assert.equal(store.getState().mode, 'browser');
    assert.deepEqual(titles(store), ['Renamed while the import was on its way']);
    assert.deepEqual(errors, []);
    assert.deepEqual(Object.keys(saved(storage).tasks), ['x']);
    assert.equal(saved(storage).tasks.x.title, 'Renamed while the import was on its way');
  });

  test('rule 8: when this browser\'s storage cannot be used either, what the person typed stays in memory and the problem is blocked', async (t) => {
    const storage = createStorage();
    storage.failReads = true;
    for (const unusable of [undefined, storage]) {
      const { store, control, clock } = await loaded(t, { host: { canWrite: null }, docs: ONBOARDED, storage: unusable });
      assert.equal(store.getState().mode, 'account');
      control.refuseWrites('invalid_argument');
      const id = store.addTask({ title: 'Typed by a viewer' });
      await clock.advance(60_000);
      assert.deepEqual([store.getState().mode, store.getState().problem], ['memory', 'blocked']);
      assert.equal(taskOf(store, id).title, 'Typed by a viewer');
      assert.equal(storage.writes.length, 0);
    }
  });

  test('rule 8: a set refused after a write has succeeded is reported, not taken as view-only', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: ONBOARDED });
    const first = store.addTask({ title: 'Saved' });
    await clock.advance(LATENCY);
    control.failNext('invalid_argument');
    const second = store.addTask({ title: 'Refused' });
    await clock.advance(LATENCY);
    assert.equal(store.getState().mode, 'account');
    assert.equal(store.getState().problem, null);
    assert.deepEqual(errors.map(({ op, id, code }) => ({ op, id, code })), [{ op: 'addTask', id: second, code: 'invalid_argument' }]);
    assert.deepEqual(ids(store), [first]);
  });

  for (const code of ['revoked', 'not_granted', 'capability_disabled', 'capability_removed']) {
    test(`rule 9: ${code} on a write: problem lost, what is shown stays, and mutations become no-ops that emit an error`, async (t) => {
      const storage = createStorage();
      const { store, control, clock, errors } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Server' }) }, storage });
      control.failNext(code);
      const id = store.addTask({ title: 'Typed just before' });
      store.updateTask('a', { title: 'Also typed' });
      await clock.advance(LATENCY);
      let state = store.getState();
      assert.deepEqual([state.phase, state.mode, state.problem, state.saving], ['ready', 'account', 'lost', false]);
      assert.deepEqual(titles(store), ['Also typed', 'Typed just before'], 'the store keeps showing what it has');
      assert.deepEqual(errors.map((error) => [error.op, error.id, error.code]).sort(), [['addTask', id, code], ['updateTask', 'a', code]].sort());

      errors.length = 0;
      assert.equal(store.addTask({ title: 'After the loss' }), null);
      assert.equal(store.removeTask('a'), null);
      store.updateTask('a', { done: true });
      assert.equal(store.addList({ name: 'Work' }), null);
      assert.deepEqual(errors.map((error) => [error.op, error.id, error.code]), [
        ['addTask', null, 'lost'],
        ['removeTask', 'a', 'lost'],
        ['updateTask', 'a', 'lost'],
        ['addList', null, 'lost'],
      ]);
      assert.equal(store.getState(), state);
      await store.flush();

      const attempts = control.writes.length;
      await clock.advance(60_000);
      state = store.getState();
      assert.deepEqual([state.mode, state.problem], ['account', 'lost'], 'never switches back end');
      assert.equal(control.writes.length, attempts);
      assert.equal(storage.writes.length, 0);
    });
  }

  test('rule 9: a terminal error on a listener: problem lost, and no re-subscription', async (t) => {
    for (const code of ['unavailable', 'revoked', 'resource_exhausted', 'invalid_argument']) {
      const { store, control, clock, errors } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Shown' }) } });
      control.listenerError(code);
      assert.equal(store.getState().problem, 'lost', code);
      assert.deepEqual(titles(store), ['Shown']);
      assert.equal(store.addTask({ title: 'After the loss' }), null);
      assert.deepEqual(errors.map((error) => error.code), ['lost']);
      await clock.advance(60_000);
      assert.deepEqual(subscribed(control), { [META]: 1, [TASKS]: 1, [LISTS]: 1 });
      assert.equal(control.writes.length, 0);
    }
  });

  test('rule 9: a listener that fails before any snapshot: problem lost while still loading; access revoked before the page subscribed too', async (t) => {
    const early = hosted(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body() } });
    await early.clock.advance(1);
    early.control.listenerError('unavailable');
    await early.clock.advance(60_000);
    assert.deepEqual([early.store.getState().phase, early.store.getState().mode, early.store.getState().problem], ['loading', 'account', 'lost']);
    assert.deepEqual(early.store.getState().tasks, []);
    assert.equal(early.clock.pending(), 0, 'the 10 s timer is cancelled');

    const revoked = hosted(t, { start: false });
    revoked.control.listenerError('revoked');
    revoked.store.start();
    await revoked.clock.advance(60_000);
    assert.equal(revoked.store.getState().problem, 'lost');
    assert.equal(revoked.store.getState().samplePreview, false);
    assert.equal(revoked.store.addTask({ title: 'After the loss' }), null);
    assert.equal(revoked.control.writes.length, 0);
  });

  test('rule 10: one 10 s timer starts with start(), before claude.use resolves; a host that never answers is slow and still connecting', async (t) => {
    const { store, clock } = hosted(t, { host: { hang: true } });
    assert.equal(clock.pending(), 1, 'the only timer is the store\'s own');
    await clock.advance(9999);
    assert.equal(store.getState().problem, null);
    await clock.advance(1);
    const state = store.getState();
    assert.deepEqual([state.phase, state.mode, state.problem], ['connecting', null, 'slow']);
    assert.equal(store.addTask({ title: 'Too early' }), null);
    await clock.advance(600_000);
    assert.equal(store.getState(), state);
    assert.equal(clock.pending(), 0, 'nothing is retried or reloaded');
  });

  test('rule 10: a host that answers after 30 s: slow at 10 s while connecting, cleared by the first confirmed tasks snapshot', async (t) => {
    const { store, control, clock } = hosted(t, { host: { useDelay: 30_000 }, docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Worth the wait' }) } });
    await clock.advance(10_000);
    assert.deepEqual([store.getState().phase, store.getState().problem], ['connecting', 'slow']);
    await clock.advance(20_000);
    assert.deepEqual([store.getState().phase, store.getState().mode, store.getState().problem], ['loading', 'account', 'slow']);
    await clock.advance(LATENCY);
    assert.deepEqual([store.getState().phase, store.getState().confirmed, store.getState().problem], ['ready', true, null]);
    assert.deepEqual(titles(store), ['Worth the wait']);
    assert.deepEqual(subscribed(control), { [META]: 1, [TASKS]: 1, [LISTS]: 1 });
  });

  test('rule 10: slow while only cached answers have come, whatever the phase; a confirmed tasks snapshot clears it', async (t) => {
    const { store, control, clock } = hosted(t, { cacheFirst: true, docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Cached' }) } });
    await clock.advance(9999);
    assert.deepEqual([store.getState().phase, store.getState().problem], ['ready', null]);
    await clock.advance(1);
    assert.deepEqual([store.getState().phase, store.getState().problem], ['ready', 'slow']);
    assert.deepEqual(titles(store), ['Cached']);
    control.goOnline();
    await clock.advance(LATENCY);
    assert.equal(store.getState().problem, null);
    assert.equal(store.getState().confirmed, true);
  });

  test('rule 10: an answer in time cancels the timer', async (t) => {
    const { store, clock } = await loaded(t, { docs: ONBOARDED });
    assert.equal(clock.pending(), 0);
    await clock.advance(60_000);
    assert.equal(store.getState().problem, null);
  });

  test('rule 10: falling back to the browser, or a listener error, replaces slow with its own problem', async (t) => {
    const unreachable = hosted(t, { host: { useDelay: 30_000, db: false } });
    await unreachable.clock.advance(10_000);
    assert.equal(unreachable.store.getState().problem, 'slow');
    await unreachable.clock.advance(20_000);
    assert.deepEqual([unreachable.store.getState().mode, unreachable.store.getState().problem], ['browser', 'unreachable']);

    const plain = hosted(t, { host: { useDelay: 30_000, db: false }, storage: createStorage({ [KEY]: blob() }) });
    await plain.clock.advance(5000);
    await plain.clock.advance(25_000);
    await plain.clock.advance(60_000);
    assert.equal(plain.store.getState().problem, 'unreachable', 'the cancelled timer does not fire later');

    const ended = hosted(t, { cacheFirst: true, docs: ONBOARDED });
    await ended.clock.advance(10_000);
    assert.equal(ended.store.getState().problem, 'slow');
    ended.control.listenerError('unavailable');
    assert.equal(ended.store.getState().problem, 'lost');
    assert.equal(ended.clock.pending(), 0);
  });
});

/** A gate on what the host tells the listener on one path: hold() keeps its answers back until release(). */
function gateAnswers(claude, gated) {
  const held = [];
  let holding = false;
  const gate = (ref) => ({
    ...ref,
    onSnapshot: (next, error) => ref.onSnapshot((snapshot) => (holding ? held.push(() => next(snapshot)) : next(snapshot)), error),
  });
  const use = claude.use;
  claude.use = (name) => use.call(claude, name).then((namespace) => {
    if (name !== 'db') return namespace;
    const doc = (path) => {
      const ref = namespace.doc(path);
      const collection = (child) => {
        const inner = ref.collection(child);
        return inner.path === gated ? gate(inner) : inner;
      };
      return { ...(path === gated ? gate(ref) : ref), collection };
    };
    return { ...namespace, doc };
  });
  return {
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      for (const deliver of held.splice(0)) deliver();
    },
  };
}

describe('account back end: starter tasks', () => {
  test('rule 4: an empty store that was never onboarded shows the preview, and nothing is stored at load', async (t) => {
    const { store, control, clock } = await loaded(t);
    const state = store.getState();
    assert.equal(state.samplePreview, true);
    assert.deepEqual(state.tasks, sampleTasks({ today: TODAY, tomorrow: TOMORROW, now: NOW + LATENCY }));
    assert.equal(state.confirmed, true);
    assert.equal(state.saving, false);
    await clock.advance(60_000);
    await store.flush();
    assert.equal(control.writes.length, 0);
    assert.deepEqual(control.dump(), {});
    assert.equal(store.getState(), state);
  });

  test('rule 4: a cached answer is never proof of an empty store: no preview until the server has answered', async (t) => {
    const { store, control, clock } = hosted(t, { cacheFirst: true });
    assert.equal(store.getState().samplePreview, false, 'a missing answer is no proof either');
    await clock.advance(60_000);
    assert.equal(store.getState().phase, 'ready');
    assert.equal(store.getState().samplePreview, false);
    assert.deepEqual(store.getState().tasks, []);
    control.goOnline();
    await clock.advance(LATENCY);
    assert.equal(store.getState().samplePreview, true);
    assert.deepEqual(ids(store), STARTER_IDS);
    assert.equal(control.writes.length, 0);
  });

  test('rule 4: a missing answer is never proof either: no preview until the meta document has answered too', async (t) => {
    for (const [meta, preview] of [[undefined, true], [{ schema: 1, onboarded: true }, false]]) {
      const { store, claude, control, clock } = hosted(t, { start: false, docs: meta ? { [META]: meta } : {} });
      const gate = gateAnswers(claude, META);
      gate.hold();
      store.start();
      await clock.advance(60_000);
      assert.equal(store.getState().phase, 'ready', 'the tasks have answered, confirmed and empty');
      assert.equal(store.getState().confirmed, false);
      assert.equal(store.getState().samplePreview, false);
      assert.deepEqual(store.getState().tasks, []);
      gate.release();
      assert.equal(store.getState().confirmed, true);
      assert.equal(store.getState().samplePreview, preview);
      assert.equal(control.writes.length, 0);
    }
  });

  test('rule 4: a cached empty tasks answer is no proof, even once the meta document has answered from the server', async (t) => {
    const { store, claude, control, clock } = hosted(t, { start: false, cacheFirst: true });
    const gate = gateAnswers(claude, TASKS);
    store.start();
    await clock.advance(LATENCY);
    control.remoteSet(`${TASKS}/a`, body({ title: 'On the server all along' }));
    gate.hold();
    control.goOnline();
    await clock.advance(60_000);
    assert.equal(store.getState().samplePreview, false, 'meta is confirmed, tasks are still only the cached, empty answer');
    assert.deepEqual(store.getState().tasks, []);
    gate.release();
    assert.equal(store.getState().samplePreview, false);
    assert.deepEqual(titles(store), ['On the server all along']);
    assert.equal(control.writes.length, 0);
  });

  test('rule 4: a cached answer that comes after a confirmed one is no proof either', async (t) => {
    for (const stale of ['tasks', 'meta']) {
      const { store, claude, control, clock } = hosted(t, { start: false, docs: { [`${TASKS}/a`]: body() } });
      const meta = gateAnswers(claude, META);
      store.start();
      await clock.advance(2 * LATENCY);
      assert.equal(store.getState().confirmed, true);
      if (stale === 'tasks') {
        // The meta document's confirmed answer stands; the tasks were last heard of from a cache that holds none.
        meta.hold();
        control.cacheFirst();
        control.remoteDelete(`${TASKS}/a`);
        control.cacheFirst();
      } else {
        // The tasks are confirmed to be none; the meta document was last heard of from the cache.
        control.cacheFirst();
        control.remoteDelete(`${TASKS}/a`);
        meta.hold();
        control.goOnline();
        await clock.advance(LATENCY);
      }
      assert.deepEqual(store.getState().tasks, []);
      assert.equal(store.getState().samplePreview, false, `the ${stale} answer on show is a cached one`);
      assert.equal(control.writes.length, 0);
    }
  });

  test('rule 4: an account whose only task documents cannot be read is not an empty store', async (t) => {
    const unreadable = { notes: 'from a newer version' };
    const { store, control, clock } = await loaded(t, { docs: { [`${TASKS}/newer`]: unreadable } });
    assert.equal(store.getState().confirmed, true);
    assert.deepEqual(store.getState().tasks, []);
    assert.equal(store.getState().samplePreview, false);
    const id = store.addTask({ title: 'Mine' });
    await clock.advance(60_000);
    assert.deepEqual(Object.keys(control.dump()).sort(), [`${TASKS}/${id}`, `${TASKS}/newer`].sort(), 'no starter tasks were stored');
    assert.deepEqual(control.dump()[`${TASKS}/newer`], unreadable);
  });

  test('no preview when the starter tasks were dealt with, or when the store holds tasks', async (t) => {
    const dealtWith = await loaded(t, { docs: ONBOARDED });
    assert.equal(dealtWith.store.getState().samplePreview, false);
    assert.deepEqual(dealtWith.store.getState().tasks, []);
    const inUse = await loaded(t, { docs: { [`${TASKS}/a`]: body({ title: 'Mine' }) } });
    assert.equal(inUse.store.getState().samplePreview, false);
    assert.deepEqual(titles(inUse.store), ['Mine']);
  });

  test('the first mutation stores all starter tasks and records onboarded, then applies itself', async (t) => {
    const { store, control, clock } = await loaded(t);
    const shown = store.getState().tasks;
    const id = store.addTask({ title: 'Buy milk' });
    store.updateTask('sample-1', { done: true });
    assert.equal(store.getState().samplePreview, false);
    assert.equal(store.getState().saving, true);
    await clock.advance(60_000);
    const stored = control.dump();
    assert.deepEqual(stored[META], { schema: 1, onboarded: true });
    for (const starter of shown) {
      const { id: starterId, ...starterBody } = starter;
      if (starterId !== 'sample-1') assert.deepEqual(stored[`${TASKS}/${starterId}`], starterBody, starterId);
    }
    assert.equal(stored[`${TASKS}/sample-1`].done, true);
    assert.equal(stored[`${TASKS}/sample-1`].sample, true);
    assert.equal(stored[`${TASKS}/${id}`].title, 'Buy milk');
    assert.equal(Object.keys(stored).length, 8);
    assert.deepEqual(control.writes.map((write) => write.op).sort(), [...Array(8).fill('set'), 'update'].sort());
    assert.equal(store.getState().saving, false);
    assert.deepEqual(ids(store), [...STARTER_IDS, id].sort());
  });

  test('removing a starter task as the first mutation stores the others and never writes the removed one', async (t) => {
    const { store, control, clock } = await loaded(t);
    assert.equal(store.removeTask('sample-2').id, 'sample-2');
    await clock.advance(60_000);
    assert.equal(writesOn(control, `${TASKS}/sample-2`).length, 0);
    assert.deepEqual(Object.keys(control.dump()).sort(), [META, ...STARTER_IDS.filter((id) => id !== 'sample-2').map((id) => `${TASKS}/${id}`)].sort());
  });

  test('removeSamples and dismissSamples during the preview store only that the starter tasks were dealt with', async (t) => {
    for (const end of ['removeSamples', 'dismissSamples']) {
      const { store, control, clock } = await loaded(t);
      const removed = store[end]();
      if (end === 'removeSamples') assert.deepEqual(removed.map((task) => task.id), STARTER_IDS);
      assert.equal(store.getState().samplePreview, false);
      assert.deepEqual(store.getState().tasks, []);
      await clock.advance(60_000);
      assert.deepEqual(control.dump(), { [META]: { schema: 1, onboarded: true } });
      assert.deepEqual(control.writes.map((write) => [write.op, write.path]), [['set', META]]);
      assert.equal(store.getState().samplePreview, false, 'and the preview does not come back');
      assert.deepEqual(store.getState().tasks, []);
    }
  });

  test('the preview ends by itself when tasks arrive from another device', async (t) => {
    const { store, control, clock } = await loaded(t);
    assert.equal(store.getState().samplePreview, true);
    control.remoteSet(`${TASKS}/a`, body({ title: 'Added on my phone' }));
    assert.equal(store.getState().samplePreview, false);
    assert.deepEqual(store.getState().tasks, [{ id: 'a', ...body({ title: 'Added on my phone' }) }]);
    await clock.advance(60_000);
    assert.equal(control.writes.length, 0);
  });

  test('the preview ends by itself when another device records that the starter tasks were dealt with', async (t) => {
    const { store, control, clock } = await loaded(t);
    control.remoteSet(META, { schema: 1, onboarded: true });
    assert.equal(store.getState().samplePreview, false);
    assert.deepEqual(store.getState().tasks, []);
    await clock.advance(60_000);
    assert.equal(control.writes.length, 0);
  });
});

describe('account back end: what the interface sees', () => {
  test('a document with a pending local change shows the local version; once it settles, the latest snapshot\'s', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Old' }), [`${TASKS}/b`]: body({ title: 'Other' }) } });
    const at = clock.now();
    const other = taskOf(store, 'b');
    store.updateTask('a', { title: 'Mine' });
    const mine = taskOf(store, 'a');
    assert.equal(mine.title, 'Mine');
    assert.equal(store.getState().saving, true);
    control.remoteSet(`${TASKS}/a`, body({ title: 'Old', notes: 'Added on another device' }));
    assert.equal(taskOf(store, 'a'), mine, 'the local version stays while its write is pending');
    assert.equal(taskOf(store, 'b'), other, 'an unchanged task keeps its identity through snapshots');
    await clock.advance(LATENCY);
    assert.equal(store.getState().saving, false);
    assert.deepEqual(taskOf(store, 'a'), { id: 'a', ...body({ title: 'Mine', notes: 'Added on another device', updatedAt: at }) });
    assert.equal(taskOf(store, 'b'), other);
  });

  test('a task keeps its identity when its own write is confirmed', async (t) => {
    const { store, clock } = await loaded(t, { docs: ONBOARDED });
    const id = store.addTask({ title: 'Buy milk' });
    const pending = taskOf(store, id);
    const states = [];
    store.subscribe((state) => states.push(state));
    await clock.advance(LATENCY);
    assert.equal(taskOf(store, id), pending);
    assert.deepEqual(states.map((state) => state.saving), [false], 'one notification: only saving changed');
  });

  test('saving is true while any write is queued, in flight or waiting to be retried, and flush() resolves when none is', async (t) => {
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body() } });
    await store.flush();
    control.failNext('unavailable');
    store.updateTask('a', { title: 'One' });
    store.updateTask('a', { notes: 'Two' });
    let flushed = false;
    store.flush().then(() => {
      flushed = true;
    });
    await clock.advance(LATENCY + 750 + LATENCY - 1);
    assert.equal(store.getState().saving, true);
    assert.equal(flushed, false);
    await clock.advance(1);
    assert.equal(store.getState().saving, false);
    assert.equal(flushed, true);
    assert.deepEqual(control.dump()[`${TASKS}/a`], body({ title: 'One', notes: 'Two', updatedAt: NOW + 2 * LATENCY }));
  });

  test('while the store answers only from cache, a change stays shown and unsaved, and is saved when the server answers', async (t) => {
    const { store, control, clock, errors } = await loaded(t, { docs: ONBOARDED });
    control.cacheFirst();
    const id = store.addTask({ title: 'Typed offline' });
    store.updateTask(id, { notes: 'and edited' });
    await clock.advance(600_000);
    assert.equal(taskOf(store, id).notes, 'and edited');
    assert.equal(store.getState().saving, true);
    assert.equal(control.writes.length, 1, 'the follow-up waits behind the write that has not been answered');
    assert.deepEqual(control.dump(), ONBOARDED);
    control.goOnline();
    await clock.advance(2 * LATENCY);
    assert.equal(store.getState().saving, false);
    assert.equal(control.dump()[`${TASKS}/${id}`].notes, 'and edited');
    assert.deepEqual(errors, []);
  });

  test('changes from another device show at once, and tasks they did not touch keep their identity', async (t) => {
    const { store, control } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'A' }), [`${TASKS}/b`]: body({ title: 'B' }) } });
    const a = taskOf(store, 'a');
    control.remoteSet(`${TASKS}/b`, body({ title: 'B2' }));
    control.remoteSet(`${TASKS}/c`, body({ title: 'C' }));
    control.remoteSet(`${LISTS}/l`, listBodyOf({ name: 'Shared' }));
    assert.deepEqual(titles(store), ['A', 'B2', 'C']);
    assert.equal(taskOf(store, 'a'), a);
    assert.deepEqual(store.getState().lists.map((list) => list.name), ['Shared']);
    control.remoteDelete(`${TASKS}/a`);
    assert.deepEqual(titles(store), ['B2', 'C']);
  });

  test('mutations work while loading, before the first snapshot', async (t) => {
    const { store, control, clock } = hosted(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Already there' }) } });
    await clock.advance(1);
    assert.equal(store.getState().phase, 'loading');
    const id = store.addTask({ title: 'Typed early' });
    assert.notEqual(id, null);
    await clock.advance(60_000);
    assert.deepEqual(titles(store), ['Already there', 'Typed early']);
    assert.equal(control.dump()[`${TASKS}/${id}`].title, 'Typed early');
  });

  test('destroy() unsubscribes from everything, cancels timers and stops notifying', async (t) => {
    const { store, control, clock } = hosted(t, { docs: { ...ONBOARDED, [`${TASKS}/a`]: body() } });
    await clock.advance(2 * LATENCY);
    const seen = [];
    store.subscribe((state) => seen.push(state));
    control.failNext('unavailable');
    store.updateTask('a', { title: 'Retry pending' });
    await clock.advance(LATENCY);
    seen.length = 0;
    store.destroy();
    assert.deepEqual(Object.values(control.subscriptions).map((counts) => counts.active), [0, 0, 0]);
    assert.equal(clock.pending(), 0);
    control.remoteSet(`${TASKS}/b`, body());
    await clock.advance(60_000);
    assert.equal(seen.length, 0);
    assert.equal(store.addTask({ title: 'After the end' }), null);
    await store.flush();

    const connecting = hosted(t, { host: { useDelay: 100 } });
    connecting.store.destroy();
    await connecting.clock.advance(60_000);
    assert.equal(connecting.store.getState().phase, 'connecting', 'a store destroyed while connecting never starts');
    assert.deepEqual(connecting.control.subscriptions, {});
  });
});

describe('account back end: leftovers', () => {
  const leftBehind = () => createStorage({
    [KEY]: blob({
      tasks: {
        a: body({ title: 'From the browser', notes: 'kept', due: TODAY, priority: 2, listId: 'bw', order: 7, createdAt: 500, updatedAt: 600 }),
        b: body({ title: 'In a new list', listId: 'bh', done: true, doneAt: 900 }),
        'sample-3': body({ title: 'A starter task', sample: true }),
      },
      lists: { bw: listBodyOf({ name: 'Work', color: 'red' }), bh: listBodyOf({ name: 'Home', color: 'green', order: 1 }) },
    }),
  });

  test('a fallback visit saves under the same key, and a later account visit counts its tasks without the sample flag', async (t) => {
    const storage = createStorage();
    const first = await loaded(t, { host: { db: false }, storage });
    first.store.addTask({ title: 'Typed while unreachable' });
    await first.store.flush();
    assert.equal(Object.keys(saved(storage).tasks).length, 7);

    const second = await loaded(t, { docs: ONBOARDED, storage });
    assert.equal(second.store.getState().mode, 'account');
    assert.equal(second.store.getState().leftovers, 1);
    assert.deepEqual(second.store.getState().tasks, [], 'leftovers are offered, not shown');
    await second.clock.advance(60_000);
    assert.equal(second.control.writes.length, 0);
    assert.equal(Object.keys(saved(storage).tasks).length, 7, 'and stay where they are until the person decides');
  });

  test('importLeftovers copies the tasks and the lists they use into the account, then clears the browser; it resolves when done', async (t) => {
    const storage = leftBehind();
    const { store, control, clock, errors } = await loaded(t, {
      docs: { ...ONBOARDED, [`${TASKS}/a`]: body({ title: 'Already in the account' }), [`${LISTS}/aw`]: listBodyOf({ name: 'work', color: 'blue' }) },
      storage,
    });
    assert.equal(store.getState().leftovers, 2);
    let done = false;
    const importing = store.importLeftovers().then(() => {
      done = true;
    });
    assert.deepEqual(titles(store), ['Already in the account', 'From the browser', 'In a new list'], 'shown at once');
    await drain();
    assert.equal(done, false, 'not done before the account has confirmed');
    assert.equal(storage.items.has(KEY), true);
    await clock.advance(LATENCY);
    await importing;

    assert.equal(store.getState().leftovers, 0);
    assert.equal(storage.items.has(KEY), false);
    assert.deepEqual(errors, []);
    const stored = control.dump();
    assert.equal(stored[`${TASKS}/a`].title, 'Already in the account', 'a taken id is not overwritten');
    const moved = store.getState().tasks.find((task) => task.title === 'From the browser');
    assert.notEqual(moved.id, 'a');
    assert.deepEqual(stored[`${TASKS}/${moved.id}`], body({ title: 'From the browser', notes: 'kept', due: TODAY, priority: 2, listId: 'aw', order: 7, createdAt: 500, updatedAt: 600 }));
    const home = store.getState().lists.find((list) => list.name === 'Home');
    assert.equal(stored[`${LISTS}/${home.id}`].color, 'green');
    assert.deepEqual(stored[`${TASKS}/b`], body({ title: 'In a new list', listId: home.id, done: true, doneAt: 900 }), 'a free id is kept');
    assert.equal(store.getState().lists.length, 2, 'the list with the same slug is reused');
    assert.equal(Object.keys(stored).filter((path) => path.startsWith(`${TASKS}/`)).length, 3, 'starter tasks are not imported');
  });

  test('importLeftovers does not copy a task the account already holds unchanged under the same id', async (t) => {
    // What a view-only visit leaves behind: its copy of the account's tasks, next to what was typed there.
    const kept = body({ title: 'Carried into the browser by an earlier switch', listId: 'l', updatedAt: 2000 });
    const storage = createStorage({
      [KEY]: blob({ tasks: { a: kept, x: body({ title: 'Typed in the browser' }) }, lists: { l: listBodyOf({ name: 'Home' }) } }),
    });
    const docs = { ...ONBOARDED, [`${TASKS}/a`]: kept, [`${LISTS}/l`]: listBodyOf({ name: 'Home' }) };
    const { store, control, clock, errors } = await loaded(t, { docs, storage });
    assert.equal(store.getState().leftovers, 2);
    const importing = store.importLeftovers();
    await clock.advance(LATENCY);
    await importing;
    assert.deepEqual(titles(store), ['Carried into the browser by an earlier switch', 'Typed in the browser']);
    assert.deepEqual(control.writes.map((write) => [write.op, write.path]), [['set', `${TASKS}/x`]]);
    assert.deepEqual(Object.keys(control.dump()).sort(), [META, `${LISTS}/l`, `${TASKS}/a`, `${TASKS}/x`].sort());
    assert.equal(store.getState().leftovers, 0);
    assert.equal(storage.items.has(KEY), false);
    assert.deepEqual(errors, []);
  });

  test('importLeftovers before the server has answered never reuses an id: it cannot know that the id is free', async (t) => {
    const storage = createStorage({ [KEY]: blob({ tasks: { a: body({ title: 'Stale copy in the browser' }) } }) });
    const { store, control, clock } = hosted(t, { cacheFirst: true, storage });
    control.seed(`${TASKS}/a`, body({ title: 'Newer, in the account' }));
    await clock.advance(2 * LATENCY);
    assert.equal(store.getState().phase, 'ready');
    assert.equal(store.getState().confirmed, false);
    const importing = store.importLeftovers();
    control.goOnline();
    await clock.advance(2 * LATENCY);
    await importing;
    assert.equal(control.dump()[`${TASKS}/a`].title, 'Newer, in the account');
    assert.deepEqual(titles(store), ['Newer, in the account', 'Stale copy in the browser']);
    assert.equal(storage.items.has(KEY), false);
  });

  test('importLeftovers after the page was cut off again never reuses an id: a cached answer does not show what the account holds', async (t) => {
    const storage = createStorage({ [KEY]: blob({ tasks: { a: body({ title: 'Stale copy in the browser' }) } }) });
    const { store, control, clock } = await loaded(t, { docs: ONBOARDED, storage });
    assert.equal(store.getState().confirmed, true);
    control.cacheFirst();
    control.remoteSet(`${TASKS}/a`, body({ title: 'Put there by another device meanwhile' }));
    const importing = store.importLeftovers();
    control.goOnline();
    await clock.advance(2 * LATENCY);
    await importing;
    assert.equal(control.dump()[`${TASKS}/a`].title, 'Put there by another device meanwhile');
    assert.deepEqual(titles(store), ['Put there by another device meanwhile', 'Stale copy in the browser']);
    assert.equal(storage.items.has(KEY), false);
  });

  test('importLeftovers never writes over a document it cannot read: that id is taken too', async (t) => {
    const unreadable = { notes: 'from a newer version' };
    const storage = createStorage({ [KEY]: blob({ tasks: { newer: body({ title: 'Left here last time' }) } }) });
    const { store, control, clock } = await loaded(t, { docs: { ...ONBOARDED, [`${TASKS}/newer`]: unreadable }, storage });
    const importing = store.importLeftovers();
    await clock.advance(LATENCY);
    await importing;
    assert.deepEqual(control.dump()[`${TASKS}/newer`], unreadable);
    assert.deepEqual(titles(store), ['Left here last time']);
    assert.notEqual(store.getState().tasks[0].id, 'newer');
    assert.equal(control.dump()[`${TASKS}/${store.getState().tasks[0].id}`].title, 'Left here last time');
    assert.equal(storage.items.has(KEY), false);
  });

  test('importLeftovers keeps in the browser what the account did not take', async (t) => {
    const storage = createStorage({ [KEY]: blob({ tasks: { x: body({ title: 'Refused' }), y: body({ title: 'Taken' }) } }) });
    const { store, control, clock, errors } = await loaded(t, { docs: ONBOARDED, storage });
    control.failNext('quota_exceeded');
    const importing = store.importLeftovers();
    await clock.advance(LATENCY);
    await importing;
    assert.deepEqual(errors.map(({ op, id, code }) => ({ op, id, code })), [{ op: 'importLeftovers', id: 'x', code: 'quota_exceeded' }]);
    assert.deepEqual(titles(store), ['Taken']);
    assert.equal(store.getState().leftovers, 1);
    assert.deepEqual(Object.keys(saved(storage).tasks), ['x']);
    assert.equal(control.dump()[`${TASKS}/y`].title, 'Taken');
  });

  test('discardLeftovers forgets the leftover tasks without touching the account', async (t) => {
    const storage = leftBehind();
    const { store, control, clock } = await loaded(t, { docs: ONBOARDED, storage });
    store.discardLeftovers();
    assert.equal(store.getState().leftovers, 0);
    assert.equal(storage.items.has(KEY), false);
    await store.importLeftovers();
    await clock.advance(60_000);
    assert.equal(control.writes.length, 0);
    assert.deepEqual(store.getState().tasks, []);
  });

  test('importLeftovers and discardLeftovers do nothing when there are no leftovers, or in browser mode', async (t) => {
    const none = await loaded(t, { docs: ONBOARDED, storage: createStorage({ [KEY]: blob({ tasks: { s: body({ sample: true }) } }) }) });
    assert.equal(none.store.getState().leftovers, 0);
    await none.store.importLeftovers();
    none.store.discardLeftovers();
    assert.equal(none.storage.items.has(KEY), true);
    assert.equal(none.control.writes.length, 0);

    const { store, storage } = returning({ tasks: { a: body({ title: 'Mine' }) } });
    await store.importLeftovers();
    store.discardLeftovers();
    assert.deepEqual(Object.keys(saved(storage).tasks), ['a']);
    assert.deepEqual(titles(store), ['Mine']);
  });
});
