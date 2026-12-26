// The banners above the add-task field and their actions, and the toasts for changes that
// could not be saved.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const STARTERS = 'These starter tasks show how things work.';
const BLOCKED = 'This browser is blocking storage, so tasks will be gone when you close this page.';
const FULL = 'Storage is full. Delete completed tasks to make room.';

const box = (page, title) => page.getByRole('checkbox', { name: `Complete “${title}”` });
const field = (page) => page.getByRole('textbox', { name: 'Add a task' });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.innerText.replace(/\s+/g, ' ').trim();
  });
/** The banners, top to bottom: each as its words followed by the names of its buttons. */
const banners = (page) =>
  page
    .locator('[data-slot="banners"] > *')
    .evaluateAll((all) => all.map((banner) => [banner.querySelector('[data-slot="text"]').textContent, ...[...banner.querySelectorAll('button')].map((b) => b.textContent)]));
const titles = (page) =>
  page.locator('#tasks > li[data-task-id]:not([data-leaving])').evaluateAll((rows) => rows.map((row) => row.querySelector('[data-slot="title"]').textContent));

test('while any task is a starter task a banner offers Remove starter tasks; in the preview it removes them at once, with Undo', async () => {
  const app = await openApp();
  const { page } = app;
  await box(page, 'Tick the box to complete a task').waitFor();
  assert.deepEqual(await banners(page), [[STARTERS, 'Remove starter tasks']]);

  await button(page, 'Remove starter tasks').click();
  await eventually(() => titles(page), []);
  assert.deepEqual(await banners(page), []);
  assert.deepEqual(await toastText(page), ['Removed starter tasks']);
  assert.equal(await focused(page), 'main', 'the button went with its banner; focus is on the main region, not in the add-task field');
  assert.equal(await page.getByText('No tasks yet.').isVisible(), true);
  await eventually(async () => {
    const saved = await stored(page);
    return saved && [saved.onboarded, Object.keys(saved.tasks).length];
  }, [true, 0]);

  await button(page, 'Undo').click();
  await eventually(() => page.getByRole('checkbox').count(), 5);
  assert.deepEqual(await banners(page), [[STARTERS, 'Remove starter tasks']]);
  assert.equal(await focused(page), 'Remove starter tasks', 'focus returns to what the undo brought back');
  assert.equal(await announced(page), 'Undone');
  await eventually(async () => Object.values((await stored(page)).tasks).map((task) => task.sample), [true, true, true, true, true, true]);

  // A visit after they were removed starts empty, without the banner.
  await button(page, 'Remove starter tasks').click();
  await eventually(async () => Object.keys((await stored(page)).tasks).length, 0);
  await page.reload();
  await page.getByText('No tasks yet.').waitFor();
  assert.deepEqual(await banners(page), []);

  await app.close();
});

test('after the first change Remove starter tasks removes those that are still starter tasks and keeps the person’s own, and undo restores exactly them', async () => {
  const app = await openApp();
  const { page } = app;
  await field(page).fill('My own task');
  await page.keyboard.press('Enter');
  await box(page, 'Tick the box to complete a task').check();
  await page.clock.fastForward(900);
  await eventually(() => page.getByRole('checkbox').count(), 5);
  assert.deepEqual(await banners(page), [[STARTERS, 'Remove starter tasks']], 'completing a starter task leaves it one');

  await button(page, 'Remove starter tasks').click();
  await eventually(() => titles(page), ['My own task']);
  assert.deepEqual(await banners(page), []);
  await eventually(async () => Object.values((await stored(page)).tasks).map((task) => task.title), ['My own task']);

  await page.getByRole('link', { name: /^All tasks/ }).focus();
  await page.keyboard.press('Control+z');
  await eventually(() => page.getByRole('checkbox').count(), 5);
  assert.deepEqual(await banners(page), [[STARTERS, 'Remove starter tasks']]);
  await eventually(async () => {
    const { tasks } = await stored(page);
    return [Object.keys(tasks).length, tasks['sample-1']?.done, tasks['sample-1']?.sample, tasks['sample-6']?.done];
  }, [7, true, true, true]);

  await app.close();
});

