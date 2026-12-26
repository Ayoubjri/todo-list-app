// Starting up: wiring the store, the phases, the save status, time, and what survives a reload.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const status = (page) =>
  page.evaluate(() => {
    const line = document.querySelector('[data-slot="status"]');
    return [line.dataset.status ?? null, line.textContent.trim()];
  });
const headerDate = (page) => page.locator('#main time[data-slot="date"]').textContent();
/** What a row shows, as one line of text. */
const rowText = async (page, title) =>
  (await page.getByRole('listitem').filter({ hasText: title }).innerText()).replace(/\s+/g, ' ').trim();

test('a first visit shows the starter tasks and stores nothing until the first change', async () => {
  const app = await openApp();
  const { page } = app;

  await page.getByRole('checkbox', { name: 'Complete “Tick the box to complete a task”' }).waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 5, 'the five open starter tasks');
  assert.equal(await stored(page), null, 'nothing is stored just because the page loaded');
  assert.deepEqual(await page.evaluate(() => ({ ...document.body.dataset })), { phase: 'ready', mode: 'browser' });
  assert.deepEqual(await status(page), ['browser', 'Saved in this browser']);
  assert.equal(await page.getByRole('list', { name: 'Tasks' }).getAttribute('aria-busy'), null);
  assert.equal(await page.locator('[data-slot="loading"]').isVisible(), false);

  await page.getByRole('checkbox', { name: 'Complete “Tick the box to complete a task”' }).check();
  await eventually(async () => (await stored(page))?.tasks?.['sample-1']?.done, true);
  assert.equal(Object.keys((await stored(page)).tasks).length, 6, 'the first change stores every starter task');

  await app.close();
});

test('inside the host the app starts with the starter tasks, writes nothing until the first change, then saves to the account', async () => {
  const app = await openApp({ host: {} });
  const { page } = app;

  await page.getByRole('checkbox', { name: 'Complete “Tick the box to complete a task”' }).waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 5);
  assert.deepEqual(await page.evaluate(() => ({ ...document.body.dataset })), { phase: 'ready', mode: 'account' });
  assert.deepEqual(await status(page), ['account', 'Saved to your account']);
  assert.equal(await page.evaluate(() => window.__fake.writes.length), 0, 'no write at load');
  assert.equal(await stored(page), null, 'and nothing in the browser either');

  await page.getByRole('checkbox', { name: 'Complete “Tick the box to complete a task”' }).check();
  await eventually(
    () => page.evaluate(() => window.__fake.dump()['data/users/u_test/todo/tasks/sample-1']?.done),
    true,
  );
  const docs = await page.evaluate(() => Object.keys(window.__fake.dump()));
  assert.equal(docs.filter((path) => path.includes('/tasks/')).length, 6, 'every starter task is stored with the first change');
  await eventually(() => status(page), ['account', 'Saved to your account']);

  await app.close();
});

test('loading rows show while the store is connecting or loading, with aria-busy on the list', async () => {
  const app = await openApp({ host: { useDelay: 5000, docs: hostDocs({ a: { title: 'Buy milk' } }) }, waitReady: false });
  const { page } = app;
  const list = page.getByRole('list', { name: 'Tasks' });

  await page.locator('body[data-phase="connecting"]').waitFor();
  assert.equal(await page.evaluate(() => 'mode' in document.body.dataset), false, 'no mode while connecting');
  assert.equal(await list.getAttribute('aria-busy'), 'true');
  assert.equal(await page.locator('[data-slot="loading"]').isVisible(), true);
  assert.equal(await page.getByRole('checkbox').count(), 0);
  assert.equal(await page.locator('[data-slot="empty"]').textContent(), '', 'no empty state before the tasks are known');
  assert.deepEqual(await status(page), [null, '']);

  await page.clock.fastForward(5000);
  await page.locator('body[data-phase="ready"][data-mode="account"]').waitFor();
  await page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).waitFor();
  assert.equal(await list.getAttribute('aria-busy'), null);
  assert.equal(await page.locator('[data-slot="loading"]').isVisible(), false);

  await app.close();
});

test('the status line says Saving… only while a save has taken longer than 400 ms', async () => {
  const app = await openApp({ host: { latency: 1500, docs: hostDocs({ a: { title: 'Buy milk' } }) }, waitReady: false });
  const { page } = app;
  await page.clock.fastForward(1600);
  await page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).check();

  // 300 ms into the save the page has been drawn again, and still does not say Saving….
  await page.clock.fastForward(300);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const inFlight = await page.evaluate(() => window.__fake.writes.map((write) => write.settledAt === null));
  assert.deepEqual(inFlight, [true], 'the save is on its way');
  assert.deepEqual(await status(page), ['account', 'Saved to your account'], 'a quick save never flashes Saving…');
  await page.clock.fastForward(150);
  await eventually(() => status(page), ['saving', 'Saving…']);
  await page.clock.fastForward(1500);
  await eventually(() => status(page), ['account', 'Saved to your account']);

  await app.close();
});

