// Deleting a task from its editor: at once, with a toast, an undo that restores exactly what
// was removed, and focus that moves on.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

/** Four open tasks in this order; the second has everything a task can have. Today is Thursday 12 March 2026. */
function sample() {
  return savedWith(
    {
      milk: { title: 'Buy milk', order: 1 },
      dentist: { title: 'Call dentist', notes: 'Ask about Thursday', due: '2026-03-12', priority: 2, listId: 'home', order: 2, createdAt: 1000, updatedAt: 2000 },
      trip: { title: 'Plan trip', order: 3 },
      taxes: { title: 'File taxes', order: 4 },
    },
    { home: { name: 'Home', color: 'green', order: 1 } },
  );
}

const editor = (page) => page.getByRole('group', { name: 'Edit task' });
const edit = (page, title) => page.getByRole('button', { name: `Edit “${title}”` });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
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

test('Delete task deletes at once with a toast and moves focus to the next row; Undo restores exactly what was removed: same id, same place, same list', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await edit(page, 'Buy milk').waitFor();

  await edit(page, 'Call dentist').click();
  await button(page, 'Delete task').click();
  assert.deepEqual(await titles(page), ['Buy milk', 'Plan trip', 'File taxes'], 'at once, without asking');
  assert.equal(await editor(page).count(), 0);
  assert.deepEqual(await toastText(page), ['Deleted “Call dentist”']);
  assert.equal(await announced(page), 'Deleted “Call dentist”');
  assert.equal(await focused(page), 'Edit “Plan trip”', 'focus moves to the next row');
  await eventually(async () => Object.keys(await stored(page)), ['milk', 'trip', 'taxes']);
  assert.equal((await page.getByRole('link', { name: /^Home/ }).innerText()).replace(/\s+/g, ' ').trim(), 'Home 0 open');

  // Undo in the toast: back in its place, in its list, with every field it had; focus goes to it.
  await button(page, 'Undo').click();
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);
  assert.equal(await announced(page), 'Undone');
  assert.equal(await focused(page), 'Edit “Call dentist”');
  await eventually(async () => {
    const { dentist } = await stored(page);
    return dentist && [dentist.title, dentist.notes, dentist.due, dentist.priority, dentist.listId, dentist.order, dentist.done, dentist.createdAt, dentist.updatedAt];
  }, ['Call dentist', 'Ask about Thursday', '2026-03-12', 2, 'home', 2, false, 1000, 2000]);
  assert.equal((await page.getByRole('link', { name: /^Home/ }).innerText()).replace(/\s+/g, ' ').trim(), 'Home 1 open');

  // The last row: focus goes to the one before. Ctrl+Z from there restores it, after the toast has gone too.
  await edit(page, 'File taxes').click();
  await button(page, 'Delete task').click();
  assert.deepEqual(await titles(page), ['Buy milk', 'Call dentist', 'Plan trip']);
  assert.equal(await focused(page), 'Edit “Plan trip”');
  await page.clock.fastForward(7000);
  await eventually(() => toastText(page), []);
  await page.keyboard.press('Control+z');
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);
  assert.equal(await announced(page), 'Undone');
  assert.equal(await focused(page), 'Edit “Plan trip”', 'focus stays where it was');

  // What was typed and not yet saved belongs to the task that is deleted, and comes back with it.
  await edit(page, 'Buy milk').click();
  await page.keyboard.type(', the 2% kind');
  await button(page, 'Delete task').focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await toastText(page), ['Deleted “Buy milk, the 2% kind”']);
  assert.equal(await focused(page), 'Edit “Call dentist”');
  assert.equal(await page.evaluate(() => document.activeElement.matches(':focus-visible')), true, 'by keyboard, the focus it moved shows');
  await page.keyboard.press('Meta+z');
  await eventually(() => titles(page), ['Buy milk, the 2% kind', 'Call dentist', 'Plan trip', 'File taxes']);

  await app.close();
});

test('deleting the only row of a view moves focus to the main region, and Ctrl+Z from there brings the task back', async () => {
  const app = await openApp({ saved: sample(), hash: '#list-home' });
  const { page } = app;
  await heading(page, 'Home').waitFor();

  await edit(page, 'Call dentist').click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'edit-delete', 'title, notes, due date, priority, list, then Delete task');
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), []);
  assert.equal(await page.getByText('No tasks in this list.').isVisible(), true);
  assert.equal(await focused(page), 'main');

  await page.keyboard.press('Control+z');
  await eventually(() => titles(page), ['Call dentist']);
  assert.equal((await stored(page)).dentist.listId, 'home');

  await app.close();
});
