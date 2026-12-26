// Timing, failure and volume: randomised scenarios against the store. Each scenario runs for many
// seeds; a seed fixes every choice (what the person does, how long the host takes, what fails,
// even the ids), so a failure names its seed and replays exactly:
//
//   CHAOS_SEED=17 node --test tests/unit/store.chaos.test.mjs
//
// After every scenario the same invariants are checked: no two writes to one document overlap,
// no path is subscribed to twice, the store agrees with what is stored once it is idle, nothing
// the person did vanishes unexplained, nothing is written that the person did not cause,
// mutations never throw, and a state object never changes after it was handed out.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import createFakeClaude from '../support/fake-claude.cjs';
import { createStore } from '../../app/js/store.js';
import { normalizeList, normalizeTask } from '../../app/js/model.js';

const NOW = 1_773_309_600_000; // 2026-03-12T10:00:00Z
const TODAY = '2026-03-12';
const KEY = 'todolist:v1';
const UNREADABLE_KEY = `${KEY}:unreadable`;
const UID = 'u_test';
const META = `data/users/${UID}/todo`;
const TASKS = `${META}/tasks`;
const LISTS = `${META}/lists`;
const ONBOARDED = { schema: 1, onboarded: true };
const LOST_CODES = ['revoked', 'not_granted', 'capability_disabled', 'capability_removed'];
const SEEDS = process.env.CHAOS_SEED
  ? [Number(process.env.CHAOS_SEED)]
  : Array.from({ length: Number(process.env.CHAOS_RUNS) || 100 }, (_, index) => index + 1);

const realSetImmediate = setImmediate;
const drain = () => new Promise((resolve) => realSetImmediate(resolve));

/** A small seeded generator (mulberry32): the only source of chance in this file. */
function createRandom(seed) {
  let a = Math.imul(seed, 0x9e3779b1) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (below) => Math.floor(next() * below),
    chance: (probability) => next() < probability,
    pick: (items) => items[Math.floor(next() * items.length)],
  };
}

// New ids come from the seed too, so the order of documents, and with it the order of writes,
// is the same on every run of a seed. (node --test gives each file its own process.)
let idSource = createRandom(0);
globalThis.crypto.getRandomValues = (bytes) => {
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = idSource.int(256);
  return bytes;
};

