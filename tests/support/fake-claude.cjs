/*
 * A stand-in for the host page's `window.claude`, for tests only.
 *
 * It is as strict as the real document store is known to be, because a double that
 * forgives more than the real thing hides the bugs that lose people's data. One classic
 * script with no imports: unit tests `require` it, browser tests inject it into the page.
 *
 *   const { claude, control } = createFakeClaude(options);
 *
 * Options (all optional; unknown ones are ignored):
 *   useDelay   ms before claude.use() resolves (default 0, still asynchronous)
 *   hang       true: claude.use() never settles
 *   db, user   false: claude.use() resolves null for that name
 *   uid        what user.id() resolves (default 'u_test'; null allowed)
 *   canWrite   what user.can('data.write') resolves (default true; false or null allowed).
 *              false also makes the store refuse every write, as it does for a view-only viewer.
 *   latency    ms until the store answers a read, a write or a new listener (default 5)
 *   echo       'sync' (default): a write reaches listeners before the call returns;
 *              'microtask': right after the caller's own turn. The real runtime only promises
 *              "immediately", so code under test should hold under both.
 *   hotData    what claude.hot.data holds
 *   setTimeout, clearTimeout   timers to use instead of the real ones
 *
 * Controls:
 *   seed(path, body)        store a document without telling anyone (use before the page starts)
 *   dump()                  every stored document: { [path]: body }
 *   writes                  one entry per set/update/delete this page started:
 *                           { op, path, data, startedAt, settledAt, code, fromListener }.
 *                           startedAt/settledAt are ticks of one counter, not milliseconds: every
 *                           start and every settlement takes the next tick, so order is exact and
 *                           two writes overlap exactly when the later one's startedAt is below the
 *                           earlier one's settledAt (null while in flight). code is the rejection
 *                           code or null. fromListener is true when the write was started from
 *                           inside a snapshot or error callback.
 *   subscriptions           { [path]: { active, total } } onSnapshot calls per path
 *   remoteSet(path, body), remoteDelete(path)   a change made on another device
 *   failNext(code, times = 1)   the next `times` writes fail with `code`
 *   refuseWrites(code)      every write is refused with `code` until refuseWrites(null)
 *   cacheFirst()            cut the page off from the store: listeners are answered from what was
 *                           stored at that moment, flagged fromCache, and nothing is confirmed
 *   goOnline()              reconnect: the store answers every listener and settles held writes
 *   listenerError(code)     terminal error to every listener; 'revoked' also fails every later call
 *   hotSnapshot()           what the function given to claude.hot.snapshot() returns
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.createFakeClaude = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SEGMENT = /^[A-Za-z0-9_\-.~:@+]+$/;
  const MAX_SEGMENT_BYTES = 200;
  const MAX_PATH_BYTES = 1000;
  const MAX_SEGMENTS = 16;
  const MAX_BODY_BYTES = 256 * 1024;
  const MAX_BODY_DEPTH = 32;
  const MAX_SUBSCRIPTIONS = 64;
  const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const NO_DOCUMENTS = new Map();
  const PLAIN_QUERY = Object.freeze({ filters: Object.freeze([]), order: null, limit: null });

  const OPERATORS = {
    '==': (field, value) => field === value,
    '!=': (field, value) => field !== undefined && field !== value,
    '<': (field, value) => typeof field === typeof value && field < value,
    '<=': (field, value) => typeof field === typeof value && field <= value,
    '>': (field, value) => typeof field === typeof value && field > value,
    '>=': (field, value) => typeof field === typeof value && field >= value,
    in: (field, value) => Array.isArray(value) && value.includes(field),
    'not-in': (field, value) => field !== undefined && Array.isArray(value) && !value.includes(field),
    'array-contains': (field, value) => Array.isArray(field) && field.includes(value),
  };

  /** Every rejection and listener error is a plain object of this shape, never an Error. */
  function dbError(code, message) {
    return { code, message };
  }

  // Works for objects from another realm too (a page's objects seen from an injected script).
  function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === null || Object.getPrototypeOf(proto) === null;
  }

  /** Split and check a path; throws the TypeError the real builders throw. */
  function parsePath(path, kind) {
    if (typeof path !== 'string' || path === '') {
      throw new TypeError(`A ${kind} path must be a non-empty string`);
    }
    const segments = path.split('/');
    for (const segment of segments) {
      if (segment === '') throw new TypeError(`Path "${path}" has an empty segment`);
      if (segment === '.' || segment === '..') throw new TypeError(`Path segment "${segment}" is not allowed`);
      if (!SEGMENT.test(segment)) {
        throw new TypeError(`Path segment "${segment}" may hold only letters, digits and _ - . ~ : @ +`);
      }
      if (segment.length > MAX_SEGMENT_BYTES) {
        throw new TypeError(`A path segment may be at most ${MAX_SEGMENT_BYTES} bytes long`);
      }
    }
    if (segments.length > MAX_SEGMENTS) {
      throw new TypeError(`Path "${path}" has ${segments.length} segments; at most ${MAX_SEGMENTS} are allowed`);
    }
    if (path.length > MAX_PATH_BYTES) throw new TypeError(`A path may be at most ${MAX_PATH_BYTES} bytes long`);
    const even = segments.length % 2 === 0;
    if (kind === 'document' && !even) {
      throw new TypeError(`A document path has an even number of segments; "${path}" has ${segments.length}`);
    }
    if (kind === 'collection' && even) {
      throw new TypeError(`A collection path has an odd number of segments; "${path}" has ${segments.length}`);
    }
    return segments;
  }

  function childPath(path, relative, kind) {
    if (typeof relative !== 'string' || relative === '') {
      throw new TypeError(`A ${kind} path under "${path}" must be a non-empty string`);
    }
    return `${path}/${relative}`;
  }

  function parentOf(path) {
    return path.slice(0, path.lastIndexOf('/'));
  }

  function utf8Length(text) {
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    }
    return bytes;
  }

  /** A frozen deep copy of a JSON value; throws a TypeError naming the first thing that is not JSON. */
  function freezeJson(value, depth) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new TypeError('a number that is not finite');
      return value;
    }
    const isArray = Array.isArray(value);
    if (!isArray && !isPlainObject(value)) throw new TypeError(`a value of type ${typeof value}`);
    if (depth > MAX_BODY_DEPTH) throw new TypeError(`more than ${MAX_BODY_DEPTH} levels of nesting`);
    if (isArray) return Object.freeze(value.map((item) => freezeJson(item, depth + 1)));
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = freezeJson(value[key], depth + 1);
    return Object.freeze(copy);
  }

  /** @returns {{ body: object } | { problem: string }} */
  function prepareBody(data) {
    if (!isPlainObject(data)) return { problem: 'A document body must be a plain JSON object' };
    try {
      const body = freezeJson(data, 1);
      if (utf8Length(JSON.stringify(body)) > MAX_BODY_BYTES) {
        return { problem: 'A document body may be at most 256 KiB' };
      }
      return { body };
    } catch (reason) {
      return { problem: `A document body must be a plain JSON object; it holds ${reason.message}` };
    }
  }

  function mergeBodies(base, patch) {
    const merged = {};
    for (const key of Object.keys(base)) merged[key] = base[key];
    for (const key of Object.keys(patch)) {
      merged[key] = isPlainObject(base[key]) && isPlainObject(patch[key]) ? mergeBodies(base[key], patch[key]) : patch[key];
    }
    return Object.freeze(merged);
  }

  function randomId() {
    let id = '';
    for (let i = 0; i < 20; i += 1) id += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
    return id;
  }

  function makeDoc(id, data, fromCache, pending) {
    return Object.freeze({
      id,
      exists: data !== undefined,
      data: () => data,
      metadata: Object.freeze({ fromCache, hasPendingWrites: pending }),
    });
  }

  function sameDoc(doc, data, fromCache, pending) {
    return doc.data() === data && doc.metadata.fromCache === fromCache && doc.metadata.hasPendingWrites === pending;
  }

  function diffDocs(before, after) {
    const oldIndex = new Map(before.map((doc, index) => [doc.id, index]));
    const newIds = new Set(after.map((doc) => doc.id));
    const changes = [];
    before.forEach((doc, index) => {
      if (!newIds.has(doc.id)) changes.push(Object.freeze({ type: 'removed', doc, oldIndex: index, newIndex: -1 }));
    });
    after.forEach((doc, index) => {
      if (!oldIndex.has(doc.id)) {
        changes.push(Object.freeze({ type: 'added', doc, oldIndex: -1, newIndex: index }));
      } else if (before[oldIndex.get(doc.id)] !== doc) {
        changes.push(Object.freeze({ type: 'modified', doc, oldIndex: oldIndex.get(doc.id), newIndex: index }));
      }
    });
    return Object.freeze(changes);
  }

  function compareIds(a, b) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  function sortRows(rows, order) {
    rows.sort(compareIds);
    if (!order) return rows;
    const having = rows.filter((row) => row.data[order.field] !== undefined);
    const missing = rows.filter((row) => row.data[order.field] === undefined);
    having.sort((a, b) => {
      const x = a.data[order.field];
      const y = b.data[order.field];
      if (x < y) return order.descending ? 1 : -1;
      if (x > y) return order.descending ? -1 : 1;
      return compareIds(a, b);
    });
    return having.concat(missing);
  }

  /**
   * @param {object} [options] see the top of this file
   * @returns {{ claude: object, control: object }}
   */
  function createFakeClaude(options) {
    const opts = options || {};
    // Looked up at call time, so a clock installed in the page after this script still applies.
    const setTimer = opts.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    const uid = opts.uid === undefined ? 'u_test' : opts.uid;
    const canWrite = opts.canWrite === undefined ? true : opts.canWrite;
    const latency = typeof opts.latency === 'number' ? opts.latency : 5;

    /** What the store holds: path -> frozen body. */
    const server = new Map();
    /** What this page holds without an answer from the store: an earlier visit's copy, plus its own confirmed writes. */
    let cache = new Map();
    /** Writes not yet settled, oldest first; listeners see them laid over the documents. */
    const pendingWrites = [];
    /** Writes whose answer was due while cut off; they settle after goOnline(). */
    let heldWrites = [];
    const listeners = new Set();
    const failures = [];
    let refusal = null;
    let offline = false;
    let revoked = false;
    let ticks = 0;
    let dispatching = 0;

    const control = {
      writes: [],
      subscriptions: {},
      seed(path, body) {
        server.set(path, checked(path, body));
      },
      dump() {
        const documents = {};
        for (const path of [...server.keys()].sort()) documents[path] = JSON.parse(JSON.stringify(server.get(path)));
        return documents;
      },
      remoteSet(path, body) {
        server.set(path, checked(path, body));
        if (!offline) notifyAll();
      },
      remoteDelete(path) {
        parsePath(path, 'document');
        server.delete(path);
        if (!offline) notifyAll();
      },
      failNext(code, times = 1) {
        for (let i = 0; i < times; i += 1) failures.push(code);
      },
      refuseWrites(code = 'invalid_argument') {
        refusal = code;
      },
      cacheFirst() {
        offline = true;
        cache = new Map(server);
        const views = new Map();
        for (const listener of [...listeners]) deliver(listener, views);
      },
      goOnline() {
        if (!offline) return;
        offline = false;
        for (const listener of listeners) {
          // What it has was not confirmed; the store answers afresh.
          listener.synced = false;
          scheduleAnswer(listener);
        }
        const held = heldWrites;
        heldWrites = [];
        for (const write of held) setTimer(() => settle(write), latency);
      },
      listenerError(code) {
        if (code === 'revoked') revoked = true;
        for (const listener of [...listeners]) {
          end(listener);
          if (typeof listener.error === 'function') {
            callListener(() => listener.error(dbError(code, `The listener on ${listener.path} was ended: ${code}`)));
          }
        }
      },
      hotSnapshot: () => (hotSnapshot ? hotSnapshot() : undefined),
    };

    function checked(path, body) {
      parsePath(path, 'document');
      const prepared = prepareBody(body);
      if (prepared.problem) throw new TypeError(prepared.problem);
      return prepared.body;
    }

    function tick() {
      ticks += 1;
      return ticks;
    }

    function callListener(call) {
      dispatching += 1;
      try {
        call();
      } finally {
        dispatching -= 1;
      }
    }

    // Each viewer's subtree under data/users/ is private: to anyone else it reads as empty and refuses writes.
    function isForeign(path) {
      const match = /^data\/users\/([^/]+)(?:\/|$)/.exec(path);
      return match !== null && match[1] !== uid;
    }

    // ------------------------------------------------------------ views

    function applyWrite(documents, write) {
      if (write.op === 'set') documents.set(write.path, write.body);
      else if (write.op === 'delete') documents.delete(write.path);
      else if (documents.has(write.path)) documents.set(write.path, mergedBody(write, documents.get(write.path)));
    }

    // The same merge of the same two bodies gives the same object, so a document that only
    // went from pending to confirmed keeps its data() identity.
    function mergedBody(write, base) {
      if (!write.merges.has(base)) write.merges.set(base, mergeBodies(base, write.body));
      return write.merges.get(base);
    }

    function viewOf(base, views) {
      if (pendingWrites.length === 0) return base;
      if (!views.has(base)) {
        const view = new Map(base);
        for (const write of pendingWrites) applyWrite(view, write);
        views.set(base, view);
      }
      return views.get(base);
    }

    function baseFor(reader) {
      if (reader.hidden) return NO_DOCUMENTS;
      return reader.synced && !offline ? server : cache;
    }

    function touchedByPendingWrite(reader) {
      return pendingWrites.some((write) => (reader.kind === 'doc' ? write.path : write.parent) === reader.path);
    }

    function rowsOf(reader, view) {
      const prefix = `${reader.path}/`;
      const rows = [];
      for (const [path, data] of view) {
        if (path.startsWith(prefix) && path.indexOf('/', prefix.length) === -1) {
          rows.push({ id: path.slice(prefix.length), path, data });
        }
      }
      const { filters, order, limit } = reader.query;
      const kept = rows.filter((row) => filters.every((filter) => OPERATORS[filter.op](row.data[filter.field], filter.value)));
      const sorted = sortRows(kept, order);
      return limit === null ? sorted : sorted.slice(0, limit);
    }

    /** The snapshot a reader should get now, or null when it equals the last one it got. */
    function snapshotFor(reader, views) {
      const fromCache = !(reader.synced && !offline);
      const view = viewOf(baseFor(reader), views);
      const pending = touchedByPendingWrite(reader);
      const last = reader.last;

      if (reader.kind === 'doc') {
        const data = view.get(reader.path);
        if (last && sameDoc(last.snap, data, fromCache, pending)) return null;
        const snap = makeDoc(reader.id, data, fromCache, pending);
        reader.last = { snap };
        return snap;
      }

      const pendingPaths = new Set(pendingWrites.map((write) => write.path));
      const docs = rowsOf(reader, view).map((row) => {
        const before = last && last.byId.get(row.id);
        const docPending = pendingPaths.has(row.path);
        return before && sameDoc(before, row.data, fromCache, docPending) ? before : makeDoc(row.id, row.data, fromCache, docPending);
      });
      const unchanged =
        last &&
        last.fromCache === fromCache &&
        last.pending === pending &&
        last.docs.length === docs.length &&
        docs.every((doc, index) => doc === last.docs[index]);
      if (unchanged) return null;

      const previous = last ? last.docs : [];
      let changes = null;
      Object.freeze(docs);
      reader.last = { docs, byId: new Map(docs.map((doc) => [doc.id, doc])), fromCache, pending };
      return Object.freeze({
        docs,
        size: docs.length,
        empty: docs.length === 0,
        metadata: Object.freeze({ fromCache, hasPendingWrites: pending }),
        docChanges() {
          if (!changes) changes = diffDocs(previous, docs);
          return changes;
        },
      });
    }

    function deliver(listener, views) {
      if (!listener.active) return;
      const snap = snapshotFor(listener, views);
      if (snap) callListener(() => listener.next(snap));
    }

    function notifyAll() {
      const views = new Map();
      for (const listener of [...listeners]) {
        // Before the store or the cache has answered, a listener knows only this page's own writes.
        if (listener.last === null && !touchedByPendingWrite(listener)) continue;
        deliver(listener, views);
      }
    }

    function echo() {
      if (opts.echo === 'microtask') Promise.resolve().then(notifyAll);
      else notifyAll();
    }

    // ------------------------------------------------------------ listeners and reads

    function scheduleAnswer(listener) {
      setTimer(() => {
        if (!listener.active || offline) return;
        listener.synced = true;
        deliver(listener, new Map());
      }, latency);
    }

    function end(listener) {
      listener.active = false;
      listeners.delete(listener);
      control.subscriptions[listener.path].active -= 1;
    }

    function subscribe(reader, next, error) {
      const counts = control.subscriptions[reader.path] || (control.subscriptions[reader.path] = { active: 0, total: 0 });
      counts.total += 1;
      const refused = revoked ? 'revoked' : listeners.size >= MAX_SUBSCRIPTIONS ? 'resource_exhausted' : null;
      if (refused) {
        setTimer(() => {
          if (typeof error === 'function') {
            callListener(() => error(dbError(refused, `The listener on ${reader.path} could not start: ${refused}`)));
          }
        }, 0);
        return () => {};
      }

      const listener = { ...reader, next, error, active: true, synced: false, last: null };
      listeners.add(listener);
      counts.active += 1;
      if (offline) {
        setTimer(() => {
          if (listener.last === null) deliver(listener, new Map());
        }, 0);
      } else {
        scheduleAnswer(listener);
      }
      return () => {
        if (listener.active) end(listener);
      };
    }

    function read(reader) {
      return new Promise((resolve, reject) => {
        setTimer(() => {
          if (revoked) reject(dbError('revoked', 'This page no longer has the store'));
          else resolve(snapshotFor({ ...reader, synced: true, last: null }, new Map()));
        }, latency);
      });
    }

    // ------------------------------------------------------------ writes

    function plannedFailure(path) {
      if (revoked) return 'revoked';
      if (failures.length > 0) return failures.shift();
      if (refusal) return refusal;
      if (canWrite === false || isForeign(path)) return 'invalid_argument';
      return null;
    }

    function startWrite(op, path, data) {
      const entry = { op, path, data: null, startedAt: tick(), settledAt: null, code: null, fromListener: dispatching > 0 };
      control.writes.push(entry);

      let body = null;
      if (op !== 'delete') {
        const prepared = prepareBody(data);
        if (prepared.problem) {
          // A body the store cannot hold is turned down where the call is made: nothing shows.
          entry.settledAt = tick();
          entry.code = 'invalid_argument';
          return Promise.reject(dbError('invalid_argument', prepared.problem));
        }
        body = prepared.body;
        entry.data = body;
      }

      const write = { op, path, parent: parentOf(path), body, entry, merges: new WeakMap(), failure: plannedFailure(path) };
      const promise = new Promise((resolve, reject) => {
        write.resolve = resolve;
        write.reject = reject;
      });
      pendingWrites.push(write);
      // Timer first: a listener that throws during the echo must not leave the write unsettled.
      setTimer(() => settle(write), latency);
      echo();
      return promise;
    }

    function settle(write) {
      if (offline) {
        heldWrites.push(write);
        return;
      }
      pendingWrites.splice(pendingWrites.indexOf(write), 1);
      let code = write.failure;
      if (!code && write.op === 'update' && !server.has(write.path)) code = 'invalid_argument';
      if (!code) {
        applyWrite(server, write);
        applyWrite(cache, write);
      }
      // Observed order: listeners first (confirmed, or rolled back), then the promise.
      notifyAll();
      write.entry.settledAt = tick();
      write.entry.code = code;
      if (code) write.reject(dbError(code, `${write.op} of ${write.path} failed: ${code}`));
      else write.resolve();
    }

    // ------------------------------------------------------------ refs

    function docRef(path) {
      const segments = parsePath(path, 'document');
      const reader = { kind: 'doc', path, id: segments[segments.length - 1], hidden: isForeign(path) };
      return Object.freeze({
        id: reader.id,
        path,
        get: () => read(reader),
        set: (data) => startWrite('set', path, data),
        update: (data) => startWrite('update', path, data),
        delete: () => startWrite('delete', path),
        onSnapshot: (next, error) => subscribe(reader, next, error),
        collection: (relative) => collectionRef(childPath(path, relative, 'collection')),
      });
    }

    function queryMembers(path, query) {
      const reader = { kind: 'query', path, query, hidden: isForeign(path) };
      const refine = (change) => Object.freeze(queryMembers(path, Object.freeze({ ...query, ...change })));
      return {
        get: () => read(reader),
        onSnapshot: (next, error) => subscribe(reader, next, error),
        where(field, op, value) {
          if (!Object.hasOwn(OPERATORS, op)) throw new TypeError(`Unknown query operator "${op}"`);
          return refine({ filters: Object.freeze([...query.filters, { field, op, value }]) });
        },
        orderBy: (field, direction = 'asc') => refine({ order: { field, descending: direction === 'desc' } }),
        limit: (count) => refine({ limit: count }),
      };
    }

    function collectionRef(path) {
      parsePath(path, 'collection');
      const doc = (id) => docRef(id === undefined ? `${path}/${randomId()}` : childPath(path, id, 'document'));
      return Object.freeze({
        ...queryMembers(path, PLAIN_QUERY),
        path,
        doc,
        add(data) {
          const ref = doc();
          return ref.set(data).then(() => ref);
        },
      });
    }

    // ------------------------------------------------------------ claude

    const db = Object.freeze({ doc: docRef, collection: collectionRef });

    const holdsWrite = canWrite === true;
    const user = Object.freeze({
      id: () => Promise.resolve(uid),
      // When the host says nothing about this viewer, every name resolves null; otherwise unknown names are false.
      can: (name) => Promise.resolve(canWrite === null ? null : name === 'data.write' ? canWrite : false),
      isOwner: () => Promise.resolve(holdsWrite),
      canEdit: () => Promise.resolve(holdsWrite),
      me: () =>
        Promise.resolve({
          id: uid,
          name: '',
          avatarUrl: 'data:,',
          color: '#888888',
          email: null,
          isOwner: holdsWrite,
          canEdit: holdsWrite,
        }),
    });

    const namespaces = { db: opts.db === false ? null : db, user: opts.user === false ? null : user };
    const asked = new Map();
    const hotData = opts.hotData || {};
    let hotSnapshot = null;

    const claude = {
      use(name) {
        if (!asked.has(name)) {
          asked.set(
            name,
            new Promise((resolve) => {
              if (opts.hang === true) return;
              setTimer(() => resolve(Object.hasOwn(namespaces, name) ? namespaces[name] : null), opts.useDelay || 0);
            }),
          );
        }
        return asked.get(name);
      },
      hot: {
        data: hotData,
        snapshot(fn) {
          hotSnapshot = fn;
        },
        ready(fn) {
          Promise.resolve().then(() => fn(hotData));
        },
      },
    };

    return { claude, control };
  }

  return createFakeClaude;
});
