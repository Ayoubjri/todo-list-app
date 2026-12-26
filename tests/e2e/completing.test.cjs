// Completing and un-completing: saving at once, lingering, where focus goes, the toast, undo,
// announcements, and what a toggle costs with a thousand tasks.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const LINGER = 900;
const AT_8 = Date.parse('2026-03-12T08:00:00Z');

/** Four open tasks in this order, one of them due today, and one completed earlier today. */
function sample() {
  return savedWith({
    milk: { title: 'Buy milk', order: 1 },
    dentist: { title: 'Call dentist', due: '2026-03-12', order: 2 },
    trip: { title: 'Plan trip', order: 3 },
    taxes: { title: 'File taxes', order: 4 },
    flights: { title: 'Book flights', done: true, doneAt: AT_8, order: 5 },
  });
}

const box = (page, title) => page.getByRole('checkbox', { name: `Complete “${title}”` });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const toast = (page) => page.locator('[data-slot="toasts"] > *');
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const undo = (page) => page.getByRole('button', { name: 'Undo' });
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).tasks, STORAGE_KEY);
const count = (page, view) => page.getByRole('link', { name: view }).locator('[data-slot="count"]').textContent();
const progress = (page) => page.locator('[data-slot="progress"]').textContent();
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.innerText.replace(/\s+/g, ' ').trim();
  });
/** The titles in the list, top to bottom; a completed row is marked with a tick. */
const titles = (page) =>
  page
    .locator('#tasks > li[data-task-id]:not([data-leaving])')
    .evaluateAll((rows) => rows.map((row) => (row.hasAttribute('data-done') ? '✓ ' : '') + row.querySelector('[data-slot="title"]').textContent));

test('completing saves at once, the row lingers 900 ms in its new look and then leaves; counts and progress change at once', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await box(page, 'Call dentist').check();

  await eventually(() => titles(page), ['Buy milk', '✓ Call dentist', 'Plan trip', 'File taxes']);
  assert.equal(await page.locator('#tasks > li[data-lingering]').count(), 1);
  assert.equal(await box(page, 'Call dentist').isChecked(), true, 'the name stays; the state is the checked state');
  assert.equal(await count(page, /^All tasks/), '3');
  assert.equal(await count(page, /^Today/), '0');
  assert.equal(await progress(page), '2 of 2 done today');
  assert.deepEqual(await toastText(page), ['Completed “Call dentist”']);
  assert.equal(await undo(page).isVisible(), true);
  assert.equal(await announced(page), 'Completed “Call dentist”');
  assert.equal(await focused(page), 'Complete “Call dentist”', 'the toast does not take focus');
  await eventually(async () => (await stored(page)).dentist.done, true);
  const completedAt = (await stored(page)).dentist.doneAt;
  assert.ok(Math.abs(completedAt - Date.parse('2026-03-12T10:00:00Z')) < 60_000, 'completed at the moment of the click');

  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['Buy milk', 'Plan trip', 'File taxes']);
  assert.equal(await focused(page), 'Complete “Plan trip”', 'focus moves to the same control in the next row');

  await app.close();
});

test('clicking again within 900 ms reverses the change and ends the lingering: the row stays where it is', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await box(page, 'Call dentist').check();
  await box(page, 'Call dentist').uncheck();

  await eventually(() => toastText(page), ['Marked “Call dentist” as not done']);
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);
  assert.equal(await page.locator('#tasks > li[data-lingering]').count(), 0);
  assert.equal(await count(page, /^Today/), '1');
  assert.equal(await progress(page), '1 of 2 done today');

  await page.clock.fastForward(LINGER + 200);
  await page.getByRole('link', { name: /^Completed/ }).click();
  await heading(page, 'Completed').waitFor();
  assert.deepEqual(await titles(page), ['✓ Book flights']);
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);
  assert.equal(await focused(page), 'All tasks 4 open');
  assert.deepEqual([(await stored(page)).dentist.done, (await stored(page)).dentist.doneAt], [false, null]);

  await app.close();
});

