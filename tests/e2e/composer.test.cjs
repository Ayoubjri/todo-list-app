// The add-task field: shorthand chips while typing, context defaults, removing a chip, adding
// with Enter and with the button, hints, the states of the field, and what typing costs with
// a thousand tasks.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

/** Three open tasks and two lists. Today is Thursday 12 March 2026. */
function sample() {
  return savedWith(
    {
      milk: { title: 'Buy milk', order: 1 },
      dentist: { title: 'Call dentist', due: '2026-03-12', order: 2 },
      trip: { title: 'Plan trip', due: '2026-03-13', listId: 'home', order: 3 },
    },
    { work: { name: 'Work', color: 'blue', order: 1 }, home: { name: 'Home', color: 'green', order: 2 } },
  );
}

const field = (page) => page.getByRole('textbox', { name: 'Add a task' });
const form = (page) => page.getByRole('form', { name: 'New task' });
const addButton = (page) => page.getByRole('button', { name: 'Add task' });
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.tagName;
  });
/** The chips on the field's second line, as a screen reader hears them: `Due Tomorrow`, `Priority High`, `List Work`. */
const chips = (page) =>
  form(page)
    .locator('[data-slot="chips"] > *')
    .evaluateAll((all) => all.map((chip) => chip.innerText.replace(/\s+/g, ' ').trim()));
/** Every row and section heading in the list, top to bottom, as lines of visible text; a completed row is marked with a tick. */
const lines = (page) =>
  page
    .locator('#tasks > li:not([data-leaving])')
    .evaluateAll((items) => items.map((item) => (item.hasAttribute('data-done') ? '✓ ' : '') + item.innerText.replace(/\s+/g, ' ').trim()));

test('the field is a form named New task with one single-line field named Add a task', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await field(page).waitFor();
  assert.deepEqual(
    await field(page).evaluate((input) => ({
      form: input.form.getAttribute('aria-label'),
      tag: input.tagName,
      type: input.type,
      placeholder: input.placeholder,
      dir: input.dir,
      maxLength: input.maxLength,
      enterkeyhint: input.enterKeyHint,
      autocomplete: input.autocomplete,
      disabled: input.disabled,
    })),
    { form: 'New task', tag: 'INPUT', type: 'text', placeholder: 'Add a task', dir: 'auto', maxLength: 500, enterkeyhint: 'done', autocomplete: 'off', disabled: false },
  );
  await app.close();
});

test('while the person types, each recognition is shown as a chip with its own remove button', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await field(page).click();
  assert.deepEqual(await chips(page), [], 'no context, nothing typed: no chips');

  await page.keyboard.type('Send invoice to Northwind monday');
  await eventually(() => chips(page), ['Due Monday']);
  await page.keyboard.type(' !high');
  await eventually(() => chips(page), ['Due Monday', 'Priority High']);
  await page.keyboard.type(' #wor');
  await eventually(() => chips(page), ['Due Monday', 'Priority High', 'List Work']);
  assert.deepEqual(
    await form(page)
      .locator('[data-slot="chips"] > *')
      .evaluateAll((all) => all.map((chip) => [chip.dataset.kind, chip.dataset.priority ?? null, chip.dataset.color ?? null, chip.querySelector('button').id])),
    [
      ['due', null, null, 'chip-remove-due'],
      ['priority', '3', null, 'chip-remove-priority'],
      ['list', null, 'blue', 'chip-remove-list'],
    ],
  );
  for (const name of ['Remove due date', 'Remove priority', 'Remove list']) {
    assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1, name);
  }

  // A list that does not exist yet says so; the last list typed wins.
  await page.keyboard.type(' #errands');
  await eventually(() => chips(page), ['Due Monday', 'Priority High', 'List New list “errands”']);
  assert.equal(await form(page).locator('[data-kind="list"]').getAttribute('data-color'), 'none');
  assert.equal(await field(page).inputValue(), 'Send invoice to Northwind monday !high #wor #errands', 'the text itself is left as typed');

  // Chips are derived from the text: taking the words out takes the chips away.
  await field(page).fill('Send invoice to Northwind');
  await eventually(() => chips(page), []);

  await app.close();
});

