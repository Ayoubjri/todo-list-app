// The keyboard shortcuts in the app: every row of the table in docs/SPEC-ui.md, where the keys
// are left alone (fields, the editor, menus, dialogs), the order in which Escape closes
// things, keyboard layouts without Latin letters, and the help dialog.
// (How a key becomes a shortcut at all is tested on the widgets page: widget-shortcuts.test.cjs.)
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const LISTS = { home: { name: 'Home', color: 'green', order: 1 } };

/** Five open tasks in this order and a completed one. Today is Thursday 12 March 2026. */
function tasks() {
  return {
    milk: { title: 'Buy milk', order: 1 },
    dentist: { title: 'Call dentist', due: '2026-03-10', listId: 'home', order: 2 },
    trip: { title: 'Plan trip', due: '2026-03-12', order: 3 },
    taxes: { title: 'File taxes', due: '2026-03-13', order: 4 },
    oat: { title: 'Oat milk for Sam', order: 5 },
    flights: { title: 'Book flights', done: true, doneAt: Date.parse('2026-03-12T08:00:00Z'), order: 6 },
  };
}
const sample = () => savedWith(tasks(), LISTS);
const START = ['Buy milk', 'Call dentist', 'Plan trip', 'File taxes', 'Oat milk for Sam'];

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const box = (page, title) => page.getByRole('checkbox', { name: `Complete “${title}”` });
const edit = (page, title) => page.getByRole('button', { name: `Edit “${title}”` });
const handle = (page, title) => page.getByRole('button', { name: `Reorder “${title}”` });
const editor = (page) => page.getByRole('group', { name: 'Edit task' });
const field = (page) => page.getByRole('textbox', { name: 'Add a task' });
const search = (page) => page.getByRole('searchbox', { name: 'Search' });
const help = (page) => page.getByRole('dialog', { name: 'Keyboard shortcuts' });
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const hash = (page) => page.evaluate(() => location.hash);
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).tasks, STORAGE_KEY);
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.tagName;
  });
const titles = (page) =>
  page
    .locator('#tasks > li[data-task-id]:not([data-leaving])')
    .evaluateAll((rows) => rows.map((row) => (row.hasAttribute('data-done') ? '✓ ' : '') + row.querySelector('[data-slot="title"]').textContent));
/** Send a key as a keyboard layout without Latin letters would: its own character, on a key of the Latin keyboard. */
const typeAs = (page, key, code, modifiers = {}) =>
  page.evaluate(
    ([k, c, m]) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: c, bubbles: true, cancelable: true, ...m })),
    [key, code, modifiers],
  );

test('N focuses the add-task field, from Completed or Search by way of All tasks; / focuses search; 1 2 3 4 show All tasks, Today, Upcoming and Completed; N and the digits close an open editor first, saving it', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();

  await box(page, 'Buy milk').focus();
  await page.keyboard.press('n');
  assert.equal(await focused(page), 'new-task');
  assert.equal(await field(page).inputValue(), '', 'the key is not typed into the field it opened');
  await page.keyboard.press('Escape');
  assert.equal(await focused(page), 'BODY', 'Escape in the add-task field leaves the field');

  for (const [key, title, name] of [['4', 'Completed', '#completed'], ['2', 'Today', '#today'], ['3', 'Upcoming', '#upcoming'], ['1', 'All tasks', '#all']]) {
    await page.keyboard.press(key);
    await heading(page, title).waitFor();
    assert.equal(await hash(page), name);
  }
  await page.goBack();
  await heading(page, 'Upcoming').waitFor();

  // From a view without an add-task field, N goes to All tasks first.
  await page.keyboard.press('4');
  await heading(page, 'Completed').waitFor();
  await page.keyboard.press('Shift+N');
  await heading(page, 'All tasks').waitFor();
  assert.equal(await focused(page), 'new-task');
  await page.keyboard.press('Escape');

  // "/" focuses search, and N from the results ends the search.
  await page.keyboard.press('/');
  assert.equal(await focused(page), 'Search');
  assert.equal(await search(page).inputValue(), '');
  await page.keyboard.type('milk');
  await heading(page, 'Search').waitFor();
  await box(page, 'Oat milk for Sam').focus();
  await page.keyboard.press('n');
  await heading(page, 'All tasks').waitFor();
  assert.equal(await focused(page), 'new-task');
  assert.equal(await search(page).inputValue(), '');

  // An editor that is open elsewhere closes first, and what was typed in it is saved.
  for (const key of ['1', 'n']) {
    await edit(page, 'Buy milk').click();
    await editor(page).getByRole('textbox', { name: 'Notes' }).fill(`typed before ${key}`);
    await page.locator('#sort').focus();
    assert.equal(await editor(page).count(), 1, 'still open: focus left it, no click did');
    await page.keyboard.press(key);
    await eventually(() => editor(page).count(), 0, { message: `${key} closes the editor` });
    await eventually(async () => (await stored(page)).milk.notes, `typed before ${key}`);
    assert.equal(await heading(page, 'All tasks').count(), 1);
  }
  assert.equal(await focused(page), 'new-task');
  await app.close();
});

