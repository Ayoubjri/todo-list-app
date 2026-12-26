/**
 * Persistence and sync: the one store object the interface talks to. It keeps tasks and lists
 * in memory, saves them (in the person's account when the host page offers a document store,
 * otherwise in this browser) and reports every change.
 *
 * A mistake here loses someone's tasks, so the rules are strict: nothing is written unless the
 * person changed something, a cached or missing answer is never taken as "empty", one write at
 * a time per document, and no failure is silent.
 */
import { addDays, todayKey } from './dates.js';
import {
  LIMITS,
  LIST_COLORS,
  SCHEMA_VERSION,
  listBody,
  newId,
  normalizeList,
  normalizeTask,
  sampleTasks,
  taskBody,
} from './model.js';
import { fold, listSlug } from './text.js';
import { orderAtBottom, orderAtTop } from './views.js';

/**
 * @typedef {import('./model.js').Task} Task
 * @typedef {import('./model.js').List} List
 */

/**
 * @typedef {object} StoreState
 * @property {'connecting'|'loading'|'ready'} phase
 * @property {'account'|'browser'|'memory'|null} mode  null only while connecting
 * @property {boolean} confirmed      account: the server has answered in full at least once
 * @property {readonly Task[]} tasks  every task, unordered
 * @property {readonly List[]} lists  ordered by `order`, then id
 * @property {boolean} samplePreview  starter tasks are shown but nothing is stored yet
 * @property {boolean} saving         at least one change has not been saved
 * @property {null|'slow'|'view-only'|'unreachable'|'full'|'lost'|'blocked'} problem
 * @property {number} leftovers       tasks left in this browser by a visit that could not use the account
 */

/**
 * @typedef {object} StoreError
 * @property {string} op          the mutation whose change could not be saved
 * @property {string|null} id     the task or list concerned, when there is one
 * @property {string} code        'limit', 'lost' or the host's rejection code
 * @property {string} message
 */

/**
 * @typedef {object} Store
 * @property {() => StoreState} getState
 * @property {(listener: (state: StoreState) => void) => () => void} subscribe
 * @property {(listener: (error: StoreError) => void) => () => void} onError
 * @property {() => void} start
 * @property {() => Promise<void>} flush
 * @property {(event: { key: string|null, newValue: string|null, storageArea?: object }) => void} handleStorageEvent
 * @property {() => void} destroy
 * @property {(fields: object) => string|null} addTask
 * @property {(id: string, patch: object) => void} updateTask
 * @property {(updates: { id: string, order: number }[]) => void} reorder
 * @property {(id: string) => Task|null} removeTask
 * @property {(task: Task) => void} restoreTask
 * @property {() => Task[]|null} clearCompleted
 * @property {(tasks: Task[]) => void} restoreTasks
 * @property {(fields: object) => string|null} addList
 * @property {(id: string, patch: object) => void} updateList
 * @property {(id: string) => { list: List, taskIds: string[] }|null} removeList
 * @property {(removed: { list: List, taskIds: string[] }) => void} restoreList
 * @property {() => Task[]|null} removeSamples
 * @property {() => void} dismissSamples
 * @property {() => Promise<void>} importLeftovers
 * @property {() => void} discardLeftovers
 */

const STORAGE_KEY = 'todolist:v1';
const UNREADABLE_KEY = `${STORAGE_KEY}:unreadable`;
const SAVE_INTERVAL_MS = 150;
const SLOW_AFTER_MS = 10_000;
const RETRY_MIN_MS = 300;
const RETRY_MAX_MS = 1200;
const HOST_CODES = [
  'invalid_argument',
  'resource_exhausted',
  'quota_exceeded',
  'unavailable',
  'revoked',
  'not_granted',
  'capability_disabled',
  'capability_removed',
  'transform_error',
];
/** Rejections that mean the host has ended this page's access to the store. */
const LOST_CODES = ['revoked', 'not_granted', 'capability_disabled', 'capability_removed'];
const TASK_KEYS = ['id', 'title', 'notes', 'done', 'doneAt', 'due', 'priority', 'listId', 'order', 'createdAt', 'updatedAt', 'sample'];
const LIST_KEYS = ['id', 'name', 'color', 'order', 'createdAt'];
/** What a task patch may change besides `done`. */
const TASK_FIELDS = ['title', 'notes', 'due', 'priority', 'listId', 'order'];
/** Changing one of these makes a starter task the person's own. */
const CONTENT_FIELDS = ['title', 'notes', 'due', 'priority', 'listId'];
const LIST_FIELDS = ['name', 'color', 'order'];
const META_BODY = Object.freeze({ schema: SCHEMA_VERSION, onboarded: true });
const NONE = Object.freeze([]);

