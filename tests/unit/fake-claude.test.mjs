// The stand-in for the host page's `window.claude` has to be as strict as the real store,
// or the store's own tests prove nothing. These tests pin down each behaviour the
// specification lists under "Facts about the host's store".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import createFakeClaude from '../support/fake-claude.cjs';

const realSetImmediate = setImmediate;
/** Let every queued promise reaction run. */
const drain = () => new Promise((resolve) => realSetImmediate(resolve));

/** A clock the test moves by hand, so no test waits or depends on the real time. */
function createClock() {
  let now = 0;
  let lastId = 0;
  const timers = new Map();
  return {
    setTimeout(fn, ms = 0) {
      lastId += 1;
      timers.set(lastId, { id: lastId, at: now + Math.max(0, Number(ms) || 0), fn });
      return lastId;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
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

function setup(options = {}) {
  const clock = createClock();
  const made = createFakeClaude({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, ...options });
  return { clock, claude: made.claude, control: made.control };
}

/** A fake whose `db` and `user` namespaces have already been obtained. */
async function open(options = {}) {
  const ctx = setup(options);
  const pending = Promise.all([ctx.claude.use('db'), ctx.claude.use('user')]);
  await ctx.clock.advance(options.useDelay ?? 0);
  const [db, user] = await pending;
  return { ...ctx, db, user };
}

/** Subscribe and keep everything the listener is told. */
function listen(ref) {
  const snaps = [];
  const errors = [];
  const stop = ref.onSnapshot(
    (snap) => snaps.push(snap),
    (error) => errors.push(error),
  );
  return { snaps, errors, stop, last: () => snaps[snaps.length - 1] };
}

/** A collection snapshot as plain data. */
function summary(snap) {
  return {
    docs: snap.docs.map((doc) => [doc.id, doc.data(), doc.metadata.hasPendingWrites]),
    fromCache: snap.metadata.fromCache,
    pending: snap.metadata.hasPendingWrites,
  };
}

/** How a promise ended, without throwing. */
function outcome(promise) {
  return promise.then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
}

/** A TypeError about the path itself, not one from calling something that does not exist. */
const pathError = (error) => error instanceof TypeError && /path|segment/i.test(error.message);

function isSettled(promise) {
  let settled = false;
  promise.then(
    () => { settled = true; },
    () => { settled = true; },
  );
  return () => settled;
}

// ---------------------------------------------------------------- claude.use

test('use(name) resolves the db and user namespaces', async () => {
  const { db, user } = await open();
  assert.equal(typeof db.doc, 'function');
  assert.equal(typeof db.collection, 'function');
  assert.equal(typeof user.id, 'function');
  assert.equal(typeof user.can, 'function');
});

test('use(name) settles only after options.useDelay ms, never within the caller\'s own turn', async () => {
  const { clock, claude } = setup({ useDelay: 50 });
  const promise = claude.use('db');
  const settled = isSettled(promise);
  await clock.advance(49);
  assert.equal(settled(), false);
  await clock.advance(1);
  assert.equal(settled(), true);

  const immediate = setup();
  const second = isSettled(immediate.claude.use('db'));
  await drain();
  assert.equal(second(), false, 'even a delay of 0 goes through a timer');
});

test('use(name) resolves null for a name the host does not know', async () => {
  const { clock, claude } = setup();
  const promise = claude.use('telepathy');
  await clock.advance(0);
  assert.equal(await promise, null);
});

test('use(\'db\') resolves null when options.db is false', async () => {
  const { db, user } = await open({ db: false });
  assert.equal(db, null);
  assert.notEqual(user, null);
});

test('use(\'user\') resolves null when options.user is false', async () => {
  const { db, user } = await open({ user: false });
  assert.equal(user, null);
  assert.notEqual(db, null);
});

test('use(name) never settles when options.hang is true', async () => {
  const { clock, claude } = setup({ hang: true });
  const settled = isSettled(claude.use('db'));
  await clock.advance(120_000);
  assert.equal(settled(), false);
});

test('use(name) answers a second call with the same namespace', async () => {
  const { clock, claude } = setup();
  const first = claude.use('db');
  const second = claude.use('db');
  await clock.advance(0);
  assert.equal(await first, await second);
});

test('the namespaces are frozen, as the host\'s are', async () => {
  const { db, user } = await open();
  assert.equal(Object.isFrozen(db), true);
  assert.equal(Object.isFrozen(user), true);
});

test('options the fake does not know are ignored', async () => {
  const { db } = await open({ docs: { 'notes/n1': { text: 'seeded by the harness' } } });
  assert.equal(typeof db.doc, 'function');
});

// ---------------------------------------------------------------- user

test('user.id() resolves options.uid: u_test by default, null allowed', async () => {
  assert.equal(await (await open()).user.id(), 'u_test');
  assert.equal(await (await open({ uid: 'u_0123456789abcdefABCDEF' })).user.id(), 'u_0123456789abcdefABCDEF');
  assert.equal(await (await open({ uid: null })).user.id(), null);
});

test('user.can(\'data.write\') resolves options.canWrite: true by default, false and null allowed', async () => {
  assert.equal(await (await open()).user.can('data.write'), true);
  assert.equal(await (await open({ canWrite: false })).user.can('data.write'), false);
  assert.equal(await (await open({ canWrite: null })).user.can('data.write'), null);
});

test('user.can(other) is false when the host answers at all and null when it says nothing', async () => {
  assert.equal(await (await open()).user.can('teleport'), false);
  assert.equal(await (await open({ canWrite: null })).user.can('teleport'), null);
});

test('user.isOwner(), canEdit() and me() resolve the viewer, me().id matching id()', async () => {
  const { user } = await open({ uid: 'u_abc' });
  assert.equal(await user.isOwner(), true);
  assert.equal(await user.canEdit(), true);
  const me = await user.me();
  assert.equal(me.id, 'u_abc');
  assert.equal(me.isOwner, true);
  assert.equal(me.canEdit, true);
  assert.equal(typeof me.name, 'string');

  const viewer = (await open({ canWrite: false })).user;
  assert.equal(await viewer.isOwner(), false);
  assert.equal(await viewer.canEdit(), false);
});

// ---------------------------------------------------------------- claude.hot

test('hot.data is options.hotData, or an empty object', () => {
  assert.deepEqual(setup().claude.hot.data, {});
  assert.deepEqual(setup({ hotData: { draft: 'milk' } }).claude.hot.data, { draft: 'milk' });
});

test('hot.ready(fn) calls fn(data) asynchronously', async () => {
  const { claude } = setup({ hotData: { draft: 'milk' } });
  const seen = [];
  claude.hot.ready((data) => seen.push(data));
  assert.deepEqual(seen, [], 'not within the caller\'s own turn');
  await drain();
  assert.deepEqual(seen, [{ draft: 'milk' }]);
});

test('control.hotSnapshot() returns what the registered snapshot function returns', () => {
  const { claude, control } = setup();
  assert.equal(control.hotSnapshot(), undefined);
  claude.hot.snapshot(() => ({ draft: 'eggs' }));
  assert.deepEqual(control.hotSnapshot(), { draft: 'eggs' });
});

// ---------------------------------------------------------------- paths

test('db.doc() throws a TypeError for an odd number of segments', async () => {
  const { db } = await open();
  assert.throws(() => db.doc('tasks'), pathError);
  assert.throws(() => db.doc('data/users/u_test'), pathError);
  assert.equal(db.doc('tasks/t1').path, 'tasks/t1');
});

test('db.collection() throws a TypeError for an even number of segments', async () => {
  const { db } = await open();
  assert.throws(() => db.collection('tasks/t1'), pathError);
  assert.throws(() => db.collection('data/users/u_test/todo'), pathError);
  assert.equal(db.collection('data/users/u_test').path, 'data/users/u_test');
});

test('a path segment may hold letters, digits and _ - . ~ : @ + only', async () => {
  const { db } = await open();
  assert.equal(db.doc('a_b-c.d~e:f@g+h/X9').path, 'a_b-c.d~e:f@g+h/X9');
  for (const bad of ['tasks/a b', 'tasks/a#b', 'tasks/a?b', 'tasks/caf\u00e9', 'tasks/a%20b', 'tasks/a*']) {
    assert.throws(() => db.doc(bad), pathError, bad);
  }
});

test('an empty segment, a leading or trailing slash, or a non-string path throws a TypeError', async () => {
  const { db } = await open();
  for (const bad of ['', '/tasks/t1', 'tasks/t1/', 'tasks//t1/x', 42, null, undefined, {}]) {
    assert.throws(() => db.doc(bad), pathError, String(bad));
    assert.throws(() => db.collection(bad), pathError, String(bad));
  }
});

test('a segment that is only "." or ".." throws a TypeError', async () => {
  const { db } = await open();
  assert.throws(() => db.doc('tasks/.'), pathError);
  assert.throws(() => db.doc('tasks/..'), pathError);
  assert.equal(db.doc('tasks/...').path, 'tasks/...');
});

test('a segment over 200 bytes, a path over 16 segments or over 1000 bytes throws a TypeError', async () => {
  const { db } = await open();
  assert.equal(db.doc(`tasks/${'a'.repeat(200)}`).id.length, 200);
  assert.throws(() => db.doc(`tasks/${'a'.repeat(201)}`), pathError);
  assert.equal(db.doc(Array(16).fill('s').join('/')).path.split('/').length, 16);
  assert.throws(() => db.doc(Array(18).fill('s').join('/')), pathError);
  assert.throws(() => db.doc(Array(6).fill('a'.repeat(199)).join('/')), pathError);
});

test('a document ref has id and path, and collection() nests a collection under it', async () => {
  const { db } = await open();
  const meta = db.doc('data/users/u_test/todo');
  assert.equal(meta.id, 'todo');
  assert.equal(meta.path, 'data/users/u_test/todo');
  const tasks = meta.collection('tasks');
  assert.equal(tasks.path, 'data/users/u_test/todo/tasks');
  const task = tasks.doc('t1');
  assert.equal(task.id, 't1');
  assert.equal(task.path, 'data/users/u_test/todo/tasks/t1');
});

test('the builders on refs throw a TypeError for a malformed relative path', async () => {
  const { db } = await open();
  assert.throws(() => db.doc('boards/b1').collection('columns/c1'), pathError);
  assert.throws(() => db.collection('boards').doc('b1/columns'), pathError);
  assert.throws(() => db.collection('boards').doc('b 1'), pathError);
});

test('collection.doc() without an id mints a fresh random id', async () => {
  const { db } = await open();
  const notes = db.collection('notes');
  const first = notes.doc();
  const second = notes.doc();
  assert.match(first.id, /^[A-Za-z0-9]{20}$/);
  assert.notEqual(first.id, second.id);
  assert.equal(first.path, `notes/${first.id}`);
});

// ---------------------------------------------------------------- reads

test('control.seed() stores a document that get() resolves after latency', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const promise = db.doc('notes/n1').get();
  const settled = isSettled(promise);
  await clock.advance(4);
  assert.equal(settled(), false);
  await clock.advance(1);
  const snap = await promise;
  assert.equal(snap.id, 'n1');
  assert.equal(snap.exists, true);
  assert.deepEqual(snap.data(), { text: 'hello' });
  assert.deepEqual(snap.metadata, { fromCache: false, hasPendingWrites: false });
});

test('get() of a missing document resolves exists false and data() undefined', async () => {
  const { clock, db } = await open();
  const promise = db.doc('notes/nope').get();
  await clock.advance(5);
  const snap = await promise;
  assert.equal(snap.exists, false);
  assert.equal(snap.data(), undefined);
});

test('data() returns a deeply frozen object', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello', tags: ['a'], nested: { deep: { n: 1 } } });
  const promise = db.doc('notes/n1').get();
  await clock.advance(5);
  const data = (await promise).data();
  assert.equal(Object.isFrozen(data), true);
  assert.equal(Object.isFrozen(data.tags), true);
  assert.equal(Object.isFrozen(data.nested.deep), true);
  assert.throws(() => { data.text = 'changed'; }, TypeError);
});

test('a stored body is a copy: changing the caller\'s object afterwards changes nothing', async () => {
  const { clock, db, control } = await open();
  const body = { text: 'hello', nested: { n: 1 } };
  control.seed('notes/n1', body);
  body.text = 'changed';
  body.nested.n = 2;
  const promise = db.doc('notes/n1').get();
  await clock.advance(5);
  assert.deepEqual((await promise).data(), { text: 'hello', nested: { n: 1 } });
});

test('a collection\'s get() resolves its documents ordered by id', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/b', { n: 2 });
  control.seed('notes/a', { n: 1 });
  control.seed('notes/a/replies/r1', { n: 9 });
  control.seed('other/c', { n: 3 });
  const promise = db.collection('notes').get();
  await clock.advance(5);
  const snap = await promise;
  assert.deepEqual(snap.docs.map((doc) => doc.id), ['a', 'b']);
  assert.equal(snap.size, 2);
  assert.equal(snap.empty, false);
});