test('ArrowDown or J and ArrowUp or K move to the same kind of control in the next or previous row; from outside the list ArrowDown goes to the first row; Enter opens the focused task and X completes it', async () => {
  const app = await openApp({ saved: sample(), hash: '#today' });
  const { page } = app;
  await heading(page, 'Today').waitFor();
  assert.deepEqual(await titles(page), ['Call dentist', 'Plan trip']);

  // Across a section heading; at either end the keys go no further.
  await page.locator('#main').focus();
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(page), 'main', 'ArrowUp from outside the list is not a shortcut');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'Edit “Call dentist”');
  await page.keyboard.press('j');
  assert.equal(await focused(page), 'Edit “Plan trip”');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'Edit “Plan trip”');
  await page.keyboard.press('k');
  assert.equal(await focused(page), 'Edit “Call dentist”');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(page), 'Edit “Call dentist”');

  await page.keyboard.press('1');
  await heading(page, 'All tasks').waitFor();
  await page.getByRole('link', { name: /^Upcoming/ }).focus();
  await page.keyboard.press('j');
  assert.equal(await focused(page), 'Edit “Buy milk”', 'from the navigation, J goes to the first row');

  // Checkbox to checkbox; from the handle to the title button.
  await box(page, 'Buy milk').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+J');
  assert.equal(await focused(page), 'Complete “Plan trip”');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(page), 'Complete “Call dentist”');
  await handle(page, 'Call dentist').focus();
  await page.keyboard.press('k');
  assert.equal(await focused(page), 'Edit “Buy milk”');

  // Enter opens the task from its checkbox and from its handle; on the title button it is the button's own click.
  for (const control of [box(page, 'Plan trip'), handle(page, 'Plan trip'), edit(page, 'Plan trip')]) {
    await control.focus();
    await page.keyboard.press('Enter');
    await editor(page).waitFor();
    assert.equal(await focused(page), 'edit-title');
    await page.keyboard.press('Escape');
    assert.equal(await focused(page), 'Edit “Plan trip”', 'closing returns focus to the row’s title button');
  }
  assert.equal(await box(page, 'Plan trip').isChecked(), false, 'Enter on the checkbox did not tick it');

  // X completes the focused task from any of its controls, and un-completes it; Space on the checkbox is the box's own.
  await page.keyboard.press('x');
  await eventually(() => box(page, 'Plan trip').isChecked(), true);
  assert.deepEqual(await toastText(page), ['Completed “Plan trip”']);
  await page.keyboard.press('Shift+X');
  await eventually(() => toastText(page), ['Marked “Plan trip” as not done']);
  await box(page, 'Plan trip').focus();
  await page.keyboard.press('Space');
  await eventually(() => toastText(page), ['Completed “Plan trip”']);
  await page.keyboard.press('x');
  await eventually(() => box(page, 'Plan trip').isChecked(), false);
  await page.clock.fastForward(1000);
  assert.deepEqual(await titles(page), START);
  assert.equal(await focused(page), 'Complete “Plan trip”');
  await app.close();
});

