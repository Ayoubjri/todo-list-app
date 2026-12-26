// Search: the field, the pause before results show, the temporary view with its header and
// empty state, the ways back, completing and editing inside the results, and a reload.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually, NOW, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const AT_8 = Date.parse('2026-03-12T08:00:00Z');

/** Four tasks that match `milk` (by title, by notes, and a completed one), and enough others to make the list scroll. */
function tasks() {
  const all = {
    milk: { title: 'Buy milk', order: 1 },
    oat: { title: 'Oat milk for Sam', listId: 'home', due: '2026-03-13', order: 2 },
    invoice: { title: 'Send invoice', notes: 'Milky Way contract', order: 3 },
    crate: { title: 'Return milk crate', done: true, doneAt: AT_8, order: 4 },
    taxes: { title: 'File taxes', listId: 'home', order: 5 },
  };
  for (let i = 1; i <= 40; i += 1) all[`filler${i}`] = { title: `Filler ${i}`, order: 10 + i };
  return all;
}
const LISTS = { home: { name: 'Home', color: 'green', order: 1 } };
const sample = () => savedWith(tasks(), LISTS);

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const search = (page) => page.getByRole('searchbox', { name: 'Search' });
const clear = (page) => page.getByRole('button', { name: 'Clear search' });
const box = (page, title) => page.getByRole('checkbox', { name: `Complete “${title}”` });
const hash = (page) => page.evaluate(() => location.hash);
const scrollTop = (page) => page.evaluate(() => document.getElementById('main').scrollTop);
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).tasks, STORAGE_KEY);
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.tagName;
  });
const current = (page) => page.locator('#nav [aria-current]').count();
/** The rows, top to bottom; a completed one is marked with a tick. */
const titles = (page) =>
  page
    .locator('#tasks > li[data-task-id]:not([data-leaving])')
    .evaluateAll((rows) => rows.map((row) => (row.hasAttribute('data-done') ? '✓ ' : '') + row.querySelector('[data-slot="title"]').textContent));

test('typing in the search field shows the results after a 120 ms pause, as a temporary view titled Search with no add-task field and the number of results in the date’s place', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await box(page, 'Buy milk').waitFor();
  assert.equal(await search(page).getAttribute('placeholder'), 'Search');
  assert.equal(await clear(page).isVisible(), false, 'nothing to clear yet');

  // Hold the clock, so that the pause can be measured.
  await page.clock.pauseAt(Date.parse(NOW) + 60_000);
  await search(page).fill('mil');
  await page.clock.runFor(100);
  await search(page).pressSequentially('k');
  await page.clock.runFor(110);
  assert.equal(await heading(page, 'All tasks').count(), 1, 'not yet: 110 ms after the last key');
  await page.clock.runFor(40);
  await page.clock.resume();
  await heading(page, 'Search').waitFor();

  assert.deepEqual(await titles(page), ['Buy milk', 'Oat milk for Sam', 'Send invoice', '✓ Return milk crate'], 'open tasks first, then completed ones; titles and notes both count');
  assert.equal(await box(page, 'Return milk crate').isChecked(), true);
  assert.equal(await announced(page), 'Search, 4 tasks');
  assert.equal(await hash(page), '', 'search is not in the address');
  assert.equal(await current(page), 0, 'no view of the navigation is the current one');
  assert.equal(await clear(page).isVisible(), true);
  const head = await page.evaluate(() => ({
    composer: document.getElementById('composer').hidden,
    sort: document.getElementById('sort').hidden,
    date: document.querySelector('[data-slot="date"]').textContent,
    progress: document.querySelector('[data-slot="progress"]').hidden,
    measured: document.querySelector('[data-slot="dayrule"]').hasAttribute('data-measured'),
    ticks: getComputedStyle(document.querySelector('[data-slot="divisions"]')).borderLeftWidth !== '0px',
  }));
  assert.deepEqual(head, { composer: true, sort: true, date: '', progress: true, measured: false, ticks: false });
  const results = page.locator('#main [data-slot="completed-count"]');
  assert.equal(await results.textContent(), '4 results');
  const where = await page.evaluate(() => {
    const area = (name) => document.querySelector(`#main [data-slot="${name}"]`).getBoundingClientRect();
    return { sameLine: Math.abs(area('completed-count').top - area('date').top) < 1, sameStart: Math.abs(area('completed-count').left - area('title').left) < 1 };
  });
  assert.deepEqual(where, { sameLine: true, sameStart: true }, 'where the date stands in the other views');
  // A row says which list it is in and when it is due, as anywhere else.
  assert.equal(
    await page.locator('#tasks > li[data-task-id="oat"] [data-slot="list-name"], #tasks > li[data-task-id="oat"] [data-slot="due-label"]').evaluateAll((all) => all.map((part) => part.textContent.trim()).join(', ')),
    'Home, Tomorrow',
  );

  // Every word has to match; a list's name counts too; case and accents do not.
  await search(page).fill('MILK öat');
  await eventually(() => titles(page), ['Oat milk for Sam']);
  assert.equal(await results.textContent(), '1 result');
  await search(page).fill('home');
  await eventually(() => titles(page), ['Oat milk for Sam', 'File taxes']);
  assert.equal(await announced(page), 'Search, 2 tasks');

  // Nothing matches.
  await search(page).fill('zebra <b>');
  await page.getByText('No tasks match “zebra <b>”.').waitFor();
  assert.deepEqual(await titles(page), []);
  assert.equal(await results.textContent(), '', 'with no results the empty state speaks');
  assert.equal(await heading(page, 'Search').count(), 1);

  await app.close();
});