test('tasks left in this browser are offered back: Add them to my list copies them into the account', async () => {
  const left = savedWith(
    { a: { title: 'Typed offline', listId: 'l1', order: 1 }, b: { title: 'Also offline', order: 2 }, c: { title: 'And a third', due: '2026-03-12', order: 3 } },
    { l1: { name: 'Errands', color: 'red' } },
  );
  const app = await openApp({ host: { docs: hostDocs({ x: { title: 'In the account', order: 9 } }) }, saved: left });
  const { page } = app;
  await box(page, 'In the account').waitFor();
  assert.deepEqual(await banners(page), [
    ['3 tasks were saved in this browser while your account could not be reached.', 'Add them to my list', 'Discard'],
  ]);
  assert.deepEqual(await titles(page), ['In the account'], 'they are offered, not added unasked');

  await button(page, 'Add them to my list').focus();
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), ['Typed offline', 'Also offline', 'And a third', 'In the account']);
  await eventually(() => banners(page), []);
  assert.equal(await focused(page), 'main');
  await eventually(() => announced(page), 'Added 3 tasks to your list');
  assert.equal(await stored(page), null, 'they have left the browser');
  const docs = await page.evaluate(() => window.__fake.dump());
  const names = (kind, key) => Object.entries(docs).filter(([path]) => path.includes(`/${kind}/`)).map(([, body]) => body[key]).sort();
  assert.deepEqual(names('tasks', 'title'), ['Also offline', 'And a third', 'In the account', 'Typed offline']);
  assert.deepEqual(names('lists', 'name'), ['Errands']);
  assert.equal((await page.getByRole('link', { name: /^Errands/ }).innerText()).replace(/\s+/g, ' ').trim(), 'Errands 1 open');

  await app.close();
});

test('one leftover task is worded in the singular, and Discard forgets it', async () => {
  const app = await openApp({ host: { docs: hostDocs({ x: { title: 'In the account' } }) }, saved: savedWith({ a: { title: 'Typed offline' } }) });
  const { page } = app;
  await box(page, 'In the account').waitFor();
  assert.deepEqual(await banners(page), [
    ['1 task was saved in this browser while your account could not be reached.', 'Add them to my list', 'Discard'],
  ]);

  await button(page, 'Discard').click();
  await eventually(() => banners(page), []);
  assert.equal(await focused(page), 'main');
  assert.equal(await stored(page), null);
  assert.deepEqual(await titles(page), ['In the account']);
  assert.equal(await page.evaluate(() => Object.keys(window.__fake.dump()).filter((path) => path.includes('/tasks/')).length), 1);

  await app.close();
});

test('a browser that blocks storage gets its banner under the starter banner, and the app stays usable', async () => {
  const app = await openApp({ waitReady: false });
  const { page } = app;
  await app.context.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
  });
  await page.reload();
  await page.locator('body[data-phase="ready"][data-mode="memory"]').waitFor();

  await eventually(() => banners(page), [[STARTERS, 'Remove starter tasks'], [BLOCKED]], { message: 'banners stack' });
  assert.equal(await announced(page), BLOCKED, 'a problem with saving is said aloud when it appears');
  await field(page).fill('Still works');
  await page.keyboard.press('Enter');
  await box(page, 'Still works').check();
  await eventually(() => toastText(page), ['Completed “Still works”']);
  await button(page, 'Remove starter tasks').click();
  await eventually(() => banners(page), [[BLOCKED]]);

  await app.close();
});

