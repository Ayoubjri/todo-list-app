// The add-task field's three pick buttons (due date, priority, list), what a pick does to the
// chips and to the task that is added, and the toast for a task added out of sight.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const LISTS = { work: { name: 'Work', color: 'blue', order: 1 }, home: { name: 'Home', color: 'green', order: 2 } };
/** Two open tasks, one of them due today, and two lists. Today is Thursday 12 March 2026. */
const tasks = () => ({ milk: { title: 'Buy milk', order: 1 }, dentist: { title: 'Call dentist', due: '2026-03-12', order: 2 } });
const sample = () => savedWith(tasks(), LISTS);

const field = (page) => page.getByRole('textbox', { name: 'Add a task' });
const form = (page) => page.getByRole('form', { name: 'New task' });
const pick = (page, name) => form(page).getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.tagName;
  });
/** The chips as a screen reader hears them: `Due Tomorrow`, `Priority High`, `List Work`. */
const chips = (page) =>
  form(page)
    .locator('[data-slot="chips"] > *')
    .evaluateAll((all) => all.map((chip) => chip.innerText.replace(/\s+/g, ' ').trim()));
/** The pick buttons that show, in order. */
const picks = (page) =>
  form(page)
    .locator('#pick-due, #pick-priority, #pick-list')
    .evaluateAll((all) => all.filter((button) => button.checkVisibility()).map((button) => button.textContent.trim()));
const lines = (page) =>
  page.locator('#tasks > li:not([data-leaving])').evaluateAll((items) => items.map((item) => item.innerText.replace(/\s+/g, ' ').trim()));
/** The items of the open menu: role, name, whether checked. */
const items = (menu) =>
  menu.locator('[role^="menuitem"]').evaluateAll((all) => all.map((item) => [item.getAttribute('role'), item.textContent.trim(), item.getAttribute('aria-checked')]));

test('three buttons set the due date, the priority and the list by hand; a picked value shows as a chip, wins over a typed one, and its button shows only while the value is not set', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await field(page).click();
  await eventually(() => picks(page), ['Due date', 'Priority', 'List']);
  await page.keyboard.type('Call mom');

  // Due date: the date popover.
  await pick(page, 'Due date').click();
  const dialog = page.getByRole('dialog', { name: 'Due date' });
  await dialog.waitFor();
  assert.equal(await pick(page, 'Due date').getAttribute('aria-expanded'), 'true');
  assert.equal(await pick(page, 'Add task').isVisible(), true, 'the second line stays open under the popover');
  await dialog.getByRole('button', { name: /^Tomorrow/ }).click();
  await eventually(() => chips(page), ['Due Tomorrow']);
  assert.deepEqual(await picks(page), ['Priority', 'List']);
  assert.equal(await focused(page), 'new-task', 'the button went with its value; focus is back in the field');
  assert.equal(await field(page).inputValue(), 'Call mom');

  // Priority: a menu of four, nothing set yet.
  await pick(page, 'Priority').click();
  const priorities = page.getByRole('menu', { name: 'Priority' });
  assert.deepEqual(await items(priorities), [
    ['menuitemradio', 'None', 'true'],
    ['menuitemradio', 'Low', 'false'],
    ['menuitemradio', 'Medium', 'false'],
    ['menuitemradio', 'High', 'false'],
  ]);
  await priorities.getByRole('menuitemradio', { name: 'High' }).click();
  await eventually(() => chips(page), ['Due Tomorrow', 'Priority High']);

  // List: No list and each list.
  await pick(page, 'List').click();
  const lists = page.getByRole('menu', { name: 'List' });
  assert.deepEqual(await items(lists), [
    ['menuitemradio', 'No list', 'true'],
    ['menuitemradio', 'Work', 'false'],
    ['menuitemradio', 'Home', 'false'],
  ]);
  await lists.getByRole('menuitemradio', { name: 'Work' }).click();
  await eventually(() => chips(page), ['Due Tomorrow', 'Priority High', 'List Work']);
  assert.deepEqual(await picks(page), []);
  assert.equal(await form(page).locator('[data-kind="list"]').getAttribute('data-color'), 'blue');

  // What was picked by hand wins over what is typed; the words stay in the title, since nothing was done with them.
  await page.keyboard.type(' monday !low #home');
  await eventually(() => pick(page, 'Add task').isEnabled(), true);
  assert.deepEqual(await chips(page), ['Due Tomorrow', 'Priority High', 'List Work']);
  await page.keyboard.press('Enter');
  await eventually(async () => (await lines(page))[0], 'Call mom monday !low #home Work High priority Tomorrow');
  await eventually(async () => {
    const added = Object.values((await stored(page)).tasks).find((task) => task.title.startsWith('Call mom'));
    return added && [added.due, added.priority, added.listId];
  }, ['2026-03-13', 3, 'work']);

  // Picks reset after adding.
  await eventually(() => chips(page), []);
  assert.deepEqual(await picks(page), ['Due date', 'Priority', 'List']);
  await page.keyboard.type('Water the plants monday');
  await eventually(() => chips(page), ['Due Monday'], { message: 'the next task is read from its own text again' });

  await app.close();
});

