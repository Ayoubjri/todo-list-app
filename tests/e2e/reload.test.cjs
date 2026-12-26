// Surviving a reload: what the page hands the host before a new version reloads it, and what
// it makes of that afterwards. The stand-in host gives the snapshot (`window.__fake.hotSnapshot()`),
// and a second page opened with it as `hotData` is the page after the reload.
// The parts of the snapshot have their own tests where they belong (boot, composer, pickers,
// editor, search); here is the whole of it, focus, and the corners between them.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, hostDocs, eventually } = require('../support/harness.cjs');

before(setup);
after(teardown);

const LISTS = { home: { name: 'Home', color: 'green', order: 1 }, work: { name: 'Work', color: 'blue', order: 2 } };
const SAVE_AFTER = 800;

/** 300 open tasks, `Task 1` to `Task 300`, every tenth with notes. Today is Thursday 12 March 2026. */
function tasks() {
  const all = {};
  for (let n = 1; n <= 300; n += 1) all[`t${n}`] = { title: `Task ${n}`, notes: n % 10 === 0 ? 'Bring the folder' : '', order: n };
  return all;
}

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const field = (page) => page.getByRole('textbox', { name: 'Add a task' });
const search = (page) => page.getByRole('searchbox', { name: 'Search' });
const edit = (page, title) => page.getByRole('button', { name: `Edit “${title}”` });
const editor = (page) => page.getByRole('group', { name: 'Edit task' });
const titleField = (page) => page.getByRole('textbox', { name: 'Title' });
const notesField = (page) => page.getByRole('textbox', { name: 'Notes' });
const snapshot = (page) => page.evaluate(() => window.__fake.hotSnapshot());
const scrolled = (page) => page.evaluate(() => document.getElementById('main').scrollTop);
const scrollTo = (page, top) => page.evaluate((y) => (document.getElementById('main').scrollTop = y), top);
const saved = (page, id) => page.evaluate((path) => window.__fake.dump()[path], `data/users/u_test/todo/tasks/${id}`);
const titles = (page) =>
  page.locator('#tasks > li[data-task-id]:not([data-leaving])').evaluateAll((rows) => rows.map((row) => row.querySelector('[data-slot="title"]').textContent));
/** The id of the element that holds focus, where the caret is in it, and whether it can be seen. */
const focus = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    const area = el.getBoundingClientRect();
    return { id: el.id || el.tagName, caret: el.selectionStart ?? null, inView: area.top >= 0 && area.bottom <= window.innerHeight };
  });

/** The page after a reload: the same account, started from what the page before handed over. */
async function reloaded(app, docs) {
  const handed = await snapshot(app.page);
  await app.close();
  // What the host keeps is JSON: nothing else may be needed to come back.
  return { handed, app: await openApp({ host: { docs, hotData: JSON.parse(JSON.stringify(handed)) } }) };
}

test('the snapshot is complete, and restoring from it puts the person back where they were: the view, its rows and scroll position, and the add-task field with its text, picks, removed chips and focus', async () => {
  const many = tasks();
  for (let n = 1; n <= 250; n += 1) many[`t${n}`].listId = 'work';
  const docs = hostDocs(many, LISTS);
  const first = await openApp({ host: { docs }, hash: '#list-work' });
  await heading(first.page, 'Work').waitFor();
  await first.page.getByRole('button', { name: 'Show more' }).click();
  await eventually(async () => (await titles(first.page)).length, 250);

  // A draft with something typed, something picked by hand and a chip removed; then a look further down the list.
  await field(first.page).fill('Call the landlord tomorrow !high');
  await first.page.getByRole('button', { name: 'Remove due date' }).click();
  await first.page.getByRole('button', { name: 'Remove list' }).click();
  await first.page.getByRole('button', { name: 'Due date', exact: true }).click();
  await first.page.getByRole('button', { name: 'Friday, March 20, 2026' }).click();
  assert.equal((await focus(first.page)).id, 'new-task');
  await scrollTo(first.page, 7000);

  const { handed, app } = await reloaded(first, docs);
  assert.deepEqual(handed, {
    view: 'list-work',
    search: '',
    searchFrom: null,
    scroll: 7000,
    pages: 2,
    draft: { text: 'Call the landlord tomorrow !high', picked: { due: '2026-03-20' }, ignore: ['due', 'list'] },
    editor: null,
    focus: 'composer',
  });

  const { page } = app;
  await heading(page, 'Work').waitFor();
  await eventually(async () => (await titles(page)).length, 250);
  await eventually(() => scrolled(page), 7000);
  assert.equal(await field(page).inputValue(), 'Call the landlord tomorrow !high');
  assert.deepEqual(await page.locator('#composer [data-kind]').evaluateAll((chips) => chips.map((chip) => chip.textContent.replace(/\s+/g, ' ').trim())), ['Due Mar 20', 'Priority High']);
  assert.deepEqual(await focus(page), { id: 'new-task', caret: 32, inView: false }, 'the field has focus again, and the list stays where it was scrolled to');
  assert.deepEqual(await snapshot(page), handed, 'and the page would hand over the same again');

  // Typing goes on where it stopped, and the task is added as the chips said: no list, so not in this view.
  await page.keyboard.type(' now');
  await page.keyboard.press('Enter');
  await eventually(() => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents(), ['Added “Call the landlord tomorrow now”']);
  const added = Object.values(await page.evaluate(() => window.__fake.dump())).find((body) => body.title === 'Call the landlord tomorrow now');
  assert.deepEqual([added.due, added.priority, added.listId], ['2026-03-20', 3, null]);
  await app.close();
});

