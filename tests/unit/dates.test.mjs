import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toKey, todayKey, isKey, fromKey, addDays, diffDays, weekdayOf, nextMonday, firstOfNextMonth,
  formatDue, formatLong, msUntilNextDay,
} from '../../app/js/dates.js';

// Minutes behind UTC on 15 January 2024, used to check that a zone switch really happened.
const JANUARY_OFFSET = {
  'UTC': 0,
  'America/Los_Angeles': 480,
  'Asia/Tehran': -210,
  'Pacific/Auckland': -780,
  'Australia/Lord_Howe': -660,
  'America/Havana': 300,
  'America/Nuuk': 120,
  'Pacific/Apia': -780,
};

/**
 * A test that runs with the process in the given time zone, whatever zone the suite was started in.
 * Node re-reads the zone when process.env.TZ is assigned; where a platform does not, the test is
 * skipped rather than passed, because it would be checking the wrong zone.
 *
 * `fn` receives its own copy of the module, loaded while that zone is in effect. The module keeps
 * the date formatters it builds, and one built under the zone the suite started in would go on
 * printing in that zone and hide a mistake.
 */
function zoneTest(zone, name, fn) {
  test(`${name} [${zone}]`, async (t) => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      if (new Date(Date.UTC(2024, 0, 15)).getTimezoneOffset() !== JANUARY_OFFSET[zone]) {
        t.skip('this platform cannot switch time zone at run time');
        return;
      }
      fn(await import(`../../app/js/dates.js?zone=${encodeURIComponent(zone)}`));
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
}

/** A Date in a year below 100, which the Date constructor would read as 19xx. */
function localDateInYear(year, monthIndex, day) {
  const date = new Date(2000, monthIndex, day, 12);
  date.setFullYear(year);
  return date;
}

/**
 * Every calendar date from the first day of `fromYear` to the last day of `toYear`, built by
 * counting through a month-length table: slow and obvious, and independent of the code under test.
 */
function calendar(fromYear, toYear) {
  const keys = [];
  for (let year = fromYear; year <= toYear; year += 1) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    lengths.forEach((length, index) => {
      for (let day = 1; day <= length; day += 1) {
        keys.push([String(year).padStart(4, '0'), String(index + 1).padStart(2, '0'), String(day).padStart(2, '0')].join('-'));
      }
    });
  }
  return keys;
}

// Steps on and around days when clocks change somewhere: [key, days, key after that many days].
// The calendar answer is the same in every zone, so each zone below must give exactly these.
const CLOCK_CHANGE_STEPS = [
  ['2024-03-09', 1, '2024-03-10'], // United States: 2024-03-10 lasted 23 hours; in Cuba it began at 01:00
  ['2024-03-10', 1, '2024-03-11'],
  ['2024-03-09', 2, '2024-03-11'],
  ['2024-11-02', 1, '2024-11-03'], // United States and Cuba: 2024-11-03 lasted 25 hours
  ['2024-11-03', 1, '2024-11-04'],
  ['2024-11-02', 2, '2024-11-04'],
  ['2024-03-29', 1, '2024-03-30'], // Greenland: 2024-03-30 ended at 23:00
  ['2024-03-30', 1, '2024-03-31'],
  ['2024-10-26', 1, '2024-10-27'], // Greenland: the last hour of 2024-10-26 happened twice
  ['2024-04-06', 1, '2024-04-07'], // New Zealand: 2024-04-07 lasted 25 hours (Lord Howe: 24.5)
  ['2024-04-07', 1, '2024-04-08'],
  ['2024-09-28', 1, '2024-09-29'], // New Zealand: 2024-09-29 lasted 23 hours
  ['2024-09-29', 1, '2024-09-30'],
  ['2024-10-05', 1, '2024-10-06'], // Lord Howe: 2024-10-06 lasted 23.5 hours
  ['2024-10-06', 1, '2024-10-07'],
  ['2021-03-21', 1, '2021-03-22'], // Iran: midnight was skipped, 2021-03-22 began at 01:00
  ['2021-03-22', 1, '2021-03-23'],
  ['2021-03-21', 2, '2021-03-23'],
  ['2021-09-21', 1, '2021-09-22'], // Iran: 2021-09-21 lasted 25 hours, the extra one before midnight
  ['2021-09-22', 1, '2021-09-23'],
  ['2011-12-29', 1, '2011-12-30'], // Samoa skipped 2011-12-30 altogether; the calendar did not
  ['2011-12-30', 1, '2011-12-31'],
  ['2011-12-29', 2, '2011-12-31'],
  ['2024-03-01', 275, '2024-12-01'], // through a whole summer-time season
  ['2021-01-01', 365, '2022-01-01'],
];
const ZONES = Object.keys(JANUARY_OFFSET);

// ---------------------------------------------------------------- toKey

test('toKey: local calendar date of a Date as YYYY-MM-DD', () => {
  assert.equal(toKey(new Date(2026, 2, 12, 9, 30)), '2026-03-12');
});

test('toKey: month and day are zero-padded to two digits', () => {
  assert.equal(toKey(new Date(2026, 0, 5, 12)), '2026-01-05');
  assert.equal(toKey(new Date(2026, 10, 30, 12)), '2026-11-30');
});

test('toKey: the first and the last millisecond of a local day give that day', () => {
  assert.equal(toKey(new Date(2026, 2, 12, 0, 0, 0, 0)), '2026-03-12');
  assert.equal(toKey(new Date(2026, 2, 12, 23, 59, 59, 999)), '2026-03-12');
  assert.equal(toKey(new Date(2026, 2, 13, 0, 0, 0, 0)), '2026-03-13');
});

test('toKey: the last moment of a year and the first of the next', () => {
  assert.equal(toKey(new Date(2026, 11, 31, 23, 59, 59, 999)), '2026-12-31');
  assert.equal(toKey(new Date(2027, 0, 1, 0, 0, 0, 0)), '2027-01-01');
});

test('toKey: a leap day', () => {
  assert.equal(toKey(new Date(2024, 1, 29, 12)), '2024-02-29');
});

test('toKey: years below 1000 are zero-padded to four digits', () => {
  assert.equal(toKey(localDateInYear(999, 0, 1)), '0999-01-01');
  assert.equal(toKey(localDateInYear(50, 5, 15)), '0050-06-15');
});

test('toKey: anything that is not a valid Date gives an empty string, never NaN-NaN-NaN', () => {
  for (const value of [new Date(NaN), null, undefined, '2026-03-12', 1773273600000, {}, []]) {
    assert.equal(toKey(value), '');
  }
});

test('toKey: a year that does not fit four digits gives an empty string', () => {
  assert.equal(toKey(new Date(10000, 0, 1, 12)), '');
  assert.equal(toKey(new Date(-1, 0, 1, 12)), '');
});

