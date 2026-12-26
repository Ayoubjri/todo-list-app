// The in-place editor: opening and closing, what each control saves and when, the pickers
// inside it, typing that is never lost, changes from another device, a lost connection, a
// reload, and long or right-to-left text on small screens.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const LINGER = 900;
const SAVE_AFTER = 800;
const LISTS = { work: { name: 'Work', color: 'blue', order: 1 }, home: { name: 'Home', color: 'green', order: 2 } };

/** Four open tasks in this order; the second has everything a task can have. Today is Thursday 12 March 2026. */
function tasks() {
  return {
    milk: { title: 'Buy milk', order: 1 },
    dentist: { title: 'Call dentist', notes: 'Ask about Thursday', due: '2026-03-12', priority: 2, listId: 'home', order: 2 },
    trip: { title: 'Plan trip', order: 3 },
    taxes: { title: 'File taxes', due: '2026-03-13', order: 4 },
  };
}
const sample = () => savedWith(tasks(), LISTS);

const editor = (page) => page.getByRole('group', { name: 'Edit task' });
const titleField = (page) => editor(page).getByRole('textbox', { name: 'Title' });
const notesField = (page) => editor(page).getByRole('textbox', { name: 'Notes' });
const edit = (page, title) => page.getByRole('button', { name: `Edit “${title}”` });
const box = (page, title) => page.getByRole('checkbox', { name: `Complete “${title}”` });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
/** The tasks in the browser's storage, by id; nothing at all before the first change of a first visit. */
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.tasks ?? {}, STORAGE_KEY);
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.tagName;
  });
/** The titles in the list, top to bottom; the open row is marked. */
const titles = (page) =>
  page
    .locator('#tasks > li[data-task-id]:not([data-leaving])')
    .evaluateAll((rows) => rows.map((row) => (row.hasAttribute('data-open') ? '[open] ' : '') + row.querySelector('[data-slot="title"]').textContent));
/** The value of the field that has focus, and where its caret is. */
const caret = (page) => page.evaluate(() => [document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]);
const DOC = (id) => `data/users/u_test/todo/tasks/${id}`;
/** A task as the account holds it. */
const saved = (page, id) => page.evaluate((at) => window.__fake.dump()[at], DOC(id));
/** Change a task as another device would. */
const remote = (page, id, change) =>
  page.evaluate(([at, patch]) => window.__fake.remoteSet(at, { ...window.__fake.dump()[at], ...patch, updatedAt: Date.now() }), [DOC(id), change]);

test('opening a task expands its row into an editor named Edit task, focus moves to its title field with the caret at the end, and only one is open at a time', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;

  await edit(page, 'Call dentist').click();
  assert.deepEqual(await titles(page), ['Buy milk', '[open] Call dentist', 'Plan trip', 'File taxes'], 'in place: the row itself opens');
  assert.equal(await page.locator('#tasks > li[data-open] [role="group"]').count(), 1, 'the editor is inside its row');
  assert.equal(await focused(page), 'edit-title');
  assert.deepEqual(await caret(page), ['Call dentist', 12, 12]);
  assert.deepEqual(
    await editor(page).evaluate((group) => {
      const title = group.querySelector('#edit-title');
      const notes = group.querySelector('#edit-notes');
      return {
        title: [title.tagName, title.maxLength, title.dir],
        notes: [notes.tagName, notes.value, notes.placeholder, notes.maxLength, notes.dir],
        shortcuts: group.dataset.shortcuts,
      };
    }),
    { title: ['TEXTAREA', 500, 'auto'], notes: ['TEXTAREA', 'Ask about Thursday', 'Notes', 5000, 'auto'], shortcuts: 'off' },
  );
  for (const name of ['Due date: Today', 'List: Home', 'Delete task', 'Done']) assert.equal(await button(page, name).count(), 1, name);
  const priorities = editor(page).getByRole('radiogroup', { name: 'Priority' }).getByRole('radio');
  assert.deepEqual(await priorities.evaluateAll((all) => all.map((radio) => [radio.labels[0].textContent, radio.checked])), [
    ['None', false],
    ['Low', false],
    ['Medium', true],
    ['High', false],
  ]);
  assert.equal(await edit(page, 'Call dentist').count(), 0, 'the title button stands down while its row is open');
  assert.equal(await page.locator('[data-task-id="dentist"] [data-action="open"]').getAttribute('aria-expanded'), 'true');

  // Clicking anywhere on a row that is not a control opens it, and closes the one that was open.
  const row = page.locator('#tasks > li[data-task-id="trip"]');
  const { width } = await row.boundingBox();
  await row.click({ position: { x: width - 12, y: 6 } });
  assert.deepEqual(await titles(page), ['Buy milk', 'Call dentist', '[open] Plan trip', 'File taxes']);
  assert.equal(await editor(page).count(), 1);
  assert.deepEqual(await caret(page), ['Plan trip', 9, 9]);
  assert.equal(await page.locator('[data-task-id="dentist"] [data-action="open"]').getAttribute('aria-expanded'), 'false');

  // By keyboard: Enter on another row's title button.
  await edit(page, 'File taxes').focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await titles(page), ['Buy milk', 'Call dentist', 'Plan trip', '[open] File taxes']);
  assert.deepEqual(await caret(page), ['File taxes', 10, 10]);
  assert.equal(await button(page, 'Due date: Tomorrow').count(), 1);
  assert.equal(await button(page, 'List: No list').count(), 1);

  await app.close();
});

