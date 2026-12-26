/**
 * Parser for the composer's shorthand: "Send invoice friday !high #work".
 * Pure: no DOM, no storage, and today's date comes in as a parameter.
 */

import { addDays, firstOfNextMonth, isKey, nextMonday, weekdayOf } from './dates.js';
import { listSlug } from './text.js';

/**
 * @typedef {{ type: 'due'|'priority'|'list', text: string, start: number, end: number }} QuickAddToken
 * @typedef {{ id: string|null, name: string, isNew: boolean }} QuickAddList
 * @typedef {{ text: string, lower: string, start: number, end: number, type: 'due'|'priority'|'list'|null }} Word
 */

const PRIORITIES = new Map([['!low', 1], ['!med', 2], ['!medium', 2], ['!high', 3]]);

// "Letters" here keep the marks and joiners their scripts write them with: without those, a name
// in Devanagari or Thai, or a Persian word with a zero-width non-joiner, could never be a list token.
const LIST_TOKEN = /^#([\p{L}\p{M}\p{N}_\-\u200C\u200D]+)$/u;
const ONLY_DIGITS = /^\p{N}+$/u;
// Counted in UTF-16 units, the strictest way to count 40 characters, so that however a list's name
// is measured when the list is created (LIMITS.listName in model.js), a name typed here is never cut.
const MAX_LIST_NAME = 40;

const LEAD_INS = new Set(['on', 'by', 'due', 'for', 'until', 'till']);
const TODAY_WORDS = new Set(['today', 'tod']);
const TOMORROW_WORDS = new Set(['tomorrow', 'tmr', 'tmrw']);
const WEEKDAYS = new Map([
  ['sun', 0], ['sunday', 0],
  ['mon', 1], ['monday', 1],
  ['tue', 2], ['tues', 2], ['tuesday', 2],
  ['wed', 3], ['weds', 3], ['wednesday', 3],
  ['thu', 4], ['thur', 4], ['thurs', 4], ['thursday', 4],
  ['fri', 5], ['friday', 5],
  ['sat', 6], ['saturday', 6],
]);
const MONTHS = new Map([
  ['jan', 1], ['january', 1],
  ['feb', 2], ['february', 2],
  ['mar', 3], ['march', 3],
  ['apr', 4], ['april', 4],
  ['may', 5],
  ['jun', 6], ['june', 6],
  ['jul', 7], ['july', 7],
  ['aug', 8], ['august', 8],
  ['sep', 9], ['sept', 9], ['september', 9],
  ['oct', 10], ['october', 10],
  ['nov', 11], ['november', 11],
  ['dec', 12], ['december', 12],
]);
// Any of the four endings on any number: people do type "22th", and the day it means is not in doubt.
const DAY_OF_MONTH = /^(\d{1,2})(?:st|nd|rd|th)?$/;
// 29 February can be this far away: 2096 to 2104, across a century year that is not a leap year.
const LONGEST_WAIT_IN_YEARS = 8;
const DAYS_IN_UNIT = new Map([['day', 1], ['days', 1], ['week', 7], ['weeks', 7]]);
const COUNT = /^\d{1,3}$/;
const MAX_COUNT = 365;

/**
 * The list name a word asks for, or null when the word is not a list token.
 * @param {string} word
 * @returns {string|null}
 */
function listNameIn(word) {
  const name = LIST_TOKEN.exec(word)?.[1];
  if (name === undefined || name.length > MAX_LIST_NAME || ONLY_DIGITS.test(name)) return null;
  // Only _ and -: nothing a list could be matched by, and an empty slug would be a prefix of every list.
  return listSlug(name) === '' ? null : name;
}

/**
 * The list a typed name refers to: the one with the same slug, else the only one whose slug starts
 * with it, else a list still to be created under the name as typed.
 * @param {string} name
 * @param {unknown} lists
 * @returns {QuickAddList}
 */
function resolveList(name, lists) {
  const slug = listSlug(name);
  const known = Array.isArray(lists)
    ? lists.filter((entry) => typeof entry?.id === 'string' && typeof entry.name === 'string')
    : [];
  const starting = known.filter((entry) => listSlug(entry.name).startsWith(slug));
  const found = starting.find((entry) => listSlug(entry.name) === slug) ?? (starting.length === 1 ? starting[0] : null);
  return found ? { id: found.id, name: found.name, isNew: false } : { id: null, name, isNew: true };
}

/**
 * The date a one-word phrase means, or null when the word is not one.
 * @param {string} word in lower case
 * @param {string} today
 * @returns {string|null}
 */
function dateOfWord(word, today) {
  if (TODAY_WORDS.has(word)) return today;
  if (TOMORROW_WORDS.has(word)) return addDays(today, 1);
  // Strictly after today: one day ahead at the nearest, a full week when it is today's own weekday.
  if (WEEKDAYS.has(word)) return addDays(today, ((WEEKDAYS.get(word) - weekdayOf(today) + 6) % 7) + 1);
  return isKey(word) ? word : null;
}

/**
 * The next date with this month and day that is today or later, or null when no year has one.
 * @param {number} month 1 to 12
 * @param {number} day
 * @param {string} today
 * @returns {string|null}
 */
