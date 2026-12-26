// Inside the host: the account that cannot be written to or reached, the store that does not
// answer, access that ends, storage that is full, and changes made on another device.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, hostDocs, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const STARTERS = 'These starter tasks show how things work.';
const VIEW_ONLY = 'You have view-only access to this page, so your tasks are saved in this browser only.';
const UNREACHABLE = 'Your account storage could not be reached, so tasks are being saved in this browser only.';
const SLOW = 'Still loading your tasks. What you see may be out of date.';
const LOST = 'The connection to your saved tasks was lost. Reload the page to keep working.';
const FULL = 'Storage is full. Delete completed tasks to make room.';
const TASKS = 'data/users/u_test/todo/tasks';

const box = (page, title) => page.getByRole('checkbox', { name: `Complete “${title}”` });
const field = (page) => page.getByRole('textbox', { name: 'Add a task' });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const status = (page) =>
  page.evaluate(() => {
    const line = document.querySelector('[data-slot="status"]');
    return [line.dataset.status ?? null, line.textContent.trim()];
  });
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.innerText.replace(/\s+/g, ' ').trim();
  });
const banners = (page) =>
  page
    .locator('[data-slot="banners"] > *')
    .evaluateAll((all) => all.map((banner) => [banner.querySelector('[data-slot="text"]').textContent, ...[...banner.querySelectorAll('button')].map((b) => b.textContent)]));
const titles = (page) =>
  page.locator('#tasks > li[data-task-id]:not([data-leaving])').evaluateAll((rows) => rows.map((row) => row.querySelector('[data-slot="title"]').textContent));
const twoTasks = () => hostDocs({ milk: { title: 'Buy milk', order: 1 }, dentist: { title: 'Call dentist', order: 2 } });

test('a viewer with view-only access gets the banner and the status line, and tasks are saved in this browser only', async () => {
  const app = await openApp({ host: { canWrite: false } });
  const { page } = app;
  await box(page, 'Tick the box to complete a task').waitFor();
  assert.deepEqual(await banners(page), [[STARTERS, 'Remove starter tasks'], [VIEW_ONLY]]);
  assert.deepEqual(await status(page), ['browser-only', 'Saved in this browser only']);
  assert.equal(await announced(page), VIEW_ONLY);

  await field(page).fill('Typed with view-only access');
  await page.keyboard.press('Enter');
  await eventually(async () => Object.values((await stored(page))?.tasks ?? {}).some((task) => task.title === 'Typed with view-only access'), true);
  assert.equal(await page.evaluate(() => window.__fake.writes.length), 0, 'nothing is sent to the account');

  await app.close();
});

test('tasks typed while the account could not be reached are offered back as leftovers on the next visit', async () => {
  const first = await openApp({ host: { db: false } });
  await box(first.page, 'Tick the box to complete a task').waitFor();
  assert.deepEqual(await banners(first.page), [[STARTERS, 'Remove starter tasks'], [UNREACHABLE]]);
  assert.deepEqual(await status(first.page), ['browser-only', 'Saved in this browser only']);
  await field(first.page).fill('Typed while unreachable friday');
  await first.page.keyboard.press('Enter');
  await eventually(async () => Object.keys((await stored(first.page))?.tasks ?? {}).length, 7);
  const left = await stored(first.page);
  await first.close();

  // The next visit reaches the account, which holds the person's tasks; the browser still holds what was typed.
  const next = await openApp({ host: { docs: twoTasks() }, saved: left });
  const { page } = next;
  await box(page, 'Buy milk').waitFor();
  assert.deepEqual(await banners(page), [
    ['1 task was saved in this browser while your account could not be reached.', 'Add them to my list', 'Discard'],
  ]);
  assert.deepEqual(await status(page), ['account', 'Saved to your account']);
  await button(page, 'Add them to my list').click();
  await eventually(() => titles(page), ['Typed while unreachable', 'Buy milk', 'Call dentist']);
  await eventually(() => banners(page), []);
  await eventually(
    () => page.evaluate(() => Object.values(window.__fake.dump()).filter((body) => body.title === 'Typed while unreachable').map((body) => body.due)),
    ['2026-03-13'],
  );

  await next.close();
});

test('a store that does not answer keeps the loading rows, and after 10 s the banner says what is shown may be out of date', async () => {
  const app = await openApp({ host: { hang: true }, waitReady: false });
  const { page } = app;
  await page.locator('body[data-phase="connecting"]').waitFor();
  const state = () =>
    page.evaluate(() => ({
      loading: document.querySelector('[data-slot="loading"]').checkVisibility(),
      busy: document.getElementById('tasks').getAttribute('aria-busy'),
      disabled: document.getElementById('new-task').disabled,
      placeholder: document.getElementById('new-task').placeholder,
    }));
  const waiting = { loading: true, busy: 'true', disabled: true, placeholder: 'Loading your tasks…' };

  await page.clock.fastForward(9000);
  assert.deepEqual(await banners(page), []);
  assert.deepEqual(await state(), waiting);
  await page.clock.fastForward(1000);
  await eventually(() => banners(page), [[SLOW]]);
  assert.equal(await announced(page), SLOW);
  assert.deepEqual(await state(), waiting, 'still loading, and it says so');

  await app.close();
});