test('Enter adds the task: the field is cleared and keeps focus, the new task is at the top, and Added “…” is announced', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await field(page).click();
  await page.keyboard.type('Send invoice monday !high #work');
  await page.keyboard.press('Enter');

  await eventually(() => lines(page), [
    'Send invoice Work High priority Monday',
    'Buy milk',
    'Call dentist Today',
    'Plan trip Home Tomorrow',
  ]);
  assert.equal(await field(page).inputValue(), '');
  assert.equal(await focused(page), 'new-task');
  assert.deepEqual(await chips(page), []);
  assert.equal(await announced(page), 'Added “Send invoice”');
  assert.equal(await page.locator('[data-slot="toasts"] > *').count(), 0, 'said politely, not with a toast');
  await eventually(async () => {
    const added = Object.values((await stored(page)).tasks).find((task) => task.title === 'Send invoice');
    return added && [added.due, added.priority, added.listId, added.done, added.notes];
  }, ['2026-03-16', 3, 'work', false, '']);

  // The button does the same for touch and pointer, and gives the focus back to the field.
  await page.keyboard.type('Buy bread');
  await addButton(page).click();
  await eventually(async () => (await lines(page))[0], 'Buy bread');
  assert.equal(await focused(page), 'new-task');
  assert.equal(await field(page).inputValue(), '');

  // The second line is open (the field has focus) and closes when a row is pressed: the list
  // must not move away from under the press, so the click lands on the row it began on.
  // At the top also while another row lingers there.
  await page.getByRole('checkbox', { name: 'Complete “Buy bread”' }).check();
  await field(page).click();
  await page.keyboard.type('Water the plants');
  await page.keyboard.press('Enter');
  await eventually(async () => (await lines(page)).slice(0, 3), ['Water the plants', '✓ Buy bread', 'Send invoice Work High priority Monday']);
  await page.clock.fastForward(900);
  await eventually(async () => (await lines(page)).slice(0, 2), ['Water the plants', 'Send invoice Work High priority Monday']);
  assert.equal(await focused(page), 'new-task');

  await app.close();
});

test('a list typed as #name that does not exist yet is created first, in the next colour not in use', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await field(page).fill('Buy stamps #errands');
  await page.keyboard.press('Enter');

  await eventually(async () => (await lines(page))[0], 'Buy stamps errands');
  const link = page.getByRole('link', { name: /^errands/ });
  assert.equal((await link.innerText()).replace(/\s+/g, ' ').trim(), 'errands 1 open');
  assert.equal(await link.evaluate((a) => a.closest('li').dataset.color), 'gray');
  const added = async () => {
    const saved = await stored(page);
    const list = Object.entries(saved.lists).find(([, body]) => body.name === 'errands');
    const task = Object.values(saved.tasks).find((body) => body.title === 'Buy stamps');
    return Boolean(list && task && task.listId === list[0]);
  };
  await eventually(added, true, { message: 'the list is stored, and the task is in it' });

  // The same name again is the same list.
  await field(page).fill('Buy envelopes #Errands');
  await eventually(() => chips(page), ['List errands']);
  await page.keyboard.press('Enter');
  await eventually(async () => (await link.innerText()).replace(/\s+/g, ' ').trim(), 'errands 2 open');
  assert.equal(Object.keys((await stored(page)).lists).length, 3);

  await app.close();
});

test('context defaults show as chips: today in Today, tomorrow in Upcoming, the list in a list view; typed values win', async () => {
  const app = await openApp({ saved: sample(), hash: '#today' });
  const { page } = app;
  await heading(page, 'Today').waitFor();
  await field(page).click();
  await eventually(() => chips(page), ['Due Today']);
  await page.keyboard.type('Pay rent');
  await page.keyboard.press('Enter');
  await eventually(() => lines(page), ['Today Thursday, March 12', 'Pay rent', 'Call dentist']);
  await page.keyboard.type('Call the bank monday');
  await eventually(() => chips(page), ['Due Monday']);
  await field(page).fill('');

  await page.getByRole('link', { name: /^Upcoming/ }).click();
  await heading(page, 'Upcoming').waitFor();
  await field(page).click();
  await eventually(() => chips(page), ['Due Tomorrow']);
  await page.keyboard.type('Pack bags');
  await page.keyboard.press('Enter');
  await eventually(() => lines(page), ['Tomorrow Friday, March 13', 'Pack bags', 'Plan trip Home']);

  await page.getByRole('link', { name: /^Work/ }).click();
  await heading(page, 'Work').waitFor();
  await field(page).click();
  await eventually(() => chips(page), ['List Work']);
  assert.equal(await form(page).locator('[data-kind="list"]').getAttribute('data-color'), 'blue');
  await page.keyboard.type('Write report');
  await page.keyboard.press('Enter');
  await eventually(() => lines(page), ['Write report']);
  await page.keyboard.type('Fix the tap #home');
  await eventually(() => chips(page), ['List Home']);
  await page.keyboard.press('Enter');
  await eventually(() => announced(page), 'Added “Fix the tap”');
  assert.deepEqual(await lines(page), ['Write report'], 'it went to the list that was typed');
  assert.equal((await page.getByRole('link', { name: /^Home/ }).innerText()).replace(/\s+/g, ' ').trim(), 'Home 2 open');

  await app.close();
});