function nextMonthDay(month, day, today) {
  const year = Number(today.slice(0, 4));
  const pad = (value, length) => String(value).padStart(length, '0');
  for (let ahead = 0; ahead <= LONGEST_WAIT_IN_YEARS; ahead += 1) {
    const key = `${pad(year + ahead, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
    // Keys are zero-padded, so comparing them as text compares the dates.
    if (isKey(key) && key >= today) return key;
  }
  return null;
}

/**
 * The date a two-word phrase means, or null when the words are not one.
 * @param {string} first in lower case
 * @param {string} second in lower case
 * @param {string} today
 * @returns {string|null}
 */
function dateOfPair(first, second, today) {
  if (first === 'next' && second === 'week') return nextMonday(today);
  if (first === 'next' && second === 'month') return firstOfNextMonth(today);
  const dayFirst = DAY_OF_MONTH.exec(first);
  const dayLast = DAY_OF_MONTH.exec(second);
  if (MONTHS.has(first) && dayLast) return nextMonthDay(MONTHS.get(first), Number(dayLast[1]), today);
  if (dayFirst && MONTHS.has(second)) return nextMonthDay(MONTHS.get(second), Number(dayFirst[1]), today);
  return null;
}

/**
 * The date "in N days" or "in N weeks" means, or null when the three words are not that.
 * @param {string} first in lower case
 * @param {string} count
 * @param {string} unit in lower case
 * @param {string} today
 * @returns {string|null}
 */
function dateOfCount(first, count, unit, today) {
  const days = DAYS_IN_UNIT.get(unit);
  const n = COUNT.test(count) ? Number(count) : 0;
  if (first !== 'in' || days === undefined || n < 1 || n > MAX_COUNT) return null;
  return addDays(today, n * days);
}

/**
 * The due phrase the given words end with: its date and how many words it takes up, lead-in word included.
 * @param {Word[]} rest the words left once priority and list tokens are taken out
 * @param {string} today
 * @returns {{ due: string, length: number }|null}
 */
function duePhraseAtEnd(rest, today) {
  // Counted from the end. A word that is not there reads as '', which is part of no phrase.
  const word = (back) => rest.at(-back)?.lower ?? '';
  // Each shape of phrase with the number of words it takes. No ending fits two shapes.
  const shapes = [
    [1, dateOfWord(word(1), today)],
    [2, dateOfPair(word(2), word(1), today)],
    [3, dateOfCount(word(3), word(2), word(1), today)],
  ];
  const [size, due] = shapes.find(([, date]) => date !== null) ?? [];
  if (!due) return null;
  const length = LEAD_INS.has(word(size + 1)) ? size + 1 : size;
  // A due phrase counts only when something is left over to be the title. A lead-in word is never
  // that something: "for tomorrow" is a title, not a task called "for".
  return rest.length > length ? { due, length } : null;
}

/**
 * The recognised words as tokens. Neighbouring words of a due phrase become one token that keeps
 * the whitespace typed between them.
 * @param {string} source
 * @param {Word[]} words
 * @returns {QuickAddToken[]}
 */
function tokensOf(source, words) {
  const tokens = [];
  words.forEach((word, index) => {
    if (word.type === null) return;
    const open = tokens.at(-1);
    if (word.type === 'due' && words[index - 1]?.type === 'due') {
      open.end = word.end;
      open.text = source.slice(open.start, open.end);
    } else {
      tokens.push({ type: word.type, text: word.text, start: word.start, end: word.end });
    }
  });
  return tokens;
}

/**
 * The runs of non-whitespace in the text, each with its place in it. `type` is filled in as words are recognised.
 * @param {string} source
 * @returns {Word[]}
 */
function wordsOf(source) {
  return Array.from(source.matchAll(/\S+/g), (match) => ({
    text: match[0],
    lower: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
    type: null,
  }));
}

/**
 * Split what was typed into its title and the shorthand recognised in it.
 * @param {string} text what the person typed
 * @param {{ today: string, lists?: {id: string, name: string}[], ignore?: ('due'|'priority'|'list')[] }} options
 * @returns {{ title: string, due: string|null, priority: 1|2|3|null, list: QuickAddList|null, tokens: QuickAddToken[] }}
 */
export function parseQuickAdd(text, options) {
  const { today, lists, ignore } = options ?? {};
  const ignored = new Set(Array.isArray(ignore) ? ignore : []);
  const source = typeof text === 'string' ? text : '';
  const words = wordsOf(source);
  let priority = null;
  let listName = null;
  for (const word of words) {
    const name = ignored.has('list') ? null : listNameIn(word.text);
    if (!ignored.has('priority') && PRIORITIES.has(word.lower)) {
      word.type = 'priority';
      priority = PRIORITIES.get(word.lower);
    } else if (name !== null) {
      word.type = 'list';
      listName = name;
    }
  }

  // An ignored type is left in `rest` as ordinary words, so it also decides where the text ends.
  const rest = words.filter((word) => word.type === null);
  const phrase = !ignored.has('due') && isKey(today) ? duePhraseAtEnd(rest, today) : null;
  if (phrase) {
    for (const word of rest.slice(-phrase.length)) word.type = 'due';
  }

  return {
    title: words.filter((word) => word.type === null).map((word) => word.text).join(' '),
    due: phrase ? phrase.due : null,
    priority,
    list: listName === null ? null : resolveList(listName, lists),
    tokens: tokensOf(source, words),
  };
}
