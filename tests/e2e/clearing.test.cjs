// Delete completed tasks: at once, with a toast and an undo that restores exactly what was removed.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const AT_8 = Date.parse('2026-03-12T08:00:00Z');
const MARCH_1 = Date.parse('2026-03-01T15:00:00Z');

/** Two open tasks and three completed ones, one of them with everything a task can have. Today is Thursday 12 March 2026. */
function sample() {
  return savedWith(
    {
      milk: { title: 'Buy milk', order: 1 },
      trip: { title: 'Plan trip', order: 2 },
      flights: { title: 'Book flights', done: true, doneAt: AT_8, notes: 'Window seat', due: '2026-03-10', priority: 2, listId: 'home', order: 3, createdAt: 1000, updatedAt: AT_8 },
      chore: { title: 'Old chore', done: true, doneAt: MARCH_1, order: 4 },
      letter: { title: 'Post letter', done: true, doneAt: MARCH_1 - 1000, order: 5 },
    },
    { home: { name: 'Home', color: 'green', order: 1 } },
  );
}

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).tasks, STORAGE_KEY);
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.tagName;
  });
const titles = (page) =>
  page.locator('#tasks > li[data-task-id]:not([data-leaving])').evaluateAll((rows) => rows.map((row) => row.querySelector('[data-slot="title"]').textContent));

test('Delete completed tasks acts at once with a toast, and Undo restores exactly what was removed', async () => {
  const app = await openApp({ saved: sample(), hash: '#completed' });
  const { page } = app;
  await heading(page, 'Completed').waitFor();
  await eventually(() => titles(page), ['Book flights', 'Old chore', 'Post letter']);
  assert.equal(await page.getByText('3 completed').isVisible(), true);

  await button(page, 'Delete completed tasks').focus();
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), []);
  assert.deepEqual(await toastText(page), ['Deleted 3 completed tasks']);
  assert.equal(await announced(page), 'Deleted 3 completed tasks');
  assert.equal(await page.getByText('No completed tasks yet.').isVisible(), true);
  assert.equal(await page.getByText('0 completed').isVisible(), true);
  assert.equal(await button(page, 'Delete completed tasks').isDisabled(), true, 'nothing is left to delete');
  assert.equal(await focused(page), 'main', 'focus left the button that went quiet under it');
  await eventually(async () => Object.keys(await stored(page)), ['milk', 'trip']);

  // Undo in the toast: every task is back as it was, and focus returns to the button.
  await button(page, 'Undo').click();
  await eventually(() => titles(page), ['Book flights', 'Old chore', 'Post letter']);
  assert.equal(await announced(page), 'Undone');
  assert.equal(await focused(page), 'delete-completed');
  await eventually(async () => {
    const { flights } = await stored(page);
    return flights && [flights.title, flights.notes, flights.due, flights.priority, flights.listId, flights.order, flights.done, flights.doneAt, flights.createdAt, flights.updatedAt];
  }, ['Book flights', 'Window seat', '2026-03-10', 2, 'home', 3, true, AT_8, 1000, AT_8]);
  assert.equal((await stored(page)).chore.doneAt, MARCH_1);

  await app.close();
});

test('undoing Delete completed tasks through Ctrl+Z after adding a task keeps the new task; one task reads in the singular', async () => {
  const app = await openApp({ saved: sample(), hash: '#completed' });
  const { page } = app;
  await button(page, 'Delete completed tasks').click();
  await eventually(() => titles(page), []);

  await page.getByRole('link', { name: /^All tasks/ }).click();
  await heading(page, 'All tasks').waitFor();
  await page.getByRole('textbox', { name: 'Add a task' }).fill('Water the plants');
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), ['Water the plants', 'Buy milk', 'Plan trip']);

  // After the toast has gone, from outside a text field.
  await page.clock.fastForward(7000);
  await eventually(() => toastText(page), []);
  await page.getByRole('button', { name: 'Edit “Buy milk”' }).focus();
  await page.keyboard.press('Control+z');
  await eventually(async () => Object.keys(await stored(page)).length, 6);
  assert.equal(await announced(page), 'Undone');
  assert.deepEqual(await titles(page), ['Water the plants', 'Buy milk', 'Plan trip'], 'the task added since is kept');
  await page.getByRole('link', { name: /^Completed/ }).click();
  await eventually(() => titles(page), ['Book flights', 'Old chore', 'Post letter']);

  // One completed task; and what was typed in its open editor comes back with it.
  await page.getByRole('checkbox', { name: 'Complete “Old chore”' }).uncheck();
  await page.getByRole('checkbox', { name: 'Complete “Post letter”' }).uncheck();
  await page.clock.fastForward(1000);
  await eventually(() => titles(page), ['Book flights']);
  await page.getByRole('button', { name: 'Edit “Book flights”' }).click();
  await page.keyboard.type(' to Oslo');
  await button(page, 'Delete completed tasks').click();
  await eventually(() => toastText(page), ['Deleted 1 completed task']);
  assert.equal(await page.getByRole('group', { name: 'Edit task' }).count(), 0);
  await page.keyboard.press('Meta+z');
  await eventually(() => titles(page), ['Book flights to Oslo']);

  await app.close();
});