/** A clock the scenario moves by hand; the store and the host both run on it. */
function createClock() {
  let now = NOW;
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

/**
 * One scenario's surroundings: a generator, a clock, a browser storage that can be made to fail,
 * and (with `host`) a stand-in for the host page whose every answer takes its own random time.
 */
function createWorld(seed, { host = null, stored = null, storage = true } = {}) {
  const rng = createRandom(seed);
  idSource = createRandom(seed + 0x5bd1e995);
  const clock = createClock();
  const world = { seed, rng, clock, counter: 1, violations: [], pages: [], fake: null, storage: null, atRisk: null, flushing: false };
  if (host) {
    world.fake = createFakeClaude({
      latency: 5,
      ...host,
      setTimeout: (fn, ms) => clock.setTimeout(fn, ms > 0 ? Math.max(1, Math.round(ms * (0.2 + 6 * rng.next()))) : 0),
      clearTimeout: clock.clearTimeout,
    });
  }
  if (storage) {
    const items = new Map(stored === null ? [] : [[KEY, stored]]);
    world.storage = {
      items,
      writes: [],
      failRead: () => false,
      failWrite: () => false,
      getItem(key) {
        if (world.storage.failRead()) throw new Error('SecurityError: storage is disabled');
        return items.has(key) ? items.get(key) : null;
      },
      setItem(key, value) {
        if (world.storage.failWrite()) throw new Error('QuotaExceededError');
        if (key === KEY) {
          // A value the store could not read must have been copied aside before it is overwritten.
          if (world.atRisk !== null && items.get(UNREADABLE_KEY) !== world.atRisk) world.violations.push('an unreadable value was overwritten without a copy');
          world.atRisk = null;
        }
        world.storage.writes.push({ key, at: clock.now(), flushed: world.flushing });
        items.set(key, String(value));
      },
      removeItem(key) {
        if (world.storage.failWrite()) throw new Error('SecurityError: storage is disabled');
        items.delete(key);
      },
    };
  }
  return world;
}

function taskDoc(world, overrides = {}) {
  return {
    title: `t${world.counter++}`,
    notes: '',
    done: false,
    doneAt: null,
    due: null,
    priority: 0,
    listId: null,
    order: world.rng.int(21) - 10,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function listDoc(world, overrides = {}) {
  return { name: `L${world.counter++}`, color: 'gray', order: world.rng.int(5), createdAt: 1000, ...overrides };
}

/** Put a person's earlier work into the account: lists, tasks, and whether starter tasks were dealt with. */
function seedAccount(world, { tasks = world.rng.int(9), lists = world.rng.int(3), onboarded = world.rng.chance(0.8) } = {}) {
  const { control } = world.fake;
  const listIds = [];
  for (let index = 0; index < lists; index += 1) {
    listIds.push(`list${index}`);
    control.seed(`${LISTS}/list${index}`, listDoc(world));
  }
  for (let index = 0; index < tasks; index += 1) {
    const done = world.rng.chance(0.3);
    const listId = listIds.length > 0 && world.rng.chance(0.4) ? world.rng.pick(listIds) : null;
    control.seed(`${TASKS}/task${index}`, taskDoc(world, { done, doneAt: done ? 2000 : null, listId }));
  }
  if (onboarded) control.seed(META, ONBOARDED);
}

/** The account as a first visit finds it for some seeds, and as a returning person's for the others. */
function seedEither(world) {
  if (world.rng.chance(0.25)) seedAccount(world, { tasks: 0, lists: 0, onboarded: false });
  else seedAccount(world);
}

// ----------------------------------------------------------------- what a store is held to

/**
 * One store's own view of the host. It counts the store's subscriptions and logs its writes in
 * exact order, which the host's own log cannot do once two stores share one host.
 */
function spyOn(claude, log) {
  const listen = (ref, next, error) => {
    const counts = log.subscriptions[ref.path] ?? (log.subscriptions[ref.path] = { active: 0, total: 0 });
    counts.total += 1;
    counts.active += 1;
    const inside = (callback) => (value) => {
      log.inCallback += 1;
      try {
        callback(value);
      } finally {
        log.inCallback -= 1;
        // Every state an answer of the host leads to is looked at, not only the last of a burst.
        if (log.inCallback === 0) log.afterAnswer();
      }
    };
    const stop = ref.onSnapshot(inside(next), inside(error));
    let stopped = false;
    return () => {
      if (!stopped) counts.active -= 1;
      stopped = true;
      stop();
    };
  };
  const write = (op, path, start) => {
    log.tick += 1;
    const entry = { op, path, startedAt: log.tick, settledAt: null, code: null, fromListener: log.inCallback > 0, after: log.mutations, ended: log.ended };
    log.writes.push(entry);
    const promise = start();
    const settle = (code) => {
      log.tick += 1;
      entry.settledAt = log.tick;
      entry.code = code;
    };
    promise.then(() => settle(null), (reason) => settle(reason?.code ?? 'unknown'));
    return promise;
  };
  const wrapDoc = (ref) => ({
    ...ref,
    set: (data) => write('set', ref.path, () => ref.set(data)),
    update: (data) => write('update', ref.path, () => ref.update(data)),
    delete: () => write('delete', ref.path, () => ref.delete()),
    onSnapshot: (next, error) => listen(ref, next, error),
    collection: (child) => wrapCollection(ref.collection(child)),
  });
  const wrapCollection = (ref) => ({ ...ref, doc: (id) => wrapDoc(ref.doc(id)), onSnapshot: (next, error) => listen(ref, next, error) });
  return {
    use(name) {
      log.uses[name] = (log.uses[name] ?? 0) + 1;
      return claude.use(name).then((namespace) =>
        name === 'db' && namespace
          ? { ...namespace, doc: (path) => wrapDoc(namespace.doc(path)), collection: (path) => wrapCollection(namespace.collection(path)) }
          : namespace,
      );
    },
  };
}

const sameFields = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byId = (items) => [...items].map((item) => ({ ...item })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const shown = (page) => ({ tasks: byId(page.store.getState().tasks), lists: byId(page.store.getState().lists) });

/** A store in the world, with everything needed to judge it afterwards. */
function openPage(world, { start = true } = {}) {
  const log = { subscriptions: {}, writes: [], uses: {}, inCallback: 0, tick: 0, mutations: 0, ended: false, afterAnswer: () => {} };
  const page = {
    world,
    log,
    errors: [],
    notified: 0,
    seen: [],
    last: null,
    items: { tasks: new Map(), lists: new Map() },
    intent: { tasks: new Map(), lists: new Map() },
    touched: new Map(),
    bin: [],
    cleared: [],
    listBin: [],
    recordIntent: true,
  };
  page.store = createStore({
    claude: world.fake ? spyOn(world.fake.claude, log) : undefined,
    storage: world.storage ?? undefined,
    now: world.clock.now,
    today: () => TODAY,
    setTimeout: world.clock.setTimeout,
    clearTimeout: world.clock.clearTimeout,
    random: world.rng.next,
  });
  log.afterAnswer = () => observe(page);
  page.store.onError((error) => page.errors.push(error));
  page.store.subscribe(() => {
    page.notified += 1;
    observe(page);
  });
  world.pages.push(page);
  observe(page);
  if (start) page.store.start();
  observe(page);
  return page;
}

/**
 * Look at the state the store hands out now. It must be frozen all the way down, and a task or
 * list whose fields did not change since the last look must still be the very same object.
 * Never throws (it also runs inside the store's notifications): it files a violation instead.
 */
function observe(page) {
  const state = page.store.getState();
  if (state === page.last) return;
  const complain = (message) => page.world.violations.push(message);
  if (!Object.isFrozen(state) || !Object.isFrozen(state.tasks) || !Object.isFrozen(state.lists)) complain('a state object is not frozen');
  for (const kind of ['tasks', 'lists']) {
    const before = page.items[kind];
    const now = new Map();
    for (const item of state[kind]) {
      if (!Object.isFrozen(item)) complain(`${kind} ${item.id} is not frozen`);
      const old = before.get(item.id);
      if (old !== undefined && old !== item && sameFields(old, item)) complain(`${kind} ${item.id} did not change but is a new object`);
      if (now.has(item.id)) complain(`${kind} ${item.id} is in the state twice`);
      now.set(item.id, item);
    }
    page.items[kind] = now;
  }
  page.seen.push([state, JSON.stringify(state)]);
  page.last = state;
}

const observeAll = (world) => world.pages.forEach(observe);

/**
 * Call one mutation the way the interface would: it must not throw. What it changed is noted as
 * what the person now expects to find, and as the documents a write may follow from.
 */
function act(page, op, ...args) {
  const before = page.store.getState();
  page.log.mutations += 1;
  let result = null;
  try {
    result = page.store[op](...args);
  } catch (error) {
    page.world.violations.push(`${op} threw: ${error}`);
  }
  const after = page.store.getState();
  const stored = before.samplePreview && !after.samplePreview;
  const touch = (path) => {
    const entry = page.touched.get(path) ?? { first: page.log.mutations, count: 0 };
    entry.count += 1;
    page.touched.set(path, entry);
  };
  for (const [kind, root] of [['tasks', TASKS], ['lists', LISTS]]) {
    const old = new Map(before[kind].map((item) => [item.id, item]));
    for (const item of after[kind]) {
      if (old.get(item.id) !== item || stored) {
        if (page.recordIntent) page.intent[kind].set(item.id, item);
        touch(`${root}/${item.id}`);
      }
      old.delete(item.id);
    }
    for (const id of old.keys()) {
      if (page.recordIntent) page.intent[kind].set(id, null);
      touch(`${root}/${id}`);
    }
  }
  if (stored || op === 'removeSamples' || op === 'dismissSamples') touch(META);
  observe(page);
  return result;
}

const GARBAGE = [undefined, null, 0, '', 'nobody', [], {}, { title: null }, { id: {} }, [null], [{ id: 7 }], { list: null }, NaN];
const GARBLED = ['addTask', 'updateTask', 'reorder', 'removeTask', 'restoreTask', 'restoreTasks', 'addList', 'updateList', 'removeList', 'restoreList'];

function randomPatch(world, state) {
  const { rng } = world;
  const patch = {};
  for (let count = 1 + rng.int(3); count > 0; count -= 1) {
    const field = rng.int(7);
    if (field === 0) patch.title = rng.chance(0.1) ? '   ' : `t${world.counter++}`;
    else if (field === 1) patch.notes = rng.pick(['', 'a note', 'n'.repeat(60)]);
    else if (field === 2) patch.due = rng.pick([null, TODAY, '2026-04-01', 'not a date']);
    else if (field === 3) patch.priority = rng.int(5);
    else if (field === 4) patch.listId = state.lists.length > 0 && rng.chance(0.7) ? rng.pick(state.lists).id : null;
    else if (field === 5) patch.order = rng.int(41) - 20;
    else patch.done = rng.chance(0.6);
  }
  return patch;
}

/** One thing a person might do next, chosen by the seed from every mutation the store has. */
function randomMutation(page) {
  const { world } = page;
  const { rng } = world;
  const state = page.store.getState();
  const { tasks, lists } = state;
  const roll = rng.int(100);
  if (roll < 20 || tasks.length === 0) {
    const listId = lists.length > 0 && rng.chance(0.3) ? rng.pick(lists).id : undefined;
    act(page, 'addTask', { title: `t${world.counter++}`, listId, priority: rng.int(4), due: rng.chance(0.3) ? TODAY : undefined });
  } else if (roll < 48) {
    act(page, 'updateTask', rng.pick(tasks).id, randomPatch(world, state));
  } else if (roll < 54) {
    const moved = new Set([rng.pick(tasks), rng.pick(tasks), rng.pick(tasks)]);
    act(page, 'reorder', [...moved].map((task) => ({ id: task.id, order: rng.int(41) - 20 })));
  } else if (roll < 64) {
    const removed = act(page, 'removeTask', rng.pick(tasks).id);
    if (removed) page.bin.push(removed);
  } else if (roll < 70) {
    if (page.bin.length > 0) act(page, 'restoreTask', page.bin.splice(rng.int(page.bin.length), 1)[0]);
  } else if (roll < 73) {
    const cleared = act(page, 'clearCompleted');
    if (cleared && cleared.length > 0) page.cleared.push(cleared);
  } else if (roll < 76) {
    if (page.cleared.length > 0) act(page, 'restoreTasks', page.cleared.pop());
  } else if (roll < 82) {
    const name = lists.length > 0 && rng.chance(0.2) ? rng.pick(lists).name.toUpperCase() : `L${world.counter++}`;
    act(page, 'addList', { name, color: rng.pick(['red', 'blue', 'no such colour', undefined]) });
  } else if (roll < 87) {
    if (lists.length > 0) act(page, 'updateList', rng.pick(lists).id, rng.pick([{ name: `L${world.counter++}` }, { color: 'green' }, { order: rng.int(9) }, { name: '' }]));
  } else if (roll < 91) {
    const removed = lists.length > 0 ? act(page, 'removeList', rng.pick(lists).id) : null;
    if (removed) page.listBin.push(removed);
  } else if (roll < 93) {
    if (page.listBin.length > 0) act(page, 'restoreList', page.listBin.pop());
  } else if (roll < 95) {
    act(page, 'removeSamples');
  } else if (roll < 96) {
    act(page, 'dismissSamples');
  } else {
    act(page, rng.pick(GARBLED), rng.pick(GARBAGE), rng.pick(GARBAGE));
  }
}

/** Let some time pass: often none, sometimes longer than a retry. */
async function pass(world, choices = [0, 0, 1, 2, 5, 10, 30, 100, 400, 1500]) {
  await world.clock.advance(world.rng.pick(choices));
  observeAll(world);
}

/** flush() every store and give the host time to answer everything; every flush must resolve. */
async function quiesce(world, pages = world.pages) {
  const flushed = pages.map((page) => {
    const call = { done: false };
    world.flushing = true;
    page.store.flush().then(() => {
      call.done = true;
    });
    world.flushing = false;
    return call;
  });
  await world.clock.advance(5000);
  flushed.forEach((call, index) => assert.ok(call.done, `flush() of store ${index} did not resolve`));
  observeAll(world);
}

/** Invariants 1, 2, 5, 6 and 7, which hold for every store whatever happened to it. */
function assertSound(page) {
  assert.deepEqual(page.world.violations, []);
  const last = new Map();
  const succeeded = new Map();
  for (const write of page.log.writes) {
    const what = `${write.op} of ${write.path}`;
    assert.equal(write.fromListener, false, `${what} was started inside a listener callback`);
    assert.equal(write.ended, false, `${what} was started after the store had stopped`);
    const before = last.get(write.path);
    if (before) assert.ok(before.settledAt !== null && before.settledAt < write.startedAt, `two writes to ${write.path} overlap`);
    last.set(write.path, write);
    const cause = page.touched.get(write.path);
    assert.ok(cause && cause.first <= write.after, `${what} did not follow a change by the person`);
    if (write.settledAt !== null && write.code === null) succeeded.set(write.path, (succeeded.get(write.path) ?? 0) + 1);
  }
  for (const [path, count] of succeeded) {
    assert.ok(count <= page.touched.get(path).count, `${path} was written ${count} times for ${page.touched.get(path).count} changes`);
  }
  for (const [path, counts] of Object.entries(page.log.subscriptions)) assert.equal(counts.total, 1, `${path} was subscribed to ${counts.total} times`);
  for (const [name, count] of Object.entries(page.log.uses)) assert.equal(count, 1, `claude.use('${name}') was called ${count} times`);
  for (const [state, json] of page.seen) assert.equal(JSON.stringify(state), json, 'a state object changed after it was handed out');
}

/** What the account holds, read the way the store must read it. */
function heldByAccount(world) {
  const held = { tasks: [], lists: [], documents: 0, onboarded: false };
  for (const [path, body] of Object.entries(world.fake.control.dump())) {
    const id = path.slice(path.lastIndexOf('/') + 1);
    if (path === META) held.onboarded = body.onboarded === true;
    if (path.startsWith(`${TASKS}/`)) {
      held.documents += 1;
      const task = normalizeTask(id, body, 0);
      if (task) held.tasks.push(task);
    } else if (path.startsWith(`${LISTS}/`)) {
      const list = normalizeList(id, body, 0);
      if (list) held.lists.push(list);
    }
  }
  return { ...held, tasks: byId(held.tasks), lists: byId(held.lists) };
}

/** Invariant 3, account: an idle store shows exactly what the account holds, field for field. */
function assertAgreesWithAccount(page) {
  const state = page.store.getState();
  const held = heldByAccount(page.world);
  assert.equal(state.saving, false, 'still saving after flush()');
  assert.deepEqual(shown(page).lists, held.lists);
  if (state.samplePreview) {
    assert.deepEqual([held.documents, held.onboarded], [0, false], 'starter tasks are previewed over an account that is not empty and new');
  } else {
    assert.deepEqual(shown(page).tasks, held.tasks);
  }
}

/** What the browser key holds, read the way the store must read it. */
function heldByBrowser(world) {
  const raw = world.storage.items.get(KEY);
  const held = { tasks: [], lists: [], onboarded: false, present: raw !== undefined };
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    return held;
  }
  if (data === null || typeof data !== 'object' || data.schema !== 1) return held;
  held.onboarded = data.onboarded === true;
  for (const [id, body] of Object.entries(data.tasks ?? {})) {
    const task = normalizeTask(id, body, 0);
    if (task) held.tasks.push(task);
  }
  for (const [id, body] of Object.entries(data.lists ?? {})) {
    const list = normalizeList(id, body, 0);
    if (list) held.lists.push(list);
  }
  return { ...held, tasks: byId(held.tasks), lists: byId(held.lists) };
}

/** Invariant 3, browser: after flush() the key holds exactly what the store shows. */
function assertAgreesWithBrowser(page) {
  const state = page.store.getState();
  const held = heldByBrowser(page.world);
  if (state.samplePreview) {
    assert.deepEqual([held.tasks, held.onboarded], [[], false], 'starter tasks are previewed over saved data');
  } else {
    assert.deepEqual(shown(page), { tasks: held.tasks, lists: held.lists });
  }
}

/**
 * Invariant 4: whatever the person last did to a task or a list is what the store shows, unless
 * an error event named it (or, for starter tasks, named the record that they were dealt with).
 */
function assertNothingLost(page, { except = new Set() } = {}) {
  const state = page.store.getState();
  for (const kind of ['tasks', 'lists']) {
    const now = new Map(state[kind].map((item) => [item.id, item]));
    for (const [id, wanted] of page.intent[kind]) {
      if (except.has(id)) continue;
      const have = now.get(id) ?? null;
      if (sameFields(have, wanted)) continue;
      const explained = page.errors.some((error) => error.id === id || (error.id === null && id.startsWith('sample-')));
      assert.ok(explained, `${kind} ${id}: the person left ${JSON.stringify(wanted)}, the store shows ${JSON.stringify(have)}, and no error event says why`);
    }
  }
}

/** Run a scenario for every seed; a failure names the seed that replays it. */
function scenario(name, run) {
  test(name, async () => {
    for (const seed of SEEDS) {
      try {
        await run(seed);
      } catch (error) {
        throw new Error(`seed ${seed} (replay with CHAOS_SEED=${seed}): ${error.message}`, { cause: error });
      }
    }
  });
}

// ----------------------------------------------------------------- the account back end

describe('chaos: account back end', () => {
  scenario('long random sequences of every mutation, with random write latencies', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask', useDelay: seed % 5 === 0 ? 40 : 0 } });
    seedEither(world);
    const before = world.fake.control.dump();
    const page = openPage(world);
    await world.clock.advance(seed % 3 === 0 ? 0 : 300);
    assert.equal(page.log.writes.length, 0, 'a write at load');
    assert.deepEqual(world.fake.control.dump(), before);
    for (let step = 0; step < 80; step += 1) {
      if (world.rng.chance(0.7)) randomMutation(page);
      else await pass(world);
    }
    await quiesce(world);
    assertSound(page);
    assert.deepEqual(page.errors, []);
    assert.equal(page.store.getState().problem, null);
    assertAgreesWithAccount(page);
    assertNothingLost(page);
  });

  scenario('changes from another device arrive while local writes to the same and to other documents are pending', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' } });
    seedEither(world);
    const { control } = world.fake;
    const page = openPage(world);
    const remote = new Set();
    const junk = {};
    const elsewhere = () => {
      const { rng } = world;
      const stored = Object.keys(control.dump());
      // Aim at documents this page is writing right now as often as at any other.
      const busy = page.log.writes.filter((write) => write.settledAt === null && write.path !== META).map((write) => write.path);
      const tasks = stored.filter((path) => path.startsWith(`${TASKS}/`) && !(path in junk));
      const lists = stored.filter((path) => path.startsWith(`${LISTS}/`));
      const roll = rng.int(20);
      const targets = busy.length > 0 && (tasks.length === 0 || rng.chance(0.5)) ? busy : tasks;
      let path = null;
      if (roll < 7 && targets.length > 0) {
        path = rng.pick(targets);
        if (path.startsWith(`${TASKS}/`)) control.remoteSet(path, taskDoc(world, { updatedAt: world.clock.now(), done: rng.chance(0.3), doneAt: null }));
        else control.remoteSet(path, listDoc(world));
      } else if (roll < 12 && targets.length > 0) {
        path = rng.pick(targets);
        control.remoteDelete(path);
      } else if (roll < 16) {
        path = `${TASKS}/far${world.counter++}`;
        control.remoteSet(path, taskDoc(world));
      } else if (roll < 17) {
        path = `${LISTS}/farlist${world.counter++}`;
        control.remoteSet(path, listDoc(world));
      } else if (roll < 18 && lists.length > 0) {
        path = rng.pick(lists);
        control.remoteDelete(path);
      } else if (roll < 19) {
        // A document from a newer version of the app: unreadable here, and not ours to remove.
        path = `${TASKS}/junk${world.counter++}`;
        junk[path] = { notes: 'from a newer version', sub: { deep: [1, 2] } };
        control.remoteSet(path, junk[path]);
      } else {
        control.remoteSet(META, ONBOARDED);
      }
      if (path) remote.add(path.slice(path.lastIndexOf('/') + 1));
      observeAll(world);
    };
    for (let step = 0; step < 70; step += 1) {
      const roll = world.rng.int(10);
      if (roll < 5) randomMutation(page);
      else if (roll < 8) elsewhere();
      else await pass(world, [0, 1, 2, 5, 10, 30, 100]);
    }
    await quiesce(world);
    assertSound(page);
    // A change to a task that was deleted elsewhere is dropped. That is silent when the store has
    // seen the deletion; while its listener still shows an older answer, it is reported instead.
    assert.deepEqual(page.errors.filter((error) => error.code !== 'invalid_argument' || !remote.has(error.id)), []);
    assertAgreesWithAccount(page);
    assertNothingLost(page, { except: remote });
    for (const [path, body] of Object.entries(junk)) assert.deepEqual(control.dump()[path], body, 'an unreadable document was changed or removed');
  });

  scenario('unavailable once: every write is retried and saved, and nothing is reported', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' } });
    seedEither(world);
    const page = openPage(world);
    await world.clock.advance(200);
    // Never fail a write whose retry could meet a second failure: no new failure until every earlier one was retried.
    const retried = () => {
      const last = new Map(page.log.writes.map((write) => [write.path, write]));
      return [...last.values()].every((write) => write.code === null);
    };
    let waiting = false;
    let failures = 0;
    for (let step = 0; step < 60; step += 1) {
      const writes = page.log.writes.length;
      if (!waiting && retried() && world.rng.chance(0.3)) {
        world.fake.control.failNext('unavailable');
        waiting = true;
        failures += 1;
      }
      if (world.rng.chance(0.7)) randomMutation(page);
      else await pass(world);
      if (waiting && page.log.writes.length > writes) {
        // The failure has been handed to a write: see that write through to its second try.
        await world.clock.advance(1300);
        observeAll(world);
        waiting = false;
      }
    }
    if (waiting) act(page, 'addTask', { title: `t${world.counter++}` });
    await quiesce(world);
    assertSound(page);
    assert.deepEqual(page.errors, []);
    assert.equal(page.log.writes.filter((write) => write.code === 'unavailable').length, failures, 'every failure met a write');
    assert.equal(page.store.getState().problem, null);
    assertAgreesWithAccount(page);
    assertNothingLost(page);
  });

  scenario('unavailable twice, quota_exceeded and other refusals mid-queue: reported, and the state falls back to the server\'s', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' } });
    seedAccount(world, { tasks: 2 + world.rng.int(6), onboarded: true });
    const { control } = world.fake;
    const page = openPage(world);
    await world.clock.advance(200);
    let injected = 0;
    for (let step = 0; step < 50; step += 1) {
      const roll = world.rng.int(20);
      if (roll < 2) {
        const times = 1 + world.rng.int(3);
        control.failNext('unavailable', times);
        injected += times;
      } else if (roll < 3) {
        control.failNext(world.rng.pick(['quota_exceeded', 'resource_exhausted', 'transform_error', 'a code nobody knows']));
        injected += 1;
      } else if (roll < 14) randomMutation(page);
      else await pass(world);
    }
    // Use up the failures no write has met yet, so that what follows fails exactly as planned.
    while (page.log.writes.filter((write) => write.code !== null).length < injected) {
      act(page, 'addTask', { title: `t${world.counter++}` });
      await world.clock.advance(1500);
    }
    // One change that is certain to fail twice: its write, then its retry.
    await quiesce(world);
    const target = world.rng.pick(page.store.getState().tasks);
    const reported = page.errors.length;
    const attempts = page.log.writes.length;
    control.failNext('unavailable');
    act(page, 'updateTask', target.id, { title: `t${world.counter++}` });
    await world.clock.advance(250);
    assert.equal(page.store.getState().saving, true, 'waiting to try again');
    control.failNext('unavailable');
    await world.clock.advance(1300);
    assert.deepEqual(page.log.writes.slice(attempts).map((write) => [write.op, write.code]), [['update', 'unavailable'], ['update', 'unavailable']], 'tried twice, not a third time');
    assert.deepEqual(page.errors.slice(reported).map(({ op, id, code }) => [op, id, code]), [['updateTask', target.id, 'unavailable']]);
    assert.deepEqual(page.store.getState().tasks.find((task) => task.id === target.id), target, 'back to the server\'s version');

    // quota_exceeded: reported once, problem full until a later write succeeds.
    const quota = page.errors.length;
    control.failNext('quota_exceeded');
    const refused = act(page, 'addTask', { title: `t${world.counter++}` });
    await world.clock.advance(250);
    assert.deepEqual(page.errors.slice(quota).map(({ op, id, code }) => [op, id, code]), [['addTask', refused, 'quota_exceeded']]);
    assert.equal(page.store.getState().problem, 'full');
    act(page, 'updateTask', target.id, { notes: `n${world.counter++}` });
    await quiesce(world);
    assert.equal(page.store.getState().problem, null, 'a write that succeeds shows there is room again');

    assertSound(page);
    // Every write that failed for good is one error event; a failure whose second try succeeded is none.
    const retrying = new Set();
    let gaveUp = 0;
    for (const write of page.log.writes) {
      const passing = write.code !== null && !['quota_exceeded', 'resource_exhausted', 'transform_error', 'invalid_argument'].includes(write.code);
      if (passing && !retrying.has(write.path)) {
        retrying.add(write.path);
      } else {
        retrying.delete(write.path);
        if (write.code !== null) gaveUp += 1;
      }
    }
    assert.equal(page.errors.length, gaveUp, 'one error event for every change that could not be saved');
    assertAgreesWithAccount(page);
    assertNothingLost(page);
  });

  scenario('a refusal that reveals the viewer may not write: everything typed moves to this browser', async (seed) => {
    const world = createWorld(seed, { host: { canWrite: seed % 2 ? null : true, echo: seed % 3 ? 'sync' : 'microtask' } });
    seedAccount(world, { onboarded: seed % 4 !== 0 });
    const { control } = world.fake;
    const account = control.dump();
    // An earlier visit may have ended in this browser: tasks of its own, and its copies of
    // account tasks, some of them changed there since.
    const left = { schema: 1, onboarded: true, tasks: {}, lists: {} };
    if (world.rng.chance(0.6)) {
      for (const [path, body] of Object.entries(account)) {
        const id = path.slice(path.lastIndexOf('/') + 1);
        if (path.startsWith(`${LISTS}/`)) left.lists[id] = body;
        if (path.startsWith(`${TASKS}/`)) left.tasks[id] = world.rng.chance(0.4) ? { ...body, title: `t${world.counter++}`, done: true, doneAt: 5000, updatedAt: 5000 } : body;
      }
      left.lists.leftlist = listDoc(world);
      for (let index = world.rng.int(4); index > 0; index -= 1) left.tasks[`left${index}`] = taskDoc(world, { listId: world.rng.chance(0.5) ? 'leftlist' : null });
      world.storage.items.set(KEY, JSON.stringify(left));
    }
    control.refuseWrites('invalid_argument');
    const page = openPage(world);
    // Most seeds let the account answer first. In the others the refusal can come before the
    // account's tasks were ever seen, and then there is nothing of the account's to carry over.
    const answered = seed % 5 !== 0;
    await world.clock.advance(answered ? 300 : world.rng.pick([0, 20]));
    for (let step = 0; step < 40; step += 1) {
      const state = page.store.getState();
      if (state.mode === 'account' && state.confirmed && !state.saving && state.leftovers > 0 && world.rng.chance(0.15)) {
        // Offered and accepted: the copies are refused like any other write. They are an import,
        // not typing; what the person does to a copy before the refusal arrives is typing again.
        page.recordIntent = false;
        act(page, 'importLeftovers');
        page.recordIntent = true;
      } else if (world.rng.chance(0.7)) randomMutation(page);
      else await pass(world);
    }
    await quiesce(world);
    await quiesce(world);
    assertSound(page);
    assert.deepEqual(control.dump(), account, 'the account was changed by a viewer who may not write');
    const state = page.store.getState();
    const switched = page.log.writes.some((write) => write.op === 'set');
    assert.deepEqual([state.mode, state.problem], switched ? ['browser', 'view-only'] : ['account', null]);
    assertNothingLost(page);
    const titles = state.tasks.map((task) => task.title);
    assert.equal(new Set(titles).size, titles.length, `a task was duplicated: ${titles.sort()}`);
    if (!switched) return assertAgreesWithAccount(page);

    assert.equal(state.leftovers, 0);
    assert.deepEqual(Object.values(page.log.subscriptions).map((counts) => counts.active), [0, 0, 0]);
    assertAgreesWithBrowser(page);
    // Nothing the account held or the earlier visit left is missing, unless the person removed
    // it. Of two versions of one task the later one is kept.
    const have = new Map(state.tasks.map((task) => [task.id, { ...task }]));
    const fromAccount = new Map(answered ? heldByAccount(world).tasks.map((task) => [task.id, task]) : []);
    const fromBrowser = new Map(Object.entries(left.tasks).map(([id, body]) => [id, normalizeTask(id, body, 0)]));
    for (const id of new Set([...fromAccount.keys(), ...fromBrowser.keys()])) {
      if (page.intent.tasks.has(id)) continue;
      const [server, local] = [fromAccount.get(id), fromBrowser.get(id)];
      // A leftover whose imported copy the person changed before the refusal lives on as that copy.
      const copied = local !== undefined && state.tasks.some((task) => task.id !== id && task.title === local.title);
      const later = server && local ? (local.updatedAt > server.updatedAt ? local : server) : server ?? local;
      const wanted = copied ? server : later;
      if (answered || !have.has(id) || !sameFields(have.get(id), heldByAccount(world).tasks.find((task) => task.id === id))) {
        assert.deepEqual(have.get(id), wanted, `task ${id} did not survive the switch`);
      }
    }
  });

  scenario('access ends mid-activity (a terminal listener error, revoked, or a write refused for good): lost, frozen, and every unsaved change reported', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' } });
    seedEither(world);
    const { control } = world.fake;
    const page = openPage(world);
    await world.clock.advance(1);
    assert.equal(page.store.getState().mode, 'account');
    const how = world.rng.pick(['listener unavailable', 'listener revoked', 'listener resource_exhausted', ...LOST_CODES]);
    for (let step = world.rng.int(40); step > 0; step -= 1) {
      if (world.rng.chance(0.7)) randomMutation(page);
      else await pass(world, [0, 1, 2, 5, 10, 30]);
    }
    const reportedBefore = page.errors.length;
    let unsaved = [];
    if (how.startsWith('listener ')) {
      // Whatever is on its way at this moment can no longer be confirmed.
      unsaved = page.log.writes.filter((write) => write.settledAt === null).map((write) => (write.path === META ? null : write.path.slice(write.path.lastIndexOf('/') + 1)));
      control.listenerError(how.slice(9));
    } else {
      control.failNext(how);
      act(page, 'addTask', { title: `t${world.counter++}` });
    }
    await world.clock.advance(100);
    observeAll(world);
    const state = page.store.getState();
    assert.deepEqual([state.mode, state.problem, state.saving], ['account', 'lost', false]);
    const reports = page.errors.slice(reportedBefore);
    for (const id of unsaved) assert.ok(reports.some((error) => error.id === id), `the unsaved change to ${id} was not reported`);
    if (!how.startsWith('listener ')) assert.ok(reports.some((error) => error.code === how), 'the refused change was not reported');
    assertNothingLost(page);

    const attempts = page.log.writes.length;
    const reported = page.errors.length;
    const notified = page.notified;
    const calls = page.log.mutations;
    for (let step = 0; step < 15; step += 1) randomMutation(page);
    assert.equal(page.store.getState(), state, 'a lost store accepts no further changes');
    assert.equal(page.errors.length, reported + page.log.mutations - calls, 'every refused change is an error event');
    assert.ok(page.errors.slice(reported).every((error) => error.code === 'lost'));
    await quiesce(world);
    await world.clock.advance(60_000);
    assert.equal(page.store.getState(), state);
    assert.equal(page.notified, notified);
    assert.equal(page.log.writes.length, attempts, 'a write after access ended');
    assert.deepEqual(Object.values(page.log.subscriptions).map((counts) => counts.active), [0, 0, 0], 'never re-subscribes');
    assert.equal(world.storage.writes.length, 0, 'never switches back end');
    assertSound(page);
  });

  scenario('only cached answers for a long time, then online: nothing is seeded and nothing is lost', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' } });
    seedEither(world);
    const { control } = world.fake;
    const before = control.dump();
    control.cacheFirst();
    const page = openPage(world);
    await world.clock.advance(world.rng.pick([50, 9000, 30_000]));
    assert.equal(page.store.getState().phase, 'ready');
    assert.equal(page.store.getState().confirmed, false);
    assert.equal(page.store.getState().samplePreview, false, 'a cached answer taken as an empty store');
    const idle = world.rng.chance(0.2);
    const remote = new Set();
    for (let step = idle ? 0 : 40; step > 0; step -= 1) {
      const roll = world.rng.int(10);
      if (roll < 6) randomMutation(page);
      else if (roll < 7) {
        // Meanwhile, on a device that is online.
        const id = `far${world.counter++}`;
        control.remoteSet(`${TASKS}/${id}`, taskDoc(world));
        remote.add(id);
      } else await pass(world, [0, 5, 100, 3000]);
    }
    await world.clock.advance(12_000);
    assert.equal(page.store.getState().problem, 'slow', '10 s without an answer from the server');
    assert.equal(page.store.getState().samplePreview, false);
    assert.equal(page.log.writes.every((write) => write.settledAt === null), true, 'nothing is confirmed while cut off');
    assert.deepEqual(Object.fromEntries(Object.entries(control.dump()).filter(([path]) => !remote.has(path.slice(path.lastIndexOf('/') + 1)))), before);
    const typed = shown(page);

    control.goOnline();
    await quiesce(world);
    assertSound(page);
    assert.deepEqual(page.errors, []);
    assert.equal(page.store.getState().problem, null);
    assert.equal(page.store.getState().confirmed, true);
    assertAgreesWithAccount(page);
    assertNothingLost(page);
    const held = heldByAccount(world);
    if (idle) {
      assert.equal(page.log.writes.length, 0, 'a write nobody asked for');
      assert.deepEqual(control.dump(), before);
    }
    assert.equal(held.tasks.some((task) => task.id.startsWith('sample-')), false, 'starter tasks were stored');
    for (const task of typed.tasks) {
      if (!remote.has(task.id)) assert.deepEqual(held.tasks.find((kept) => kept.id === task.id), task, `task ${task.id}, typed while cut off, was not saved`);
    }
  });

  scenario('cut off in the middle of a session, with changes on another device meanwhile, then online again', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' } });
    seedEither(world);
    const { control } = world.fake;
    const page = openPage(world);
    const remote = new Set();
    for (let step = 0; step < 60; step += 1) {
      const roll = world.rng.int(20);
      if (roll < 1) control.cacheFirst();
      else if (roll < 3) control.goOnline();
      else if (roll < 5) {
        const stored = Object.keys(control.dump()).filter((path) => path.startsWith(`${TASKS}/`));
        const path = stored.length > 0 && world.rng.chance(0.5) ? world.rng.pick(stored) : `${TASKS}/far${world.counter++}`;
        control.remoteSet(path, taskDoc(world, { updatedAt: world.clock.now() }));
        remote.add(path.slice(path.lastIndexOf('/') + 1));
      } else if (roll < 14) randomMutation(page);
      else await pass(world);
      observeAll(world);
    }
    control.goOnline();
    await quiesce(world);
    assertSound(page);
    assert.deepEqual(page.errors, []);
    assertAgreesWithAccount(page);
    assertNothingLost(page, { except: remote });
  });

  scenario('two stores on one host make interleaved changes: after both flush they agree', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' }, storage: false });
    seedEither(world);
    const pages = [openPage(world), openPage(world, { start: seed % 3 !== 0 })];
    for (let step = 0; step < 80; step += 1) {
      if (step === 20) pages[1].store.start();
      if (world.rng.chance(0.7)) randomMutation(world.rng.pick(pages));
      else await pass(world, [0, 1, 2, 5, 10, 30, 100]);
      observeAll(world);
    }
    await quiesce(world);
    await quiesce(world);
    for (const page of pages) {
      assertSound(page);
      assertAgreesWithAccount(page);
      // What only one of them touched is as that one left it.
      const other = pages[1 - pages.indexOf(page)];
      const shared = new Set([...other.intent.tasks.keys(), ...other.intent.lists.keys()]);
      assertNothingLost(page, { except: shared });
    }
    assert.deepEqual(shown(pages[0]), shown(pages[1]));
    assert.equal(pages[0].store.getState().samplePreview, pages[1].store.getState().samplePreview);
  });

  scenario('leftovers from an earlier visit are imported in the middle of activity: nothing is lost or duplicated', async (seed) => {
    const left = { schema: 1, onboarded: true, tasks: {}, lists: {} };
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' } });
    seedAccount(world, { onboarded: seed % 4 !== 0 });
    left.lists.leftlist = listDoc(world);
    left.lists.list0 = listDoc(world);
    for (let index = 1 + world.rng.int(5); index > 0; index -= 1) left.tasks[`left${index}`] = taskDoc(world, { listId: world.rng.pick([null, 'leftlist', 'list0']) });
    // An id the account uses too, for a different task; and a starter task nobody touched.
    left.tasks.task0 = taskDoc(world);
    left.tasks['sample-2'] = taskDoc(world, { sample: true });
    world.storage.items.set(KEY, JSON.stringify(left));
    const wanted = Object.values(left.tasks).filter((task) => task.sample !== true).map((task) => task.title);
    const cached = seed % 5 === 0;
    if (cached) world.fake.control.cacheFirst();
    const page = openPage(world);
    const when = world.rng.int(30);
    let imported = false;
    for (let step = 0; step < 50; step += 1) {
      if (step === when && page.store.getState().mode === 'account') {
        assert.equal(page.store.getState().leftovers, wanted.length);
        act(page, 'importLeftovers');
        imported = true;
      } else if (world.rng.chance(0.7)) randomMutation(page);
      else await pass(world);
    }
    if (cached) world.fake.control.goOnline();
    await quiesce(world);
    await quiesce(world);
    assertSound(page);
    assert.deepEqual(page.errors, []);
    assertAgreesWithAccount(page);
    assertNothingLost(page);
    if (!imported) return;
    assert.equal(page.store.getState().leftovers, 0);
    assert.equal(world.storage.items.has(KEY), false, 'imported tasks stay in this browser too');
    const titles = heldByAccount(world).tasks.map((task) => task.title);
    assert.equal(new Set(titles).size, titles.length, 'a task was duplicated');
    for (const title of wanted) {
      const changed = [...page.intent.tasks.values()].some((task) => task === null || task.title !== title);
      assert.ok(titles.includes(title) || changed, `leftover "${title}" is neither in the account nor in this browser`);
    }
  });

  scenario('flush() and destroy() in the middle of activity; the next visit finds every write that had started', async (seed) => {
    const world = createWorld(seed, { host: { echo: seed % 2 ? 'sync' : 'microtask' }, storage: false });
    seedEither(world);
    const page = openPage(world);
    const flushes = [];
    const when = 10 + world.rng.int(50);
    for (let step = 0; step < when; step += 1) {
      const roll = world.rng.int(20);
      if (roll < 2) {
        const call = { done: false };
        flushes.push(call);
        page.store.flush().then(() => {
          call.done = true;
          if (!page.log.ended && page.store.getState().saving) world.violations.push('flush() resolved while a write was pending');
        });
        // A flush() with nothing to wait for resolves before the person can do anything else.
        await Promise.resolve();
      } else if (roll < 14) randomMutation(page);
      else await pass(world, [0, 1, 2, 5, 10, 30, 100]);
    }
    const last = page.store.getState();
    const notified = page.notified;
    page.store.destroy();
    page.log.ended = true;
    for (let step = 0; step < 10; step += 1) randomMutation(page);
    page.store.destroy();
    page.store.start();
    await world.clock.advance(60_000);
    await page.store.flush();
    assert.equal(page.store.getState(), last, 'a destroyed store changes no more');
    assert.equal(page.notified, notified, 'a destroyed store notifies no one');
    assert.ok(flushes.every((call) => call.done), 'a flush() from before destroy() never resolved');
    assert.ok(Object.values(page.log.subscriptions).every((counts) => counts.active === 0), 'still subscribed after destroy()');
    assert.ok(page.log.writes.every((write) => write.settledAt !== null));
    assertSound(page);

    const next = openPage(world);
    await quiesce(world, [next]);
    assertSound(next);
    assertAgreesWithAccount(next);
    assert.equal(next.log.writes.length, 0);
  });
});