test('Delete or Backspace deletes the focused task and focus lands on the next row; it never fires from a field, the editor, a menu, a popover or a dialog', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();

  await box(page, 'Call dentist').focus();
  await page.keyboard.press('Delete');
  await eventually(() => titles(page), ['Buy milk', 'Plan trip', 'File taxes', 'Oat milk for Sam']);
  assert.deepEqual(await toastText(page), ['Deleted “Call dentist”']);
  assert.equal(await focused(page), 'Complete “Plan trip”', 'the next row, the same control');
  await edit(page, 'Oat milk for Sam').focus();
  await page.keyboard.press('Backspace');
  await eventually(() => titles(page), ['Buy milk', 'Plan trip', 'File taxes']);
  assert.equal(await focused(page), 'Edit “File taxes”', 'the last row went: the one before');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await eventually(() => titles(page), START);

  // Not while typing: the add-task field, the search field, the editor's fields.
  await field(page).fill('abc');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Delete');
  assert.equal(await field(page).inputValue(), 'ab');
  await field(page).fill('');
  await search(page).fill('milk');
  await page.keyboard.press('Backspace');
  assert.equal(await search(page).inputValue(), 'mil');
  await search(page).fill('');
  await heading(page, 'All tasks').waitFor();

  // Not anywhere inside the editor, its buttons included; nor in its calendar or its menu.
  await edit(page, 'Buy milk').click();
  await page.keyboard.press('Backspace');
  assert.equal(await editor(page).getByRole('textbox', { name: 'Title' }).inputValue(), 'Buy mil');
  await page.keyboard.type('k');
  for (const name of ['Done', 'Due date: No due date', 'List: No list']) {
    await editor(page).getByRole('button', { name }).focus();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('x');
  }
  await editor(page).getByRole('button', { name: 'Due date: No due date' }).click();
  await page.getByRole('dialog', { name: 'Due date' }).waitFor();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(await editor(page).count(), 0);

  // Not in a menu or in the help dialog, opened from a row.
  await box(page, 'Plan trip').focus();
  await page.keyboard.press('?');
  await help(page).waitFor();
  for (const key of ['Delete', 'Backspace', 'x', 'n', '4']) await page.keyboard.press(key);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Sort: My order' }).click();
  await page.getByRole('menu', { name: 'Sort' }).waitFor();
  for (const key of ['Delete', 'Backspace']) await page.keyboard.press(key);
  await page.keyboard.press('Escape');

  assert.deepEqual(await titles(page), START, 'nothing was deleted or completed');
  assert.equal(await heading(page, 'All tasks').count(), 1);
  await app.close();
});

test('Escape closes what is open, innermost first: a menu or popover, then the editor, then the lists panel, then a search', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  const state = async () => [await page.getByRole('menu').count(), await editor(page).count(), await heading(page, 'Search').count()];

  // A menu inside the editor inside the results of a search.
  await search(page).fill('milk');
  await heading(page, 'Search').waitFor();
  await edit(page, 'Oat milk for Sam').click();
  await editor(page).getByRole('button', { name: 'List: No list' }).click();
  await page.getByRole('menu', { name: 'List' }).waitFor();
  assert.deepEqual(await state(), [1, 1, 1]);
  await page.keyboard.press('Escape');
  await eventually(state, [0, 1, 1], { message: 'first the menu' });
  // With focus outside the editor, in the search field itself: still the editor first.
  await search(page).focus();
  await page.keyboard.press('Escape');
  await eventually(state, [0, 0, 1], { message: 'then the editor' });
  assert.equal(await search(page).inputValue(), 'milk');
  await page.keyboard.press('Escape');
  await eventually(state, [0, 0, 0], { message: 'then the search' });
  await heading(page, 'All tasks').waitFor();
  assert.equal(await search(page).inputValue(), '');
  // Nothing is left to close: the key is the browser's again, and nothing breaks.
  await page.keyboard.press('Escape');
  assert.equal(await heading(page, 'All tasks').count(), 1);
  await app.close();

  // On a small screen: a list's menu, then the lists panel, then the search.
  const phone = await openApp({ saved: sample(), viewport: { width: 390, height: 844 } });
  const panelOpen = () => phone.page.evaluate(() => document.getElementById('nav').hasAttribute('data-lists-open'));
  const small = async () => [await phone.page.getByRole('menu').count(), await panelOpen(), await heading(phone.page, 'Search').count()];
  await search(phone.page).fill('milk');
  await heading(phone.page, 'Search').waitFor();
  await phone.page.getByRole('button', { name: 'Lists' }).click();
  await phone.page.getByRole('button', { name: 'List options for “Home”' }).click();
  await phone.page.getByRole('menu', { name: 'List options' }).waitFor();
  await phone.page.keyboard.press('Escape');
  await eventually(small, [0, true, 1]);
  await phone.page.keyboard.press('Escape');
  await eventually(small, [0, false, 1]);
  assert.equal(await focused(phone.page), 'lists-button');
  await phone.page.keyboard.press('Escape');
  await eventually(small, [0, false, 0]);
  assert.equal(await focused(phone.page), 'lists-button');
  await phone.close();
});