test('control.dump() returns every document by path, as plain copies', async () => {
  const { control } = await open();
  control.seed('notes/b', { n: 2 });
  control.seed('notes/a', { n: 1, nested: { x: true } });
  const dump = control.dump();
  assert.deepEqual(dump, { 'notes/a': { n: 1, nested: { x: true } }, 'notes/b': { n: 2 } });
  dump['notes/a'].n = 99;
  assert.equal(control.dump()['notes/a'].n, 1);
});

test('control.seed() throws for a path or body the store would not hold', async () => {
  const { control } = await open();
  assert.throws(() => control.seed('notes', { n: 1 }), pathError);
  assert.throws(() => control.seed('notes/n1', ['not', 'an', 'object']), /plain JSON object/);
});

// ---------------------------------------------------------------- listeners

test('onSnapshot delivers nothing until the store answers, then a snapshot with fromCache false', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const heard = listen(db.collection('notes'));
  await clock.advance(4);
  assert.equal(heard.snaps.length, 0);
  await clock.advance(1);
  assert.equal(heard.snaps.length, 1);
  assert.deepEqual(summary(heard.snaps[0]), {
    docs: [['n1', { text: 'hello' }, false]],
    fromCache: false,
    pending: false,
  });
});

test('a collection snapshot has docs, size, empty, metadata and docChanges()', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const heard = listen(db.collection('notes'));
  const empty = listen(db.collection('nothing'));
  await clock.advance(5);
  const snap = heard.last();
  assert.equal(snap.size, 1);
  assert.equal(snap.empty, false);
  assert.deepEqual(snap.metadata, { fromCache: false, hasPendingWrites: false });
  assert.equal(typeof snap.docChanges, 'function');
  const [doc] = snap.docs;
  assert.equal(doc.id, 'n1');
  assert.equal(doc.exists, true);
  assert.deepEqual(doc.data(), { text: 'hello' });
  assert.deepEqual(doc.metadata, { fromCache: false, hasPendingWrites: false });
  assert.equal(empty.last().size, 0);
  assert.equal(empty.last().empty, true);
});