zoneTest('America/Los_Angeles', 'toKey: the local calendar decides, not UTC, on both sides of midnight', ({ toKey }) => {
  assert.equal(toKey(new Date(Date.UTC(2024, 2, 12, 6, 59, 59, 999))), '2024-03-11');
  assert.equal(toKey(new Date(Date.UTC(2024, 2, 12, 7, 0, 0, 0))), '2024-03-12');
});

zoneTest('Pacific/Auckland', 'toKey: the local calendar decides, not UTC, on both sides of midnight', ({ toKey }) => {
  assert.equal(toKey(new Date(Date.UTC(2024, 2, 11, 10, 59, 59, 999))), '2024-03-11');
  assert.equal(toKey(new Date(Date.UTC(2024, 2, 11, 11, 0, 0, 0))), '2024-03-12');
});

zoneTest('Asia/Tehran', 'toKey: the local calendar decides, not UTC, on both sides of midnight', ({ toKey }) => {
  assert.equal(toKey(new Date(Date.UTC(2024, 2, 11, 20, 29, 59, 999))), '2024-03-11');
  assert.equal(toKey(new Date(Date.UTC(2024, 2, 11, 20, 30, 0, 0))), '2024-03-12');
});

zoneTest('UTC', 'toKey: the local calendar decides, not UTC, on both sides of midnight', ({ toKey }) => {
  assert.equal(toKey(new Date(Date.UTC(2024, 2, 11, 23, 59, 59, 999))), '2024-03-11');
  assert.equal(toKey(new Date(Date.UTC(2024, 2, 12, 0, 0, 0, 0))), '2024-03-12');
});

// ---------------------------------------------------------------- todayKey

test("todayKey: today's day key in local time for the given moment", () => {
  assert.equal(todayKey(new Date(2026, 2, 12, 9, 30)), '2026-03-12');
  assert.equal(todayKey(new Date(2026, 2, 12, 23, 59, 59, 999)), '2026-03-12');
  assert.equal(todayKey(new Date(2026, 2, 13, 0, 0, 0, 0)), '2026-03-13');
});

test('todayKey: without an argument it reads the clock', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 2, 12, 9, 30).getTime() });
  assert.equal(todayKey(), '2026-03-12');
});

zoneTest('America/Los_Angeles', 'todayKey: late evening is still today although UTC is already tomorrow', ({ todayKey }) => {
  assert.equal(todayKey(new Date(Date.UTC(2024, 2, 12, 5, 0))), '2024-03-11');
});

zoneTest('Pacific/Auckland', 'todayKey: early morning is already today although UTC is still yesterday', ({ todayKey }) => {
  assert.equal(todayKey(new Date(Date.UTC(2024, 2, 11, 12, 0))), '2024-03-12');
});

// ---------------------------------------------------------------- isKey

test('isKey: true for a well-formed key that names a real date', () => {
  for (const key of ['2026-03-12', '2026-01-01', '2026-12-31', '0001-01-01', '9999-12-31']) {
    assert.equal(isKey(key), true, key);
  }
});

test("isKey: false for a well-formed key that names no real date ('2026-02-30')", () => {
  for (const key of ['2026-02-30', '2026-02-31', '2026-04-31', '2026-06-31', '2026-09-31', '2026-11-31']) {
    assert.equal(isKey(key), false, key);
  }
});

test('isKey: every month ends on its own last day', () => {
  const lastDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  lastDays.forEach((last, index) => {
    const month = String(index + 1).padStart(2, '0');
    assert.equal(isKey(`2026-${month}-${last}`), true, `2026-${month}-${last}`);
    assert.equal(isKey(`2026-${month}-${last + 1}`), false, `2026-${month}-${last + 1}`);
  });
});

test('isKey: 29 February exists only in leap years, with the century rule', () => {
  for (const key of ['2024-02-29', '2028-02-29', '2000-02-29', '2400-02-29', '0000-02-29']) {
    assert.equal(isKey(key), true, key);
  }
  for (const key of ['2026-02-29', '2023-02-29', '1900-02-29', '2100-02-29', '2024-02-30']) {
    assert.equal(isKey(key), false, key);
  }
});

test('isKey: month 00 or 13 and day 00 or 32 are not dates', () => {
  for (const key of ['2026-00-10', '2026-13-01', '2026-01-00', '2026-01-32', '2026-00-00', '2026-99-99']) {
    assert.equal(isKey(key), false, key);
  }
});

test('isKey: false for anything that is not exactly four, two and two digits joined by hyphens', () => {
  const malformed = [
    '', 'tomorrow', '2026-3-12', '2026-03-1', '26-03-12', '02026-03-12', '2026/03/12', '2026.03.12',
    '20260312', '2026-03-12T00:00:00', '2026-03-12Z', ' 2026-03-12', '2026-03-12 ', '2026-03-12\n',
    '+2026-03-12', '-2026-03-12', '2026-03-1a', '2026--3-12', '２０２６-03-12', '٢٠٢٦-٠٣-١٢',
  ];
  for (const key of malformed) {
    assert.equal(isKey(key), false, JSON.stringify(key));
  }
});

test('isKey: false for every value that is not a string', () => {
  const values = [
    null, undefined, 20260312, NaN, true, {}, [], ['2026-03-12'], new Date(2026, 2, 12),
    new String('2026-03-12'), { toString: () => '2026-03-12' },
  ];
  for (const value of values) {
    assert.equal(isKey(value), false);
  }
});

// ---------------------------------------------------------------- addDays

test('addDays: the key n days after the given key, or before it when n is negative', () => {
  const cases = [
    ['2026-03-12', 0, '2026-03-12'],
    ['2026-03-12', 1, '2026-03-13'],
    ['2026-03-12', -1, '2026-03-11'],
    ['2026-03-12', 7, '2026-03-19'],
    ['2026-03-12', 30, '2026-04-11'],
    ['2026-03-12', -12, '2026-02-28'],
    ['2026-03-12', 365, '2027-03-12'],
    ['2026-03-12', -365, '2025-03-12'],
    ['2026-03-12', 36524, '2126-03-12'],
  ];
  for (const [key, n, expected] of cases) {
    assert.equal(addDays(key, n), expected, `${key} ${n}`);
  }
});

test('addDays: correct across month ends', () => {
  const cases = [
    ['2026-01-31', 1, '2026-02-01'],
    ['2026-02-28', 1, '2026-03-01'],
    ['2026-04-30', 1, '2026-05-01'],
    ['2026-08-31', 1, '2026-09-01'],
    ['2026-03-01', -1, '2026-02-28'],
    ['2026-05-01', -1, '2026-04-30'],
    ['2026-01-31', 31, '2026-03-03'],
  ];
  for (const [key, n, expected] of cases) {
    assert.equal(addDays(key, n), expected, `${key} ${n}`);
  }
});

test('addDays: correct across year ends', () => {
  const cases = [
    ['2026-12-31', 1, '2027-01-01'],
    ['2027-01-01', -1, '2026-12-31'],
    ['2026-12-25', 7, '2027-01-01'],
    ['2026-12-31', 366, '2028-01-01'],
    ['2027-01-01', -366, '2025-12-31'],
  ];
  for (const [key, n, expected] of cases) {
    assert.equal(addDays(key, n), expected, `${key} ${n}`);
  }
});