test('when a row leaves, focus moves to the same control in the next row, else the previous one, else to the main region when the view is now empty', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  const ring = () => page.evaluate(() => document.activeElement.matches(':focus-visible'));

  // The last row leaves: the previous one takes focus.
  await box(page, 'File taxes').focus();
  await page.keyboard.press('Space');
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Plan trip']);
  assert.equal(await focused(page), 'Complete “Plan trip”');
  assert.equal(await ring(), true, 'and focus stays visible');

  // A row in the middle leaves: the next one takes focus. (Back over this row's handle and the title above it.)
  for (let stop = 0; stop < 3; stop += 1) await page.keyboard.press('Shift+Tab');
  assert.equal(await focused(page), 'Complete “Call dentist”');
  await page.keyboard.press('Space');
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['Buy milk', 'Plan trip']);
  assert.equal(await focused(page), 'Complete “Plan trip”');

  // Several completed quickly, down to the last row: each leaves, the view empties, focus goes to the main region
  // (not to the add-task field: on a phone that brings up the keyboard, and Ctrl+Z there is the field's own undo).
  await page.keyboard.press('Space');
  for (let stop = 0; stop < 3; stop += 1) await page.keyboard.press('Shift+Tab');
  assert.equal(await focused(page), 'Complete “Buy milk”');
  await page.keyboard.press('Space');
  await eventually(() => titles(page), ['✓ Buy milk', '✓ Plan trip']);
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), []);
  assert.equal(await focused(page), 'main');
  assert.equal(await page.getByText('No tasks yet.').isVisible(), true);
  assert.equal(await count(page, /^All tasks/), '0');
  await page.keyboard.press('Control+z');
  await eventually(() => titles(page), ['Buy milk'], { message: 'and from there Ctrl+Z is the app’s undo' });

  await app.close();
});

test('a lingering task keeps its place in every view: it joins Completed, and leaves it, only when the 900 ms are over', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;

  await box(page, 'Call dentist').check();
  await page.getByRole('link', { name: /^Completed/ }).click();
  await heading(page, 'Completed').waitFor();
  assert.deepEqual(await titles(page), ['✓ Book flights'], 'not there yet');
  assert.equal(await page.locator('[data-slot="completed-count"]').textContent(), '2 completed', 'though the count is the real one');
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['✓ Call dentist', '✓ Book flights']);

  await box(page, 'Call dentist').uncheck();
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await heading(page, 'All tasks').waitFor();
  assert.deepEqual(await titles(page), ['Buy milk', 'Plan trip', 'File taxes'], 'not back yet');
  assert.equal(await count(page, /^All tasks/), '4');
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);

  await app.close();
});

test('un-completing in Completed works the same way in reverse', async () => {
  const app = await openApp({ saved: sample(), hash: '#completed' });
  const { page } = app;
  await box(page, 'Book flights').uncheck();

  await eventually(() => toastText(page), ['Marked “Book flights” as not done']);
  assert.deepEqual(await titles(page), ['Book flights'], 'drawn as open, still in place');
  assert.equal(await undo(page).isVisible(), true);
  assert.equal(await page.locator('[data-slot="completed-count"]').textContent(), '0 completed');
  assert.equal(await count(page, /^All tasks/), '5');

  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), []);
  assert.equal(await page.getByText('No completed tasks yet.').isVisible(), true);

  await undo(page).click();
  await eventually(() => titles(page), ['✓ Book flights']);
  assert.equal(await focused(page), 'Complete “Book flights”');

  await app.close();
});

test('undoing an un-complete restores the task exactly: its completion time, and with it its place in Completed', async () => {
  const saved = sample();
  saved.tasks.report = { title: 'Send report', done: true, doneAt: Date.parse('2026-03-11T09:00:00Z'), order: 6 };
  saved.tasks.chore = { title: 'Old chore', done: true, doneAt: Date.parse('2026-03-01T15:00:00Z'), order: 7 };
  const app = await openApp({ saved, hash: '#completed' });
  const { page } = app;
  const all = ['✓ Book flights', '✓ Send report', '✓ Old chore'];
  await eventually(() => titles(page), all);

  await box(page, 'Send report').uncheck();
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['✓ Book flights', '✓ Old chore']);
  await eventually(async () => (await stored(page)).report.doneAt, null);

  await page.clock.fastForward(60_000);
  await page.keyboard.press('Control+z');
  await eventually(() => titles(page), all, { message: 'back in the middle, not at the top' });
  await eventually(async () => [(await stored(page)).report.done, (await stored(page)).report.doneAt], [true, Date.parse('2026-03-11T09:00:00Z')]);
  assert.equal((await page.getByRole('listitem').filter({ hasText: 'Send report' }).innerText()).replace(/\s+/g, ' ').trim(), 'Send report Yesterday');

  await app.close();
});