test('Escape closes only the menu, choosing nothing changes nothing, removing a picked chip means none of that, and a pick shows over the view’s default', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await field(page).click();
  await page.keyboard.type('Pay rent');

  // By keyboard: Tab to the button, Enter opens, Escape closes it and nothing else.
  await eventually(() => picks(page), ['Due date', 'Priority', 'List']);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'pick-priority');
  await page.keyboard.press('Enter');
  await page.getByRole('menu', { name: 'Priority' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('menu').count(), 0);
  assert.equal(await focused(page), 'pick-priority', 'focus returns to the button');
  assert.equal(await field(page).inputValue(), 'Pay rent');
  assert.equal(await pick(page, 'Add task').isVisible(), true);

  // None, No list and No date leave the value unset.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  assert.equal(await page.getByRole('menu').count(), 0);
  assert.deepEqual(await chips(page), []);
  assert.equal(await focused(page), 'new-task');

  // A picked chip is removed like any other, and then a typed date is plain text too.
  await pick(page, 'Due date').click();
  await page.getByRole('dialog', { name: 'Due date' }).getByRole('button', { name: /^Next week/ }).click();
  await eventually(() => chips(page), ['Due Monday']);
  await page.getByRole('button', { name: 'Remove due date' }).click();
  await eventually(() => chips(page), []);
  assert.deepEqual(await picks(page), ['Due date', 'Priority', 'List']);
  await page.keyboard.type(' friday');
  await eventually(() => pick(page, 'Add task').isEnabled(), true);
  assert.deepEqual(await chips(page), []);
  await field(page).fill('');

  // In a list's view the list is set already, so only two buttons show; the calendar picks any day.
  await page.getByRole('link', { name: /^Home/ }).click();
  await heading(page, 'Home').waitFor();
  await field(page).click();
  await eventually(() => chips(page), ['List Home']);
  assert.deepEqual(await picks(page), ['Due date', 'Priority']);
  await pick(page, 'Due date').click();
  await page.getByRole('dialog', { name: 'Due date' }).getByRole('button', { name: 'Friday, March 20, 2026' }).click();
  await eventually(() => chips(page), ['Due Mar 20', 'List Home']);

  await app.close();
});

test('a reload keeps what was picked by hand for the new task', async () => {
  const draft = { text: 'Pay rent monday', picked: { due: '2026-03-20', priority: 3, list: 'work' }, ignore: [] };
  const app = await openApp({ host: { hotData: { view: 'all', draft }, docs: hostDocs(tasks(), LISTS) } });
  const { page } = app;
  await page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).waitFor();

  assert.equal(await field(page).inputValue(), 'Pay rent monday');
  await eventually(() => chips(page), ['Due Mar 20', 'Priority High', 'List Work']);
  assert.deepEqual((await page.evaluate(() => window.__fake.hotSnapshot())).draft, draft);

  // A pick that cannot be one is dropped, not believed.
  await app.close();
  const odd = { text: 'Pay rent', picked: { due: '2026-02-30', priority: 7, list: 'gone' }, ignore: [] };
  const second = await openApp({ host: { hotData: { view: 'all', draft: odd }, docs: hostDocs(tasks(), LISTS) } });
  await second.page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).waitFor();
  await field(second.page).focus();
  await eventually(() => picks(second.page), ['Due date', 'Priority', 'List']);
  assert.deepEqual(await chips(second.page), []);
  await second.close();
});

test('a task that the current view does not show is added with a toast as well, so that a sighted person sees where it went', async () => {
  const app = await openApp({ saved: sample(), hash: '#today' });
  const { page } = app;
  await heading(page, 'Today').waitFor();

  // Shown in this view: said politely, no toast.
  await field(page).fill('Pay rent');
  await page.keyboard.press('Enter');
  await eventually(() => lines(page), ['Today Thursday, March 12', 'Pay rent', 'Call dentist']);
  assert.equal(await announced(page), 'Added “Pay rent”');
  assert.deepEqual(await toastText(page), []);

  // Its due date puts it elsewhere.
  await page.keyboard.type('Buy stamps monday');
  await page.keyboard.press('Enter');
  await eventually(() => toastText(page), ['Added “Buy stamps”']);
  assert.equal(await announced(page), 'Added “Buy stamps”');
  assert.equal(await page.getByRole('button', { name: 'Undo' }).count(), 0, 'adding is not one of the things Undo is offered for');
  assert.deepEqual(await lines(page), ['Today Thursday, March 12', 'Pay rent', 'Call dentist']);
  assert.equal(await focused(page), 'new-task');

  // Its list puts it elsewhere.
  await page.getByRole('link', { name: /^Work/ }).click();
  await heading(page, 'Work').waitFor();
  await field(page).fill('Fix the tap #home');
  await page.keyboard.press('Enter');
  await eventually(() => toastText(page), ['Added “Fix the tap”']);

  await app.close();
});