test('addDays: correct across leap days, with the century rule', () => {
  const cases = [
    ['2024-02-28', 1, '2024-02-29'],
    ['2024-02-29', 1, '2024-03-01'],
    ['2024-03-01', -1, '2024-02-29'],
    ['2024-02-28', 2, '2024-03-01'],
    ['2023-02-28', 1, '2023-03-01'],
    ['2023-12-31', 60, '2024-02-29'],
    ['2024-02-29', 365, '2025-02-28'],
    ['2024-02-29', 366, '2025-03-01'],
    ['2025-03-01', -366, '2024-02-29'],
    ['2024-02-29', 1461, '2028-02-29'],
    ['2000-02-28', 1, '2000-02-29'],
    ['1900-02-28', 1, '1900-03-01'],
    ['2100-02-28', 1, '2100-03-01'],
  ];
  for (const [key, n, expected] of cases) {
    assert.equal(addDays(key, n), expected, `${key} ${n}`);
  }
});

test('addDays: each date from 1890 to 2110 is followed by the next one and preceded by the last one', () => {
  const keys = calendar(1890, 2110);
  for (let index = 0; index + 1 < keys.length; index += 1) {
    assert.equal(addDays(keys[index], 1), keys[index + 1]);
    assert.equal(addDays(keys[index + 1], -1), keys[index]);
  }
});

test('addDays: long jumps land on the right date in both directions', () => {
  const keys = calendar(1890, 2110);
  const last = keys.length - 1;
  for (let index = 0; index <= last; index += 97) {
    assert.equal(addDays(keys[0], index), keys[index]);
    assert.equal(addDays(keys[last], index - last), keys[index]);
  }
});

test('addDays: years below 100 are not read as 19xx', () => {
  assert.equal(addDays('0099-12-31', 1), '0100-01-01');
  assert.equal(addDays('0100-01-01', -1), '0099-12-31');
  assert.equal(addDays('0001-01-01', 1), '0001-01-02');
  assert.equal(addDays('0004-02-28', 1), '0004-02-29');
  assert.equal(addDays('0050-06-15', 30), '0050-07-15');
});

test('addDays: null for an invalid key', () => {
  for (const key of ['2026-02-30', '', 'tomorrow', null, undefined, 20260312]) {
    assert.equal(addDays(key, 1), null);
  }
});

test('addDays: null for a count that is not a whole number', () => {
  for (const n of [1.5, NaN, Infinity, -Infinity, '1', null, undefined, true]) {
    assert.equal(addDays('2026-03-12', n), null);
  }
});

test('addDays: null when the result does not fit a four-digit year', () => {
  assert.equal(addDays('9999-12-30', 1), '9999-12-31');
  assert.equal(addDays('9999-12-31', 1), null);
  assert.equal(addDays('0000-01-02', -1), '0000-01-01');
  assert.equal(addDays('0000-01-01', -1), null);
  assert.equal(addDays('2026-03-12', 1e9), null);
  assert.equal(addDays('2026-03-12', -1e9), null);
  assert.equal(addDays('2026-03-12', Number.MAX_SAFE_INTEGER), null);
});

for (const zone of ZONES) {
  zoneTest(zone, 'addDays: correct on and around the days clocks change, forwards and backwards', ({ addDays }) => {
    for (const [key, n, expected] of CLOCK_CHANGE_STEPS) {
      assert.equal(addDays(key, n), expected, `${key} + ${n}`);
      assert.equal(addDays(expected, -n), key, `${expected} - ${n}`);
    }
  });
}

// ---------------------------------------------------------------- fromKey

/** The local clock reading of a Date, for comparing against a literal. */
function localParts(date) {
  return [
    date.getFullYear(), date.getMonth() + 1, date.getDate(),
    date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds(),
  ];
}

test('fromKey: a Date at local midnight of the key', () => {
  assert.deepEqual(localParts(fromKey('2026-03-12')), [2026, 3, 12, 0, 0, 0, 0]);
  assert.deepEqual(localParts(fromKey('2026-12-31')), [2026, 12, 31, 0, 0, 0, 0]);
  assert.deepEqual(localParts(fromKey('2024-02-29')), [2024, 2, 29, 0, 0, 0, 0]);
});

test('fromKey: null if the key is invalid', () => {
  for (const key of ['2026-02-30', '2026-13-01', '', 'tomorrow', '2026-3-12', null, undefined, 20260312]) {
    assert.equal(fromKey(key), null);
  }
});

test('fromKey: a new Date on every call, so changing one does not change the next', () => {
  fromKey('2026-03-12').setDate(20);
  assert.equal(fromKey('2026-03-12').getDate(), 12);
});

test('fromKey: years below 100 stay in their own century', () => {
  assert.deepEqual(localParts(fromKey('0050-06-15')).slice(0, 3), [50, 6, 15]);
  assert.deepEqual(localParts(fromKey('0000-02-29')).slice(0, 3), [0, 2, 29]);
});

test('fromKey: for every date from 2019 to 2027 it is the first moment of that local day', () => {
  for (const key of calendar(2019, 2027)) {
    const start = fromKey(key);
    const [year, month, day] = key.split('-').map(Number);
    assert.deepEqual([start.getFullYear(), start.getMonth() + 1, start.getDate()], [year, month, day], key);
    assert.notEqual(new Date(start.getTime() - 1).getDate(), day, `${key} begins before the moment fromKey gives`);
  }
});

test('fromKey: toKey reads back the key it was given, for every date from 2019 to 2027', () => {
  for (const key of calendar(2019, 2027)) {
    assert.equal(toKey(fromKey(key)), key);
  }
});

zoneTest('UTC', 'fromKey: local midnight, not UTC midnight', ({ fromKey }) => {
  assert.equal(fromKey('2024-03-12').getTime(), Date.UTC(2024, 2, 12, 0, 0));
});

zoneTest('America/Los_Angeles', 'fromKey: local midnight, not UTC midnight', ({ fromKey }) => {
  assert.equal(fromKey('2024-03-12').getTime(), Date.UTC(2024, 2, 12, 7, 0));
});

zoneTest('Pacific/Auckland', 'fromKey: local midnight, not UTC midnight', ({ fromKey }) => {
  assert.equal(fromKey('2024-03-12').getTime(), Date.UTC(2024, 2, 11, 11, 0));
});

zoneTest('Asia/Tehran', 'fromKey: local midnight, not UTC midnight', ({ fromKey }) => {
  assert.equal(fromKey('2024-03-12').getTime(), Date.UTC(2024, 2, 11, 20, 30));
});

zoneTest('America/Los_Angeles', 'fromKey: midnight on both sides of a 23-hour and a 25-hour day', ({ fromKey }) => {
  assert.equal(fromKey('2024-03-10').getTime(), Date.UTC(2024, 2, 10, 8, 0));
  assert.equal(fromKey('2024-03-11').getTime(), Date.UTC(2024, 2, 11, 7, 0));
  assert.equal(fromKey('2024-11-03').getTime(), Date.UTC(2024, 10, 3, 7, 0));
  assert.equal(fromKey('2024-11-04').getTime(), Date.UTC(2024, 10, 4, 8, 0));
});