test('Escape, Done, Enter in the title, clicking outside the row and opening another task all close the editor and save; focus returns to the row’s title button', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  const typeAndClose = async (was, more, close) => {
    await edit(page, was).click();
    await page.keyboard.type(more);
    await close();
    await eventually(() => editor(page).count(), 0);
    await eventually(async () => (await titles(page))[0], was + more);
    await eventually(async () => (await stored(page)).milk.title, was + more);
  };

  await typeAndClose('Buy milk', ' 1', () => page.keyboard.press('Escape'));
  assert.equal(await focused(page), 'Edit “Buy milk 1”');
  assert.equal(await page.evaluate(() => document.activeElement.matches(':focus-visible')), true, 'and focus stays visible');

  await typeAndClose('Buy milk 1', ' 2', () => button(page, 'Done').click());
  assert.equal(await focused(page), 'Edit “Buy milk 1 2”');

  await typeAndClose('Buy milk 1 2', ' 3', () => page.keyboard.press('Enter'));
  assert.equal(await focused(page), 'Edit “Buy milk 1 2 3”');
  assert.equal((await stored(page)).milk.title.includes('\n'), false, 'Enter closes; it is never a line break in a title');

  // Outside the row, on nothing in particular.
  await typeAndClose('Buy milk 1 2 3', ' 4', () => heading(page, 'All tasks').click());
  assert.notEqual(await focused(page), 'BODY', 'focus is not lost');

  // Outside the row, on something: the click still does what it was aimed at, without a second click.
  await typeAndClose('Buy milk 1 2 3 4', ' 5', () => box(page, 'Plan trip').click());
  assert.equal(await box(page, 'Plan trip').isChecked(), true, 'the other row’s box was ticked by the same click');
  assert.equal(await focused(page), 'Complete “Plan trip”');

  await edit(page, 'Buy milk 1 2 3 4 5').click();
  await page.keyboard.type(' 6');
  await edit(page, 'Call dentist').click();
  assert.deepEqual((await titles(page)).slice(0, 2), ['Buy milk 1 2 3 4 5 6', '[open] Call dentist'], 'the other task opened with the same click');
  assert.equal(await editor(page).count(), 1);
  assert.equal(await focused(page), 'edit-title');
  await eventually(async () => (await stored(page)).milk.title, 'Buy milk 1 2 3 4 5 6');

  await page.keyboard.type(' at nine');
  await page.getByRole('link', { name: /^Upcoming/ }).click();
  await heading(page, 'Upcoming').waitFor();
  assert.equal(await editor(page).count(), 0, 'a link was followed, and the editor closed on the way');
  await eventually(async () => (await stored(page)).dentist.title, 'Call dentist at nine');

  await app.close();
});