test('a task that changes on another device while it lingers keeps its place and shows the change', async () => {
  const tasks = { milk: { title: 'Buy milk', order: 1 }, dentist: { title: 'Call dentist', order: 2 }, trip: { title: 'Plan trip', order: 3 } };
  const app = await openApp({ host: { docs: hostDocs(tasks) } });
  const { page } = app;
  const path = (id) => `data/users/u_test/todo/tasks/${id}`;
  const remote = (id, change) =>
    page.evaluate(
      ([at, patch]) => window.__fake.remoteSet(at, { ...window.__fake.dump()[at], ...patch, updatedAt: Date.now() }),
      [path(id), change],
    );
  const saved = (id) => page.evaluate((at) => window.__fake.dump()[at].done, path(id));

  // Renamed elsewhere: the lingering row shows the new title, then leaves when its time is up.
  await box(page, 'Call dentist').check();
  await eventually(() => saved('dentist'), true);
  await remote('dentist', { title: 'Call the dentist' });
  await eventually(() => titles(page), ['Buy milk', '✓ Call the dentist', 'Plan trip']);
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['Buy milk', 'Plan trip']);

  // Un-completed elsewhere while it lingers here: it simply stays.
  await box(page, 'Buy milk').check();
  await eventually(() => saved('milk'), true);
  await remote('milk', { done: false, doneAt: null });
  await eventually(() => titles(page), ['Buy milk', 'Plan trip']);
  await page.clock.fastForward(LINGER + 200);
  await page.getByRole('link', { name: /^Today/ }).click();
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await eventually(() => titles(page), ['Buy milk', 'Plan trip']);

  // Deleted elsewhere while it lingers here: it goes at once.
  await box(page, 'Plan trip').check();
  await eventually(() => saved('trip'), true);
  await page.evaluate((at) => window.__fake.remoteDelete(at), path('trip'));
  await eventually(() => titles(page), ['Buy milk']);

  await app.close();
});

test('one toast at a time for 6 seconds; the countdown pauses under the pointer and while focus is inside', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;

  await box(page, 'Buy milk').check();
  await toast(page).waitFor();
  await page.clock.fastForward(5000);
  assert.equal(await toast(page).count(), 1, 'still there after 5 s');
  await page.clock.fastForward(1500);
  await toast(page).waitFor({ state: 'detached' });

  // A new toast replaces the old one.
  await box(page, 'Call dentist').check();
  await box(page, 'Plan trip').check();
  await eventually(() => toastText(page), ['Completed “Plan trip”']);

  // Under the pointer the countdown stands still; it runs on when the pointer leaves.
  await toast(page).hover();
  await page.clock.fastForward(20_000);
  assert.equal(await toast(page).count(), 1);
  await page.mouse.move(5, 5);
  await page.clock.fastForward(4000);
  assert.equal(await toast(page).count(), 1, 'the time already used is not given back, but the rest is still to run');
  await page.clock.fastForward(2500);
  await toast(page).waitFor({ state: 'detached' });

  // The same with focus inside.
  await box(page, 'File taxes').check();
  await undo(page).focus();
  await page.clock.fastForward(20_000);
  assert.equal(await toast(page).count(), 1);
  await page.getByRole('link', { name: /^All tasks/ }).focus();
  await page.clock.fastForward(6500);
  await toast(page).waitFor({ state: 'detached' });

  await app.close();
});

test('Undo in the toast and Ctrl+Z or Cmd+Z restore exactly what was changed, close the toast and announce Undone', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;

  // From the toast, while the row still lingers: it stays, open again, and takes the focus the toast had.
  await box(page, 'Call dentist').check();
  await undo(page).click();
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);
  await toast(page).waitFor({ state: 'detached' });
  assert.equal(await announced(page), 'Undone');
  assert.equal(await focused(page), 'Complete “Call dentist”');
  await page.clock.fastForward(LINGER + 200);
  assert.deepEqual(await titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);

  // From the keyboard, after the row has left and its toast has gone: the task is back in its place.
  await box(page, 'Call dentist').check();
  await box(page, 'Plan trip').check();
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['Buy milk', 'File taxes']);
  await page.clock.fastForward(7000);
  await toast(page).waitFor({ state: 'detached' });
  await page.keyboard.press('Control+z');
  await eventually(() => titles(page), ['Buy milk', 'Plan trip', 'File taxes']);
  assert.equal(await announced(page), 'Undone');
  assert.equal(await focused(page), 'Complete “File taxes”', 'focus stays where it was');
  await page.keyboard.press('Meta+z');
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await titles(page), ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes'], 'nothing is left to undo');
  await eventually(async () => {
    const { dentist, trip, flights } = await stored(page);
    return [dentist.done, dentist.doneAt, trip.done, trip.doneAt, flights.done, flights.doneAt];
  }, [false, null, false, null, true, AT_8]);

  await app.close();
});