test('after a reload focus returns to the field the person was typing in: the search field, or the notes of the open editor; and to nothing that was not a field', async () => {
  const docs = hostDocs(tasks(), LISTS);

  // The search field.
  let first = await openApp({ host: { docs } });
  await search(first.page).fill('Task 29');
  await heading(first.page, 'Search').waitFor();
  let { handed, app } = await reloaded(first, docs);
  assert.deepEqual([handed.search, handed.focus], ['Task 29', 'search']);
  await heading(app.page, 'Search').waitFor();
  await eventually(async () => (await titles(app.page)).length, 13);
  assert.equal((await focus(app.page)).id, 'search');
  await app.page.keyboard.type('9');
  await eventually(() => titles(app.page), ['Task 299']);
  await app.close();

  // The notes of an open task, typed and not saved yet.
  first = await openApp({ host: { docs } });
  await edit(first.page, 'Task 3').click();
  await notesField(first.page).fill('Ask for the receipt');
  ({ handed, app } = await reloaded(first, docs));
  assert.deepEqual([handed.editor, handed.focus], [{ id: 't3', notes: 'Ask for the receipt' }, 'notes']);
  await editor(app.page).waitFor();
  assert.equal(await notesField(app.page).inputValue(), 'Ask for the receipt');
  assert.deepEqual(await focus(app.page), { id: 'edit-notes', caret: 19, inView: true });
  await app.page.clock.fastForward(SAVE_AFTER);
  await eventually(async () => (await saved(app.page, 't3')).notes, 'Ask for the receipt');
  await app.close();

  // A row's checkbox is not a field: nothing is typed there, and focus starts where it does on any load.
  first = await openApp({ host: { docs } });
  await first.page.getByRole('checkbox', { name: 'Complete “Task 2”' }).focus();
  ({ handed, app } = await reloaded(first, docs));
  assert.equal(handed.focus, null);
  await edit(app.page, 'Task 2').waitFor();
  assert.equal((await focus(app.page)).id, 'BODY');
  await app.close();

  // A snapshot that names a field that is not there to take focus leaves it alone.
  const odd = await openApp({ host: { docs, hotData: { view: 'completed', focus: 'composer' } } });
  await heading(odd.page, 'Completed').waitFor();
  await odd.page.getByText('No completed tasks yet.').waitFor();
  assert.equal((await focus(odd.page)).id, 'BODY');
  await odd.close();
});

test('a reload with an editor open inside search results brings back the results, the open row with what was typed and its focus; ending the search then returns to the view where it was left', async () => {
  const docs = hostDocs(tasks(), LISTS);
  const first = await openApp({ host: { docs } });
  await heading(first.page, 'All tasks').waitFor();
  await first.page.getByRole('button', { name: 'Show more' }).click();
  await eventually(async () => (await titles(first.page)).length, 300);
  await scrollTo(first.page, 9000);

  await search(first.page).fill('Task 25');
  await heading(first.page, 'Search').waitFor();
  await edit(first.page, 'Task 255').click();
  await titleField(first.page).fill('Task 255, the long one');

  const { handed, app } = await reloaded(first, docs);
  assert.deepEqual(handed, {
    view: 'all',
    search: 'Task 25',
    searchFrom: { scroll: 9000, pages: 2 },
    scroll: 0,
    pages: 1,
    draft: { text: '', picked: {}, ignore: [] },
    editor: { id: 't255', title: 'Task 255, the long one' },
    focus: 'title',
  });

  const { page } = app;
  await heading(page, 'Search').waitFor();
  await editor(page).waitFor();
  assert.equal(await search(page).inputValue(), 'Task 25');
  assert.equal((await titles(page)).length, 13, 'Task 25, 125, 225 and 250 to 259');
  assert.equal(await page.locator('#tasks > li[data-open]').getAttribute('data-task-id'), 't255');
  assert.equal(await titleField(page).inputValue(), 'Task 255, the long one');
  assert.deepEqual(await focus(page), { id: 'edit-title', caret: 22, inView: true });
  assert.equal((await saved(page, 't255')).title, 'Task 255', 'not saved before its time');
  assert.deepEqual(await snapshot(page), handed);

  // What was restored is saved like anything typed.
  await page.clock.fastForward(SAVE_AFTER);
  await eventually(async () => (await saved(page, 't255')).title, 'Task 255, the long one');

  // Escape closes the editor, then ends the search: back in All tasks, as far down as before.
  await page.keyboard.press('Escape');
  await editor(page).waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await heading(page, 'All tasks').waitFor();
  await eventually(async () => (await titles(page)).length, 300);
  await eventually(() => scrolled(page), 9000);
  assert.equal(await search(page).inputValue(), '');

  await app.close();
});