test('title and notes are saved when the field loses focus, after 800 ms without typing and when the editor closes; an empty title is not saved; both fields grow with their text', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  const rowTitle = () => page.locator('[data-task-id="milk"] [data-slot="title"]').textContent();
  const height = (field) => field.evaluate((el) => el.getBoundingClientRect().height);

  // 800 ms without typing; the caret and the focus are left alone by the save.
  await edit(page, 'Buy milk').click();
  await page.keyboard.type(' and bread');
  await page.clock.fastForward(SAVE_AFTER);
  await eventually(rowTitle, 'Buy milk and bread');
  await eventually(async () => (await stored(page)).milk.title, 'Buy milk and bread');
  assert.deepEqual(await caret(page), ['Buy milk and bread', 18, 18]);

  // Losing focus.
  await notesField(page).click();
  await page.keyboard.type('Semi-skimmed');
  await page.keyboard.press('Tab');
  await eventually(async () => (await stored(page)).milk.notes, 'Semi-skimmed');
  await eventually(() => page.locator('[data-task-id="milk"]').getAttribute('data-notes'), '');

  // An empty title is not saved: the old one stays, in storage and back in the field.
  await titleField(page).fill('   ');
  await notesField(page).focus();
  await eventually(() => titleField(page).inputValue(), 'Buy milk and bread');
  await page.clock.fastForward(SAVE_AFTER);
  assert.equal((await stored(page)).milk.title, 'Buy milk and bread');

  // A title is one line: pasted line breaks become spaces.
  await titleField(page).fill('Buy milk\nand bread\r\nand eggs');
  assert.equal(await titleField(page).inputValue(), 'Buy milk and bread and eggs');

  // Growing: the title with its lines, the notes up to about twelve lines and then scrolling.
  const oneLine = await height(titleField(page));
  await titleField(page).fill('Buy milk '.repeat(40));
  assert.ok((await height(titleField(page))) > oneLine * 2, 'a long title wraps and the field grows');
  assert.equal(await titleField(page).evaluate((el) => el.scrollHeight <= el.clientHeight), true, 'all of it shows');
  const shortNotes = await height(notesField(page));
  await notesField(page).fill('one\ntwo\nthree\nfour');
  const fourLines = await height(notesField(page));
  assert.ok(fourLines > shortNotes * 2, 'the notes grow with their lines');
  await notesField(page).fill(Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n'));
  const capped = await height(notesField(page));
  assert.ok(capped > fourLines && capped < fourLines * 4, `about twelve lines at most, got ${capped}px`);
  assert.equal(await notesField(page).evaluate((el) => el.scrollHeight > el.clientHeight), true, 'and then the notes scroll');

  // Closing saves what is in the fields.
  await page.keyboard.press('Escape');
  await eventually(async () => {
    const { milk } = await stored(page);
    return [milk.title, milk.notes.split('\n').length];
  }, ['Buy milk '.repeat(40).trim(), 40]);

  await app.close();
});

test('due date, priority and list are saved the moment they change, Escape in the calendar closes only the calendar, and the open row keeps its place', async () => {
  const app = await openApp({ saved: sample(), hash: '#today' });
  const { page } = app;
  const dialog = page.getByRole('dialog', { name: 'Due date' });
  const menu = page.getByRole('menu', { name: 'List' });
  await heading(page, 'Today').waitFor();
  await edit(page, 'Call dentist').click();

  // Escape closes the innermost thing only.
  await button(page, 'Due date: Today').click();
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Thursday, March 12, 2026' }).getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await dialog.count(), 0);
  assert.equal(await editor(page).count(), 1, 'the editor stays open');
  assert.equal(await focused(page), 'Due date: Today');

  // Due date: a press inside the calendar is not a click outside the row.
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: /^Tomorrow/ }).click();
  assert.equal(await dialog.count(), 0);
  await eventually(async () => (await stored(page)).dentist.due, '2026-03-13');
  assert.equal(await editor(page).count(), 1);
  await button(page, 'Due date: Tomorrow').waitFor();
  assert.equal(await focused(page), 'Due date: Tomorrow', 'focus returns to the button that opened it');
  assert.deepEqual(await titles(page), ['[open] Call dentist'], 'not due today any more, and still here while it is being edited');

  // Priority.
  await editor(page).getByText('High', { exact: true }).click();
  await eventually(async () => (await stored(page)).dentist.priority, 3);
  assert.equal(await editor(page).getByRole('radio', { name: 'High' }).isChecked(), true);

  // List: the menu, then New list… and its name field.
  await button(page, 'List: Home').click();
  assert.deepEqual(
    await menu.locator('[role^="menuitem"]').evaluateAll((all) => all.map((item) => [item.getAttribute('role'), item.textContent.trim(), item.getAttribute('aria-checked')])),
    [
      ['menuitemradio', 'No list', 'false'],
      ['menuitemradio', 'Work', 'false'],
      ['menuitemradio', 'Home', 'true'],
      ['menuitem', 'New list…', null],
    ],
  );
  await menu.getByRole('menuitemradio', { name: 'Work' }).click();
  await eventually(async () => (await stored(page)).dentist.listId, 'work');
  await button(page, 'List: Work').waitFor();
  assert.equal(await focused(page), 'List: Work');

  await page.keyboard.press('Enter');
  await menu.getByRole('menuitem', { name: 'New list…' }).click();
  await page.getByRole('textbox', { name: 'List name' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await menu.getByRole('menuitem', { name: 'New list…' }).isVisible(), true, 'Escape goes back to the menu');
  await menu.getByRole('menuitem', { name: 'New list…' }).click();
  await page.keyboard.type('Errands');
  await page.keyboard.press('Enter');
  await button(page, 'List: Errands').waitFor();
  assert.equal(await editor(page).count(), 1);
  assert.equal((await page.getByRole('link', { name: /^Errands/ }).innerText()).replace(/\s+/g, ' ').trim(), 'Errands 1 open');
  await eventually(async () => {
    const all = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
    const list = Object.entries(all.lists).find(([, body]) => body.name === 'Errands');
    return list ? [all.tasks.dentist.listId === list[0], list[1].color] : null;
  }, [true, 'gray']);

  // Closing lets the row go to where it now belongs; focus does not go with it.
  await page.keyboard.press('Escape');
  await eventually(() => titles(page), []);
  assert.equal(await focused(page), 'main');
  await page.getByRole('link', { name: /^Upcoming/ }).click();
  await eventually(() => titles(page), ['Call dentist', 'File taxes']);

  await app.close();
});