test('the status line words each way of saving: this browser only, and not saved at all', async () => {
  const unreachable = await openApp({ host: { db: false } });
  // The store is ready a frame before the page is drawn: wait for the line, do not read it at once.
  await eventually(() => status(unreachable.page), ['browser-only', 'Saved in this browser only']);
  await unreachable.close();

  const viewOnly = await openApp({ host: { canWrite: false } });
  await eventually(() => status(viewOnly.page), ['browser-only', 'Saved in this browser only']);
  await viewOnly.close();

  const blocked = await openApp({ waitReady: false });
  // A browser that refuses storage altogether: the store falls back to memory.
  await blocked.context.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
  });
  await blocked.page.reload();
  await blocked.page.locator('body[data-phase="ready"][data-mode="memory"]').waitFor();
  await eventually(() => status(blocked.page), ['memory', 'Not saved']);
  await blocked.page.getByRole('checkbox', { name: 'Complete “Tick the box to complete a task”' }).check();
  await blocked.page.getByRole('link', { name: /^Today/ }).click();
  await blocked.page.getByRole('heading', { level: 1, name: 'Today' }).waitFor();
  await blocked.close();
});

test('pagehide flushes the store, and storage events from another tab are forwarded to it', async () => {
  const app = await openApp({ saved: savedWith({ a: { title: 'Buy milk' }, b: { title: 'Call dentist' } }) });
  const { page } = app;
  await page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).waitFor();

  // Within one turn of the page, so the store's own delayed write cannot be what saved it.
  const flushed = await page.evaluate((key) => {
    document.querySelector('input[type="checkbox"][aria-label="Complete “Buy milk”"]').click();
    window.dispatchEvent(new Event('pagehide'));
    return JSON.parse(localStorage.getItem(key)).tasks.a.done;
  }, STORAGE_KEY);
  assert.equal(flushed, true);

  await page.evaluate((key) => {
    const value = JSON.parse(localStorage.getItem(key));
    value.tasks.c = { title: 'Added in another tab', order: -5 };
    const newValue = JSON.stringify(value);
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
  }, STORAGE_KEY);
  await page.getByRole('checkbox', { name: 'Complete “Added in another tab”' }).waitFor();

  await app.close();
});

test('the day rolls over at local midnight and when the page becomes visible again', async () => {
  const app = await openApp({ saved: savedWith({ a: { title: 'Plan trip', due: '2026-03-13' } }) });
  const { page } = app;
  const todayCount = page.getByRole('link', { name: /^Today/ }).locator('[data-slot="count"]');

  assert.equal(await headerDate(page), 'Thursday, March 12');
  await eventually(() => todayCount.textContent(), '0');
  assert.equal(await rowText(page, 'Plan trip'), 'Plan trip Tomorrow');

  await page.clock.fastForward(14 * 60 * 60 * 1000 + 1000);
  await eventually(() => headerDate(page), 'Friday, March 13');
  await eventually(() => todayCount.textContent(), '1');
  assert.equal(await page.locator('#main time[data-slot="date"]').getAttribute('datetime'), '2026-03-13');
  assert.equal(await rowText(page, 'Plan trip'), 'Plan trip Today');

  // A laptop that slept: no timer ran, the page only learns of the date when it is looked at again.
  await page.clock.setSystemTime(new Date('2026-03-15T09:00:00Z'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await eventually(() => headerDate(page), 'Sunday, March 15');
  assert.equal(await rowText(page, 'Plan trip'), 'Plan trip Overdue Fri, Mar 13');

  await app.close();
});

test('a reload keeps the view and the scroll position of the list', async () => {
  const tasks = {};
  for (let i = 1; i <= 60; i += 1) tasks[`t${i}`] = { title: `Task ${i}`, due: '2026-03-20', order: i };
  const app = await openApp({ host: { hotData: { view: 'upcoming', scroll: 240 }, docs: hostDocs(tasks) } });
  const { page } = app;

  await page.getByRole('heading', { level: 1, name: 'Upcoming' }).waitFor();
  await eventually(() => page.evaluate(() => document.getElementById('main').scrollTop), 240);
  assert.equal(await page.evaluate(() => location.hash), '#upcoming');

  await page.getByRole('link', { name: /^All tasks/ }).click();
  await page.getByRole('heading', { level: 1, name: 'All tasks' }).waitFor();
  await page.evaluate(() => {
    document.getElementById('main').scrollTop = 120;
  });
  assert.deepEqual(await page.evaluate(() => window.__fake.hotSnapshot()), { view: 'all', search: '', searchFrom: null, scroll: 120, pages: 1, draft: { text: '', picked: {}, ignore: [] }, editor: null, focus: null });

  await app.close();
});