test('a document snapshot has id, exists, data() and metadata', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const heard = listen(db.doc('notes/n1'));
  const missing = listen(db.doc('notes/nope'));
  await clock.advance(5);
  assert.equal(heard.last().id, 'n1');
  assert.equal(heard.last().exists, true);
  assert.deepEqual(heard.last().data(), { text: 'hello' });
  assert.deepEqual(heard.last().metadata, { fromCache: false, hasPendingWrites: false });
  assert.equal(missing.last().exists, false);
  assert.equal(missing.last().data(), undefined);
});

test('snapshots are frozen', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  const snap = heard.last();
  assert.equal(Object.isFrozen(snap), true);
  assert.equal(Object.isFrozen(snap.docs), true);
  assert.equal(Object.isFrozen(snap.docs[0]), true);
  assert.equal(Object.isFrozen(snap.metadata), true);
});

test('unchanged documents keep object identity between snapshots', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/a', { n: 1 });
  control.seed('notes/b', { n: 2 });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  control.remoteSet('notes/b', { n: 20 });
  assert.equal(heard.snaps.length, 2);
  const [before, after] = heard.snaps;
  assert.equal(after.docs[0], before.docs[0], 'a did not change: same snapshot object');
  assert.equal(after.docs[0].data(), before.docs[0].data());
  assert.notEqual(after.docs[1], before.docs[1], 'b changed');
  assert.deepEqual(after.docs[1].data(), { n: 20 });
});

test('the first snapshot\'s docChanges() are all added', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/a', { n: 1 });
  control.seed('notes/b', { n: 2 });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  const changes = heard.last().docChanges();
  assert.deepEqual(
    changes.map((change) => [change.type, change.doc.id, change.oldIndex, change.newIndex]),
    [['added', 'a', -1, 0], ['added', 'b', -1, 1]],
  );
});

test('docChanges() reports what was added, modified and removed since the previous snapshot', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/a', { n: 1 });
  control.seed('notes/b', { n: 2 });
  control.seed('notes/c', { n: 3 });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  const describe = () =>
    heard.last().docChanges().map((change) => [change.type, change.doc.id, change.oldIndex, change.newIndex]);

  control.remoteSet('notes/b', { n: 20 });
  assert.deepEqual(describe(), [['modified', 'b', 1, 1]]);

  control.remoteDelete('notes/a');
  assert.deepEqual(describe(), [['removed', 'a', 0, -1]]);
  const [removed] = heard.last().docChanges();
  assert.equal(removed.doc.exists, true, 'a removal still carries the last body the listener saw');
  assert.deepEqual(removed.doc.data(), { n: 1 });

  control.remoteSet('notes/d', { n: 4 });
  assert.deepEqual(describe(), [['added', 'd', -1, 2]]);
});

