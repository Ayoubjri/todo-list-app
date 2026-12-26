/**
 * Calendar-date helpers. A calendar date is a "day key": the local date as 'YYYY-MM-DD'.
 * Pure: no DOM, no storage, and the clock is read only through the `now` parameters.
 *
 * Arithmetic on keys never goes through local time. A local day lasts 23 or 25 hours when the
 * clocks change, and where they change at midnight a day can begin at 01:00, so "24 hours later"
 * is not always the next date. Keys are counted on the UTC timeline instead, where every day is
 * exactly 24 hours. Local time is touched only at the two edges: reading the calendar date of a
 * moment (toKey) and finding the moment a calendar date begins (fromKey).
 */

const MS_PER_DAY = 86_400_000;
const KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The same calendar date at midnight UTC, or null when the value is not a valid key.
 * @param {unknown} key
 * @returns {Date|null}
 */
function utcTwin(key) {
  const match = typeof key === 'string' ? KEY_PATTERN.exec(key) : null;
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // setUTCFullYear rather than Date.UTC, which reads the years 0 to 99 as 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  // A month or day that does not exist (month 13, 30 February) rolls over into another month,
  // so the month no longer reads back as written.
  return date.getUTCMonth() === month - 1 ? date : null;
}

/**
 * 'YYYY-MM-DD' for the given calendar parts, or '' when the year does not fit four digits.
 * @param {number} year
 * @param {number} month 1 to 12
 * @param {number} day
 * @returns {string}
 */
