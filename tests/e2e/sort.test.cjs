// The sort button of All tasks and of each list: its menu, the order of the rows, and how the
// choice is remembered.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

/** Six open tasks whose three orders all differ, three of them in a list. Today is Thursday 12 March 2026. */
function sample() {
  return savedWith(
    {
      milk: { title: 'Buy milk', order: 1 },
      invoice: { title: 'Send invoice', due: '2026-03-10', priority: 3, listId: 'work', order: 2 },
      dentist: { title: 'Call dentist', due: '2026-03-12', priority: 1, order: 3 },
      trip: { title: 'Plan trip', due: '2026-03-13', order: 4 },
      passport: { title: 'Renew passport', due: '2026-03-16', priority: 2, listId: 'work', order: 5 },
      memo: { title: 'Write memo', due: '2026-03-11', listId: 'work', order: 6 },
    },
    { work: { name: 'Work', color: 'blue', order: 1 } },
  );
}

const MY_ORDER = ['Buy milk', 'Send invoice', 'Call dentist', 'Plan trip', 'Renew passport', 'Write memo'];
const BY_DUE = ['Send invoice', 'Write memo', 'Call dentist', 'Plan trip', 'Renew passport', 'Buy milk'];
const BY_PRIORITY = ['Send invoice', 'Renew passport', 'Call dentist', 'Write memo', 'Plan trip', 'Buy milk'];

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const sortButton = (page, order) => page.getByRole('button', { name: `Sort: ${order}`, exact: true });
const choice = (page, name) => page.getByRole('menuitemradio', { name, exact: true });
const preferences = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('todolist:ui')));
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.innerText.replace(/\s+/g, ' ').trim();
  });
const titles = (page) =>
  page.locator('#tasks > li[data-task-id]:not([data-leaving])').evaluateAll((rows) => rows.map((row) => row.querySelector('[data-slot="title"]').textContent));

test('the sort button names the current order and opens a menu of My order, Due date and Priority; rows are shown in the chosen order', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await sortButton(page, 'My order').waitFor();
  assert.deepEqual(await titles(page), MY_ORDER);

  // By keyboard: the menu opens on the order in use; choosing gives focus back to the button.
  await sortButton(page, 'My order').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menu', { name: 'Sort' }).waitFor();
  assert.deepEqual(
    await page.getByRole('menuitemradio').evaluateAll((items) => items.map((item) => [item.textContent.trim(), item.getAttribute('aria-checked')])),
    [['My order', 'true'], ['Due date', 'false'], ['Priority', 'false']],
  );
  assert.equal(await sortButton(page, 'My order').getAttribute('aria-expanded'), 'true');
  assert.equal(await focused(page), 'My order');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), BY_DUE);
  assert.equal(await page.getByRole('menu').count(), 0);
  await sortButton(page, 'Due date').waitFor();
  assert.equal(await focused(page), 'sort');
  assert.equal(await sortButton(page, 'Due date').getAttribute('aria-expanded'), 'false');

  // With the pointer; the menu now opens on Due date.
  await sortButton(page, 'Due date').click();
  assert.equal(await choice(page, 'Due date').getAttribute('aria-checked'), 'true');
  await choice(page, 'Priority').click();
  await eventually(() => titles(page), BY_PRIORITY);
  await sortButton(page, 'Priority').waitFor();

  // A task that is added while sorted goes where the order puts it, not to the top.
  await page.getByRole('textbox', { name: 'Add a task' }).fill('Book flights !medium');
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), ['Send invoice', 'Renew passport', 'Book flights', 'Call dentist', 'Write memo', 'Plan trip', 'Buy milk']);

  // The other views have no orders to choose from.
  for (const view of ['Today', 'Upcoming', 'Completed']) {
    await page.getByRole('link', { name: new RegExp(`^${view}`) }).click();
    await heading(page, view).waitFor();
    assert.equal(await page.getByRole('button', { name: /^Sort/ }).count(), 0, `no sort button in ${view}`);
  }

  await app.close();
});

test('the order is remembered for All tasks and for each list separately, and across visits', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await sortButton(page, 'My order').click();
  await choice(page, 'Due date').click();
  await eventually(() => titles(page), BY_DUE);

  // A list starts in My order whatever All tasks is in, and keeps its own choice.
  await page.getByRole('link', { name: /^Work/ }).click();
  await heading(page, 'Work').waitFor();
  await sortButton(page, 'My order').waitFor();
  assert.deepEqual(await titles(page), ['Send invoice', 'Renew passport', 'Write memo']);
  await sortButton(page, 'My order').click();
  await choice(page, 'Due date').click();
  await eventually(() => titles(page), ['Send invoice', 'Write memo', 'Renew passport']);
  await sortButton(page, 'Due date').click();
  await choice(page, 'Priority').click();
  await eventually(() => titles(page), ['Send invoice', 'Renew passport', 'Write memo']);

  await page.getByRole('link', { name: /^All tasks/ }).click();
  await heading(page, 'All tasks').waitFor();
  await sortButton(page, 'Due date').waitFor();
  assert.deepEqual(await titles(page), BY_DUE);
  assert.deepEqual((await preferences(page)).sort, { all: 'due', lists: { work: 'priority' } });

  // The next visit starts as this one ended.
  await page.reload();
  await sortButton(page, 'Due date').waitFor();
  await eventually(() => titles(page), BY_DUE);
  await page.getByRole('link', { name: /^Work/ }).click();
  await sortButton(page, 'Priority').waitFor();

  // Back to My order.
  await sortButton(page, 'Priority').click();
  await choice(page, 'My order').click();
  await eventually(() => titles(page), ['Send invoice', 'Renew passport', 'Write memo']);
  assert.deepEqual((await preferences(page)).sort, { all: 'due', lists: {} });

  await app.close();
});

test('a change of sort closes the open editor first, which saves what was typed, and only then re-orders', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await page.getByRole('button', { name: 'Edit “Buy milk”' }).click();
  await page.getByRole('group', { name: 'Edit task' }).waitFor();
  await page.keyboard.type(' and eggs');

  await sortButton(page, 'My order').click();
  await choice(page, 'Due date').click();
  await eventually(() => titles(page), [...BY_DUE.slice(0, 5), 'Buy milk and eggs']);
  assert.equal(await page.getByRole('group', { name: 'Edit task' }).count(), 0);
  await eventually(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).tasks.milk.title, STORAGE_KEY), 'Buy milk and eggs');

  await app.close();
});
