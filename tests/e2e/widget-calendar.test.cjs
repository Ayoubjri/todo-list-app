// The date popover of popover.js on the widgets page: quick choices, the month grid in different
// months and time zones, and the keys inside the grid.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('../support/harness.cjs');
const { openWidgets, logOf, focusedName } = require('../support/widgets/page.cjs');

before(setup);
after(teardown);

const button = (page, name) => page.getByRole('button', { name, exact: true });
const lastLog = async (page) => (await logOf(page)).at(-1);

/** The weeks on show: one array per visible row, a day's accessible name per cell, null for an empty cell. */
function weeksOf(page) {
  return page.getByRole('grid').evaluate((grid) =>
    Array.from(grid.tBodies[0].rows)
      .filter((row) => !row.hidden)
      .map((row) =>
        Array.from(row.cells, (cell) => {
          const day = cell.querySelector('button');
          return day.hidden ? null : `${day.textContent}: ${day.getAttribute('aria-label')}`;
        }),
      ),
  );
}

/** What weeksOf should give for a month, worked out without the app's date code. */
function expectedWeeks(year, month) {
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = Array(((new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7)).fill(null);
  for (let day = 1; day <= length; day += 1) cells.push(`${day}: ${name.format(new Date(Date.UTC(year, month - 1, day)))}`);
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/** Which day buttons carry a mark, by accessible name. */
function marksOf(page) {
  return page.getByRole('grid').evaluate((grid) => {
    const names = (selector) => Array.from(grid.querySelectorAll(selector), (day) => day.getAttribute('aria-label'));
    return {
      today: names('button[aria-current="date"]'),
      chosen: names('button[aria-pressed="true"]'),
      tabStop: names('button[tabindex="0"]:not([hidden])'),
    };
  });
}

test('date popover: quick choices say what they mean; choosing applies, closes and returns focus; Escape changes nothing', async () => {
  const app = await openWidgets();
  const { page } = app;
  const dialog = page.getByRole('dialog', { name: 'Due date' });

  await button(page, 'Due date').click();
  assert.deepEqual(await dialog.locator('[data-action="pick-date"]').allTextContents(), ['TodayThu', 'TomorrowFri', 'Next weekMon, Mar 16', 'No date']);
  assert.equal(await dialog.getByRole('heading', { name: 'March 2026' }).getAttribute('aria-live'), 'polite');
  assert.equal(await page.getByRole('grid', { name: 'March 2026' }).count(), 1);
  assert.deepEqual(
    await page.getByRole('columnheader').evaluateAll((cells) => cells.map((cell) => `${cell.querySelector('[aria-hidden]').textContent} ${cell.getAttribute('abbr')}`)),
    ['M Monday', 'T Tuesday', 'W Wednesday', 'T Thursday', 'F Friday', 'S Saturday', 'S Sunday'],
  );
  assert.equal(await focusedName(page), 'Thursday, March 12, 2026', 'with no date chosen, focus starts on today');
  assert.deepEqual(await marksOf(page), { today: ['Thursday, March 12, 2026'], chosen: [], tabStop: ['Thursday, March 12, 2026'] });

  await dialog.getByRole('button', { name: 'Tomorrow' }).click();
  assert.deepEqual((await logOf(page)).slice(-2), ['due closed: select, open: false', 'due: 2026-03-13']);
  assert.equal(await dialog.count(), 0);
  assert.equal(await focusedName(page), 'Due date');

  await button(page, 'Due date').click();
  assert.equal(await focusedName(page), 'Friday, March 13, 2026', 'focus starts on the chosen date');
  assert.deepEqual(await marksOf(page), { today: ['Thursday, March 12, 2026'], chosen: ['Friday, March 13, 2026'], tabStop: ['Friday, March 13, 2026'] });

  // Escape and a press outside close it and choose nothing.
  await page.keyboard.press('Escape');
  assert.equal(await lastLog(page), 'due closed: escape, open: false');
  assert.equal(await focusedName(page), 'Due date');
  await button(page, 'Due date').click();
  await page.getByRole('textbox', { name: 'Text field' }).click();
  assert.equal(await lastLog(page), 'due closed: outside, open: false');

  const picks = [['Next week', '2026-03-16'], ['No date', 'none'], ['Today', '2026-03-12'], ['Friday, March 20, 2026', '2026-03-20'], ['Monday, March 2, 2026', '2026-03-02']];
  for (const [name, expected] of picks) {
    await button(page, 'Due date').click();
    await dialog.getByRole('button', { name }).click();
    assert.equal(await lastLog(page), `due: ${expected}`, name);
  }
  await app.close();
});

// 12:00 UTC is already the 13th in Auckland, so "today" differs between the two zones, and April 2026
// holds the day Auckland's clocks go back.
for (const [timezoneId, today, todayName] of [['UTC', '2026-03-12', 'Thursday, March 12, 2026'], ['Pacific/Auckland', '2026-03-13', 'Friday, March 13, 2026']]) {
  test(`calendar in ${timezoneId}: every month has its own days under the right weekdays, starting on Monday`, async () => {
    const months = [
      { value: null, label: 'March 2026', year: 2026, month: 3, weeks: 6, first: [null, null, null, null, null, null, '1: Sunday, March 1, 2026'] },
      { value: '2028-02-29', label: 'February 2028', year: 2028, month: 2, weeks: 5, last: ['28: Monday, February 28, 2028', '29: Tuesday, February 29, 2028', null, null, null, null, null] },
      { value: '2027-02-14', label: 'February 2027', year: 2027, month: 2, weeks: 4, first: ['1: Monday, February 1, 2027', '2: Tuesday, February 2, 2027', '3: Wednesday, February 3, 2027', '4: Thursday, February 4, 2027', '5: Friday, February 5, 2027', '6: Saturday, February 6, 2027', '7: Sunday, February 7, 2027'] },
      { value: '2026-04-05', label: 'April 2026', year: 2026, month: 4, weeks: 5 },
    ];
    for (const { value, label, year, month, weeks, first, last } of months) {
      const app = await openWidgets({ timezoneId, now: '2026-03-12T12:00:00Z', query: value ? { value } : undefined });
      const { page } = app;
      await button(page, 'Due date').click();
      assert.equal(await page.getByRole('grid', { name: label }).count(), 1, label);
      const shown = await weeksOf(page);
      assert.deepEqual(shown, expectedWeeks(year, month), label);
      assert.equal(shown.length, weeks, `${label}: rows without a day are hidden`);
      if (first) assert.deepEqual(shown[0], first, label);
      if (last) assert.deepEqual(shown.at(-1), last, label);

      const marks = await marksOf(page);
      assert.equal(marks.tabStop.length, 1, `${label}: one day in the tab order`);
      if (value) {
        assert.equal(marks.chosen.length, 1, label);
        assert.equal(marks.tabStop[0], marks.chosen[0], label);
        assert.equal(await focusedName(page), marks.chosen[0], label);
        assert.deepEqual(marks.today, [], label);
      } else {
        assert.deepEqual(marks.today, [todayName], label);
        assert.equal(await focusedName(page), todayName, label);
        // Choosing today gives the local date, not the UTC one.
        await page.keyboard.press('Enter');
        assert.equal(await lastLog(page), `due: ${today}`);
      }
      await app.close();
    }
  });
}

test('calendar keys: arrows by day and week, Home and End within the week, PageUp and PageDown by month, Enter and Space pick', async () => {
  const app = await openWidgets({ query: { value: '2028-01-31' } });
  const { page } = app;
  const dialog = page.getByRole('dialog', { name: 'Due date' });
  const month = () => dialog.getByRole('heading').textContent();

  await button(page, 'Due date').click();
  const moves = [
    // By month: the same day number, or the last day of a shorter month (February in a leap year).
    ['PageDown', 'Tuesday, February 29, 2028'], ['PageDown', 'Wednesday, March 29, 2028'], ['PageUp', 'Tuesday, February 29, 2028'],
    ['PageUp', 'Saturday, January 29, 2028'],
    // By day and week, across the edge of the month.
    ['ArrowRight', 'Sunday, January 30, 2028'], ['ArrowRight', 'Monday, January 31, 2028'], ['ArrowRight', 'Tuesday, February 1, 2028'],
    ['ArrowLeft', 'Monday, January 31, 2028'], ['ArrowDown', 'Monday, February 7, 2028'], ['ArrowUp', 'Monday, January 31, 2028'],
    ['ArrowUp', 'Monday, January 24, 2028'],
    // Within the week, which starts on Monday; the week of 1 February starts in January.
    ['End', 'Sunday, January 30, 2028'], ['Home', 'Monday, January 24, 2028'], ['Home', 'Monday, January 24, 2028'],
    ['PageDown', 'Thursday, February 24, 2028'], ['PageDown', 'Friday, March 24, 2028'], ['ArrowDown', 'Friday, March 31, 2028'],
    ['End', 'Sunday, April 2, 2028'], ['Home', 'Monday, March 27, 2028'],
  ];
  for (const [key, expected] of moves) {
    await page.keyboard.press(key);
    assert.equal(await focusedName(page), expected, `after ${key}`);
    assert.deepEqual((await marksOf(page)).tabStop, [expected], `the tab stop follows focus after ${key}`);
  }
  assert.equal(await month(), 'March 2028');

  // Tab stays inside the dialog: the day is its last stop, the first quick choice its first.
  await page.keyboard.press('Tab');
  assert.match(await focusedName(page), /^Today/);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await focusedName(page), 'Monday, March 27, 2028');

  await page.keyboard.press('Enter');
  assert.deepEqual((await logOf(page)).slice(-2), ['due closed: select, open: false', 'due: 2028-03-27']);
  assert.equal(await focusedName(page), 'Due date');
  assert.equal(await dialog.count(), 0, 'the key that picked does not open it again');

  await page.keyboard.press('Enter');
  assert.equal(await focusedName(page), 'Monday, March 27, 2028');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  assert.equal(await lastLog(page), 'due: 2028-03-28');
  assert.equal(await dialog.count(), 0);

  // The month buttons change the month and keep focus; the tab stop is the chosen day, else today, else the 1st.
  await button(page, 'Due date').click();
  await dialog.getByRole('button', { name: 'Next month' }).click();
  assert.equal(await month(), 'April 2028');
  assert.equal(await focusedName(page), 'Next month');
  assert.deepEqual(await marksOf(page), { today: [], chosen: [], tabStop: ['Saturday, April 1, 2028'] });
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  assert.equal(await month(), 'February 2028');
  await dialog.getByRole('button', { name: 'Next month' }).click();
  assert.deepEqual((await marksOf(page)).tabStop, ['Tuesday, March 28, 2028']);
  await page.keyboard.press('Escape');
  await app.close();
});