test('onSnapshot returns an unsubscribe function: idempotent, and nothing is delivered after it', async () => {
  const { clock, db, control } = await open();
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  assert.equal(heard.snaps.length, 1);
  heard.stop();
  heard.stop();
  control.remoteSet('notes/a', { n: 1 });
  await clock.advance(50);
  assert.equal(heard.snaps.length, 1);

  const early = listen(db.collection('notes'));
  early.stop();
  await clock.advance(50);
  assert.equal(early.snaps.length, 0, 'unsubscribing before the first answer cancels it');
});

test('control.subscriptions counts active and total onSnapshot calls per path', async () => {
  const { db, control } = await open();
  assert.deepEqual(control.subscriptions, {});
  const stopFirst = db.collection('notes').onSnapshot(() => {});
  db.doc('notes/n1').onSnapshot(() => {});
  assert.deepEqual(control.subscriptions, {
    notes: { active: 1, total: 1 },
    'notes/n1': { active: 1, total: 1 },
  });
  stopFirst();
  stopFirst();
  assert.deepEqual(control.subscriptions.notes, { active: 0, total: 1 });
  db.collection('notes').onSnapshot(() => {});
  db.collection('notes').onSnapshot(() => {});
  assert.deepEqual(control.subscriptions.notes, { active: 2, total: 3 });
});

test('the 65th active subscription is refused with resource_exhausted on its error callback', async () => {
  const { clock, db } = await open();
  const notes = db.collection('notes');
  for (let i = 0; i < 64; i += 1) notes.onSnapshot(() => {});
  const extra = listen(notes);
  await clock.advance(5);
  assert.equal(extra.snaps.length, 0);
  assert.equal(extra.errors.length, 1);
  assert.equal(extra.errors[0].code, 'resource_exhausted');
});

// ---------------------------------------------------------------- writes

test('a successful set shows at once as pending, then confirmed, then the promise resolves', async () => {
  const { clock, db } = await open();
  const ref = db.doc('notes/n1');
  const log = [];
  db.collection('notes').onSnapshot((snap) => {
    const ids = snap.docs.map((doc) => doc.id).join(',');
    log.push(`[${ids}] ${snap.metadata.hasPendingWrites ? 'pending' : 'confirmed'}`);
  });
  await clock.advance(5);
  assert.deepEqual(log, ['[] confirmed']);

  const done = ref.set({ text: 'hello' }).then(() => log.push('resolved'));
  assert.deepEqual(log, ['[] confirmed', '[n1] pending'], 'the write shows before set() returns');
  await clock.advance(4);
  assert.equal(log.length, 2, 'not confirmed before latency has passed');
  await clock.advance(1);
  await done;
  assert.deepEqual(log, ['[] confirmed', '[n1] pending', '[n1] confirmed', 'resolved']);
});

test('a pending document carries hasPendingWrites true, and false once confirmed', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/a', { n: 1 });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  const done = db.doc('notes/b').set({ n: 2 });
  assert.deepEqual(summary(heard.last()), {
    docs: [['a', { n: 1 }, false], ['b', { n: 2 }, true]],
    fromCache: false,
    pending: true,
  });
  await clock.advance(5);
  await done;
  assert.deepEqual(summary(heard.last()), {
    docs: [['a', { n: 1 }, false], ['b', { n: 2 }, false]],
    fromCache: false,
    pending: false,
  });
});

test('writes are confirmed after options.latency ms', async () => {
  const { clock, db } = await open({ latency: 20 });
  const promise = db.doc('notes/n1').set({ n: 1 });
  const settled = isSettled(promise);
  await clock.advance(19);
  assert.equal(settled(), false);
  await clock.advance(1);
  assert.equal(settled(), true);
});

test('set replaces the whole document, creating it if absent', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello', pinned: true });
  const writes = Promise.all([db.doc('notes/n1').set({ text: 'bye' }), db.doc('notes/n2').set({ text: 'new' })]);
  await clock.advance(5);
  await writes;
  assert.deepEqual(control.dump(), { 'notes/n1': { text: 'bye' }, 'notes/n2': { text: 'new' } });
});

test('update merges into the document: nested objects merge, anything else replaces the field', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello', pinned: true, tags: ['a', 'b'], style: { color: 'red', size: 2 } });
  const write = db.doc('notes/n1').update({ text: 'bye', tags: ['c'], style: { size: 3 } });
  await clock.advance(5);
  await write;
  assert.deepEqual(control.dump()['notes/n1'], {
    text: 'bye',
    pinned: true,
    tags: ['c'],
    style: { color: 'red', size: 3 },
  });
});

test('update on a missing document rejects { code: \'invalid_argument\' } and creates nothing', async () => {
  const { clock, db, control } = await open();
  const result = outcome(db.doc('notes/nope').update({ text: 'x' }));
  await clock.advance(5);
  const { ok, error } = await result;
  assert.equal(ok, false);
  assert.equal(error.code, 'invalid_argument');
  assert.equal(typeof error.message, 'string');
  assert.deepEqual(control.dump(), {});
});

test('delete removes the document and is idempotent', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  control.seed('notes/n1/replies/r1', { text: 'nested documents survive' });
  const first = outcome(db.doc('notes/n1').delete());
  await clock.advance(5);
  assert.equal((await first).ok, true);
  const again = outcome(db.doc('notes/n1').delete());
  await clock.advance(5);
  assert.equal((await again).ok, true);
  assert.deepEqual(control.dump(), { 'notes/n1/replies/r1': { text: 'nested documents survive' } });
});