test('removing a chip means none of that: a typed word stays in the title, a default is dropped, and ignores reset after adding', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await field(page).click();
  await page.keyboard.type('Plan trip for tomorrow !high');
  await eventually(() => chips(page), ['Due Tomorrow', 'Priority High']);

  // By keyboard: the remove button is the next stop after the field, and removing returns to the field.
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'Remove due date');
  await page.keyboard.press('Enter');
  await eventually(() => chips(page), ['Priority High']);
  assert.equal(await focused(page), 'new-task');
  assert.equal(await field(page).inputValue(), 'Plan trip for tomorrow !high');
  await page.keyboard.press('Enter');
  await eventually(async () => (await lines(page))[0], 'Plan trip for tomorrow High priority');

  await page.keyboard.type('Call mom tomorrow');
  await eventually(() => chips(page), ['Due Tomorrow'], { message: 'what was set aside for the last task does not apply to the next' });
  await field(page).fill('');

  // A default: removing its chip leaves the task without one.
  await page.getByRole('link', { name: /^Today/ }).click();
  await heading(page, 'Today').waitFor();
  await field(page).click();
  await eventually(() => chips(page), ['Due Today']);
  await page.getByRole('button', { name: 'Remove due date' }).click();
  await eventually(() => chips(page), []);
  assert.equal(await focused(page), 'new-task');
  const before = await lines(page);
  await page.keyboard.type('Someday, learn the cello');
  await page.keyboard.press('Enter');
  await eventually(() => announced(page), 'Added “Someday, learn the cello”');
  assert.deepEqual(await lines(page), before, 'not due today, so not in Today');
  await eventually(async () => Object.values((await stored(page)).tasks).find((task) => task.title === 'Someday, learn the cello')?.due, null);
  await eventually(() => chips(page), ['Due Today'], { message: 'the default is back for the next task' });

  await app.close();
});

test('an empty or whitespace-only title adds nothing, and Add task is disabled while the title would be empty', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  const count = () => page.getByRole('checkbox').count();
  await field(page).click();
  assert.equal(await addButton(page).isDisabled(), true);

  for (const text of ['   ', '!high', '#work !low']) {
    await field(page).fill(text);
    await page.keyboard.press('Enter');
    assert.equal(await addButton(page).isDisabled(), true, `“${text}” leaves no title`);
    assert.equal(await field(page).inputValue(), text);
  }
  assert.equal(await count(), 3);
  assert.equal(await announced(page), '');

  // A date phrase alone is a title, not a date.
  await field(page).fill('tomorrow');
  await eventually(() => addButton(page).isDisabled(), false);
  assert.deepEqual(await chips(page), []);

  await app.close();
});

test('Enter never adds while a composition is in progress, and Escape leaves the field and keeps the text', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await field(page).fill('にほんご');
  const key = (init) =>
    field(page).evaluate((input, options) => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options })), init);

  await key({ key: 'Enter', isComposing: true });
  await key({ key: 'Enter', keyCode: 229 });
  assert.equal(await page.getByRole('checkbox').count(), 3, 'the Enter that confirms a composition adds nothing');
  assert.equal(await field(page).inputValue(), 'にほんご');
  await key({ key: 'Enter' });
  await eventually(async () => (await lines(page))[0], 'にほんご');

  await page.keyboard.type('Half a thought');
  // The button is drawn on the frame after the input; Tab below can only reach it once it is enabled.
  await eventually(() => addButton(page).isEnabled(), true);
  await page.keyboard.press('Escape');
  assert.equal(await focused(page), 'BODY', 'focus has left the field');
  assert.equal(await field(page).inputValue(), 'Half a thought');
  assert.equal(await addButton(page).isVisible(), true, 'the second line stays while the field has text');
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'pick-due', 'and Tab carries on from where the field is: its pick buttons, then Add task');

  await app.close();
});