function keyOf(year, month, day) {
  // Written so that NaN fails too: the parts of an invalid Date fall out here.
  if (!(year >= 0 && year <= 9999)) return '';
  const pad = (value, length) => String(value).padStart(length, '0');
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/**
 * The key a UTC twin stands for, or null when arithmetic has moved it out of the four-digit years.
 * @param {Date} twin
 * @returns {string|null}
 */
function keyOfTwin(twin) {
  return keyOf(twin.getUTCFullYear(), twin.getUTCMonth() + 1, twin.getUTCDate()) || null;
}

/**
 * Local calendar date of a Date as 'YYYY-MM-DD'.
 * @param {Date} date
 * @returns {string} the day key, or '' when `date` is not a valid Date or its year is outside 0000 to 9999
 */
export function toKey(date) {
  if (!(date instanceof Date)) return '';
  return keyOf(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/**
 * Today's day key in local time.
 * @param {Date} [now] the current moment; defaults to the clock
 * @returns {string}
 */
export function todayKey(now = new Date()) {
  return toKey(now);
}

/**
 * True only for a well-formed key that names a real date ('2026-02-30' is false).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isKey(value) {
  return utcTwin(value) !== null;
}

/**
 * Local-midnight Date for a key, or null if the key is invalid. On the rare day whose midnight
 * the clocks skip, it is the first moment that day has (01:00).
 * @param {string} key
 * @returns {Date|null}
 */
export function fromKey(key) {
  const twin = utcTwin(key);
  if (!twin) return null;
  // Setting the date on an invalid Date gives local midnight in a single step (ECMA-262 takes the
  // missing time of day as zero). Two steps could pass through a clock time the zone skips and
  // slide onto the next date, and the Date constructor would read the years 0 to 99 as 1900 to 1999.
  const date = new Date(NaN);
  date.setFullYear(twin.getUTCFullYear(), twin.getUTCMonth(), twin.getUTCDate());
  return date;
}

/**
 * Key n days after (or before, n negative) the given key. Correct across clock changes and month/year ends.
 * @param {string} key
 * @param {number} n whole days
 * @returns {string|null} null when the key is invalid, n is not a whole number, or the result leaves the years 0000 to 9999
 */
export function addDays(key, n) {
  const date = utcTwin(key);
  if (!date || !Number.isInteger(n)) return null;
  date.setUTCDate(date.getUTCDate() + n);
  return keyOfTwin(date);
}

/**
 * Whole days from a to b (b - a). Correct across clock changes.
 * @param {string} a
 * @param {string} b
 * @returns {number} NaN when either key is invalid
 */
export function diffDays(a, b) {
  const from = utcTwin(a);
  const to = utcTwin(b);
  return from && to ? (to.getTime() - from.getTime()) / MS_PER_DAY : NaN;
}

/**
 * Day of the week: 0 (Sunday) to 6 (Saturday).
 * @param {string} key
 * @returns {number} NaN when the key is invalid
 */
export function weekdayOf(key) {
  const date = utcTwin(key);
  return date ? date.getUTCDay() : NaN;
}

/**
 * The Monday strictly after the given key (a Monday gives the Monday a week later).
 * @param {string} key
 * @returns {string|null} null when the key is invalid or that Monday is past the year 9999
 */
export function nextMonday(key) {
  // Sunday (0) is one day short of Monday, Monday itself (1) a full week, Saturday (6) two days.
  return addDays(key, ((7 - weekdayOf(key)) % 7) + 1);
}

/**
 * First day of the month after the key's month.
 * @param {string} key
 * @returns {string|null} null when the key is invalid or that month is past the year 9999
 */
export function firstOfNextMonth(key) {
  const date = utcTwin(key);
  if (!date) return null;
  // Month and day are set together: moving the month alone from the 31st would overflow past a shorter month.
  date.setUTCMonth(date.getUTCMonth() + 1, 1);
  return keyOfTwin(date);
}

// What each kind of label shows. The year is added on request.
const STYLES = {
  weekday: { weekday: 'long' },
  date: { month: 'short', day: 'numeric' },
  weekdayAndDate: { weekday: 'short', month: 'short', day: 'numeric' },
  long: { weekday: 'long', month: 'long', day: 'numeric' },
  year: { year: 'numeric' },
};

// Building an Intl.DateTimeFormat costs far more than using one, and labels are produced for
// every task on every render, so each formatter is built once and kept.
const formatters = new Map();

/**
 * @param {string} locale
 * @param {keyof typeof STYLES} style
 * @param {boolean} [withYear]
 * @returns {Intl.DateTimeFormat}
 */
function formatter(locale, style, withYear = false) {
  const id = `${String(locale)}|${style}|${withYear}`;
  let found = formatters.get(id);
  if (!found) {
    const parts = withYear ? { ...STYLES[style], year: 'numeric' } : STYLES[style];
    // Twins sit at midnight UTC, so they are printed in UTC whatever zone the page is in.
    const options = { ...parts, timeZone: 'UTC' };
    try {
      found = new Intl.DateTimeFormat(locale, options);
    } catch {
      // A malformed locale tag must not take the task list down with it.
      found = new Intl.DateTimeFormat('en-US', options);
    }
    formatters.set(id, found);
  }
  return found;
}

/**
 * True when two dates fall in different years as the locale shows them. Compared as displayed
 * rather than by the keys' first four digits, because a locale may count years in another
 * calendar: fa-IR starts its year on 21 March.
 * @param {Date} twin
 * @param {Date} other
 * @param {string} locale
 * @returns {boolean}
 */
function yearDiffers(twin, other, locale) {
  const year = formatter(locale, 'year');
  return year.format(twin) !== year.format(other);
}

/**
 * How a due date reads next to a task.
 *   before today: tone 'overdue'; 'Yesterday', or 'Tue, Mar 10' ('Tue, Mar 11, 2025' in another year)
 *   today: tone 'today'; 'Today'
 *   the next six days: tone 'soon'; 'Tomorrow', then the weekday name ('Monday')
 *   after that: tone 'later'; 'Mar 24' ('Mar 24, 2027' in another year)
 * @param {string} key the due date
 * @param {string} today today's day key
 * @param {string} [locale] for weekday and month names; Today, Tomorrow and Yesterday are fixed words
 * @returns {{ label: string, tone: 'overdue'|'today'|'soon'|'later' }} `{ label: '', tone: 'later' }` when either key is invalid
 */
export function formatDue(key, today, locale = 'en-US') {
  const date = utcTwin(key);
  const base = utcTwin(today);
  if (!date || !base) return { label: '', tone: 'later' };
  const days = (date.getTime() - base.getTime()) / MS_PER_DAY;
  if (days === 0) return { label: 'Today', tone: 'today' };
  if (days === 1) return { label: 'Tomorrow', tone: 'soon' };
  if (days === -1) return { label: 'Yesterday', tone: 'overdue' };
  if (days > 0 && days < 7) return { label: formatter(locale, 'weekday').format(date), tone: 'soon' };
  const withYear = yearDiffers(date, base, locale);
  return days < 0
    ? { label: formatter(locale, 'weekdayAndDate', withYear).format(date), tone: 'overdue' }
    : { label: formatter(locale, 'date', withYear).format(date), tone: 'later' };
}

/**
 * A date written out in full: 'Thursday, March 12', with the year only when `today` is given and is in another year.
 * @param {string} key
 * @param {string} [locale] for weekday and month names
 * @param {string} [today] today's day key
 * @returns {string} '' when the key is invalid
 */
export function formatLong(key, locale = 'en-US', today = undefined) {
  const date = utcTwin(key);
  if (!date) return '';
  const base = utcTwin(today);
  const withYear = base !== null && yearDiffers(date, base, locale);
  return formatter(locale, 'long', withYear).format(date);
}

// How soon to look again when the next midnight cannot be worked out.
const RETRY_MS = 60_000;

/**
 * Milliseconds from now until the next local midnight (always > 0): the delay for a timer that
 * refreshes "today". Where the clocks skip that midnight, it is the moment the date changes.
 * @param {Date} [now] the current moment; defaults to the clock
 * @returns {number}
 */
export function msUntilNextDay(now = new Date()) {
  const time = now instanceof Date ? now.getTime() : NaN;
  const next = new Date(time);
  // 24:00 today is 00:00 tomorrow. Asked for in one step, so that no clock change between now and
  // then can push the result onto the wrong date.
  next.setHours(24, 0, 0, 0);
  const wait = next.getTime() - time;
  // NaN (no valid moment) fails this test as well. A zero or negative delay would make the timer fire in a loop.
  return wait > 0 ? wait : RETRY_MS;
}