test('a pending delete hides the document at once', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  const done = db.doc('notes/n1').delete();
  assert.deepEqual(summary(heard.last()), { docs: [], fromCache: false, pending: true });
  await clock.advance(5);
  await done;
  assert.deepEqual(summary(heard.last()), { docs: [], fromCache: false, pending: false });
});

test('a written body is a copy: changing the caller\'s object afterwards changes nothing', async () => {
  const { clock, db, control } = await open();
  const body = { text: 'hello' };
  const write = db.doc('notes/n1').set(body);
  body.text = 'changed';
  await clock.advance(5);
  await write;
  assert.deepEqual(control.dump()['notes/n1'], { text: 'hello' });
});

test('a body that is not a plain JSON object rejects invalid_argument and shows nothing', async () => {
  const { clock, db, control } = await open();
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  const bodies = [
    ['an array', ['a']],
    ['null', null],
    ['a string', 'text'],
    ['undefined', undefined],
    ['an undefined field', { text: undefined }],
    ['NaN', { n: Number.NaN }],
    ['Infinity', { n: Number.POSITIVE_INFINITY }],
    ['a function', { fn() {} }],
    ['a Date', { when: new Date(0) }],
    ['a nested undefined', { a: { b: [undefined] } }],
  ];
  for (const [name, body] of bodies) {
    const result = outcome(db.doc('notes/n1').set(body));
    await clock.advance(5);
    const { ok, error } = await result;
    assert.equal(ok, false, name);
    assert.equal(error.code, 'invalid_argument', name);
  }
  assert.equal(heard.snaps.length, 1, 'an invalid body never reaches a listener');
  assert.deepEqual(control.dump(), {});
});

test('a body nested deeper than 32 levels or larger than 256 KiB rejects invalid_argument', async () => {
  const { clock, db } = await open();
  let deep = { leaf: true };
  for (let i = 0; i < 32; i += 1) deep = { child: deep };
  const tooDeep = outcome(db.doc('notes/deep').set(deep));
  const tooBig = outcome(db.doc('notes/big').set({ text: 'x'.repeat(256 * 1024) }));
  const fits = outcome(db.doc('notes/fits').set({ text: 'x'.repeat(200 * 1024) }));
  await clock.advance(5);
  assert.equal((await tooDeep).error.code, 'invalid_argument');
  assert.equal((await tooBig).error.code, 'invalid_argument');
  assert.equal((await fits).ok, true);
});

test('collection.add() creates a document under a fresh id and resolves its ref', async () => {
  const { clock, db, control } = await open();
  const promise = db.collection('notes').add({ text: 'hello' });
  await clock.advance(5);
  const ref = await promise;
  assert.match(ref.id, /^[A-Za-z0-9]{20}$/);
  assert.deepEqual(control.dump(), { [ref.path]: { text: 'hello' } });
});

test('control.writes logs op, path, data, and when each write started and settled', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  assert.deepEqual(control.writes, []);
  const set = db.doc('notes/n2').set({ text: 'new' });
  assert.equal(control.writes.length, 1);
  assert.equal(control.writes[0].settledAt, null, 'in flight');
  await clock.advance(5);
  await set;
  const update = db.doc('notes/n1').update({ text: 'bye' });
  await clock.advance(5);
  await update;
  const remove = db.doc('notes/n1').delete();
  await clock.advance(5);
  await remove;
  assert.deepEqual(
    control.writes.map(({ op, path, data, code }) => ({ op, path, data, code })),
    [
      { op: 'set', path: 'notes/n2', data: { text: 'new' }, code: null },
      { op: 'update', path: 'notes/n1', data: { text: 'bye' }, code: null },
      { op: 'delete', path: 'notes/n1', data: null, code: null },
    ],
  );
  for (const write of control.writes) {
    assert.equal(typeof write.startedAt, 'number');
    assert.ok(write.settledAt > write.startedAt);
  }
});

test('control.writes orders starts and settlements exactly, so overlapping writes can be told apart', async () => {
  const { clock, db, control } = await open();
  const ref = db.doc('notes/n1');
  const overlapping = Promise.all([ref.set({ n: 1 }), ref.set({ n: 2 })]);
  await clock.advance(5);
  await overlapping;
  const third = ref.set({ n: 3 });
  await clock.advance(5);
  await third;
  const [first, second, last] = control.writes;
  assert.ok(second.startedAt < first.settledAt, 'the second write started while the first was in flight');
  assert.ok(last.startedAt > first.settledAt && last.startedAt > second.settledAt, 'the third did not overlap');
});

test('control.writes records the rejection code of a failed write', async () => {
  const { clock, db, control } = await open();
  const result = outcome(db.doc('notes/nope').update({ text: 'x' }));
  await clock.advance(5);
  await result;
  assert.equal(control.writes[0].code, 'invalid_argument');
  assert.ok(control.writes[0].settledAt > control.writes[0].startedAt);
});

test('control.writes flags a write that was started from inside a snapshot callback', async () => {
  const { clock, db, control } = await open();
  let reacted = false;
  db.doc('notes/n1').onSnapshot(() => {
    if (reacted) return;
    reacted = true;
    db.doc('notes/echo').set({ n: 1 }).catch(() => {});
  });
  await clock.advance(5);
  const outside = db.doc('notes/n2').set({ n: 2 });
  await clock.advance(5);
  await outside;
  assert.deepEqual(
    control.writes.map((write) => [write.path, write.fromListener]),
    [['notes/echo', true], ['notes/n2', false]],
  );
});

// ---------------------------------------------------------------- refused and failed writes