zoneTest('Pacific/Auckland', 'fromKey: midnight on both sides of a 25-hour and a 23-hour day', ({ fromKey }) => {
  assert.equal(fromKey('2024-04-07').getTime(), Date.UTC(2024, 3, 6, 11, 0));
  assert.equal(fromKey('2024-04-08').getTime(), Date.UTC(2024, 3, 7, 12, 0));
  assert.equal(fromKey('2024-09-29').getTime(), Date.UTC(2024, 8, 28, 12, 0));
  assert.equal(fromKey('2024-09-30').getTime(), Date.UTC(2024, 8, 29, 11, 0));
});

zoneTest('Australia/Lord_Howe', 'fromKey: midnight on both sides of a half-hour clock change', ({ fromKey }) => {
  assert.equal(fromKey('2024-10-06').getTime(), Date.UTC(2024, 9, 5, 13, 30));
  assert.equal(fromKey('2024-10-07').getTime(), Date.UTC(2024, 9, 6, 13, 0));
  assert.equal(fromKey('2024-04-07').getTime(), Date.UTC(2024, 3, 6, 13, 0));
  assert.equal(fromKey('2024-04-08').getTime(), Date.UTC(2024, 3, 7, 13, 30));
});

zoneTest('Asia/Tehran', 'fromKey: on a day whose midnight the clocks skipped, the first moment that day has', ({ fromKey }) => {
  const start = fromKey('2021-03-22');
  assert.equal(start.getTime(), Date.UTC(2021, 2, 21, 20, 30));
  assert.deepEqual(localParts(start), [2021, 3, 22, 1, 0, 0, 0]);
});

zoneTest('America/Havana', 'fromKey: on a day whose midnight the clocks skipped, the first moment that day has', ({ fromKey }) => {
  const start = fromKey('2024-03-10');
  assert.equal(start.getTime(), Date.UTC(2024, 2, 10, 5, 0));
  assert.deepEqual(localParts(start), [2024, 3, 10, 1, 0, 0, 0]);
});

zoneTest('America/Havana', 'fromKey: on a day whose first hour happens twice, the earlier midnight', ({ fromKey }) => {
  assert.equal(fromKey('2024-11-03').getTime(), Date.UTC(2024, 10, 3, 4, 0));
});

zoneTest('Asia/Tehran', 'fromKey: midnight after a day whose last hour happened twice', ({ fromKey }) => {
  assert.equal(fromKey('2021-09-21').getTime(), Date.UTC(2021, 8, 20, 19, 30));
  assert.equal(fromKey('2021-09-22').getTime(), Date.UTC(2021, 8, 21, 20, 30));
});

zoneTest('America/Nuuk', 'fromKey: midnight of a day whose last hour the clocks skipped, and of the day after', ({ fromKey }) => {
  // On 30 March 2024 the clocks went from 23:00 straight to 00:00 on the 31st.
  assert.equal(fromKey('2024-03-30').getTime(), Date.UTC(2024, 2, 30, 2, 0));
  assert.equal(fromKey('2024-03-31').getTime(), Date.UTC(2024, 2, 31, 1, 0));
});

zoneTest('America/Nuuk', 'fromKey: midnight after a day whose last hour happened twice', ({ fromKey }) => {
  assert.equal(fromKey('2024-10-26').getTime(), Date.UTC(2024, 9, 26, 1, 0));
  assert.equal(fromKey('2024-10-27').getTime(), Date.UTC(2024, 9, 27, 2, 0));
});

zoneTest('Pacific/Apia', 'fromKey: for a day the zone never had, the first moment after it', ({ fromKey }) => {
  // Samoa went straight from 29 to 31 December 2011; 30 December is still a real calendar date.
  assert.equal(fromKey('2011-12-30').getTime(), Date.UTC(2011, 11, 30, 10, 0));
  assert.equal(fromKey('2011-12-31').getTime(), Date.UTC(2011, 11, 30, 10, 0));
});

// ---------------------------------------------------------------- diffDays

test('diffDays: whole days from a to b (b - a)', () => {
  const cases = [
    ['2026-03-12', '2026-03-12', 0],
    ['2026-03-12', '2026-03-13', 1],
    ['2026-03-13', '2026-03-12', -1],
    ['2026-03-12', '2026-03-19', 7],
    ['2026-03-12', '2026-03-10', -2],
    ['1970-01-01', '2026-03-12', 20524],
  ];
  for (const [a, b, expected] of cases) {
    assert.equal(diffDays(a, b), expected, `${a} to ${b}`);
  }
});

test('diffDays: correct across month ends, year ends and leap days', () => {
  const cases = [
    ['2026-01-31', '2026-02-01', 1],
    ['2026-01-31', '2026-03-01', 29],
    ['2026-12-31', '2027-01-01', 1],
    ['2026-01-01', '2027-01-01', 365],
    ['2024-01-01', '2025-01-01', 366],
    ['2024-02-28', '2024-03-01', 2],
    ['2023-02-28', '2023-03-01', 1],
    ['2024-02-29', '2028-02-29', 1461],
    ['1900-02-28', '1900-03-01', 1],
    ['2000-02-28', '2000-03-01', 2],
    ['2000-01-01', '2100-01-01', 36525],
    ['2100-01-01', '2200-01-01', 36524],
  ];
  for (const [a, b, expected] of cases) {
    assert.equal(diffDays(a, b), expected, `${a} to ${b}`);
    assert.equal(diffDays(b, a), -expected, `${b} to ${a}`);
  }
});

test('diffDays: counts every date from 1890 to 2110 from the first of them', () => {
  const keys = calendar(1890, 2110);
  for (let index = 0; index < keys.length; index += 1) {
    assert.equal(diffDays(keys[0], keys[index]), index);
  }
});

test('diffDays: years below 100 are not read as 19xx', () => {
  assert.equal(diffDays('0099-12-31', '0100-01-01'), 1);
  assert.equal(diffDays('0001-01-01', '0001-12-31'), 364);
});

test('diffDays: NaN when either key is invalid', () => {
  assert.ok(Number.isNaN(diffDays('2026-02-30', '2026-03-12')));
  assert.ok(Number.isNaN(diffDays('2026-03-12', '2026-02-30')));
  assert.ok(Number.isNaN(diffDays('2026-03-12', null)));
  assert.ok(Number.isNaN(diffDays(undefined, '2026-03-12')));
  assert.ok(Number.isNaN(diffDays('', '')));
});

for (const zone of ZONES) {
  zoneTest(zone, 'diffDays: correct across the days clocks change, in both directions', ({ diffDays }) => {
    for (const [from, n, to] of CLOCK_CHANGE_STEPS) {
      assert.equal(diffDays(from, to), n, `${from} to ${to}`);
      assert.equal(diffDays(to, from), -n, `${to} to ${from}`);
    }
  });
}