test('the last 20 undos are kept, even after their toasts have gone', async () => {
  const tasks = {};
  for (let i = 1; i <= 23; i += 1) tasks[`t${i}`] = { title: `Task ${i}`, order: i };
  const app = await openApp({ saved: savedWith(tasks) });
  const { page } = app;
  await box(page, 'Task 1').waitFor();

  await page.evaluate(() => {
    for (const checkbox of document.querySelectorAll('#tasks input[type="checkbox"]')) checkbox.click();
  });
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), []);
  await page.clock.fastForward(7000);
  for (let i = 0; i < 23; i += 1) await page.keyboard.press('Control+z');
  await eventually(
    () => titles(page),
    Array.from({ length: 20 }, (_, i) => `Task ${i + 4}`),
    { message: 'the three oldest are beyond undoing' },
  );

  await app.close();
});

test('titles in toasts and announcements are cut to 40 characters, and the same words twice in a row are announced twice', async () => {
  const long = 'Write the quarterly report for the board and send it to everyone';
  const app = await openApp({
    saved: savedWith({ a: { title: long, order: 1 }, b: { title: 'Water the plants', order: 2 }, c: { title: 'Water the plants', order: 3 } }),
  });
  const { page } = app;

  await box(page, long).check();
  const short = 'Completed “Write the quarterly report for the board…”';
  await eventually(() => toastText(page), [short]);
  assert.equal(await announced(page), short);
  assert.equal(await box(page, long).count(), 1, 'the row itself is never cut');

  await page.evaluate(() => {
    window.__said = [];
    const region = document.querySelector('[data-slot="announcer"]');
    new MutationObserver(() => window.__said.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
  });
  await box(page, 'Water the plants').first().check();
  await eventually(() => announced(page), 'Completed “Water the plants”');
  await box(page, 'Water the plants').last().check();
  await eventually(() => page.evaluate(() => window.__said), ['Completed “Water the plants”', '', 'Completed “Water the plants”']);
  assert.equal(await page.locator('[aria-live]').count(), 1, 'one live region, there from the start');

  await app.close();
});

test('with motion allowed the row closes up after its linger and is then removed', async () => {
  const app = await openApp({ saved: sample(), reducedMotion: false });
  const { page } = app;
  await box(page, 'Call dentist').waitFor();
  await page.evaluate(() => {
    window.__seen = [];
    const list = document.getElementById('tasks');
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName === 'data-leaving') {
          window.__seen.push(`leaving ${record.target.dataset.taskId} ${record.target.style.getPropertyValue('--row-h') !== ''} ${record.target.inert}`);
        }
        for (const node of record.removedNodes) window.__seen.push(`removed ${node.dataset.taskId}`);
      }
    }).observe(list, { childList: true, attributes: true, subtree: true, attributeFilter: ['data-leaving'] });
  });

  await box(page, 'Call dentist').focus();
  await page.keyboard.press('Space');
  await page.clock.fastForward(LINGER);
  await eventually(() => page.evaluate(() => window.__seen), ['leaving dentist true true', 'removed dentist']);
  assert.deepEqual(await titles(page), ['Buy milk', 'Plan trip', 'File taxes']);
  assert.equal(await focused(page), 'Complete “Plan trip”');

  await app.close();
});

test('with 1,000 tasks the first paint draws 200 rows and a toggle touches one row', async () => {
  const tasks = {};
  for (let i = 1; i <= 1000; i += 1) {
    tasks[`t${i}`] = { title: `Task number ${i}`, order: i, due: i % 3 === 0 ? '2026-03-12' : null, priority: i % 4, listId: i % 5 === 0 ? 'work' : null };
  }
  const app = await openApp({ saved: savedWith(tasks, { work: { name: 'Work', color: 'teal' } }) });
  const { page } = app;
  await box(page, 'Task number 1').waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 200);
  assert.equal(await count(page, /^All tasks/), '1000');

  await page.evaluate(() => {
    window.__touched = new Set();
    window.__moved = [];
    new MutationObserver((records) => {
      for (const record of records) {
        const element = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
        const row = element.closest('[data-task-id]');
        if (row) window.__touched.add(row.dataset.taskId);
        else window.__moved.push(`${record.type} +${record.addedNodes.length} -${record.removedNodes.length}`);
      }
    }).observe(document.getElementById('tasks'), { childList: true, attributes: true, characterData: true, subtree: true });
  });

  await box(page, 'Task number 7').check();
  await eventually(() => count(page, /^All tasks/), '999');
  assert.deepEqual(await page.evaluate(() => [[...window.__touched], window.__moved]), [['t7'], []], 'only the toggled row was written to');

  await page.clock.fastForward(LINGER);
  await eventually(() => box(page, 'Task number 7').count(), 0);
  assert.equal(await page.getByRole('checkbox').count(), 200);
  assert.deepEqual(
    await page.evaluate(() => [[...window.__touched], window.__moved]),
    [['t7'], ['childList +0 -1', 'childList +1 -0']],
    'when it leaves, one row goes and the 201st comes in',
  );

  await app.close();
});
