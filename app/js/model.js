/**
 * Data shapes shared by storage and interface: constants, ids, validation, starter tasks.
 * Pure except newId, which reads the platform's random source.
 */
import { isKey } from './dates.js';

/**
 * @typedef {object} Task
 * @property {string} id            1..64 characters of [A-Za-z0-9_-]; the document id
 * @property {string} title         one line, 1..LIMITS.title characters
 * @property {string} notes         at most LIMITS.notes characters
 * @property {boolean} done
 * @property {number|null} doneAt   epoch ms the task was completed; null while it is open
 * @property {string|null} due      day key 'YYYY-MM-DD'
 * @property {0|1|2|3} priority     one of PRIORITIES
 * @property {string|null} listId
 * @property {number} order         position in the person's own ordering, lowest first
 * @property {number} createdAt     epoch ms
 * @property {number} updatedAt     epoch ms
 * @property {true} [sample]        present only on a starter task that has not been edited
 */

/**
 * @typedef {object} List
 * @property {string} id
 * @property {string} name          one line, 1..LIMITS.listName characters
 * @property {string} color         one of LIST_COLORS
 * @property {number} order
 * @property {number} createdAt     epoch ms
 */

/** Version of the stored format; written with the data so a later format can tell them apart. */
export const SCHEMA_VERSION = 1;

/** Upper bounds on what one person may store: text lengths in characters, and counts. */
export const LIMITS = Object.freeze({ title: 500, notes: 5000, listName: 40, tasks: 5000, lists: 100 });

/** Priority values, lowest first. */
export const PRIORITIES = Object.freeze([
  Object.freeze({ value: 0, key: 'none', label: 'None' }),
  Object.freeze({ value: 1, key: 'low', label: 'Low' }),
  Object.freeze({ value: 2, key: 'medium', label: 'Medium' }),
  Object.freeze({ value: 3, key: 'high', label: 'High' }),
]);

/** Colour keys a list may have; the stylesheet maps each to a colour. */
export const LIST_COLORS = Object.freeze(['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple']);

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LENGTH = 20;
// 256 is not a multiple of 36: folding every byte in would make the first four characters
// likelier than the rest, so bytes from here up are drawn again instead.
const FAIR_BYTE_LIMIT = 256 - (256 % ID_ALPHABET.length);
const LINE_BREAKS = /[\r\n\u2028\u2029]+/;

/**
 * A new id for a task or a list: 20 characters from [a-z0-9], cryptographically random.
 * @returns {string}
 */
export function newId() {
  const bytes = new Uint8Array(ID_LENGTH);
  let id = '';
  while (id.length < ID_LENGTH) {
    globalThis.crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < FAIR_BYTE_LIMIT && id.length < ID_LENGTH) id += ID_ALPHABET[byte % ID_ALPHABET.length];
    }
  }
  return id;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function finite(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Text as one trimmed line: each line break, with the spaces around it, becomes one space.
 * Split-and-join rather than one pattern, because stored text is untrusted and a pattern with
 * whitespace on both sides of the break takes quadratic time on a long run of spaces.
 * @param {string} text
 * @returns {string}
 */
function singleLine(text) {
  return text
    .split(LINE_BREAKS)
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join(' ');
}

/**
 * The text cut to at most `max` characters, never ending on half of a character pair.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function clip(text, max) {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max);
}

/**
 * A one-line label (a task's title, a list's name), or '' when there is none.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function label(value, max) {
  return typeof value === 'string' ? clip(singleLine(value), max).trimEnd() : '';
}

/**
 * Turn anything read from storage into a valid Task, or null if it cannot be one.
 * The id is passed separately because it is the document's id, not part of its body.
 * Missing or invalid fields take their defaults, unknown properties are dropped, and the
 * function never throws.
 * @param {unknown} id
 * @param {unknown} raw
 * @param {number} now  epoch ms, used when the stored value has no creation time
 * @returns {Task|null}
 */
export function normalizeTask(id, raw, now) {
  try {
    if (!isId(id) || !isRecord(raw)) return null;
    const title = label(raw.title, LIMITS.title);
    if (title === '') return null;
    const { notes, doneAt, due, priority, listId } = raw;
    const done = raw.done === true;
    const createdAt = finite(raw.createdAt, finite(now, 0));
    const updatedAt = finite(raw.updatedAt, createdAt);
    const task = {
      id,
      title,
      notes: typeof notes === 'string' ? clip(notes, LIMITS.notes) : '',
      done,
      doneAt: done ? finite(doneAt, updatedAt) : null,
      due: isKey(due) ? due : null,
      priority: PRIORITIES.some((entry) => entry.value === priority) ? priority : 0,
      listId: isId(listId) ? listId : null,
      order: finite(raw.order, 0),
      createdAt,
      updatedAt,
    };
    if (raw.sample === true) task.sample = true;
    return task;
  } catch {
    // A stored value can be anything, even an object whose properties throw when read.
    return null;
  }
}

/**
 * Turn anything read from storage into a valid List, or null if it has no usable name.
 * Follows the same rules as normalizeTask: defaults for what is missing, never throws.
 * @param {unknown} id
 * @param {unknown} raw
 * @param {number} now  epoch ms, used when the stored value has no creation time
 * @returns {List|null}
 */
export function normalizeList(id, raw, now) {
  try {
    if (!isId(id) || !isRecord(raw)) return null;
    const name = label(raw.name, LIMITS.listName);
    if (name === '') return null;
    const { color } = raw;
    return {
      id,
      name,
      color: LIST_COLORS.includes(color) ? color : 'gray',
      order: finite(raw.order, 0),
      createdAt: finite(raw.createdAt, finite(now, 0)),
    };
  } catch {
    return null;
  }
}

/**
 * The stored body of a task: the task without its id, which lives in the document path.
 * @param {Task} task
 * @returns {Omit<Task, 'id'>}
 */
export function taskBody(task) {
  const body = {
    title: task.title,
    notes: task.notes,
    done: task.done,
    doneAt: task.doneAt,
    due: task.due,
    priority: task.priority,
    listId: task.listId,
    order: task.order,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
  if (task.sample === true) body.sample = true;
  return body;
}

/**
 * The stored body of a list: the list without its id.
 * @param {List} list
 * @returns {Omit<List, 'id'>}
 */
export function listBody(list) {
  return { name: list.name, color: list.color, order: list.order, createdAt: list.createdAt };
}

/**
 * Starter tasks shown on a person's first visit, with ids 'sample-1' to 'sample-6' so that
 * storing them twice cannot duplicate them. Each carries `sample: true`.
 * @param {{ today: string, tomorrow: string, now: number }} when  day keys and epoch ms
 * @returns {Task[]}
 */
export function sampleTasks({ today, tomorrow, now }) {
  const starters = [
    { title: 'Tick the circle to complete a task', due: today },
    {
      title: 'Open a task to add notes, a due date or a priority',
      notes: 'Notes hold the details: a link, a phone number, the thing you will need when you get to it.',
      due: today,
      priority: 2,
    },
    { title: 'Add tasks with shorthand, like: Pay rent friday !high #home', due: tomorrow, priority: 3 },
    { title: 'Drag the handle to put tasks in your own order' },
    { title: 'Press ? to see the keyboard shortcuts', priority: 1 },
    { title: 'Open your new to-do list', done: true, doneAt: now },
  ];
  return starters.map((fields, index) =>
    normalizeTask(`sample-${index + 1}`, { ...fields, order: index + 1, createdAt: now, updatedAt: now, sample: true }, now),
  );
}