// ---------------------------------------------------------------- weekdayOf

test('weekdayOf: 0 (Sunday) to 6 (Saturday)', () => {
  const week = [
    ['2026-03-08', 0], ['2026-03-09', 1], ['2026-03-10', 2], ['2026-03-11', 3],
    ['2026-03-12', 4], ['2026-03-13', 5], ['2026-03-14', 6], ['2026-03-15', 0],
  ];
  for (const [key, expected] of week) {
    assert.equal(weekdayOf(key), expected, key);
  }
});

test('weekdayOf: known dates at leap days, year ends and century starts', () => {
  const cases = [
    ['1970-01-01', 4],
    ['2000-01-01', 6],
    ['2024-02-29', 4],
    ['2024-03-01', 5],
    ['2026-12-31', 4],
    ['2027-01-01', 5],
    ['1900-01-01', 1],
    ['2100-03-01', 1],
    ['0001-01-01', 1],
  ];
  for (const [key, expected] of cases) {
    assert.equal(weekdayOf(key), expected, key);
  }
});

test('weekdayOf: moves on by one for every date from 1890 (a Wednesday) to 2110', () => {
  calendar(1890, 2110).forEach((key, index) => {
    assert.equal(weekdayOf(key), (3 + index) % 7, key);
  });
});

test('weekdayOf: NaN for an invalid key', () => {
  for (const key of ['2026-02-30', '', 'thursday', null, undefined]) {
    assert.ok(Number.isNaN(weekdayOf(key)));
  }
});

for (const zone of ZONES) {
  zoneTest(zone, 'weekdayOf: the calendar weekday on days clocks change, whatever the zone', ({ weekdayOf }) => {
    const cases = [
      ['2024-03-10', 0], ['2024-11-03', 0], ['2024-04-07', 0], ['2024-09-29', 0], ['2024-10-06', 0],
      ['2021-03-22', 1], ['2021-09-21', 2], ['2021-09-22', 3], ['2011-12-30', 5], ['2011-12-31', 6],
    ];
    for (const [key, expected] of cases) {
      assert.equal(weekdayOf(key), expected, key);
    }
  });
}

// ---------------------------------------------------------------- nextMonday

test('nextMonday: the Monday strictly after the given key, from every other day of the week', () => {
  const cases = [
    ['2026-03-10', '2026-03-16'], // Tuesday
    ['2026-03-11', '2026-03-16'], // Wednesday
    ['2026-03-12', '2026-03-16'], // Thursday
    ['2026-03-13', '2026-03-16'], // Friday
    ['2026-03-14', '2026-03-16'], // Saturday
    ['2026-03-15', '2026-03-16'], // Sunday
  ];
  for (const [key, expected] of cases) {
    assert.equal(nextMonday(key), expected, key);
  }
});

test('nextMonday: a Monday gives the Monday a week later, not itself', () => {
  assert.equal(nextMonday('2026-03-09'), '2026-03-16');
  assert.equal(nextMonday('2026-03-16'), '2026-03-23');
});

test('nextMonday: correct across month ends, year ends and a leap day', () => {
  const cases = [
    ['2026-03-30', '2026-04-06'],
    ['2026-03-31', '2026-04-06'],
    ['2026-12-28', '2027-01-04'],
    ['2026-12-31', '2027-01-04'],
    ['2024-02-26', '2024-03-04'],
    ['2024-02-29', '2024-03-04'],
    ['2023-02-27', '2023-03-06'],
  ];
  for (const [key, expected] of cases) {
    assert.equal(nextMonday(key), expected, key);
  }
});

test('nextMonday: null for an invalid key', () => {
  for (const key of ['2026-02-30', '', 'monday', null, undefined]) {
    assert.equal(nextMonday(key), null);
  }
});

test('nextMonday: null when that Monday does not fit a four-digit year', () => {
  assert.equal(nextMonday('9999-12-26'), '9999-12-27');
  assert.equal(nextMonday('9999-12-27'), null);
  assert.equal(nextMonday('9999-12-31'), null);
});

for (const zone of ZONES) {
  zoneTest(zone, 'nextMonday: correct in weeks when clocks change', ({ nextMonday }) => {
    const cases = [
      ['2024-03-09', '2024-03-11'],
      ['2024-03-10', '2024-03-11'],
      ['2024-11-02', '2024-11-04'],
      ['2024-04-06', '2024-04-08'],
      ['2024-09-28', '2024-09-30'],
      ['2021-03-20', '2021-03-22'],
      ['2021-03-21', '2021-03-22'],
      ['2021-03-22', '2021-03-29'],
      ['2021-09-20', '2021-09-27'],
      ['2011-12-29', '2012-01-02'],
    ];
    for (const [key, expected] of cases) {
      assert.equal(nextMonday(key), expected, key);
    }
  });
}

// ---------------------------------------------------------------- firstOfNextMonth

test("firstOfNextMonth: first day of the month after the key's month", () => {
  const cases = [
    ['2026-03-12', '2026-04-01'],
    ['2026-03-01', '2026-04-01'],
    ['2026-03-31', '2026-04-01'],
    ['2026-04-30', '2026-05-01'],
  ];
  for (const [key, expected] of cases) {
    assert.equal(firstOfNextMonth(key), expected, key);
  }
});

test('firstOfNextMonth: every month of a year leads to the next one', () => {
  const cases = [
    ['2026-01-15', '2026-02-01'], ['2026-02-15', '2026-03-01'], ['2026-03-15', '2026-04-01'],
    ['2026-04-15', '2026-05-01'], ['2026-05-15', '2026-06-01'], ['2026-06-15', '2026-07-01'],
    ['2026-07-15', '2026-08-01'], ['2026-08-15', '2026-09-01'], ['2026-09-15', '2026-10-01'],
    ['2026-10-15', '2026-11-01'], ['2026-11-15', '2026-12-01'], ['2026-12-15', '2027-01-01'],
  ];
  for (const [key, expected] of cases) {
    assert.equal(firstOfNextMonth(key), expected, key);
  }
});

test('firstOfNextMonth: from the 29th, 30th or 31st it never skips a shorter month', () => {
  const cases = [
    ['2026-01-29', '2026-02-01'],
    ['2026-01-30', '2026-02-01'],
    ['2026-01-31', '2026-02-01'],
    ['2024-01-31', '2024-02-01'],
    ['2026-03-31', '2026-04-01'],
    ['2026-05-31', '2026-06-01'],
    ['2026-08-31', '2026-09-01'],
    ['2026-10-31', '2026-11-01'],
  ];
  for (const [key, expected] of cases) {
    assert.equal(firstOfNextMonth(key), expected, key);
  }
});

test('firstOfNextMonth: December leads to January of the next year', () => {
  assert.equal(firstOfNextMonth('2026-12-01'), '2027-01-01');
  assert.equal(firstOfNextMonth('2026-12-31'), '2027-01-01');
});

