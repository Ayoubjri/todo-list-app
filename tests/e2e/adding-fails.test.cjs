// A task whose first save fails: what was typed goes back into the add-task field.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, hostDocs, eventually } = require('../support/harness.cjs');

before(setup);
after(teardown);

const TASKS = { a: { title: 'Buy milk', order: 1 }, b: { title: 'Call dentist', order: 2 } };
const LISTS = { work: { name: 'Work', color: 'blue', order: 1 } };

const field = (page) => page.getByRole('textbox', { name: 'Add a task' });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const chips = (page) =>
  page.locator('#composer [data-slot="chips"] > *').evaluateAll((all) => all.map((chip) => chip.textContent.replace(/\s+/g, ' ').trim()));
const titles = (page) =>
  page.locator('#tasks > li[data-task-id]:not([data-leaving])').evaluateAll((rows) => rows.map((row) => row.querySelector('[data-slot="title"]').textContent));

test('if the save of a task that was just added fails and the field is still empty, the text goes back into the field as it was typed, and the toast ends It is back in the add-task field.', async () => {
  const app = await openApp({ host: { docs: hostDocs(TASKS, LISTS) } });
  const { page } = app;
  await button(page, 'Edit “Buy milk”').waitFor();

  // Shorthand, a chip that was removed and a pick made by hand: all of it comes back.
  const typed = 'Water the plants friday #work';
  await field(page).fill(typed);
  await button(page, 'Remove due date').click();
  await button(page, 'Priority').click();
  await page.getByRole('menuitemradio', { name: 'High' }).click();
  await eventually(() => chips(page), ['Priority High', 'List Work']);
  await page.evaluate(() => window.__fake.failNext('unavailable', 2));
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), ['Water the plants friday', 'Buy milk', 'Call dentist']);
  assert.equal(await field(page).inputValue(), '');

  // The store tries once more after 300 to 1200 ms, then gives up.
  await page.clock.fastForward(1300);
  await eventually(() => toastText(page), ['Could not save “Water the plants friday”. It is back in the add-task field.']);
  await eventually(() => titles(page), ['Buy milk', 'Call dentist']);
  assert.equal(await field(page).inputValue(), typed);
  await eventually(() => chips(page), ['Priority High', 'List Work']);
  assert.equal(await page.evaluate(() => window.__fake.hotSnapshot().draft.ignore.join()), 'due');

  // Trying again adds it, and nothing more is kept of it: a later failure of another kind gives nothing back.
  await field(page).focus();
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), ['Water the plants friday', 'Buy milk', 'Call dentist']);
  await eventually(() => page.evaluate(() => window.__fake.writes.every((write) => write.settledAt !== null)), true);
  await page.evaluate(() => window.__fake.failNext('unavailable', 2));
  await page.getByRole('checkbox', { name: 'Complete “Water the plants friday”' }).check();
  await page.clock.fastForward(1300);
  await eventually(() => toastText(page), ['Could not save “Water the plants friday”. Check your connection and try again.']);
  assert.equal(await field(page).inputValue(), '');

  await app.close();
});

test('a failed add does not write over what the person has typed since', async () => {
  const app = await openApp({ host: { docs: hostDocs(TASKS, LISTS) } });
  const { page } = app;
  await button(page, 'Edit “Buy milk”').waitFor();

  await page.evaluate(() => window.__fake.failNext('unavailable', 2));
  await field(page).fill('Water the plants');
  await page.keyboard.press('Enter');
  await button(page, 'Edit “Water the plants”').waitFor();
  await field(page).fill('Feed the cat');
  await page.clock.fastForward(1300);
  await eventually(() => toastText(page), ['Could not save “Water the plants”. Check your connection and try again.']);
  assert.equal(await field(page).inputValue(), 'Feed the cat');

  await app.close();
});