const sameTask = (a, b) => TASK_KEYS.every((key) => a[key] === b[key]);
const sameList = (a, b) => LIST_KEYS.every((key) => a[key] === b[key]);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const byOrderThenId = (a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The incoming items under their ids, keeping the current object wherever its content is the
 * same, so that the interface can compare with `===`. Returns `current` itself when nothing differs.
 */
function reconcile(current, incoming, same) {
  const next = new Map();
  let changed = incoming.size !== current.size;
  for (const [id, item] of incoming) {
    const old = current.get(id);
    if (old !== undefined && same(old, item)) {
      next.set(id, old);
    } else {
      next.set(id, item);
      changed = true;
    }
  }
  return changed ? next : current;
}

/**
 * What a stored value under the browser key holds. `complete` is false when the value, or an
 * entry in it, could not be read: overwriting it would then destroy something.
 */
function parseSaved(raw, now) {
  const saved = { complete: raw === null, onboarded: false, tasks: new Map(), lists: new Map() };
  if (raw === null) return saved;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return saved;
  }
  if (!isRecord(data) || data.schema !== SCHEMA_VERSION || !isRecord(data.tasks) || !isRecord(data.lists)) return saved;
  saved.complete = true;
  saved.onboarded = data.onboarded === true;
  for (const [id, body] of Object.entries(data.tasks)) {
    const task = normalizeTask(id, body, now);
    if (task) saved.tasks.set(id, Object.freeze(task));
    else saved.complete = false;
  }
  for (const [id, body] of Object.entries(data.lists)) {
    const list = normalizeList(id, body, now);
    if (list) saved.lists.set(id, Object.freeze(list));
    else saved.complete = false;
  }
  return saved;
}

/** The JSON kept under the browser key. */
function savedText(onboarded, tasks, lists) {
  const bodies = (items, body) => Object.fromEntries([...items].map((item) => [item.id, body(item)]));
  return JSON.stringify({ schema: SCHEMA_VERSION, onboarded, tasks: bodies(tasks, taskBody), lists: bodies(lists, listBody) });
}

/** The valid, normalised values among the task fields a caller supplied; anything else is left out. */
function taskFields(source) {
  const given = source ?? {};
  const raw = {};
  for (const key of [...TASK_FIELDS, 'done']) raw[key] = given[key];
  const fields = {};
  const titled = normalizeTask('probe', { title: raw.title }, 0);
  if (titled) fields.title = titled.title;
  // A value is valid exactly when normalising leaves it as it is (notes may be cut to length).
  const probe = normalizeTask('probe', { ...raw, title: 'probe' }, 0);
  if (typeof raw.notes === 'string') fields.notes = probe.notes;
  for (const key of ['due', 'priority', 'listId', 'order', 'done']) {
    if (probe[key] === raw[key]) fields[key] = raw[key];
  }
  return fields;
}

/** The valid, normalised values among the list fields a caller supplied. */
function listFields(source) {
  const given = source ?? {};
  const fields = {};
  const named = normalizeList('probe', { name: given.name }, 0);
  if (named) fields.name = named.name;
  if (LIST_COLORS.includes(given.color)) fields.color = given.color;
  if (Number.isFinite(given.order)) fields.order = given.order;
  return fields;
}

/** The host's rejection code; anything unrecognised counts as a passing failure. */
function codeOf(reason) {
  const code = isRecord(reason) ? reason.code : null;
  return HOST_CODES.includes(code) ? code : 'unavailable';
}

/** A listener's own bug must not stop the store, and must not vanish either. */
function surface(error) {
  if (typeof globalThis.reportError === 'function') {
    globalThis.reportError(error);
  } else {
    queueMicrotask(() => {
      throw error;
    });
  }
}

/**
 * Create the store. Nothing is read or contacted until `start()`.
 * @param {{
 *   claude?: object,
 *   storage?: Storage,
 *   now?: () => number,
 *   today?: () => string,
 *   setTimeout?: Function,
 *   clearTimeout?: Function,
 *   random?: () => number
 * }} [options]  the host's `window.claude` if any, a localStorage-like object (may be missing
 *   or throw), and injectable clock, timers and jitter
 * @returns {Store}
 */