test('firstOfNextMonth: February leads to March, leap year or not', () => {
  const cases = [
    ['2024-02-01', '2024-03-01'],
    ['2024-02-29', '2024-03-01'],
    ['2026-02-28', '2026-03-01'],
    ['2100-02-28', '2100-03-01'],
  ];
  for (const [key, expected] of cases) {
    assert.equal(firstOfNextMonth(key), expected, key);
  }
});

test('firstOfNextMonth: years below 100 are not read as 19xx', () => {
  assert.equal(firstOfNextMonth('0099-12-31'), '0100-01-01');
  assert.equal(firstOfNextMonth('0050-06-15'), '0050-07-01');
});

test('firstOfNextMonth: null for an invalid key', () => {
  for (const key of ['2026-02-30', '2026-13-01', '', 'next month', null, undefined]) {
    assert.equal(firstOfNextMonth(key), null);
  }
});

test('firstOfNextMonth: null when that month does not fit a four-digit year', () => {
  assert.equal(firstOfNextMonth('9999-11-30'), '9999-12-01');
  assert.equal(firstOfNextMonth('9999-12-01'), null);
});

for (const zone of ZONES) {
  zoneTest(zone, 'firstOfNextMonth: the same answer in every zone', ({ firstOfNextMonth }) => {
    const cases = [
      ['2024-02-29', '2024-03-01'],
      ['2024-03-31', '2024-04-01'],
      ['2024-10-31', '2024-11-01'],
      ['2021-02-28', '2021-03-01'],
      ['2021-08-31', '2021-09-01'],
      ['2011-11-30', '2011-12-01'],
      ['2011-12-29', '2012-01-01'],
    ];
    for (const [key, expected] of cases) {
      assert.equal(firstOfNextMonth(key), expected, key);
    }
  });
}

// ---------------------------------------------------------------- formatDue

const TODAY = '2026-03-12'; // a Thursday

test("formatDue: key == today gives tone 'today' and label 'Today'", () => {
  assert.deepEqual(formatDue('2026-03-12', TODAY), { label: 'Today', tone: 'today' });
});

test("formatDue: key == today+1 gives tone 'soon' and label 'Tomorrow'", () => {
  assert.deepEqual(formatDue('2026-03-13', TODAY), { label: 'Tomorrow', tone: 'soon' });
});

test("formatDue: today+2 to today+6 give tone 'soon' and the weekday name", () => {
  const cases = [
    ['2026-03-14', 'Saturday'],
    ['2026-03-15', 'Sunday'],
    ['2026-03-16', 'Monday'],
    ['2026-03-17', 'Tuesday'],
    ['2026-03-18', 'Wednesday'],
  ];
  for (const [key, label] of cases) {
    assert.deepEqual(formatDue(key, TODAY), { label, tone: 'soon' }, key);
  }
});

test("formatDue: from today+7 on, tone 'later' and a label like 'Mar 24'", () => {
  assert.deepEqual(formatDue('2026-03-19', TODAY), { label: 'Mar 19', tone: 'later' });
  assert.deepEqual(formatDue('2026-03-24', TODAY), { label: 'Mar 24', tone: 'later' });
  assert.deepEqual(formatDue('2026-12-31', TODAY), { label: 'Dec 31', tone: 'later' });
});

test("formatDue: a later date in another year carries the year ('Mar 24, 2027')", () => {
  assert.deepEqual(formatDue('2027-03-24', TODAY), { label: 'Mar 24, 2027', tone: 'later' });
  assert.deepEqual(formatDue('2027-01-01', TODAY), { label: 'Jan 1, 2027', tone: 'later' });
});

test("formatDue: exactly one day ago gives tone 'overdue' and label 'Yesterday'", () => {
  assert.deepEqual(formatDue('2026-03-11', TODAY), { label: 'Yesterday', tone: 'overdue' });
});

test("formatDue: earlier than yesterday gives tone 'overdue' and weekday, month, day ('Tue, Mar 10')", () => {
  assert.deepEqual(formatDue('2026-03-10', TODAY), { label: 'Tue, Mar 10', tone: 'overdue' });
  assert.deepEqual(formatDue('2026-01-01', TODAY), { label: 'Thu, Jan 1', tone: 'overdue' });
});

test("formatDue: an overdue date in another year carries the year ('Tue, Mar 11, 2025')", () => {
  assert.deepEqual(formatDue('2025-03-11', TODAY), { label: 'Tue, Mar 11, 2025', tone: 'overdue' });
  assert.deepEqual(formatDue('2025-12-31', TODAY), { label: 'Wed, Dec 31, 2025', tone: 'overdue' });
});

test('formatDue: the weekday is worked out from the date (10 March 2025 was a Monday)', () => {
  assert.equal(formatDue('2025-03-10', TODAY).label, 'Mon, Mar 10, 2025');
});

test('formatDue: around New Year the nearest days stay relative and carry no year', () => {
  assert.deepEqual(formatDue('2027-01-01', '2026-12-31'), { label: 'Tomorrow', tone: 'soon' });
  assert.deepEqual(formatDue('2026-12-31', '2027-01-01'), { label: 'Yesterday', tone: 'overdue' });
  assert.deepEqual(formatDue('2027-01-02', '2026-12-30'), { label: 'Saturday', tone: 'soon' });
});

test('formatDue: around New Year a dated label in the other year carries it, however close', () => {
  assert.deepEqual(formatDue('2026-12-30', '2027-01-01'), { label: 'Wed, Dec 30, 2026', tone: 'overdue' });
  assert.deepEqual(formatDue('2027-01-04', '2026-12-28'), { label: 'Jan 4, 2027', tone: 'later' });
});

test('formatDue: a leap day and a month end read like any other day', () => {
  assert.deepEqual(formatDue('2024-02-29', '2024-02-20'), { label: 'Feb 29', tone: 'later' });
  assert.deepEqual(formatDue('2024-02-29', '2024-02-27'), { label: 'Thursday', tone: 'soon' });
  assert.deepEqual(formatDue('2024-02-29', '2024-03-02'), { label: 'Thu, Feb 29', tone: 'overdue' });
  assert.deepEqual(formatDue('2024-03-01', '2024-02-29'), { label: 'Tomorrow', tone: 'soon' });
  assert.deepEqual(formatDue('2026-04-01', '2026-03-31'), { label: 'Tomorrow', tone: 'soon' });
});

test("formatDue: an invalid key gives { label: '', tone: 'later' }", () => {
  for (const key of [null, undefined, '', '2026-02-30', 'tomorrow', 20260312]) {
    assert.deepEqual(formatDue(key, TODAY), { label: '', tone: 'later' });
  }
});

test("formatDue: an invalid today gives { label: '', tone: 'later' } too, because the tone cannot be known", () => {
  for (const today of [null, undefined, '', '2026-02-30', 'today']) {
    assert.deepEqual(formatDue('2026-03-12', today), { label: '', tone: 'later' });
  }
});