test('never lose typing: a focused field is never overwritten by its own save coming back or by another device, fields without focus update, and the editor closes when the task is completed or deleted elsewhere', async () => {
  const app = await openApp({ host: { docs: hostDocs(tasks(), LISTS) } });
  const { page } = app;

  // The person's own save comes back from the account while they type on.
  await edit(page, 'Buy milk').click();
  await page.keyboard.type(' and eggs ');
  await page.clock.fastForward(SAVE_AFTER);
  await eventually(async () => (await saved(page, 'milk')).title, 'Buy milk and eggs');
  await eventually(() => page.locator('[data-task-id="milk"] [data-slot="title"]').textContent(), 'Buy milk and eggs');
  assert.deepEqual(await caret(page), ['Buy milk and eggs ', 18, 18], 'the field is as typed, trailing space and all');
  await page.keyboard.type('now');

  // Another device changes the same task meanwhile.
  await remote(page, 'milk', { title: 'Milk (2 litres)', notes: 'From the phone', priority: 3, due: '2026-03-13' });
  await button(page, 'Due date: Tomorrow').waitFor();
  assert.equal(await notesField(page).inputValue(), 'From the phone', 'a field without focus updates');
  assert.equal(await editor(page).getByRole('radio', { name: 'High' }).isChecked(), true);
  assert.deepEqual(await caret(page), ['Buy milk and eggs now', 21, 21], 'the field with focus is left alone');
  await page.clock.fastForward(SAVE_AFTER);
  await eventually(async () => (await saved(page, 'milk')).title, 'Buy milk and eggs now', { message: 'and what was typed is what is saved' });

  // A field that only had focus never writes an old value over a newer one.
  await remote(page, 'milk', { title: 'Milk (3 litres)' });
  await eventually(() => page.locator('[data-task-id="milk"] [data-slot="title"]').textContent(), 'Milk (3 litres)');
  assert.equal(await titleField(page).inputValue(), 'Buy milk and eggs now');
  await notesField(page).focus();
  await eventually(() => titleField(page).inputValue(), 'Milk (3 litres)');
  await page.clock.fastForward(SAVE_AFTER);
  assert.equal((await saved(page, 'milk')).title, 'Milk (3 litres)');

  // Completed on another device while open: what was typed is saved, then the row leaves with its editor.
  await edit(page, 'Call dentist').click();
  await page.keyboard.type(' at nine');
  await remote(page, 'dentist', { done: true, doneAt: Date.parse('2026-03-12T09:00:00Z') });
  await eventually(() => editor(page).count(), 0);
  await eventually(async () => {
    const { title, done } = await saved(page, 'dentist');
    return [title, done];
  }, ['Call dentist at nine', true]);
  assert.deepEqual(await titles(page), ['Milk (3 litres)', 'Plan trip', 'File taxes']);
  assert.equal(await focused(page), 'Edit “Plan trip”', 'focus goes to the next row');

  // Deleted on another device while open: the editor closes.
  await page.keyboard.press('Enter');
  await editor(page).waitFor();
  await page.evaluate((at) => window.__fake.remoteDelete(at), DOC('trip'));
  await eventually(() => editor(page).count(), 0);
  assert.deepEqual(await titles(page), ['Milk (3 litres)', 'File taxes']);
  assert.equal(await focused(page), 'Edit “File taxes”');

  await app.close();
});