export function createStore(options = {}) {
  const { claude } = options;
  let storage = options.storage ?? null;
  const now = options.now ?? (() => Date.now());
  const today = options.today ?? (() => todayKey());
  const setTimer = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeout ?? ((id) => clearTimeout(id));
  const random = options.random ?? Math.random;

  const subscribers = new Set();
  const errorListeners = new Set();
  let started = false;
  let destroyed = false;
  let notifying = false;

  let phase = 'connecting';
  let mode = null;
  let confirmed = false;
  let samplePreview = false;
  let leftovers = 0;
  let onboarded = false;
  let tasks = new Map();
  let lists = new Map();
  let taskArray = NONE;
  let listArray = NONE;
  let tasksStale = false;
  let listsStale = false;

  // One flag per problem; the state reports the gravest.
  let lost = false;
  let blocked = false;
  let full = false;
  let slow = false;
  let fallback = null;
  let slowTimer = null;

  // Browser back end.
  let unsaved = false;
  let saveTimer = null;
  let everSaved = false;
  let rawToKeep = null;

  // Account back end.
  let account = null;
  let importing = null;

  let state = Object.freeze(currentState());

  // ------------------------------------------------------------------ state and events

  function currentState() {
    const saving = mode === 'browser' ? unsaved : mode === 'account' ? account.queue.size > 0 : false;
    const problem = lost ? 'lost' : blocked ? 'blocked' : full ? 'full' : slow ? 'slow' : fallback;
    return { phase, mode, confirmed, tasks: taskArray, lists: listArray, samplePreview, saving, problem, leftovers };
  }

  /** Make the state match what the store now holds, and tell the listeners if it differs. */
  function publish() {
    if (tasksStale) taskArray = Object.freeze([...tasks.values()]);
    if (listsStale) listArray = Object.freeze([...lists.values()].sort(byOrderThenId));
    tasksStale = false;
    listsStale = false;
    const next = currentState();
    if (Object.keys(next).every((key) => next[key] === state[key])) return;
    state = Object.freeze(next);
    if (notifying) return;
    notifying = true;
    queueMicrotask(() => {
      notifying = false;
      for (const subscriber of [...subscribers]) {
        // Each listener hears of a state once, and never of the one it could read when it subscribed.
        if (!subscribers.has(subscriber) || subscriber.seen === state) continue;
        subscriber.seen = state;
        try {
          subscriber.listener(state);
        } catch (error) {
          surface(error);
        }
      }
    });
  }

  function report(op, id, code, message) {
    for (const listener of [...errorListeners]) {
      try {
        listener({ op, id, code, message });
      } catch (error) {
        surface(error);
      }
    }
  }

  function stopSlowTimer() {
    if (slowTimer !== null) clearTimer(slowTimer);
    slowTimer = null;
    slow = false;
  }

  function showTasks(next) {
    const merged = reconcile(tasks, next, sameTask);
    tasksStale = tasksStale || merged !== tasks;
    tasks = merged;
  }

  function showLists(next) {
    const merged = reconcile(lists, next, sameList);
    listsStale = listsStale || merged !== lists;
    lists = merged;
  }

  function starters() {
    const day = today();
    const samples = sampleTasks({ today: day, tomorrow: addDays(day, 1), now: now() });
    return new Map(samples.map((task) => [task.id, Object.freeze(task)]));
  }

  // ------------------------------------------------------------------ browser back end

  /** Read the browser key, settling whether this browser's storage can be used at all. */
  function readSaved() {
    let raw = null;
    if (storage) {
      try {
        raw = storage.getItem(STORAGE_KEY);
      } catch {
        // Storage that cannot be read is never written either: it may hold tasks we cannot see.
        storage = null;
      }
    }
    if (typeof raw !== 'string') raw = null;
    mode = storage ? 'browser' : 'memory';
    blocked = !storage;
    const saved = parseSaved(raw, now());
    rawToKeep = saved.complete ? null : raw;
    everSaved = raw !== null;
    return saved;
  }

  /** Replace what is in memory with what a stored value holds. */
  function adopt(saved) {
    onboarded = saved.onboarded;
    samplePreview = saved.tasks.size === 0 && !saved.onboarded;
    showTasks(samplePreview ? starters() : saved.tasks);
    showLists(saved.lists);
  }

  function openBrowser(reason) {
    stopSlowTimer();
    fallback = reason;
    phase = 'ready';
    confirmed = true;
    adopt(readSaved());
  }

  function save() {
    if (saveTimer !== null) clearTimer(saveTimer);
    saveTimer = null;
    if (!unsaved || !storage) return;
    try {
      if (rawToKeep !== null) storage.setItem(UNREADABLE_KEY, rawToKeep);
      rawToKeep = null;
      storage.setItem(STORAGE_KEY, savedText(onboarded, tasks.values(), lists.values()));
      unsaved = false;
      everSaved = true;
      mode = 'browser';
      blocked = false;
      full = false;
    } catch {
      // Storage that has held our data before is full; storage that never took a write is blocked.
      if (everSaved) {
        full = true;
      } else {
        mode = 'memory';
        blocked = true;
      }
    }
  }

  function scheduleSave() {
    unsaved = true;
    if (!storage || saveTimer !== null) return;
    saveTimer = setTimer(() => {
      saveTimer = null;
      save();
      publish();
    }, SAVE_INTERVAL_MS);
  }

  function readRaw() {
    try {
      const raw = storage ? storage.getItem(STORAGE_KEY) : null;
      return typeof raw === 'string' ? raw : null;
    } catch {
      return null;
    }
  }

  /** Replace the browser key with the given text, or remove it, keeping a copy of anything unreadable in it. */
  function replaceSaved(raw, complete, text) {
    try {
      if (!complete) storage.setItem(UNREADABLE_KEY, raw);
      if (text === null) storage.removeItem(STORAGE_KEY);
      else storage.setItem(STORAGE_KEY, text);
    } catch {
      // The key stays as it was: its tasks are offered again on the next visit rather than lost.
    }
  }

  // ------------------------------------------------------------------ account back end

  function readDocs(docs, previous, normalize, same) {
    const next = new Map();
    const stamp = now();
    for (const doc of docs) {
      // Documents that cannot be read as a task or a list are ignored, and never deleted.
      const item = normalize(doc.id, doc.data(), stamp);
      if (!item) continue;
      const old = previous.get(doc.id);
      next.set(doc.id, old !== undefined && same(old, item) ? old : Object.freeze(item));
    }
    return next;
  }

  /** What the interface sees: the latest snapshots, with every document that has an unsaved local change laid over them. */
  function rebuild() {
    const nextTasks = new Map(account.docs.tasks);
    const nextLists = new Map(account.docs.lists);
    let metaPending = false;
    for (const entry of account.queue.values()) {
      if (entry.kind === 'meta') {
        metaPending = true;
      } else {
        const target = entry.kind === 'tasks' ? nextTasks : nextLists;
        if (entry.value === null) target.delete(entry.id);
        else target.set(entry.id, entry.value);
      }
    }
    onboarded = account.metaOnboarded || metaPending;
    if (samplePreview) {
      // Tasks from another device, or word that the starters were dealt with there, end the preview.
      samplePreview = account.latest.tasks.ids.size === 0 && !onboarded;
    } else if (
      phase === 'ready' &&
      account.queue.size === 0 &&
      account.latest.tasks.proven &&
      account.latest.tasks.ids.size === 0 &&
      account.metaProven &&
      !onboarded
    ) {
      // Only answers straight from the server prove a first visit; a cached or missing one never does.
      samplePreview = true;
      showTasks(starters());
    }
    if (!samplePreview) showTasks(nextTasks);
    showLists(nextLists);
  }

  function releaseEntry(entry, saved) {
    account.queue.delete(entry.key);
    for (const done of entry.waiters) done(saved);
    if (account.queue.size === 0) for (const done of account.idle.splice(0)) done();
  }

  /** Stop using the account store: no more callbacks, timers or writes. Returns the changes left unsaved. */
  function closeAccount() {
    account.closed = true;
    for (const unsubscribe of account.unsubscribes) unsubscribe();
    const abandoned = [...account.queue.values()];
    account.queue.clear();
    for (const entry of abandoned) {
      if (entry.timer !== null) clearTimer(entry.timer);
      for (const done of entry.waiters) done(false);
    }
    for (const done of account.idle.splice(0)) done();
    return abandoned;
  }

  /** The host ended this page's access: keep showing what there is and accept nothing more. */
  function lose(code) {
    if (!account || account.closed) return;
    const abandoned = closeAccount();
    stopSlowTimer();
    lost = true;
    for (const entry of abandoned) report(entry.op, entry.id || null, code, `The change could not be saved (${code})`);
    publish();
  }

  /**
   * This viewer may not write to the account store. Everything in memory, the refused change
   * included, moves to this browser, together with what an earlier visit left there.
   */
  function becomeViewOnly() {
    const nextTasks = new Map(tasks);
    const nextLists = new Map(lists);
    // What an import copied and the account never took is still under the key it came from, so
    // the copy is dropped; unless the person has changed the copy since, then it stands for the original.
    const settled = new Set();
    const dropped = new Set();
    for (const [kind, id, source] of account.copies) {
      const entry = account.queue.get(`${kind}/${id}`);
      if (entry && entry.op !== 'importLeftovers') {
        settled.add(`${kind}/${source}`);
      } else {
        (kind === 'tasks' ? nextTasks : nextLists).delete(id);
        dropped.add(`${kind}/${id}`);
      }
    }
    for (const entry of closeAccount()) {
      if (!dropped.has(entry.key)) settled.add(entry.key);
    }
    account = null;
    stopSlowTimer();
    fallback = 'view-only';
    phase = 'ready';
    confirmed = true;
    leftovers = 0;
    const saved = readSaved();
    for (const [id, task] of saved.tasks) {
      // What the person just changed or removed stays as they left it. Otherwise, where both hold
      // a version of one task, the later one is theirs: the browser's may be from an earlier visit's edit.
      const mine = nextTasks.get(id);
      if (settled.has(`tasks/${id}`) || (mine !== undefined && mine.updatedAt >= task.updatedAt)) continue;
      nextTasks.set(id, task);
    }
    for (const [id, list] of saved.lists) {
      if (!nextLists.has(id) && !settled.has(`lists/${id}`)) nextLists.set(id, list);
    }
    showTasks(nextTasks);
    showLists(nextLists);
    onboarded = onboarded || saved.onboarded;
    scheduleSave();
  }

  function send(entry) {
    const backend = account;
    const sent = { how: entry.next, patch: entry.patch };
    entry.next = null;
    entry.patch = null;
    entry.inFlight = true;
    entry.started = true;
    let result;
    try {
      const ref = entry.kind === 'meta' ? backend.refs.meta : backend.refs[entry.kind].doc(entry.id);
      if (sent.how === 'delete') result = ref.delete();
      else if (sent.how === 'update') result = ref.update(sent.patch);
      else result = ref.set(entry.kind === 'meta' ? META_BODY : entry.kind === 'tasks' ? taskBody(entry.value) : listBody(entry.value));
    } catch (error) {
      result = Promise.reject(error);
    }
    Promise.resolve(result).then(
      () => settled(backend, entry, sent, null),
      (reason) => settled(backend, entry, sent, codeOf(reason)),
    );
  }

  /** Put a write that failed back in front of whatever was queued behind it, for one more try. */
  function requeue(entry, sent) {
    if (entry.next === null) {
      entry.next = sent.how;
      entry.patch = sent.patch;
    } else if (entry.next === 'update' && sent.how === 'update') {
      entry.patch = { ...sent.patch, ...entry.patch };
    } else if (entry.next === 'update') {
      entry.next = 'set';
      entry.patch = null;
    }
  }

  function settled(backend, entry, sent, code) {
    if (backend.closed) return;
    entry.inFlight = false;
    const vanished = sent.how === 'update' && code === 'invalid_argument' && !backend.docs[entry.kind].has(entry.id);
    if (code === null) {
      backend.wrote = true;
      entry.retried = false;
      full = false;
      if (entry.next !== null) send(entry);
      else releaseEntry(entry, true);
    } else if (LOST_CODES.includes(code)) {
      lose(code);
      return;
    } else if (vanished) {
      // Deleted on another device while the change was on its way: there is nothing left to change.
      if (entry.next === 'set') send(entry);
      else releaseEntry(entry, false);
    } else if (code === 'invalid_argument' && sent.how === 'set' && !backend.wrote) {
      becomeViewOnly();
      publish();
      return;
    } else if (code === 'unavailable' && !entry.retried) {
      entry.retried = true;
      requeue(entry, sent);
      const delay = RETRY_MIN_MS + random() * (RETRY_MAX_MS - RETRY_MIN_MS);
      entry.timer = setTimer(() => {
        entry.timer = null;
        send(entry);
      }, delay);
    } else {
      if (code === 'quota_exceeded') full = true;
      releaseEntry(entry, false);
      report(entry.op, entry.id || null, code, `The change could not be saved (${code})`);
    }
    rebuild();
    publish();
  }

  /**
   * Queue a local change to one document. Changes made while a write is in flight merge into a
   * single follow-up: the latest value per field, a delete or a full body replacing what waited.
   * @param {'tasks'|'lists'|'meta'} kind
   * @param {string} id
   * @param {object|null} value  the document as it now is locally; null once deleted
   * @param {'set'|'delete'|object} change  or the fields to update
   * @param {string} op  the mutation, for error reports
   */
  function enqueue(kind, id, value, change, op) {
    const key = `${kind}/${id}`;
    let entry = account.queue.get(key);
    if (!entry) {
      entry = { key, kind, id, value, op, next: null, patch: null, inFlight: false, started: false, retried: false, timer: null, waiters: [] };
      account.queue.set(key, entry);
    }
    entry.value = value;
    entry.op = op;
    if (change === 'delete' && entry.next === 'set' && !entry.started) {
      // Created and removed within one change (a starter task removed as it is stored): no write at all.
      releaseEntry(entry, false);
    } else if (change === 'delete' || change === 'set') {
      entry.next = change;
      entry.patch = null;
    } else if (entry.next === 'set' || entry.next === 'delete') {
      entry.next = 'set';
    } else {
      entry.next = 'update';
      entry.patch = { ...entry.patch, ...change };
    }
  }

  /** Start the write of every document that has a change waiting and nothing in flight. */
  function pump() {
    if (mode !== 'account' || account.closed) return;
    for (const entry of [...account.queue.values()]) {
      if (!entry.inFlight && entry.timer === null && entry.next !== null) send(entry);
    }
  }

  function countLeftovers() {
    const saved = parseSaved(readRaw(), now());
    return [...saved.tasks.values()].filter((task) => task.sample !== true).length;
  }

  function openAccount(refs) {
    const backend = {
      refs,
      docs: { tasks: new Map(), lists: new Map() },
      metaOnboarded: false,
      metaProven: false,
      answered: { tasks: false, lists: false, meta: false },
      // Per collection: whether the latest answer came from the server, and every document id in it.
      latest: { tasks: { proven: false, ids: new Set() }, lists: { proven: false, ids: new Set() } },
      queue: new Map(),
      idle: [],
      unsubscribes: [],
      copies: [],
      wrote: false,
      closed: false,
    };
    account = backend;
    mode = 'account';
    phase = 'loading';
    leftovers = countLeftovers();

    const listen = (name, ref, read) => {
      // A listener that failed at once has already ended the session: start no more.
      if (backend.closed) return;
      const next = (snapshot) => {
        if (backend.closed) return;
        const proven = snapshot.metadata.fromCache === false;
        read(snapshot, proven);
        if (proven) backend.answered[name] = true;
        confirmed = backend.answered.tasks && backend.answered.lists && backend.answered.meta;
        rebuild();
        publish();
      };
      backend.unsubscribes.push(ref.onSnapshot(next, (error) => lose(codeOf(error))));
    };
    try {
      listen('meta', refs.meta, (snapshot, proven) => {
        backend.metaOnboarded = snapshot.exists === true && snapshot.data().onboarded === true;
        backend.metaProven = proven;
      });
      listen('tasks', refs.tasks, (snapshot, proven) => {
        backend.docs.tasks = readDocs(snapshot.docs, backend.docs.tasks, normalizeTask, sameTask);
        backend.latest.tasks = { proven, ids: new Set(snapshot.docs.map((doc) => doc.id)) };
        if (phase === 'loading') phase = 'ready';
        if (proven) stopSlowTimer();
      });
      listen('lists', refs.lists, (snapshot, proven) => {
        backend.docs.lists = readDocs(snapshot.docs, backend.docs.lists, normalizeList, sameList);
        backend.latest.lists = { proven, ids: new Set(snapshot.docs.map((doc) => doc.id)) };
      });
    } catch {
      lose('unavailable');
    }
  }

  async function connect() {
    let refs = null;
    let mayWrite = null;
    try {
      const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]);
      if (db && user) {
        const [uid, can] = await Promise.all([user.id(), user.can('data.write')]);
        mayWrite = can;
        if (typeof uid === 'string' && uid !== '') {
          const meta = db.doc(`data/users/${uid}/todo`);
          refs = { meta, tasks: meta.collection('tasks'), lists: meta.collection('lists') };
        }
      }
    } catch {
      // A host that answers with an error, or an id that makes no valid path, is a host without a usable store.
      refs = null;
    }
    if (destroyed) return;
    if (!refs) openBrowser('unreachable');
    else if (mayWrite === false) openBrowser('view-only');
    else openAccount(refs);
    publish();
  }

  // ------------------------------------------------------------------ local changes

  function record(kind, id, value, change, op) {
    if (mode === 'account') enqueue(kind, id, value, change, op);
    else scheduleSave();
  }

  function putTask(task, change, op) {
    tasks.set(task.id, task);
    tasksStale = true;
    record('tasks', task.id, task, change, op);
  }

  function dropTask(id, op) {
    tasks.delete(id);
    tasksStale = true;
    record('tasks', id, null, 'delete', op);
  }

  function putList(list, change, op) {
    lists.set(list.id, list);
    listsStale = true;
    record('lists', list.id, list, change, op);
  }

  function recordOnboarded(op) {
    onboarded = true;
    record('meta', '', true, 'set', op);
  }

  /** The first real change during the preview: the starter tasks become stored tasks first. */
  function touch(op) {
    if (!samplePreview) return;
    samplePreview = false;
    recordOnboarded(op);
    for (const task of [...tasks.values()]) putTask(task, 'set', op);
  }

  function changeTask(task, changes, op) {
    touch(op);
    const next = { ...task, ...changes, updatedAt: now() };
    if (changes.sample === false) delete next.sample;
    putTask(Object.freeze(next), { ...changes, updatedAt: next.updatedAt }, op);
  }

  function restoreAll(items, op) {
    for (const item of items) {
      const task = normalizeTask(item.id, item, now());
      if (!task || tasks.has(task.id)) continue;
      touch(op);
      putTask(Object.freeze(task), 'set', op);
    }
  }

  /** The list that a name refers to: same slug, or the same name when the name has no letters or digits. */
  function findList(name) {
    const slug = listSlug(name);
    for (const list of lists.values()) {
      if (listSlug(list.name) === slug && (slug !== '' || fold(list.name) === fold(name))) return list;
    }
    return null;
  }

  function createList(fields, id, op) {
    const stamp = now();
    const order = fields.order ?? orderAtBottom([...lists.values()]);
    const list = Object.freeze(normalizeList(id, { createdAt: stamp, ...fields, order }, stamp));
    putList(list, 'set', op);
    return list.id;
  }

  function finishImport(backend, raw, saved, importedIds) {
    importing = null;
    backend.copies = [];
    // After a switch to this browser the key belongs to the browser back end; after a loss nothing was imported.
    if (account !== backend || backend.closed || destroyed) return;
    const kept = [...saved.tasks.values()].filter((task) => task.sample !== true && !importedIds.has(task.id));
    const keptLists = [...saved.lists.values()].filter((list) => kept.some((task) => task.listId === list.id));
    replaceSaved(raw, saved.complete, kept.length === 0 ? null : savedText(saved.onboarded, kept, keptLists));
    leftovers = kept.length;
    publish();
  }

  /**
   * Wrap a mutation so that it is synchronous, never throws, does nothing before the store is
   * loading or after it is lost, and is followed by its writes and one state change.
   */
  function mutation(op, run) {
    return (...args) => {
      if (destroyed || phase === 'connecting') return null;
      if (lost) {
        report(op, typeof args[0] === 'string' ? args[0] : null, 'lost', 'This page can no longer save changes');
        return null;
      }
      try {
        return run(...args);
      } catch {
        return null;
      } finally {
        pump();
        publish();
      }
    };
  }

  const mutations = {
    addTask: mutation('addTask', (fields) => {
      const given = taskFields(fields);
      if (given.title === undefined) return null;
      if (tasks.size >= LIMITS.tasks) {
        report('addTask', null, 'limit', `No more than ${LIMITS.tasks} tasks can be kept`);
        return null;
      }
      touch('addTask');
      const stamp = now();
      const order = given.order ?? orderAtTop([...tasks.values()].filter((task) => !task.done));
      const task = normalizeTask(newId(), { ...given, done: false, order, createdAt: stamp, updatedAt: stamp }, stamp);
      putTask(Object.freeze(task), 'set', 'addTask');
      return task.id;
    }),

    updateTask: mutation('updateTask', (id, patch) => {
      const task = tasks.get(id);
      if (!task) return;
      const given = taskFields(patch);
      const changes = {};
      for (const key of TASK_FIELDS) {
        if (key in given && given[key] !== task[key]) changes[key] = given[key];
      }
      if ('done' in given && given.done !== task.done) {
        changes.done = given.done;
        // An undo of un-completing gives the completion time back; anything else completes now.
        const givenAt = patch?.doneAt;
        changes.doneAt = given.done ? (Number.isFinite(givenAt) ? givenAt : now()) : null;
      }
      if (Object.keys(changes).length === 0) return;
      if (task.sample === true && CONTENT_FIELDS.some((key) => key in changes)) changes.sample = false;
      changeTask(task, changes, 'updateTask');
    }),

    reorder: mutation('reorder', (updates) => {
      for (const update of updates) {
        const task = tasks.get(update.id);
        if (task && Number.isFinite(update.order) && update.order !== task.order) changeTask(task, { order: update.order }, 'reorder');
      }
    }),

    removeTask: mutation('removeTask', (id) => {
      const task = tasks.get(id);
      if (!task) return null;
      touch('removeTask');
      dropTask(id, 'removeTask');
      return task;
    }),

    restoreTask: mutation('restoreTask', (task) => restoreAll([task], 'restoreTask')),

    clearCompleted: mutation('clearCompleted', () => {
      const done = [...tasks.values()].filter((task) => task.done);
      if (done.length > 0) touch('clearCompleted');
      for (const task of done) dropTask(task.id, 'clearCompleted');
      return done;
    }),

    restoreTasks: mutation('restoreTasks', (removed) => restoreAll(removed, 'restoreTasks')),

    addList: mutation('addList', (fields) => {
      const given = listFields(fields);
      if (given.name === undefined) return null;
      const existing = findList(given.name);
      if (existing) return existing.id;
      if (lists.size >= LIMITS.lists) {
        report('addList', null, 'limit', `No more than ${LIMITS.lists} lists can be kept`);
        return null;
      }
      touch('addList');
      return createList(given, newId(), 'addList');
    }),

    updateList: mutation('updateList', (id, patch) => {
      const list = lists.get(id);
      if (!list) return;
      const given = listFields(patch);
      const changes = {};
      for (const key of LIST_FIELDS) {
        if (key in given && given[key] !== list[key]) changes[key] = given[key];
      }
      if (Object.keys(changes).length === 0) return;
      touch('updateList');
      putList(Object.freeze({ ...list, ...changes }), changes, 'updateList');
    }),

    removeList: mutation('removeList', (id) => {
      const list = lists.get(id);
      if (!list) return null;
      touch('removeList');
      const taskIds = [];
      for (const task of [...tasks.values()]) {
        if (task.listId !== id) continue;
        taskIds.push(task.id);
        changeTask(task, { listId: null }, 'removeList');
      }
      lists.delete(id);
      listsStale = true;
      record('lists', id, null, 'delete', 'removeList');
      return { list, taskIds };
    }),

    restoreList: mutation('restoreList', (removed) => {
      const list = normalizeList(removed.list.id, removed.list, now());
      if (!list || lists.has(list.id)) return;
      touch('restoreList');
      putList(Object.freeze(list), 'set', 'restoreList');
      for (const id of Array.isArray(removed.taskIds) ? removed.taskIds : []) {
        const task = tasks.get(id);
        if (task && task.listId === null) changeTask(task, { listId: list.id }, 'restoreList');
      }
    }),

    removeSamples: mutation('removeSamples', () => {
      const samples = [...tasks.values()].filter((task) => task.sample === true);
      if (samples.length === 0 && onboarded) return samples;
      touch('removeSamples');
      if (!onboarded) recordOnboarded('removeSamples');
      for (const task of samples) dropTask(task.id, 'removeSamples');
      return samples;
    }),

    dismissSamples: mutation('dismissSamples', () => {
      if (!samplePreview) return;
      samplePreview = false;
      showTasks(new Map());
      recordOnboarded('dismissSamples');
    }),

    importLeftovers: mutation('importLeftovers', () => {
      if (mode !== 'account' || leftovers === 0) return null;
      if (importing) return importing;
      const backend = account;
      const raw = readRaw();
      const saved = parseSaved(raw, now());
      const wanted = [...saved.tasks.values()].filter((task) => task.sample !== true);
      if (wanted.length > 0) touch('importLeftovers');
      const listIds = new Map();
      const writes = [];
      const present = [];
      // Only the server's own latest answer says what the account holds: until then, and whenever
      // the latest answer is a cached one, any id may be taken there by a document not yet seen.
      const known = (kind) => confirmed && backend.latest[kind].proven;
      // A document that cannot be read here takes its id too: writing over it would destroy it.
      const isFree = (kind, items, id) => known(kind) && !backend.latest[kind].ids.has(id) && !items.has(id) && !backend.queue.has(`${kind}/${id}`);
      for (const task of wanted) {
        // After a switch to this browser the key also holds the account's own tasks: one that the
        // account still has, unchanged and under the same id, is there already and not a second task.
        const twin = known('tasks') && !backend.queue.has(`tasks/${task.id}`) ? backend.docs.tasks.get(task.id) : undefined;
        if (twin !== undefined && sameTask(twin, task)) {
          present.push(task.id);
          continue;
        }
        if (tasks.size >= LIMITS.tasks) {
          report('importLeftovers', null, 'limit', `No more than ${LIMITS.tasks} tasks can be kept`);
          break;
        }
        const source = saved.lists.get(task.listId);
        if (source && !listIds.has(source.id)) {
          const match = findList(source.name);
          const listId = isFree('lists', lists, source.id) ? source.id : newId();
          if (match) {
            listIds.set(source.id, match.id);
          } else if (lists.size < LIMITS.lists) {
            listIds.set(source.id, createList({ ...source, order: undefined }, listId, 'importLeftovers'));
            backend.copies.push(['lists', listId, source.id]);
          }
        }
        const id = isFree('tasks', tasks, task.id) ? task.id : newId();
        const copy = Object.freeze({ ...task, id, listId: listIds.get(task.listId) ?? null });
        putTask(copy, 'set', 'importLeftovers');
        backend.copies.push(['tasks', copy.id, task.id]);
        writes.push(new Promise((resolve) => {
          backend.queue.get(`tasks/${copy.id}`).waiters.push((stored) => resolve(stored ? task.id : null));
        }));
      }
      // A task leaves this browser only once the account has confirmed its copy.
      importing = Promise.all(writes).then((imported) => finishImport(backend, raw, saved, new Set([...imported, ...present])));
      return importing;
    }),

    discardLeftovers: mutation('discardLeftovers', () => {
      if (mode !== 'account' || leftovers === 0 || importing) return;
      const raw = readRaw();
      if (raw !== null) replaceSaved(raw, parseSaved(raw, now()).complete, null);
      leftovers = 0;
    }),
  };

  return {
    /** The current immutable snapshot; the same object until something changes. */
    getState: () => state,

    /** Call `listener(state)` after every state change, at most once per microtask. Returns an unsubscribe function. */
    subscribe(listener) {
      const subscriber = { listener, seen: state };
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
      };
    },

    /** Call `listener({ op, id, code, message })` when a single change could not be saved. Returns an unsubscribe function. */
    onError(listener) {
      const entry = (error) => listener(error);
      errorListeners.add(entry);
      return () => {
        errorListeners.delete(entry);
      };
    },

    /** Begin loading. Safe to call more than once. */
    start() {
      if (started || destroyed) return;
      started = true;
      if (!claude) {
        openBrowser(null);
        publish();
        return;
      }
      // Started before the host answers at all: connecting alone can take longer than loading should.
      slowTimer = setTimer(() => {
        slowTimer = null;
        slow = true;
        publish();
      }, SLOW_AFTER_MS);
      connect();
    },

    /** Write the browser's copy now, and resolve when no account write is waiting or in flight. */
    flush() {
      if (destroyed) return Promise.resolve();
      if (mode !== 'account') {
        save();
        publish();
      } else if (!account.closed && account.queue.size > 0) {
        return new Promise((resolve) => {
          account.idle.push(resolve);
        });
      }
      return Promise.resolve();
    },

    /** Browser mode: take over what another tab saved under our key. */
    handleStorageEvent(event) {
      try {
        if (destroyed || mode !== 'browser') return;
        if (event.storageArea != null && event.storageArea !== storage) return;
        // A null key is the other tab clearing the whole storage.
        if (event.key !== null && event.key !== STORAGE_KEY) return;
        const raw = event.key !== null && typeof event.newValue === 'string' ? event.newValue : null;
        const saved = parseSaved(raw, now());
        rawToKeep = saved.complete ? null : raw;
        everSaved = everSaved || raw !== null;
        // What this tab had not yet written is older than what the other tab just saved.
        if (saveTimer !== null) clearTimer(saveTimer);
        saveTimer = null;
        unsaved = false;
        full = false;
        adopt(saved);
        publish();
      } catch {
        // Anything that is not a storage event is ignored.
      }
    },

    /**
     * Stop: save the browser's copy, unsubscribe from everything, cancel timers. Account writes
     * still queued behind one in flight are abandoned, so await flush() first when they matter.
     */
    destroy() {
      if (destroyed) return;
      if (mode !== 'account') save();
      destroyed = true;
      stopSlowTimer();
      if (account && !account.closed) closeAccount();
      subscribers.clear();
      errorListeners.clear();
    },

    ...mutations,
    importLeftovers: () => Promise.resolve(mutations.importLeftovers()).then(() => undefined),
  };
}