test('formatDue: weekday and month names come from the given locale', () => {
  assert.deepEqual(formatDue('2026-03-14', TODAY, 'de-DE'), { label: 'Samstag', tone: 'soon' });
  assert.deepEqual(formatDue('2026-03-14', TODAY, 'fr-FR'), { label: 'samedi', tone: 'soon' });
  assert.match(formatDue('2026-03-24', TODAY, 'de-DE').label, /24.*März/);
  assert.match(formatDue('2027-03-24', TODAY, 'fr-FR').label, /24.*mars.*2027/);
  assert.match(formatDue('2026-03-10', TODAY, 'de-DE').label, /Di.*10.*März/);
});

test('formatDue: Today, Tomorrow and Yesterday are fixed words; only names follow the locale', () => {
  assert.equal(formatDue('2026-03-12', TODAY, 'de-DE').label, 'Today');
  assert.equal(formatDue('2026-03-13', TODAY, 'de-DE').label, 'Tomorrow');
  assert.equal(formatDue('2026-03-11', TODAY, 'de-DE').label, 'Yesterday');
});

test('formatDue: whether the year differs is judged in the calendar the locale displays', () => {
  // The Persian year 1405 begins on 21 March 2026, between these two dates of one Gregorian year.
  assert.match(formatDue('2026-03-24', TODAY, 'en-US-u-ca-persian').label, /1405/);
  // 25 December 2025 and 5 January 2026 are both in the Persian year 1404.
  assert.doesNotMatch(formatDue('2025-12-25', '2026-01-05', 'en-US-u-ca-persian').label, /\d{4}/);
});

test('formatDue: an unusable locale falls back to en-US instead of throwing', () => {
  for (const locale of ['not a locale', '', 'en_US', null]) {
    assert.deepEqual(formatDue('2026-03-10', TODAY, locale), { label: 'Tue, Mar 10', tone: 'overdue' });
  }
});

for (const zone of ZONES) {
  zoneTest(zone, 'formatDue: labels and tones do not shift with the zone, even on days clocks change', ({ formatDue }) => {
    const cases = [
      ['2026-03-10', TODAY, 'Tue, Mar 10', 'overdue'],
      ['2026-03-14', TODAY, 'Saturday', 'soon'],
      ['2026-03-24', TODAY, 'Mar 24', 'later'],
      ['2024-03-10', '2024-03-12', 'Sun, Mar 10', 'overdue'],
      ['2024-03-10', '2024-03-09', 'Tomorrow', 'soon'],
      ['2024-03-13', '2024-03-07', 'Wednesday', 'soon'],
      ['2024-03-14', '2024-03-07', 'Mar 14', 'later'],
      ['2024-11-08', '2024-11-02', 'Friday', 'soon'],
      ['2024-11-09', '2024-11-02', 'Nov 9', 'later'],
      ['2021-03-22', '2021-03-20', 'Monday', 'soon'],
      ['2021-03-22', '2021-03-10', 'Mar 22', 'later'],
      ['2021-09-21', '2021-09-22', 'Yesterday', 'overdue'],
      ['2011-12-30', '2011-12-29', 'Tomorrow', 'soon'],
      ['2011-12-30', '2012-01-05', 'Fri, Dec 30, 2011', 'overdue'],
    ];
    for (const [key, today, label, tone] of cases) {
      assert.deepEqual(formatDue(key, today), { label, tone }, `${key} seen from ${today}`);
    }
  });
}

// ---------------------------------------------------------------- formatLong

test("formatLong: weekday, month and day in full ('Thursday, March 12')", () => {
  assert.equal(formatLong('2026-03-12'), 'Thursday, March 12');
  assert.equal(formatLong('2026-12-31'), 'Thursday, December 31');
  assert.equal(formatLong('2024-02-29'), 'Thursday, February 29');
});

test('formatLong: no year when today is not given, whatever the year', () => {
  assert.equal(formatLong('2031-07-04'), 'Friday, July 4');
});

test("formatLong: no year when the key is in today's year", () => {
  assert.equal(formatLong('2026-03-12', 'en-US', '2026-01-01'), 'Thursday, March 12');
  assert.equal(formatLong('2026-03-12', 'en-US', '2026-12-31'), 'Thursday, March 12');
});

test("formatLong: the year is added when it differs from today's year", () => {
  assert.equal(formatLong('2027-03-12', 'en-US', '2026-03-12'), 'Friday, March 12, 2027');
  assert.equal(formatLong('2026-03-12', 'en-US', '2027-01-01'), 'Thursday, March 12, 2026');
  assert.equal(formatLong('2027-01-01', 'en-US', '2026-12-31'), 'Friday, January 1, 2027');
});

test('formatLong: the locale defaults to en-US', () => {
  assert.equal(formatLong('2026-03-12', undefined, '2027-03-12'), 'Thursday, March 12, 2026');
});

test('formatLong: an invalid key gives an empty string', () => {
  for (const key of [null, undefined, '', '2026-02-30', 'thursday', 20260312]) {
    assert.equal(formatLong(key), '');
  }
});

test('formatLong: an invalid today counts as not given', () => {
  assert.equal(formatLong('2026-03-12', 'en-US', '2025-02-30'), 'Thursday, March 12');
  assert.equal(formatLong('2026-03-12', 'en-US', null), 'Thursday, March 12');
  assert.equal(formatLong('2026-03-12', 'en-US', 'today'), 'Thursday, March 12');
});

test('formatLong: weekday and month names come from the given locale', () => {
  assert.match(formatLong('2026-03-12', 'de-DE'), /Donnerstag.*12.*März/);
  assert.match(formatLong('2026-03-12', 'fr-FR'), /jeudi.*12.*mars/);
  assert.match(formatLong('2027-03-12', 'de-DE', '2026-03-12'), /Freitag.*12.*März.*2027/);
});

test('formatLong: whether the year differs is judged in the calendar the locale displays', () => {
  assert.match(formatLong('2026-03-24', 'en-US-u-ca-persian', '2026-03-12'), /1405/);
  assert.doesNotMatch(formatLong('2025-12-25', 'en-US-u-ca-persian', '2026-01-05'), /\d{4}/);
});

test('formatLong: an unusable locale falls back to en-US instead of throwing', () => {
  for (const locale of ['not a locale', '', 'en_US', null]) {
    assert.equal(formatLong('2026-03-12', locale), 'Thursday, March 12');
  }
});

for (const zone of ZONES) {
  zoneTest(zone, 'formatLong: the label does not shift with the zone, even on days clocks change', ({ formatLong }) => {
    assert.equal(formatLong('2026-03-12'), 'Thursday, March 12');
    assert.equal(formatLong('2024-03-10'), 'Sunday, March 10');
    assert.equal(formatLong('2024-11-03'), 'Sunday, November 3');
    assert.equal(formatLong('2021-03-22'), 'Monday, March 22');
    assert.equal(formatLong('2021-09-21'), 'Tuesday, September 21');
    assert.equal(formatLong('2011-12-30', 'en-US', '2026-03-12'), 'Friday, December 30, 2011');
  });
}