test('clearing the field, Escape or Clear search returns to the view the person was in, with its scroll position', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await box(page, 'Buy milk').waitFor();
  await page.evaluate(() => {
    document.getElementById('main').scrollTop = 300;
  });

  // Emptying the field by hand: back at once, where the person was.
  await search(page).fill('milk');
  await heading(page, 'Search').waitFor();
  assert.equal(await scrollTop(page), 0);
  await search(page).fill('');
  await heading(page, 'All tasks').waitFor();
  await eventually(() => scrollTop(page), 300);
  assert.equal(await page.getByRole('link', { name: /^All tasks/ }).getAttribute('aria-current'), 'page');
  assert.equal(await page.getByRole('textbox', { name: 'Add a task' }).isVisible(), true);
  assert.equal(await announced(page), 'All tasks, 44 tasks');

  // Clear search empties the field and keeps focus in it.
  await search(page).fill('milk');
  await heading(page, 'Search').waitFor();
  await clear(page).click();
  await heading(page, 'All tasks').waitFor();
  assert.equal(await search(page).inputValue(), '');
  assert.equal(await focused(page), 'Search');
  await eventually(() => scrollTop(page), 300);
  assert.equal(await clear(page).isVisible(), false);

  // Escape in the field, from a list's view: back to that list.
  await page.getByRole('link', { name: /^Home/ }).click();
  await heading(page, 'Home').waitFor();
  await search(page).fill('milk');
  await heading(page, 'Search').waitFor();
  await page.keyboard.press('Escape');
  await heading(page, 'Home').waitFor();
  assert.equal(await search(page).inputValue(), '');
  assert.equal(await hash(page), '#list-home');

  // Escape from a row of the results: the search goes, and focus stays on that task where the view has it.
  await search(page).fill('taxes');
  await heading(page, 'Search').waitFor();
  await page.getByRole('button', { name: 'Edit “File taxes”' }).focus();
  await page.keyboard.press('Escape');
  await heading(page, 'Home').waitFor();
  assert.equal(await search(page).inputValue(), '');
  assert.equal(await focused(page), 'Edit “File taxes”');

  // Choosing a view while searching ends the search: another view, and the one the address already names.
  await search(page).fill('milk');
  await heading(page, 'Search').waitFor();
  await page.getByRole('link', { name: /^Home/ }).click();
  await heading(page, 'Home').waitFor();
  assert.equal(await search(page).inputValue(), '');
  await search(page).fill('milk');
  await heading(page, 'Search').waitFor();
  await page.getByRole('link', { name: /^Today/ }).click();
  await heading(page, 'Today').waitFor();
  assert.equal(await search(page).inputValue(), '');
  assert.equal(await hash(page), '#today');

  await app.close();
});