test('never lose typing: opening another task while a save is pending saves it, and pagehide flushes the fields first, then the store', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;

  await edit(page, 'Buy milk').click();
  await page.keyboard.type(' and eggs');
  await notesField(page).click();
  await page.keyboard.type('Free range');
  await edit(page, 'Plan trip').focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await titles(page), ['Buy milk and eggs', 'Call dentist', '[open] Plan trip', 'File taxes']);
  await eventually(async () => {
    const { milk } = await stored(page);
    return [milk.title, milk.notes];
  }, ['Buy milk and eggs', 'Free range']);
  assert.equal(await titleField(page).inputValue(), 'Plan trip');
  assert.equal(await notesField(page).inputValue(), '');

  // Leaving the view in the middle of typing, as the browser's Back button does.
  await page.keyboard.type(' to Lisbon');
  await page.evaluate(() => {
    window.location.hash = '#upcoming';
  });
  await heading(page, 'Upcoming').waitFor();
  assert.equal(await editor(page).count(), 0);
  await eventually(async () => (await stored(page)).trip.title, 'Plan trip to Lisbon');
  await page.evaluate(() => {
    window.location.hash = '#all';
  });
  await edit(page, 'Plan trip to Lisbon').click();

  // Typed and unloaded within one turn of the page: neither the 800 ms nor the store's own delay can be what saved it.
  const flushed = await page.evaluate((key) => {
    const title = document.getElementById('edit-title');
    title.value = 'Plan trip to Lisbon in May';
    title.dispatchEvent(new InputEvent('input', { bubbles: true }));
    window.dispatchEvent(new Event('pagehide'));
    return JSON.parse(localStorage.getItem(key)).tasks.trip.title;
  }, STORAGE_KEY);
  assert.equal(flushed, 'Plan trip to Lisbon in May');

  await app.close();
});

test('completing while open saves the fields first; the row then lingers and leaves as any other, closing its editor', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;

  await edit(page, 'Buy milk').click();
  await page.keyboard.type(' today');
  await page.locator('[data-task-id="milk"] input[type="checkbox"]').click();
  assert.deepEqual(await toastText(page), ['Completed “Buy milk today”'], 'the toast speaks of the task as it now reads');
  await eventually(async () => {
    const { milk } = await stored(page);
    return [milk.title, milk.done];
  }, ['Buy milk today', true]);
  assert.equal(await editor(page).count(), 1, 'it lingers, still open');
  assert.equal(await page.locator('[data-task-id="milk"]').getAttribute('data-lingering'), '');

  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['Call dentist', 'Plan trip', 'File taxes']);
  assert.equal(await editor(page).count(), 0);
  assert.equal(await focused(page), 'Complete “Call dentist”', 'focus goes to the same control in the next row');

  await app.close();
});

test('while the connection is lost every control of the editor that changes data is disabled, and what was typed stays readable', async () => {
  let app = await openApp({ host: { docs: hostDocs(tasks(), LISTS) } });
  let { page } = app;
  await edit(page, 'Call dentist').click();
  await button(page, 'List: Home').focus();

  await page.evaluate(() => window.__fake.listenerError('revoked'));
  await eventually(() => button(page, 'Delete task').isDisabled(), true);
  assert.deepEqual(
    await editor(page).evaluate((group) => ({
      title: [group.querySelector('#edit-title').readOnly, group.querySelector('#edit-title').value],
      notes: [group.querySelector('#edit-notes').readOnly, group.querySelector('#edit-notes').value],
      due: group.querySelector('#edit-due').disabled,
      list: group.querySelector('#edit-list').disabled,
      priority: [...group.querySelectorAll('input[type="radio"]')].map((radio) => radio.disabled),
      done: group.querySelector('#edit-done').disabled,
    })),
    {
      title: [true, 'Call dentist'],
      notes: [true, 'Ask about Thursday'],
      due: true,
      list: true,
      priority: [true, true, true, true],
      done: false,
    },
  );
  assert.equal(await box(page, 'Call dentist').isDisabled(), true);
  assert.equal(await focused(page), 'edit-done', 'focus moved from the disabled button to the one that still works');

  await page.keyboard.press('Enter');
  assert.equal(await editor(page).count(), 0);
  assert.equal(await focused(page), 'Edit “Call dentist”');
  await app.close();

  // Lost with the calendar open: it closes, and focus is not lost with it.
  app = await openApp({ host: { docs: hostDocs(tasks(), LISTS) } });
  ({ page } = app);
  await edit(page, 'Call dentist').click();
  await button(page, 'Due date: Today').click();
  await page.getByRole('dialog', { name: 'Due date' }).waitFor();
  await page.evaluate(() => window.__fake.listenerError('revoked'));
  await eventually(() => page.getByRole('dialog').count(), 0);
  assert.equal(await focused(page), 'edit-done');
  await app.close();

  // Lost in the middle of typing: the text stays where it was typed, to be read and copied, and no save is tried.
  app = await openApp({ host: { docs: hostDocs(tasks(), LISTS) } });
  ({ page } = app);
  await edit(page, 'Call dentist').click();
  await page.keyboard.type(' at nine');
  await page.evaluate(() => window.__fake.listenerError('revoked'));
  await eventually(() => titleField(page).evaluate((el) => el.readOnly), true);
  await page.clock.fastForward(SAVE_AFTER);
  assert.deepEqual(await caret(page), ['Call dentist at nine', 20, 20]);
  assert.equal(await focused(page), 'edit-title');
  await notesField(page).focus();
  assert.equal(await titleField(page).inputValue(), 'Call dentist at nine');
  assert.deepEqual(await toastText(page), [], 'no save was tried, so none is reported as failed');

  await app.close();
});