// ---------------------------------------------------------------- msUntilNextDay

const HOUR = 3_600_000;

test('msUntilNextDay: milliseconds from now until the next local midnight', () => {
  assert.equal(msUntilNextDay(new Date(2026, 2, 12, 23, 59, 59, 999)), 1);
  assert.equal(msUntilNextDay(new Date(2026, 2, 12, 23, 0, 0, 0)), HOUR);
  assert.equal(msUntilNextDay(new Date(2026, 2, 12, 12, 0, 0, 0)), 12 * HOUR);
  assert.equal(msUntilNextDay(new Date(2026, 2, 12, 0, 0, 0, 1)), 24 * HOUR - 1);
});

test('msUntilNextDay: always above zero, so at midnight exactly it is a whole day', () => {
  assert.equal(msUntilNextDay(new Date(2026, 2, 12, 0, 0, 0, 0)), 24 * HOUR);
});

test('msUntilNextDay: correct at a month end, a year end and around a leap day', () => {
  assert.equal(msUntilNextDay(new Date(2026, 0, 31, 23, 59, 59, 0)), 1000);
  assert.equal(msUntilNextDay(new Date(2026, 11, 31, 23, 59, 59, 0)), 1000);
  assert.equal(msUntilNextDay(new Date(2024, 1, 28, 23, 59, 59, 0)), 1000);
  assert.equal(msUntilNextDay(new Date(2024, 1, 29, 23, 59, 59, 0)), 1000);
});

test('msUntilNextDay: from any moment of 2019 to 2027 the wait ends exactly as the next local day begins', () => {
  const clockTimes = [
    [0, 0], [0, 30], [1, 0], [1, 30], [2, 0], [2, 30], [3, 0], [12, 0], [22, 30], [23, 0], [23, 30], [23, 59],
  ];
  for (const key of calendar(2019, 2027)) {
    const [year, month, day] = key.split('-').map(Number);
    for (const [hour, minute] of clockTimes) {
      const now = new Date(year, month - 1, day, hour, minute);
      const wait = msUntilNextDay(now);
      const lastMoment = new Date(now.getTime() + wait - 1);
      const landing = new Date(now.getTime() + wait);
      if (!(wait > 0)) assert.fail(`${now}: the wait is ${wait}`);
      if (lastMoment.getDate() !== now.getDate()) assert.fail(`${now}: the wait runs past the end of the day`);
      if (landing.getDate() === now.getDate()) assert.fail(`${now}: the wait ends before the day does`);
    }
  }
});

test('msUntilNextDay: leaves the Date it was given untouched', () => {
  const now = new Date(2026, 2, 12, 9, 30);
  msUntilNextDay(now);
  assert.equal(now.getTime(), new Date(2026, 2, 12, 9, 30).getTime());
});

test('msUntilNextDay: without an argument it reads the clock', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 2, 12, 23, 59, 30).getTime() });
  assert.equal(msUntilNextDay(), 30_000);
});

test('msUntilNextDay: without a valid moment the wait is still positive and finite, so a timer cannot spin', () => {
  for (const now of [new Date(NaN), null, 1773273600000, '2026-03-12']) {
    const wait = msUntilNextDay(now);
    assert.ok(Number.isFinite(wait) && wait > 0, `${String(now)} gave ${wait}`);
  }
});

zoneTest('UTC', 'msUntilNextDay: a whole day from midnight where clocks never change', ({ msUntilNextDay }) => {
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 2, 10, 0, 0))), 24 * HOUR);
});

zoneTest('America/Los_Angeles', 'msUntilNextDay: 23 hours from midnight when clocks go forward, 25 when they go back', ({ msUntilNextDay }) => {
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 2, 10, 8, 0))), 23 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 10, 3, 7, 0))), 25 * HOUR);
});

zoneTest('America/Los_Angeles', 'msUntilNextDay: both passes through a repeated hour are told apart', ({ msUntilNextDay }) => {
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 10, 3, 8, 30))), 23.5 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 10, 3, 9, 30))), 22.5 * HOUR);
});

zoneTest('Pacific/Auckland', 'msUntilNextDay: 25 hours from midnight when clocks go back, 23 when they go forward', ({ msUntilNextDay }) => {
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 3, 6, 11, 0))), 25 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 8, 28, 12, 0))), 23 * HOUR);
});

zoneTest('Australia/Lord_Howe', 'msUntilNextDay: a half-hour clock change makes a 23.5-hour and a 24.5-hour day', ({ msUntilNextDay }) => {
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 9, 5, 13, 30))), 23.5 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 3, 6, 13, 0))), 24.5 * HOUR);
});

zoneTest('Asia/Tehran', 'msUntilNextDay: when the coming midnight is skipped, the wait ends as the date changes', ({ msUntilNextDay }) => {
  // 23:00 on 21 March 2021: an hour later the clocks read 01:00 on the 22nd, which then lasts 23 hours.
  assert.equal(msUntilNextDay(new Date(Date.UTC(2021, 2, 21, 19, 30))), HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2021, 2, 21, 20, 30))), 23 * HOUR);
});

zoneTest('Asia/Tehran', 'msUntilNextDay: when the last hour of a day happens twice, both passes count', ({ msUntilNextDay }) => {
  // 21 September 2021 lasted 25 hours: 23:00 to midnight ran in summer time, then again in standard time.
  assert.equal(msUntilNextDay(new Date(Date.UTC(2021, 8, 20, 19, 30))), 25 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2021, 8, 21, 19, 0))), 1.5 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2021, 8, 21, 20, 0))), 0.5 * HOUR);
});

zoneTest('America/Havana', 'msUntilNextDay: a skipped midnight, then a day whose first hour happens twice', ({ msUntilNextDay }) => {
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 2, 10, 4, 30))), 0.5 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 2, 10, 5, 0))), 23 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 10, 3, 4, 0))), 25 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 10, 3, 5, 0))), 24 * HOUR);
});

zoneTest('America/Nuuk', 'msUntilNextDay: when the last hour of the day is skipped, the wait ends at the jump', ({ msUntilNextDay }) => {
  // 30 March 2024 ran from 00:00 to 23:00.
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 2, 30, 2, 0))), 23 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 2, 31, 0, 30))), 0.5 * HOUR);
});

zoneTest('America/Nuuk', 'msUntilNextDay: when the last hour of the day happens twice, both passes count', ({ msUntilNextDay }) => {
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 9, 27, 0, 30))), 1.5 * HOUR);
  assert.equal(msUntilNextDay(new Date(Date.UTC(2024, 9, 27, 1, 30))), 0.5 * HOUR);
});

zoneTest('Pacific/Apia', 'msUntilNextDay: before a day the zone skipped, the wait ends when the date jumps', ({ msUntilNextDay }) => {
  // 23:00 on 29 December 2011; the next local day is the 31st.
  assert.equal(msUntilNextDay(new Date(Date.UTC(2011, 11, 30, 9, 0))), HOUR);
});