test('storage that fills up gets its banner; Go to completed tasks goes there, and the app stays usable', async () => {
  const app = await openApp({ saved: savedWith({ a: { title: 'Buy milk', order: 1 }, b: { title: 'Old chore', done: true, doneAt: 5, order: 2 } }) });
  const { page } = app;
  await box(page, 'Buy milk').waitFor();
  await page.evaluate(() => {
    window.__setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });

  await field(page).fill('One too many');
  await page.keyboard.press('Enter');
  await eventually(() => banners(page), [[FULL, 'Go to completed tasks']]);
  assert.deepEqual(await titles(page), ['One too many', 'Buy milk'], 'the task is kept in the page meanwhile');
  assert.equal(await field(page).isEnabled(), true);
  assert.equal(await box(page, 'Buy milk').isEnabled(), true);

  await button(page, 'Go to completed tasks').focus();
  await page.keyboard.press('Enter');
  await heading(page, 'Completed').waitFor();
  assert.equal(await page.evaluate(() => location.hash), '#completed');
  assert.equal(await focused(page), 'Go to completed tasks', 'the banner is still there, and so is focus');

  // Room again: the next change is saved and the banner goes.
  await page.evaluate(() => {
    Storage.prototype.setItem = window.__setItem;
  });
  await box(page, 'Old chore').uncheck();
  await eventually(() => banners(page), []);
  await eventually(async () => Object.values((await stored(page)).tasks).map((task) => task.title).sort(), ['Buy milk', 'Old chore', 'One too many']);

  await app.close();
});

test('a change that could not be saved shows a toast naming the task, and the task falls back to what is saved', async () => {
  const app = await openApp({ host: { docs: hostDocs({ a: { title: 'Buy milk', order: 1 }, b: { title: 'Call dentist', order: 2 } }) } });
  const { page } = app;
  await box(page, 'Buy milk').waitFor();

  await page.evaluate(() => window.__fake.failNext('unavailable', 2));
  await box(page, 'Buy milk').check();
  await eventually(() => toastText(page), ['Completed “Buy milk”']);
  // The store tries once more after 300 to 1200 ms, then gives up.
  await page.clock.fastForward(1300);
  await eventually(() => toastText(page), ['Could not save “Buy milk”. Check your connection and try again.']);
  assert.equal(await button(page, 'Undo').count(), 0, 'nothing to undo');
  assert.equal(await announced(page), 'Could not save “Buy milk”. Check your connection and try again.');
  await page.clock.fastForward(900);
  await eventually(() => box(page, 'Buy milk').isChecked(), false);
  assert.deepEqual(await titles(page), ['Buy milk', 'Call dentist']);

  // A task that never reached the account is named too, and goes; what was typed for it is given back (adding-fails.test.cjs).
  await page.evaluate(() => window.__fake.failNext('unavailable', 2));
  await field(page).fill('Water the plants');
  await page.keyboard.press('Enter');
  await box(page, 'Water the plants').waitFor();
  await page.clock.fastForward(1300);
  await eventually(() => toastText(page), ['Could not save “Water the plants”. It is back in the add-task field.']);
  await eventually(() => titles(page), ['Buy milk', 'Call dentist']);

  await app.close();
});

test('at 5,000 tasks adding says so in a toast and keeps what was typed', async () => {
  const tasks = {};
  for (let i = 1; i <= 5000; i += 1) tasks[`t${i}`] = { title: `Task ${i}`, order: i, done: i > 100 };
  const app = await openApp({ saved: savedWith(tasks) });
  const { page } = app;
  await box(page, 'Task 1').waitFor();

  await field(page).fill('One more');
  await page.keyboard.press('Enter');
  await eventually(() => toastText(page), ['You have reached 5,000 tasks. Delete completed tasks to make room.']);
  assert.equal(await field(page).inputValue(), 'One more');
  assert.equal(await box(page, 'One more').count(), 0);
  assert.equal(await announced(page), 'You have reached 5,000 tasks. Delete completed tasks to make room.');

  await app.close();
});