test('editing a starter task’s text makes it an ordinary task', async () => {
  const app = await openApp();
  const { page } = app;
  await edit(page, 'Tick the box to complete a task').click();
  await page.keyboard.type(', like this one');
  await page.keyboard.press('Escape');
  await eventually(async () => {
    const task = (await stored(page))['sample-1'];
    return task ? [task.title, task.sample === true] : null;
  }, ['Tick the box to complete a task, like this one', false]);

  await button(page, 'Remove starter tasks').click();
  await eventually(() => titles(page), ['Tick the box to complete a task, like this one'], { message: 'it is the person’s own now, and stays' });

  await app.close();
});

test('a reload keeps the open editor with its unsaved title and notes', async () => {
  const before = { id: 'milk', title: 'Buy oat milk', notes: 'Not the sweetened one' };
  const app = await openApp({ host: { hotData: { view: 'all', editor: before }, docs: hostDocs(tasks(), LISTS) } });
  const { page } = app;
  const snapshot = () => page.evaluate(() => window.__fake.hotSnapshot().editor);

  await editor(page).waitFor();
  assert.deepEqual(await titles(page), ['[open] Buy milk', 'Call dentist', 'Plan trip', 'File taxes']);
  assert.equal(await titleField(page).inputValue(), 'Buy oat milk');
  assert.equal(await notesField(page).inputValue(), 'Not the sweetened one');
  assert.equal(await focused(page), 'edit-title');
  assert.deepEqual(await snapshot(), before, 'still unsaved, so still in the snapshot');

  // It is saved like anything typed, and then there is nothing unsaved to carry.
  await page.clock.fastForward(SAVE_AFTER);
  await eventually(async () => {
    const { title, notes } = await saved(page, 'milk');
    return [title, notes];
  }, ['Buy oat milk', 'Not the sweetened one']);
  assert.deepEqual(await snapshot(), { id: 'milk' });
  await page.keyboard.type('!');
  assert.deepEqual(await snapshot(), { id: 'milk', title: 'Buy oat milk!' });
  await page.keyboard.press('Escape');
  assert.equal(await snapshot(), null);

  await app.close();
});

test('if the task of a restored editor is not shown in the restored view, its unsaved title and notes are saved at once instead of being dropped', async () => {
  // Before the reload: a search for "milk", the task open in the results, its title saved as
  // something that no longer matches, and notes typed but not saved yet.
  const docs = hostDocs({ ...tasks(), milk: { title: 'Buy bread', order: 1 } }, LISTS);
  const app = await openApp({ host: { hotData: { view: 'all', search: 'milk', editor: { id: 'milk', title: 'Buy rye bread', notes: 'From the corner bakery' } }, docs } });
  const { page } = app;

  await heading(page, 'Search').waitFor();
  await page.getByText('No tasks match “milk”.').waitFor();
  await eventually(async () => {
    const { title, notes } = await saved(page, 'milk');
    return [title, notes];
  }, ['Buy rye bread', 'From the corner bakery']);
  assert.equal(await editor(page).count(), 0);
  assert.equal(await page.evaluate(() => window.__fake.hotSnapshot().editor), null, 'nothing is left unsaved');

  // The text is in the task, not waiting for the next time it is opened.
  await page.getByRole('button', { name: 'Clear search' }).click();
  await edit(page, 'Buy rye bread').click();
  assert.equal(await titleField(page).inputValue(), 'Buy rye bread');
  assert.equal(await notesField(page).inputValue(), 'From the corner bakery');
  assert.equal(await page.evaluate(() => window.__fake.hotSnapshot().editor.title), undefined);
  await page.keyboard.press('Escape');
  await app.close();
});