test('? and the Keyboard shortcuts button open the help dialog, which lists every key; Close and Escape close it and focus returns to where it was', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  const button = page.getByRole('button', { name: 'Keyboard shortcuts', exact: true });
  assert.equal(await button.isVisible(), true);

  await box(page, 'Plan trip').focus();
  await page.keyboard.press('?');
  await help(page).waitFor();
  assert.equal(await help(page).evaluate((dialog) => dialog.matches(':modal')), true);
  assert.deepEqual(await help(page).getByRole('rowheader').allTextContents(), [
    'New task', 'Search', 'Go to All tasks, Today, Upcoming, Completed', 'Next task, previous task', 'Open task', 'Complete task',
    'Delete task', 'Move task up, move task down', 'Undo', 'Keyboard shortcuts', 'Close or go back',
  ]);
  assert.equal(await help(page).getByText('Down arrow').count(), 2, 'the arrow glyphs carry their names');
  await page.keyboard.press('Escape');
  await help(page).waitFor({ state: 'hidden' });
  assert.equal(await focused(page), 'Complete “Plan trip”');

  await button.click();
  await help(page).waitFor();
  await help(page).getByRole('button', { name: 'Close' }).click();
  await help(page).waitFor({ state: 'hidden' });
  assert.equal(await focused(page), 'shortcuts-button');
  await app.close();

  // On a phone there is no "?" to press: the button is in the lists panel, and the dialog fits the window.
  const phone = await openApp({ viewport: { width: 390, height: 844 }, touch: true });
  await phone.page.getByRole('button', { name: 'Edit “Press ? to see the keyboard shortcuts”' }).waitFor();
  await phone.page.getByRole('button', { name: 'Lists' }).tap();
  await phone.page.getByRole('button', { name: 'Keyboard shortcuts', exact: true }).tap();
  await help(phone.page).waitFor();
  const fits = await help(phone.page).evaluate((dialog) => {
    const area = dialog.getBoundingClientRect();
    return area.left >= 0 && area.top >= 0 && area.right <= window.innerWidth && area.bottom <= window.innerHeight && dialog.scrollWidth <= dialog.clientWidth;
  });
  assert.equal(fits, true);
  await help(phone.page).getByRole('button', { name: 'Close' }).tap();
  await help(phone.page).waitFor({ state: 'hidden' });
  assert.equal(await focused(phone.page), 'shortcuts-button');
  await phone.close();
});