test('tasks can be completed and un-completed inside the results, where they linger like anywhere else, and opened for editing', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await search(page).fill('milk');
  await heading(page, 'Search').waitFor();
  await eventually(() => titles(page), ['Buy milk', 'Oat milk for Sam', 'Send invoice', '✓ Return milk crate']);

  // Completing: saved at once, the row stays for 900 ms, then joins the completed ones.
  await box(page, 'Buy milk').check();
  assert.deepEqual(await toastText(page), ['Completed “Buy milk”']);
  await eventually(() => titles(page), ['✓ Buy milk', 'Oat milk for Sam', 'Send invoice', '✓ Return milk crate']);
  await eventually(async () => (await stored(page)).milk.done, true);
  await page.clock.fastForward(900);
  await eventually(() => titles(page), ['Oat milk for Sam', 'Send invoice', '✓ Buy milk', '✓ Return milk crate']);
  assert.equal(await focused(page), 'Complete “Buy milk”', 'focus stays on the box that moved');

  // Un-completing, the same way in reverse.
  await box(page, 'Return milk crate').uncheck();
  assert.deepEqual(await toastText(page), ['Marked “Return milk crate” as not done']);
  await eventually(() => titles(page), ['Oat milk for Sam', 'Send invoice', '✓ Buy milk', 'Return milk crate']);
  await page.clock.fastForward(900);
  await eventually(() => titles(page), ['Oat milk for Sam', 'Send invoice', 'Return milk crate', '✓ Buy milk']);

  // Opening a task from the results. Its row stays while it is open, even once its title no longer matches.
  await page.getByRole('button', { name: 'Edit “Oat milk for Sam”' }).click();
  const editor = page.getByRole('group', { name: 'Edit task' });
  await editor.waitFor();
  assert.equal(await focused(page), 'edit-title');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Soy drink');
  await page.clock.fastForward(900);
  await eventually(async () => (await stored(page)).oat.title, 'Soy drink');
  assert.equal(await editor.count(), 1, 'the editor is still open');
  assert.equal(await focused(page), 'edit-title');
  await page.keyboard.type(' for Sam');
  await page.keyboard.press('Enter');
  await eventually(() => titles(page), ['Send invoice', 'Return milk crate', '✓ Buy milk']);
  assert.equal(await page.evaluate(() => document.activeElement !== document.body), true, 'focus is not lost when the row leaves');
  await eventually(async () => (await stored(page)).oat.title, 'Soy drink for Sam');

  await app.close();
});

test('typing a search while an editor is open closes the editor first, which saves it', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await page.getByRole('button', { name: 'Edit “Buy milk”' }).click();
  await page.getByRole('group', { name: 'Edit task' }).waitFor();
  await page.keyboard.type(' and eggs');

  // Focus goes to the field without a click anywhere, as the `/` key will do it.
  await search(page).focus();
  assert.equal(await page.getByRole('group', { name: 'Edit task' }).count(), 1);
  await page.keyboard.type('eggs');
  await heading(page, 'Search').waitFor();
  await eventually(() => titles(page), ['Buy milk and eggs']);
  assert.equal(await page.getByRole('group', { name: 'Edit task' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Edit “Buy milk and eggs”' }).getAttribute('aria-expanded'), 'false');
  assert.equal(await focused(page), 'Search', 'focus stays in the search field');
  await eventually(async () => (await stored(page)).milk.title, 'Buy milk and eggs');

  await app.close();
});

test('a reload keeps the search: the snapshot holds its text, and start restores the results with the view to return to', async () => {
  const docs = hostDocs(tasks(), LISTS);
  const app = await openApp({ host: { docs }, hash: '#list-home' });
  const { page } = app;
  await heading(page, 'Home').waitFor();
  assert.equal((await page.evaluate(() => window.__fake.hotSnapshot())).search, '');
  await search(page).fill('milk');
  await heading(page, 'Search').waitFor();
  const snapshot = await page.evaluate(() => window.__fake.hotSnapshot());
  assert.deepEqual([snapshot.view, snapshot.search], ['list-home', 'milk']);
  await app.close();

  const again = await openApp({ host: { docs, hotData: snapshot }, hash: '#list-home' });
  await heading(again.page, 'Search').waitFor();
  assert.equal(await search(again.page).inputValue(), 'milk');
  await eventually(() => titles(again.page), ['Buy milk', 'Oat milk for Sam', 'Send invoice', '✓ Return milk crate']);
  assert.equal(await hash(again.page), '#list-home');
  await clear(again.page).click();
  await heading(again.page, 'Home').waitFor();
  await eventually(() => titles(again.page), ['Oat milk for Sam', 'File taxes']);

  // A snapshot that is not what it should be is not believed.
  const odd = await openApp({ host: { docs, hotData: { view: 'today', search: { text: 'milk' } } } });
  await heading(odd.page, 'Today').waitFor();
  assert.equal(await search(odd.page).inputValue(), '');
  await odd.close();

  await again.close();
});