test('the hint reads Type a date, !priority or #list while the field is empty and Enter to add while it has text; the second line shows with focus or text', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  const empty = page.getByText('Type a date, !priority or #list');
  const enter = page.getByText('Enter to add');
  await field(page).waitFor();

  assert.deepEqual([await empty.isVisible(), await enter.isVisible(), await addButton(page).isVisible()], [true, false, false]);
  await field(page).focus();
  assert.deepEqual([await empty.isVisible(), await enter.isVisible(), await addButton(page).isVisible()], [true, false, true]);
  await page.keyboard.type('Buy bread');
  assert.deepEqual([await empty.isVisible(), await enter.isVisible(), await addButton(page).isVisible()], [false, true, true]);
  assert.equal(await field(page).getAttribute('aria-describedby'), 'new-task-hint');

  await app.close();
});

test('while the store is connecting or loading the field is disabled and reads Loading your tasks…', async () => {
  const app = await openApp({ host: { useDelay: 5000, docs: hostDocs({ a: { title: 'Buy milk' } }) }, waitReady: false });
  const { page } = app;
  await page.locator('body[data-phase="connecting"]').waitFor();
  const state = () => page.locator('#new-task').evaluate((input) => [input.disabled, input.placeholder]);

  await eventually(state, [true, 'Loading your tasks…']);
  assert.equal(await page.getByRole('textbox', { name: 'Add a task' }).count(), 1, 'its name does not change');
  await page.clock.fastForward(5000);
  await page.locator('body[data-phase="ready"]').waitFor();
  await eventually(state, [false, 'Add a task']);

  await app.close();
});

test('with 1,000 tasks, typing writes nothing to the task list and adding writes one row', async () => {
  const tasks = {};
  for (let i = 1; i <= 1000; i += 1) {
    tasks[`t${i}`] = { title: `Task number ${i}`, order: i, due: i % 3 === 0 ? '2026-03-12' : null, priority: i % 4, listId: i % 5 === 0 ? 'work' : null };
  }
  const app = await openApp({ saved: savedWith(tasks, { work: { name: 'Work', color: 'teal' } }) });
  const { page } = app;
  await page.getByRole('checkbox', { name: 'Complete “Task number 1”' }).waitFor();
  await page.evaluate(() => {
    window.__writes = [];
    new MutationObserver((records) => {
      for (const record of records) {
        const element = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
        const row = element.closest('[data-task-id]');
        window.__writes.push(row ? `row ${row.querySelector('[data-slot="title"]').textContent}` : `${record.type} +${record.addedNodes.length} -${record.removedNodes.length}`);
      }
    }).observe(document.getElementById('tasks'), { childList: true, attributes: true, characterData: true, subtree: true });
  });

  await field(page).click();
  await page.keyboard.type('Order the cake for friday !high #work');
  await eventually(() => chips(page), ['Due Tomorrow', 'Priority High', 'List Work']);
  assert.deepEqual(await page.evaluate(() => window.__writes), [], 'typing does not touch the list');

  await page.keyboard.press('Enter');
  await eventually(async () => (await lines(page))[0], 'Order the cake Work High priority Tomorrow');
  assert.equal(await page.getByRole('checkbox').count(), 200);
  assert.deepEqual(
    [...new Set(await page.evaluate(() => window.__writes))].sort(),
    ['childList +0 -1', 'childList +1 -0'],
    'the new row comes in at the top, the 200th goes, and no other row is written to',
  );

  await app.close();
});

test('a reload keeps the text of the field and the chips that were removed', async () => {
  const draft = { text: 'Plan trip for tomorrow !high', picked: {}, ignore: ['due'] };
  const app = await openApp({ host: { hotData: { view: 'all', draft }, docs: hostDocs({ a: { title: 'Buy milk' } }) } });
  const { page } = app;
  await page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).waitFor();

  assert.equal(await field(page).inputValue(), 'Plan trip for tomorrow !high');
  await eventually(() => chips(page), ['Priority High']);
  assert.deepEqual((await page.evaluate(() => window.__fake.hotSnapshot())).draft, draft);

  await field(page).fill('');
  await field(page).fill('Call mom tomorrow');
  await page.getByRole('button', { name: 'Remove due date' }).click();
  await eventually(() => chips(page), []);
  assert.deepEqual((await page.evaluate(() => window.__fake.hotSnapshot())).draft, { text: 'Call mom tomorrow', picked: {}, ignore: ['due'] });

  await app.close();
});