test('letter shortcuts also work on keyboard layouts without Latin letters: when the key typed is not a Latin letter, the physical key decides', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();

  // Persian: J types ت, K types ن, X types ط, N types د, 1 types ۱.
  await box(page, 'Buy milk').focus();
  await typeAs(page, 'ت', 'KeyJ');
  assert.equal(await focused(page), 'Complete “Call dentist”');
  await typeAs(page, 'ن', 'KeyK');
  assert.equal(await focused(page), 'Complete “Buy milk”');
  await typeAs(page, 'ط', 'KeyX');
  await eventually(() => toastText(page), ['Completed “Buy milk”']);
  // Cyrillic: Ctrl and the key that types я is Ctrl+Z.
  await typeAs(page, 'я', 'KeyZ', { ctrlKey: true });
  await eventually(() => box(page, 'Buy milk').isChecked(), false);
  await typeAs(page, '۴', 'Digit4');
  await heading(page, 'Completed').waitFor();
  await typeAs(page, 'د', 'KeyN');
  await heading(page, 'All tasks').waitFor();
  assert.equal(await focused(page), 'new-task');

  // A layout that types another Latin letter or sign on that key goes by what it types:
  // AZERTY has A where QWERTY has Q, Dvorak has ";" where QWERTY has Z and B where it has N.
  await box(page, 'Buy milk').focus();
  await box(page, 'Buy milk').check();
  await typeAs(page, ';', 'KeyZ', { ctrlKey: true });
  await typeAs(page, 'b', 'KeyN');
  await typeAs(page, 'q', 'KeyX');
  assert.equal(await box(page, 'Buy milk').isChecked(), true, 'nothing was undone or toggled');
  assert.equal(await focused(page), 'Complete “Buy milk”');
  // The question mark of Persian and Arabic layouts opens the help.
  await typeAs(page, '؟', 'Slash', { shiftKey: true });
  await help(page).waitFor();
  await page.keyboard.press('Escape');
  await app.close();
});

test('no shortcut fires while the person types in a field, and none takes a key from a native control: Space on a button, Enter on a link, arrows in a radio group or a menu, Ctrl+Z in a field', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  const keys = 'nxjk1234/?';

  await field(page).focus();
  await page.keyboard.type(keys);
  assert.equal(await field(page).inputValue(), keys);
  await page.keyboard.press('Control+z');
  await field(page).fill('');

  await page.getByRole('button', { name: 'New list' }).click();
  await page.keyboard.type(keys);
  assert.equal(await page.getByRole('textbox', { name: 'List name' }).inputValue(), keys);
  await page.keyboard.press('Escape');

  await edit(page, 'Plan trip').click();
  await page.keyboard.type(keys);
  await editor(page).getByRole('textbox', { name: 'Notes' }).focus();
  await page.keyboard.type(keys);
  // Arrows in the priority radio group choose a priority, and Space on a button presses it.
  await editor(page).getByRole('radio', { name: 'None' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  assert.equal(await editor(page).getByRole('radio', { name: 'Medium' }).isChecked(), true);
  await editor(page).getByRole('button', { name: 'Done' }).focus();
  await page.keyboard.press('Space');
  await eventually(() => editor(page).count(), 0);
  await eventually(async () => {
    const { trip } = await stored(page);
    return [trip.title, trip.notes, trip.priority, trip.done];
  }, [`Plan trip${keys}`, keys, 2, false]);

  // Arrows in a menu move between its items, not between rows; Enter on a link follows it.
  await page.getByRole('button', { name: 'Sort: My order' }).focus();
  await page.keyboard.press('Space');
  await page.getByRole('menu', { name: 'Sort' }).waitFor();
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'BUTTON');
  assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'Due date');
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: /^Today/ }).focus();
  await page.keyboard.press('Enter');
  await heading(page, 'Today').waitFor();

  assert.equal(await page.getByRole('link', { name: /^Home/ }).count(), 1, 'no list was made of the keys');
  assert.equal(await search(page).inputValue(), '');
  assert.deepEqual(await toastText(page), [], 'nothing was completed, deleted or undone');
  await app.close();
});

test('a key pressed at once after a digit acts on the view the digit showed, not on the rows of the view that is leaving', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  await edit(page, 'Buy milk').focus();
  /** Two keys with nothing in between: no frame is drawn before the second arrives. */
  const press = (...keys) =>
    page.evaluate((pressed) => {
      for (const key of pressed) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }, keys);

  // Today holds Call dentist (overdue) and Plan trip. From a row of All tasks that is not in it, J has no row to start from.
  await press('2', 'j');
  await heading(page, 'Today').waitFor();
  assert.deepEqual(await titles(page), ['Call dentist', 'Plan trip']);
  assert.equal(await focused(page), 'Edit “Call dentist”', 'J went to the first row of Today');

  // X completes a row of the new view, never one that was only still drawn.
  await press('4', 'j', 'x');
  await heading(page, 'Completed').waitFor();
  await eventually(() => toastText(page), ['Marked “Book flights” as not done']);
  assert.equal((await stored(page)).dentist.done ?? false, false);

  await app.close();
});