test('with canWrite false a set shows as pending, is rolled back in a snapshot, then rejects invalid_argument', async () => {
  const { clock, db, control } = await open({ canWrite: false });
  const log = [];
  db.collection('notes').onSnapshot((snap) => {
    const ids = snap.docs.map((doc) => doc.id).join(',');
    log.push(`[${ids}] ${snap.metadata.hasPendingWrites ? 'pending' : 'confirmed'}`);
  });
  await clock.advance(5);
  const done = db.doc('notes/n1').set({ text: 'hello' }).then(
    () => log.push('resolved'),
    (error) => log.push(`rejected ${error.code}`),
  );
  assert.deepEqual(log, ['[] confirmed', '[n1] pending']);
  await clock.advance(5);
  await done;
  assert.deepEqual(log, ['[] confirmed', '[n1] pending', '[] confirmed', 'rejected invalid_argument']);
  assert.deepEqual(control.dump(), {});
});

test('control.refuseWrites(code) refuses every write with that code until it is turned off', async () => {
  const { clock, db, control } = await open();
  control.refuseWrites('quota_exceeded');
  const first = outcome(db.doc('notes/n1').set({ n: 1 }));
  const second = outcome(db.doc('notes/n2').set({ n: 2 }));
  await clock.advance(5);
  assert.equal((await first).error.code, 'quota_exceeded');
  assert.equal((await second).error.code, 'quota_exceeded');
  assert.equal(typeof (await first).error.message, 'string');
  control.refuseWrites(null);
  const third = outcome(db.doc('notes/n3').set({ n: 3 }));
  await clock.advance(5);
  assert.equal((await third).ok, true);
  assert.deepEqual(control.dump(), { 'notes/n3': { n: 3 } });
});

test('a refused update or delete is rolled back to the stored document', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  control.refuseWrites('invalid_argument');

  const update = outcome(db.doc('notes/n1').update({ text: 'bye' }));
  assert.deepEqual(summary(heard.last()).docs, [['n1', { text: 'bye' }, true]]);
  await clock.advance(5);
  assert.equal((await update).error.code, 'invalid_argument');
  assert.deepEqual(summary(heard.last()).docs, [['n1', { text: 'hello' }, false]]);

  const remove = outcome(db.doc('notes/n1').delete());
  assert.deepEqual(summary(heard.last()).docs, []);
  await clock.advance(5);
  assert.equal((await remove).error.code, 'invalid_argument');
  assert.deepEqual(summary(heard.last()).docs, [['n1', { text: 'hello' }, false]]);
  assert.deepEqual(control.dump(), { 'notes/n1': { text: 'hello' } });
});

test('control.failNext(code) fails the next write only', async () => {
  const { clock, db, control } = await open();
  control.failNext('unavailable');
  const first = outcome(db.doc('notes/n1').set({ n: 1 }));
  await clock.advance(5);
  const second = outcome(db.doc('notes/n1').set({ n: 1 }));
  await clock.advance(5);
  assert.equal((await first).error.code, 'unavailable');
  assert.equal((await second).ok, true);
});

test('control.failNext(code, times) fails exactly that many writes', async () => {
  const { clock, db, control } = await open();
  control.failNext('unavailable', 2);
  const results = [];
  for (let i = 0; i < 3; i += 1) {
    const result = outcome(db.doc('notes/n1').set({ n: i }));
    await clock.advance(5);
    results.push(await result);
  }
  assert.deepEqual(results.map((result) => (result.ok ? 'ok' : result.error.code)), ['unavailable', 'unavailable', 'ok']);
  assert.deepEqual(control.dump(), { 'notes/n1': { n: 2 } });
});

test('a failed write shows as pending and is rolled back before it rejects', async () => {
  const { clock, db, control } = await open();
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  control.failNext('unavailable');
  const result = outcome(db.doc('notes/n1').set({ n: 1 }));
  assert.deepEqual(summary(heard.last()), { docs: [['n1', { n: 1 }, true]], fromCache: false, pending: true });
  await clock.advance(5);
  await result;
  assert.deepEqual(summary(heard.last()), { docs: [], fromCache: false, pending: false });
});

test('writing under another user\'s data/users/<other>/ rejects invalid_argument', async () => {
  const { clock, db, control } = await open({ uid: 'u_me' });
  const foreign = outcome(db.doc('data/users/u_other/todo').set({ schema: 1 }));
  const nested = outcome(db.doc('data/users/u_other/todo/tasks/t1').set({ title: 'x' }));
  const removal = outcome(db.doc('data/users/u_other/todo').delete());
  const own = outcome(db.doc('data/users/u_me/todo').set({ schema: 1 }));
  await clock.advance(5);
  assert.equal((await foreign).error.code, 'invalid_argument');
  assert.equal((await nested).error.code, 'invalid_argument');
  assert.equal((await removal).error.code, 'invalid_argument');
  assert.equal((await own).ok, true);
  assert.deepEqual(control.dump(), { 'data/users/u_me/todo': { schema: 1 } });
});

test('another user\'s documents under data/users/ read as non-existent', async () => {
  const { clock, db, control } = await open({ uid: 'u_me' });
  control.seed('data/users/u_other/todo', { schema: 1 });
  control.seed('data/users/u_other/todo/tasks/t1', { title: 'private' });
  const doc = listen(db.doc('data/users/u_other/todo'));
  const tasks = listen(db.collection('data/users/u_other/todo/tasks'));
  const got = db.doc('data/users/u_other/todo').get();
  await clock.advance(5);
  assert.equal(doc.last().exists, false);
  assert.equal(tasks.last().empty, true);
  assert.equal((await got).exists, false);
});

// ---------------------------------------------------------------- another device

test('control.remoteSet() delivers another device\'s write to listeners, confirmed', async () => {
  const { clock, db, control } = await open();
  const heard = listen(db.collection('notes'));
  const doc = listen(db.doc('notes/n1'));
  await clock.advance(5);
  control.remoteSet('notes/n1', { text: 'from my phone' });
  assert.deepEqual(summary(heard.last()), {
    docs: [['n1', { text: 'from my phone' }, false]],
    fromCache: false,
    pending: false,
  });
  assert.deepEqual(doc.last().data(), { text: 'from my phone' });
  assert.deepEqual(control.dump(), { 'notes/n1': { text: 'from my phone' } });
  assert.deepEqual(control.writes, [], 'another device\'s writes are not this page\'s writes');
});