test('a title of 500 characters, notes of 5,000 characters and right-to-left text: nothing overflows or overlaps at 390px or at 320px', async () => {
  const long = {
    title: 'Renew the household insurance before the policy lapses '.repeat(10).slice(0, 500).trim(),
    notes: Array.from({ length: 125 }, (_, i) => `Line ${String(i + 1).padStart(3, '0')}: call, compare, write down the quote`).join('\n').slice(0, 5000),
    due: '2026-03-12',
    priority: 3,
    listId: 'long',
    order: 1,
  };
  const rtl = { title: 'خرید نان و شیر برای صبحانه', notes: 'از نانوایی سر کوچه', order: 2 };
  const lists = { long: { name: 'Household paperwork and other errands', color: 'purple' } };
  const app = await openApp({ saved: savedWith({ long, rtl }, lists), viewport: { width: 390, height: 844 }, touch: true });
  const { page } = app;
  /** What sticks out of the window or the editor, and which of the editor's controls overlap. */
  const faults = () =>
    page.evaluate(() => {
      const found = [];
      const main = document.getElementById('main');
      if (document.documentElement.scrollWidth > window.innerWidth) found.push('the page scrolls sideways');
      if (main.scrollWidth > main.clientWidth) found.push('the main region scrolls sideways');
      const group = document.querySelector('[role="group"][aria-label="Edit task"]');
      const parts = [...group.querySelectorAll('textarea, button, .seg')].map((part) => [part.id || part.className, part.getBoundingClientRect()]);
      for (const [name, box] of parts) {
        if (box.left < 16 || box.right > window.innerWidth - 16) found.push(`${name} leaves the 16px gutters`);
      }
      for (const [name, box] of parts) {
        for (const [other, against] of parts) {
          const apart = box.right <= against.left || against.right <= box.left || box.bottom <= against.top || against.bottom <= box.top;
          if (name < other && !apart) found.push(`${name} overlaps ${other}`);
        }
      }
      for (const label of group.querySelectorAll('.seg__option, .picker__value')) {
        if (label.scrollWidth > label.clientWidth + 1) found.push(`“${label.textContent}” is cut off`);
      }
      return found;
    });

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await edit(page, long.title).click();
    await editor(page).waitFor();
    assert.deepEqual(await faults(), [], `the long task at ${width}px`);
    assert.equal(await titleField(page).evaluate((el) => el.value.length === 500 && el.scrollHeight <= el.clientHeight + 1), true, 'the whole title shows');
    assert.equal(await notesField(page).evaluate((el) => el.value.length === 5000 && el.scrollHeight > el.clientHeight), true, 'the notes scroll inside their field');
    assert.equal(await button(page, 'List: Household paperwork and other errands').count(), 1);

    await edit(page, rtl.title).click();
    assert.deepEqual(await faults(), [], `the right-to-left task at ${width}px`);
    assert.deepEqual(
      [await titleField(page).evaluate((el) => getComputedStyle(el).direction), await notesField(page).evaluate((el) => getComputedStyle(el).direction)],
      ['rtl', 'rtl'],
    );
    await button(page, 'Done').click();
  }

  await app.close();
});

test('Enter and Escape do nothing in the editor’s title while an input method is composing', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await edit(page, 'Buy milk').click();
  await titleField(page).fill('ぎゅうにゅう');
  const key = (init) =>
    titleField(page).evaluate((input, options) => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options })), init);

  // The Enter that confirms a composition and the Escape that cancels it belong to the input
  // method. Some browsers end the composition before the key arrives; the key code still tells.
  for (const init of [{ key: 'Enter', isComposing: true }, { key: 'Enter', keyCode: 229 }, { key: 'Escape', isComposing: true }, { key: 'Escape', keyCode: 229 }]) {
    assert.equal(await key(init), true, `${JSON.stringify(init)} is left to the input method`);
    assert.equal(await editor(page).count(), 1, `the editor stays open on ${JSON.stringify(init)}`);
  }
  assert.equal(await titleField(page).inputValue(), 'ぎゅうにゅう');
  assert.equal(await focused(page), 'edit-title');
  assert.equal((await stored(page)).milk.title, 'Buy milk', 'and nothing was saved by them');

  await page.keyboard.press('Enter');
  assert.equal(await editor(page).count(), 0);
  await eventually(async () => (await stored(page)).milk.title, 'ぎゅうにゅう');
  await app.close();
});