// ----------------------------------------------------------------- the browser back end

describe('chaos: browser back end', () => {
  /** What a returning person's browser holds, by seed: nothing, good data, damaged data, or something else entirely. */
  function earlierVisit(world) {
    const roll = world.rng.int(10);
    if (roll < 2) return null;
    if (roll < 3) return '{"schema":1,"tasks":';
    if (roll < 4) return JSON.stringify({ schema: 2, tasks: [] });
    const data = { schema: 1, onboarded: world.rng.chance(0.8), tasks: {}, lists: {} };
    for (let index = world.rng.int(3); index > 0; index -= 1) data.lists[`list${index}`] = listDoc(world);
    for (let index = world.rng.int(8); index > 0; index -= 1) data.tasks[`task${index}`] = taskDoc(world, { listId: world.rng.chance(0.3) ? 'list1' : null });
    if (roll < 6) data.tasks.broken = { notes: 'no title' };
    return JSON.stringify(data);
  }

  const readable = (raw) => {
    try {
      const data = JSON.parse(raw);
      return data.schema === 1 && Object.entries(data.tasks).every(([id, body]) => normalizeTask(id, body, 0)) && typeof data.lists === 'object';
    } catch {
      return false;
    }
  };

  scenario('a storage that throws at random, and storage events from another tab', async (seed) => {
    const world = createWorld(seed);
    const raw = earlierVisit(world);
    const { storage, rng } = world;
    if (raw !== null) storage.items.set(KEY, raw);
    world.atRisk = raw !== null && !readable(raw) ? raw : null;
    const unreadableAtStart = seed % 11 === 0;
    let failing = 0;
    storage.failRead = () => unreadableAtStart;
    storage.failWrite = () => rng.next() < failing;
    const page = openPage(world);
    assert.equal(page.store.getState().phase, 'ready');
    assert.equal(storage.writes.length, 0, 'a write at load');

    /** Another tab saves: the key changes under this store, which is then told. */
    const otherTab = () => {
      const roll = rng.int(10);
      if (page.store.getState().mode !== 'browser') return;
      if (roll < 2) {
        const before = page.store.getState();
        page.store.handleStorageEvent({ key: 'another-app', newValue: '{}', storageArea: storage });
        page.store.handleStorageEvent({ key: KEY, newValue: '{}', storageArea: {} });
        assert.equal(page.store.getState(), before, 'an event that is not about our key changed the state');
        return;
      }
      let value = null;
      if (roll < 8) {
        const data = readable(storage.items.get(KEY)) ? JSON.parse(storage.items.get(KEY)) : { schema: 1, onboarded: true, tasks: {}, lists: {} };
        const ids = Object.keys(data.tasks);
        if (ids.length > 0 && rng.chance(0.3)) delete data.tasks[rng.pick(ids)];
        else if (ids.length > 0 && rng.chance(0.4)) data.tasks[rng.pick(ids)].title = `t${world.counter++}`;
        else data.tasks[`tab${world.counter}`] = taskDoc(world);
        value = JSON.stringify(data);
      } else if (roll < 9) {
        value = '{"schema":1,"tasks":';
      }
      if (value === null) storage.items.delete(KEY);
      else storage.items.set(KEY, value);
      world.atRisk = value !== null && !readable(value) ? value : null;
      page.store.handleStorageEvent(roll === 9 && rng.chance(0.5) ? { key: null, newValue: null, storageArea: storage } : { key: KEY, newValue: value, storageArea: storage });
      observe(page);
      // What this tab had not saved yet is older than what the other tab just wrote.
      page.intent.tasks.clear();
      page.intent.lists.clear();
      assertAgreesWithBrowser(page);
      assert.equal(page.store.getState().saving, false);
    };

    for (let step = 0; step < 70; step += 1) {
      const roll = rng.int(20);
      if (roll < 11) randomMutation(page);
      else if (roll < 13) otherTab();
      else if (roll < 14) failing = rng.pick([0, 0.3, 1]);
      else if (roll < 15) {
        world.flushing = true;
        await page.store.flush();
        world.flushing = false;
      } else await pass(world, [0, 20, 149, 150, 151, 400]);
      const { mode, problem, saving } = page.store.getState();
      if (unreadableAtStart) assert.deepEqual([mode, problem, saving], ['memory', 'blocked', false]);
      else assert.ok(problem === null || (problem === 'full' && mode === 'browser') || (problem === 'blocked' && mode === 'memory'), `mode ${mode} with problem ${problem}`);
    }
    failing = 0;
    world.flushing = true;
    await page.store.flush();
    world.flushing = false;
    await world.clock.advance(1000);
    observe(page);
    assertSound(page);
    assert.deepEqual(page.errors, []);
    assertNothingLost(page);
    if (unreadableAtStart) {
      assert.equal(storage.writes.length, 0, 'a storage that cannot be read may hold tasks: it is never written');
      return;
    }
    const state = page.store.getState();
    assert.deepEqual([state.mode, state.problem, state.saving], ['browser', null, false]);
    assertAgreesWithBrowser(page);
    // Coalesced: apart from flush(), at most one write of the key per 150 ms.
    const saves = storage.writes.filter((write) => write.key === KEY);
    saves.forEach((write, index) => {
      if (index > 0 && !write.flushed) assert.ok(write.at - saves[index - 1].at >= 150, `two saves ${write.at - saves[index - 1].at} ms apart`);
    });
  });

  scenario('flush() and destroy() in the middle of activity; the next visit finds everything', async (seed) => {
    const world = createWorld(seed);
    const raw = earlierVisit(world);
    if (raw !== null) world.storage.items.set(KEY, raw);
    const page = openPage(world);
    const when = 5 + world.rng.int(40);
    for (let step = 0; step < when; step += 1) {
      const roll = world.rng.int(20);
      if (roll < 1) await page.store.flush();
      else if (roll < 14) randomMutation(page);
      else await pass(world, [0, 20, 149, 150, 151, 400]);
    }
    const last = page.store.getState();
    const notified = page.notified;
    page.store.destroy();
    const saves = world.storage.writes.length;
    for (let step = 0; step < 10; step += 1) randomMutation(page);
    page.store.handleStorageEvent({ key: KEY, newValue: null, storageArea: world.storage });
    await page.store.flush();
    await world.clock.advance(60_000);
    assert.equal(page.store.getState(), last);
    assert.equal(page.notified, notified);
    assert.equal(world.storage.writes.length, saves, 'a destroyed store wrote to storage');
    assertSound(page);
    assertNothingLost(page);
    assertAgreesWithBrowser(page);

    const next = openPage(world);
    const held = heldByBrowser(world);
    // No tasks and no word that the starter tasks were dealt with reads as a first visit again.
    assert.equal(next.store.getState().samplePreview, held.tasks.length === 0 && !held.onboarded);
    if (!last.samplePreview) {
      const found = next.store.getState().samplePreview ? { tasks: [], lists: shown(next).lists } : shown(next);
      assert.deepEqual(found, shown(page), 'the next visit does not find what the last one left');
    }
    await world.clock.advance(60_000);
    assert.equal(world.storage.writes.length, saves, 'a write at load');
  });
});