test('control.remoteDelete() removes a document for listeners', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  control.remoteDelete('notes/n1');
  assert.deepEqual(summary(heard.last()), { docs: [], fromCache: false, pending: false });
  assert.deepEqual(control.dump(), {});
});

test('a listener hears nothing when a change leaves its view the same', async () => {
  const { clock, db, control } = await open();
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  control.remoteSet('elsewhere/e1', { n: 1 });
  control.remoteDelete('notes/never-existed');
  assert.equal(heard.snaps.length, 1);
});

test('an update still in flight when another device deletes the document rejects invalid_argument', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'hello' });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  const result = outcome(db.doc('notes/n1').update({ text: 'bye' }));
  control.remoteDelete('notes/n1');
  assert.deepEqual(summary(heard.last()).docs, [], 'the pending update cannot bring the document back');
  await clock.advance(5);
  assert.equal((await result).error.code, 'invalid_argument');
  assert.deepEqual(control.dump(), {});
});

// ---------------------------------------------------------------- answers from cache only

test('after control.cacheFirst() the first snapshot comes from cache: fromCache true, holding what was stored', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { text: 'saved on an earlier visit' });
  control.cacheFirst();
  const heard = listen(db.collection('notes'));
  const doc = listen(db.doc('notes/n1'));
  await clock.advance(0);
  assert.deepEqual(summary(heard.last()), {
    docs: [['n1', { text: 'saved on an earlier visit' }, false]],
    fromCache: true,
    pending: false,
  });
  assert.equal(heard.last().docs[0].metadata.fromCache, true);
  assert.equal(doc.last().metadata.fromCache, true);
});

test('after control.cacheFirst() no confirmed snapshot follows until control.goOnline()', async () => {
  const { clock, db, control } = await open();
  control.cacheFirst();
  const heard = listen(db.collection('notes'));
  await clock.advance(120_000);
  assert.equal(heard.snaps.length, 1);
  assert.equal(heard.last().metadata.fromCache, true);

  control.goOnline();
  await clock.advance(4);
  assert.equal(heard.snaps.length, 1);
  await clock.advance(1);
  assert.equal(heard.snaps.length, 2);
  assert.deepEqual(summary(heard.last()), { docs: [], fromCache: false, pending: false });
});

test('what another device saved while this page was cut off arrives only after goOnline()', async () => {
  const { clock, db, control } = await open();
  control.cacheFirst();
  control.remoteSet('notes/n1', { text: 'saved from my phone' });
  const heard = listen(db.collection('notes'));
  await clock.advance(60_000);
  assert.deepEqual(summary(heard.last()), { docs: [], fromCache: true, pending: false }, 'the cache is empty, the store is not');
  control.goOnline();
  await clock.advance(5);
  assert.deepEqual(summary(heard.last()), {
    docs: [['n1', { text: 'saved from my phone' }, false]],
    fromCache: false,
    pending: false,
  });
});

test('a write made while cut off shows as pending and settles only after goOnline()', async () => {
  const { clock, db, control } = await open();
  control.cacheFirst();
  const heard = listen(db.collection('notes'));
  await clock.advance(0);
  const promise = db.doc('notes/n1').set({ n: 1 });
  const settled = isSettled(promise);
  assert.deepEqual(summary(heard.last()), { docs: [['n1', { n: 1 }, true]], fromCache: true, pending: true });
  await clock.advance(60_000);
  assert.equal(settled(), false);
  assert.equal(control.writes[0].settledAt, null);
  assert.deepEqual(control.dump(), {});

  control.goOnline();
  await clock.advance(5);
  await promise;
  assert.deepEqual(summary(heard.last()), { docs: [['n1', { n: 1 }, false]], fromCache: false, pending: false });
  assert.deepEqual(control.dump(), { 'notes/n1': { n: 1 } });
});

test('a write made before the first answer lands shows in a fromCache snapshot of only what is known locally', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/a', { n: 1 });
  const heard = listen(db.collection('notes'));
  const done = db.doc('notes/b').set({ n: 2 });
  assert.deepEqual(summary(heard.last()), { docs: [['b', { n: 2 }, true]], fromCache: true, pending: true });
  await clock.advance(5);
  await done;
  assert.deepEqual(summary(heard.last()), {
    docs: [['a', { n: 1 }, false], ['b', { n: 2 }, false]],
    fromCache: false,
    pending: false,
  });
  assert.ok(heard.snaps.some((snap) => snap.metadata.fromCache === false && snap.size === 2));
});

test('control.cacheFirst() during a session re-delivers the view flagged fromCache: a cached snapshot can follow a confirmed one', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { n: 1 });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  assert.equal(heard.last().metadata.fromCache, false);
  control.cacheFirst();
  assert.equal(heard.snaps.length, 2);
  assert.deepEqual(summary(heard.last()), { docs: [['n1', { n: 1 }, false]], fromCache: true, pending: false });
  control.remoteDelete('notes/n1');
  assert.equal(heard.snaps.length, 2, 'cut off: another device\'s change does not arrive');
  control.goOnline();
  await clock.advance(5);
  assert.deepEqual(summary(heard.last()), { docs: [], fromCache: false, pending: false });
});

test('get() while cut off resolves from cache with fromCache true', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/n1', { n: 1 });
  control.cacheFirst();
  control.remoteSet('notes/n2', { n: 2 });
  const promise = db.collection('notes').get();
  await clock.advance(5);
  const snap = await promise;
  assert.equal(snap.metadata.fromCache, true);
  assert.deepEqual(snap.docs.map((doc) => doc.id), ['n1']);
});

// ---------------------------------------------------------------- terminal listener errors