test('the editor works in Completed as anywhere; un-completing a task while its editor is open saves what was typed, and the row lingers and leaves with its editor', async () => {
  const done = (minutes) => ({ done: true, doneAt: Date.parse('2026-03-12T09:00:00Z') - minutes * 60_000 });
  const app = await openApp({
    saved: savedWith({ ...tasks(), flights: { title: 'Book flights', order: 5, ...done(1) }, crate: { title: 'Return crate', notes: 'Behind the shed', order: 6, ...done(2) }, gift: { title: 'Wrap gift', order: 7, ...done(3) } }, LISTS),
    hash: '#completed',
  });
  const { page } = app;
  await heading(page, 'Completed').waitFor();
  assert.deepEqual(await titles(page), ['Book flights', 'Return crate', 'Wrap gift']);

  // Open, change and close: the row stays a completed row in its place.
  await edit(page, 'Return crate').click();
  assert.equal(await focused(page), 'edit-title');
  assert.equal(await notesField(page).inputValue(), 'Behind the shed');
  await page.keyboard.type(' to the shop');
  await button(page, 'Due date: No due date').click();
  await page.getByRole('button', { name: 'Tomorrow' }).click();
  await editor(page).getByText('High', { exact: true }).click();
  await button(page, 'Done').click();
  assert.equal(await editor(page).count(), 0);
  assert.equal(await focused(page), 'Edit “Return crate to the shop”');
  assert.deepEqual(await titles(page), ['Book flights', 'Return crate to the shop', 'Wrap gift']);
  await eventually(async () => {
    const { crate } = await stored(page);
    return [crate.title, crate.due, crate.priority, crate.done];
  }, ['Return crate to the shop', '2026-03-13', 3, true]);

  // Un-completing the open row: the typing is saved first, the toast speaks of the task as it reads.
  await edit(page, 'Return crate to the shop').click();
  await page.keyboard.type(' on Monday');
  await page.locator('[data-task-id="crate"] input[type="checkbox"]').click();
  assert.deepEqual(await toastText(page), ['Marked “Return crate to the shop on Monday” as not done']);
  await eventually(async () => {
    const { crate } = await stored(page);
    return [crate.title, crate.done, crate.doneAt];
  }, ['Return crate to the shop on Monday', false, null]);
  assert.equal(await editor(page).count(), 1, 'it lingers, still open');
  assert.deepEqual(await titles(page), ['Book flights', '[open] Return crate to the shop on Monday', 'Wrap gift']);
  await page.clock.fastForward(LINGER);
  await eventually(() => titles(page), ['Book flights', 'Wrap gift']);
  assert.equal(await editor(page).count(), 0);
  assert.equal(await focused(page), 'Complete “Wrap gift”', 'focus goes to the same control in the next row');

  // Undo puts it back among the completed, where it was, closed.
  await button(page, 'Undo').click();
  await eventually(() => titles(page), ['Book flights', 'Return crate to the shop on Monday', 'Wrap gift']);
  assert.equal(await editor(page).count(), 0);
  await app.close();
});

test('the editor works on a row beyond the first 200, after Show more', async () => {
  const many = {};
  for (let n = 1; n <= 250; n += 1) many[`t${n}`] = { title: `Task ${n}`, order: n };
  const app = await openApp({ saved: savedWith(many, LISTS) });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  await button(page, 'Show more').click();
  await edit(page, 'Task 230').click();
  assert.equal(await focused(page), 'edit-title');
  assert.equal(await page.locator('#tasks > li[data-open]').getAttribute('data-task-id'), 't230');

  await page.keyboard.type(' revised');
  await notesField(page).fill('Second page');
  await button(page, 'List: No list').click();
  await page.getByRole('menuitemradio', { name: 'Work' }).click();
  await page.keyboard.press('Escape');
  assert.equal(await editor(page).count(), 0);
  assert.equal(await focused(page), 'Edit “Task 230 revised”');
  const shown = await titles(page);
  assert.deepEqual([shown.length, shown[229]], [250, 'Task 230 revised'], 'every row is still shown, and the row is where it was');
  await eventually(async () => {
    const { t230 } = await stored(page);
    return [t230.title, t230.notes, t230.listId];
  }, ['Task 230 revised', 'Second page', 'work']);

  // Deleting it from there hands focus to the next row, also beyond the first 200.
  await edit(page, 'Task 230 revised').click();
  await button(page, 'Delete task').click();
  assert.equal(await focused(page), 'Edit “Task 231”');
  assert.equal((await titles(page)).length, 249);
  await app.close();
});