test('when the connection to the saved tasks is lost the banner says so, and the add-task field and the checkboxes are disabled', async () => {
  const app = await openApp({ host: {} });
  const { page } = app;
  await field(page).fill('Half a thought');
  await box(page, 'Tick the box to complete a task').focus();

  await page.evaluate(() => window.__fake.listenerError('revoked'));
  await eventually(() => banners(page), [[STARTERS, 'Remove starter tasks'], [LOST]]);
  assert.equal(await announced(page), LOST);
  assert.equal(await page.locator('#new-task').isDisabled(), true);
  assert.equal(await page.locator('#new-task').inputValue(), 'Half a thought', 'what was typed is still there to copy');
  assert.equal(await page.locator('#add-task').isDisabled(), true);
  assert.deepEqual(await page.getByRole('checkbox').evaluateAll((all) => all.map((checkbox) => checkbox.disabled)), [true, true, true, true, true]);
  assert.equal(await button(page, 'Remove starter tasks').isDisabled(), true, 'a button that would change something is disabled too');
  assert.equal(await focused(page), 'Edit “Tick the box to complete a task”', 'focus moved from the disabled box to its title');

  // Rows that are drawn later are disabled as well, and Skip to tasks has no field to go to.
  await page.getByRole('link', { name: /^Completed/ }).click();
  await heading(page, 'Completed').waitFor();
  assert.equal(await box(page, 'Open your new to-do list').isDisabled(), true);
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await heading(page, 'All tasks').waitFor();
  await button(page, 'Skip to tasks').focus();
  await page.keyboard.press('Enter');
  assert.equal(await focused(page), 'main');

  await app.close();
});

test('while the connection is lost the status line reads Connection lost, toasts show no Undo and Ctrl+Z does nothing', async () => {
  const app = await openApp({ host: { docs: twoTasks() } });
  const { page } = app;
  await box(page, 'Buy milk').check();
  await button(page, 'Undo').waitFor();
  assert.deepEqual(await status(page), ['account', 'Saved to your account']);
  // The save has to be over first: a change still on its way when the connection goes is reported as not saved.
  await eventually(() => page.evaluate(() => window.__fake.writes.every((write) => write.settledAt !== null)), true);

  await page.evaluate(() => window.__fake.listenerError('revoked'));
  await eventually(() => status(page), ['memory', 'Connection lost']);
  assert.deepEqual(await toastText(page), ['Completed “Buy milk”'], 'the toast still says what happened');
  assert.equal(await button(page, 'Undo').count(), 0, 'but offers nothing that cannot be done');

  await page.getByRole('button', { name: 'Edit “Call dentist”' }).focus();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Meta+z');
  assert.equal(await announced(page), LOST, 'nothing was undone, and nothing says so');
  assert.deepEqual(await toastText(page), ['Completed “Buy milk”'], 'and no complaint about a change that was never tried');
  assert.equal(await box(page, 'Buy milk').isChecked(), true);

  await app.close();
});

test('changes made on another device appear without disturbing focus or what is being typed', async () => {
  const app = await openApp({ host: { docs: twoTasks() } });
  const { page } = app;
  await box(page, 'Buy milk').waitFor();
  const caret = () => page.locator('#new-task').evaluate((input) => [input.value, input.selectionStart, input.selectionEnd]);

  await field(page).click();
  await page.keyboard.type('Half a thought mon');
  await page.locator('#new-task').evaluate((input) => input.setSelectionRange(4, 6));
  await page.evaluate((path) => window.__fake.remoteSet(path, { title: 'Added on the phone', order: 0, createdAt: 1, updatedAt: 1 }), `${TASKS}/phone`);
  await eventually(() => titles(page), ['Added on the phone', 'Buy milk', 'Call dentist']);
  assert.deepEqual(await caret(), ['Half a thought mon', 4, 6]);
  assert.equal(await focused(page), 'new-task');
  assert.equal(await page.locator('#composer [data-kind="due"]').count(), 1, 'its chip stands');

  await page.evaluate((path) => window.__fake.remoteDelete(path), `${TASKS}/milk`);
  await eventually(() => titles(page), ['Added on the phone', 'Call dentist']);
  assert.deepEqual(await caret(), ['Half a thought mon', 4, 6]);
  assert.equal(await focused(page), 'new-task');

  // Focus on a row stays on that row while others come and go around it.
  await box(page, 'Call dentist').focus();
  await page.evaluate((path) => window.__fake.remoteSet(path, { title: 'Another from the phone', order: -1, createdAt: 2, updatedAt: 2 }), `${TASKS}/phone2`);
  await page.evaluate((path) => window.__fake.remoteDelete(path), `${TASKS}/phone`);
  await eventually(() => titles(page), ['Another from the phone', 'Call dentist']);
  assert.equal(await focused(page), 'Complete “Call dentist”');
  assert.equal(await page.locator('#new-task').inputValue(), 'Half a thought mon');

  await app.close();
});

test('an account that is full says so in a banner and a toast, and the app stays usable', async () => {
  const app = await openApp({ host: { docs: twoTasks() } });
  const { page } = app;
  await box(page, 'Buy milk').waitFor();

  await page.evaluate(() => window.__fake.refuseWrites('quota_exceeded'));
  await field(page).fill('One too many');
  await page.keyboard.press('Enter');
  await eventually(() => banners(page), [[FULL, 'Go to completed tasks']]);
  assert.deepEqual(await toastText(page), ['Could not save “One too many”. It is back in the add-task field.']);
  assert.equal(await field(page).inputValue(), 'One too many');
  assert.equal(await announced(page), FULL);
  assert.equal(await field(page).isEnabled(), true);
  assert.equal(await box(page, 'Buy milk').isEnabled(), true);

  await button(page, 'Go to completed tasks').click();
  await heading(page, 'Completed').waitFor();

  await app.close();
});