test('control.listenerError(code) gives every listener one terminal error, after which it hears nothing', async () => {
  const { clock, db, control } = await open();
  const notes = listen(db.collection('notes'));
  const doc = listen(db.doc('notes/n1'));
  const stopped = listen(db.collection('notes'));
  await clock.advance(5);
  stopped.stop();
  control.listenerError('unavailable');
  assert.equal(notes.errors.length, 1);
  assert.equal(notes.errors[0].code, 'unavailable');
  assert.equal(typeof notes.errors[0].message, 'string');
  assert.equal(doc.errors.length, 1);
  assert.equal(stopped.errors.length, 0, 'an unsubscribed listener is told nothing');

  control.remoteSet('notes/n1', { n: 1 });
  control.listenerError('unavailable');
  await clock.advance(50);
  assert.equal(notes.snaps.length, 1);
  assert.equal(notes.errors.length, 1, 'at most one error per listener');
  assert.equal(control.subscriptions.notes.active, 0);
});

test('control.listenerError(code) ends a listener that is still waiting for its first answer', async () => {
  const { clock, db, control } = await open();
  const heard = listen(db.collection('notes'));
  control.listenerError('revoked');
  await clock.advance(50);
  assert.equal(heard.snaps.length, 0);
  assert.equal(heard.errors.length, 1);
});

test('a listener without an error callback is ended without throwing', async () => {
  const { clock, db, control } = await open();
  const snaps = [];
  db.collection('notes').onSnapshot((snap) => snaps.push(snap));
  await clock.advance(5);
  control.listenerError('unavailable');
  control.remoteSet('notes/n1', { n: 1 });
  assert.equal(snaps.length, 1);
});

test('after a revoked listener error every call fails: writes and reads reject revoked, new listeners error', async () => {
  const { clock, db, control } = await open();
  listen(db.collection('notes'));
  await clock.advance(5);
  control.listenerError('revoked');
  const write = outcome(db.doc('notes/n1').set({ n: 1 }));
  const read = outcome(db.doc('notes/n1').get());
  const late = listen(db.collection('notes'));
  await clock.advance(5);
  assert.equal((await write).error.code, 'revoked');
  assert.equal((await read).error.code, 'revoked');
  assert.equal(late.snaps.length, 0);
  assert.equal(late.errors[0].code, 'revoked');
  assert.deepEqual(control.dump(), {});
});

test('a listener error other than revoked leaves writes working', async () => {
  const { clock, db, control } = await open();
  listen(db.collection('notes'));
  await clock.advance(5);
  control.listenerError('resource_exhausted');
  const write = outcome(db.doc('notes/n1').set({ n: 1 }));
  await clock.advance(5);
  assert.equal((await write).ok, true);
});

// ---------------------------------------------------------------- queries

test('orderBy sorts by a field with documents missing it last; desc reverses', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/a', { rank: 2 });
  control.seed('notes/b', { rank: 1 });
  control.seed('notes/c', { other: true });
  const ascending = db.collection('notes').orderBy('rank').get();
  const descending = db.collection('notes').orderBy('rank', 'desc').get();
  await clock.advance(5);
  assert.deepEqual((await ascending).docs.map((doc) => doc.id), ['b', 'a', 'c']);
  assert.deepEqual((await descending).docs.map((doc) => doc.id), ['a', 'b', 'c']);
});

test('where filters on a top-level field and limit keeps the first n', async () => {
  const { clock, db, control } = await open();
  control.seed('notes/a', { done: true, rank: 1 });
  control.seed('notes/b', { done: false, rank: 2 });
  control.seed('notes/c', { done: true, rank: 3 });
  const done = db.collection('notes').where('done', '==', true).get();
  const high = db.collection('notes').where('rank', '>=', 2).limit(1).get();
  const heard = listen(db.collection('notes').where('done', '==', false));
  await clock.advance(5);
  assert.deepEqual((await done).docs.map((doc) => doc.id), ['a', 'c']);
  assert.deepEqual((await high).docs.map((doc) => doc.id), ['b']);
  assert.deepEqual(heard.last().docs.map((doc) => doc.id), ['b']);
  assert.deepEqual(control.subscriptions.notes, { active: 1, total: 1 });
});

// ---------------------------------------------------------------- timing of a write's first echo

test('with echo \'microtask\' the pending snapshot arrives after the call returns and before any timer', async () => {
  const { clock, db } = await open({ echo: 'microtask' });
  const heard = listen(db.collection('notes'));
  await clock.advance(5);
  const done = db.doc('notes/n1').set({ n: 1 });
  assert.equal(heard.snaps.length, 1, 'nothing yet within the caller\'s own turn');
  await Promise.resolve();
  assert.equal(heard.snaps.length, 2);
  assert.deepEqual(summary(heard.last()), { docs: [['n1', { n: 1 }, true]], fromCache: false, pending: true });
  await clock.advance(5);
  await done;
  assert.deepEqual(summary(heard.last()), { docs: [['n1', { n: 1 }, false]], fromCache: false, pending: false });
});

// ---------------------------------------------------------------- timers and loading

test('the fake uses real timers when none are given', async () => {
  const { claude, control } = createFakeClaude({ latency: 1 });
  const db = await claude.use('db');
  await db.doc('notes/n1').set({ n: 1 });
  assert.deepEqual(control.dump(), { 'notes/n1': { n: 1 } });
});

test('loaded as a classic script it defines createFakeClaude on the global object', async () => {
  const source = readFileSync(new URL('../support/fake-claude.cjs', import.meta.url), 'utf8');
  const page = vm.createContext({ setTimeout, clearTimeout });
  vm.runInContext(source, page, { filename: 'fake-claude.cjs' });
  assert.equal(typeof page.createFakeClaude, 'function');
  const { claude, control } = page.createFakeClaude({ latency: 1 });
  const db = await claude.use('db');
  await db.doc('notes/n1').set({ n: 1 });
  assert.equal(JSON.stringify(control.dump()), '{"notes/n1":{"n":1}}');
});
