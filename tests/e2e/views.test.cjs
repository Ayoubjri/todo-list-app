// Moving around and reading the list: routing, navigation, the header, rows, sections, empty
// states, Show more, and the small-screen layout of the navigation.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, eventually } = require('../support/harness.cjs');

before(setup);
after(teardown);

const AT_8 = Date.parse('2026-03-12T08:00:00Z');
const MARCH_1 = Date.parse('2026-03-01T15:00:00Z');

/** Eight tasks and two lists that between them reach every view, section and part of a row. Today is Thursday 12 March 2026. */
function sample() {
  return savedWith(
    {
      milk: { title: 'Buy milk', order: 1 },
      invoice: { title: 'Send invoice', due: '2026-03-10', priority: 3, listId: 'work', notes: 'Net 30', order: 2 },
      dentist: { title: 'Call dentist', due: '2026-03-12', priority: 1, order: 3 },
      trip: { title: 'Plan trip', due: '2026-03-13', listId: 'home', order: 4 },
      passport: { title: 'Renew passport', due: '2026-03-16', priority: 2, order: 5 },
      taxes: { title: 'File taxes', due: '2026-04-20', order: 6 },
      flights: { title: 'Book flights', done: true, doneAt: AT_8, order: 7 },
      chore: { title: 'Old chore', done: true, doneAt: MARCH_1, due: '2026-02-20', order: 8 },
    },
    { work: { name: 'Work', color: 'blue', order: 1 }, home: { name: 'Home', color: 'green', order: 2 } },
  );
}

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const hash = (page) => page.evaluate(() => location.hash);
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.innerText.replace(/\s+/g, ' ').trim();
  });
/** Every row and section heading in the list, top to bottom, as lines of visible text. */
const lines = (page) =>
  page
    .getByRole('list', { name: 'Tasks' })
    .locator(':scope > li')
    .evaluateAll((items) => items.map((item) => item.innerText.replace(/\s+/g, ' ').trim()));
const current = (page) =>
  page.locator('#nav [aria-current]').evaluateAll((links) => links.map((link) => `${link.getAttribute('href')} ${link.getAttribute('aria-current')}`));

test('the hash names the view; an unknown hash and a list that no longer exists fall back to All tasks', async () => {
  const app = await openApp({ saved: sample(), hash: '#today' });
  const { page } = app;
  await heading(page, 'Today').waitFor();
  assert.deepEqual(await current(page), ['#today page']);

  for (const [name, title] of [['upcoming', 'Upcoming'], ['completed', 'Completed'], ['list-work', 'Work'], ['all', 'All tasks']]) {
    await page.evaluate((to) => {
      location.hash = to;
    }, name);
    await heading(page, title).waitFor();
    assert.deepEqual(await current(page), [`#${name} page`]);
  }

  await page.evaluate(() => {
    location.hash = 'today';
  });
  await heading(page, 'Today').waitFor();
  await page.evaluate(() => {
    location.hash = 'no-such-view';
  });
  await heading(page, 'All tasks').waitFor();

  await page.evaluate(() => {
    location.hash = 'list-gone';
  });
  await eventually(() => hash(page), '#all');
  await heading(page, 'All tasks').waitFor();
  assert.deepEqual(await current(page), ['#all page']);

  await app.close();
});

test('navigation items are real links, the back button works, and the last view is remembered', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  assert.equal(await hash(page), '', 'the first visit leaves the address alone');

  await page.getByRole('link', { name: /^Today/ }).click();
  await heading(page, 'Today').waitFor();
  assert.equal(await hash(page), '#today');
  await page.getByRole('link', { name: /^Work/ }).click();
  await heading(page, 'Work').waitFor();
  assert.equal(await hash(page), '#list-work');

  await page.goBack();
  await heading(page, 'Today').waitFor();
  await page.goBack();
  await heading(page, 'All tasks').waitFor();
  await page.goForward();
  await page.goForward();
  await heading(page, 'Work').waitFor();

  // A later visit with no hash starts where the last one ended.
  await page.goto(app.url.split('#')[0]);
  await heading(page, 'Work').waitFor();
  assert.equal(await hash(page), '#list-work');

  await app.close();
});

test('navigation shows the four views with their open counts and the lists with colour, name and count', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();

  const links = await page.locator('#nav a').evaluateAll((all) =>
    all.map((link) => [link.getAttribute('href'), link.innerText.replace(/\s+/g, ' ').trim(), link.closest('li').dataset.color ?? null]),
  );
  assert.deepEqual(links, [
    ['#all', 'All tasks 6 open', null],
    ['#today', 'Today 2 open', null],
    ['#upcoming', 'Upcoming 3 open', null],
    ['#completed', 'Completed', null],
    ['#list-work', 'Work 1 open', 'blue'],
    ['#list-home', 'Home 1 open', 'green'],
  ]);
  assert.deepEqual(await current(page), ['#all page']);
  assert.equal(await page.getByRole('list', { name: 'Lists' }).getByRole('link').first().locator('[dir="auto"]').textContent(), 'Work');

  await app.close();
});

test('the header shows the title, the date and today’s progress; Completed shows its count instead', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  const head = () =>
    page.evaluate(() => {
      const main = document.getElementById('main');
      const slot = (name) => main.querySelector(`[data-slot="${name}"]`);
      const visible = (el) => (el.hidden ? null : el.textContent);
      const rule = slot('dayrule');
      return {
        title: slot('title').textContent,
        date: slot('date').textContent,
        datetime: slot('date').getAttribute('datetime'),
        completed: visible(slot('completed-count')),
        progress: visible(slot('progress')),
        measured: rule.hasAttribute('data-measured'),
        p: rule.style.getPropertyValue('--p'),
        divisions: [...slot('divisions').children].map((division) => division.hasAttribute('data-done')),
        measureHidden: slot('divisions').closest('[aria-hidden="true"]') !== null,
      };
    });
  const withProgress = {
    date: 'Thursday, March 12',
    datetime: '2026-03-12',
    completed: null,
    progress: '1 of 3 done today',
    measured: true,
    p: String(1 / 3),
    divisions: [true, false, false],
    measureHidden: true,
  };

  await heading(page, 'All tasks').waitFor();
  assert.deepEqual(await head(), { title: 'All tasks', ...withProgress });
  for (const [link, title] of [[/^Today/, 'Today'], [/^Upcoming/, 'Upcoming'], [/^Home/, 'Home']]) {
    await page.getByRole('link', { name: link }).click();
    await heading(page, title).waitFor();
    assert.deepEqual(await head(), { title, ...withProgress });
  }

  await page.getByRole('link', { name: /^Completed/ }).click();
  await heading(page, 'Completed').waitFor();
  assert.deepEqual(await head(), {
    title: 'Completed',
    date: '',
    datetime: null,
    completed: '2 completed',
    progress: null,
    measured: false,
    p: '0',
    divisions: [],
    measureHidden: true,
  });
  assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1, 'one h1');
  await app.close();

  const idle = await openApp({ saved: savedWith({ a: { title: 'Buy milk' } }) });
  await idle.page.getByText('Nothing due today').waitFor();
  assert.equal(await idle.page.locator('[data-slot="dayrule"]').getAttribute('data-measured'), null);
  await idle.close();
});

test('a row shows its checkbox, title button, due date, priority, list and notes mark; Completed shows the completion date', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();

  assert.deepEqual(await lines(page), [
    'Buy milk',
    'Send invoice Has notes Work High priority Overdue Tue, Mar 10',
    'Call dentist Low priority Today',
    'Plan trip Home Tomorrow',
    'Renew passport Medium priority Monday',
    'File taxes Apr 20',
  ]);

  const row = page.getByRole('listitem').filter({ hasText: 'Send invoice' });
  const box = page.getByRole('checkbox', { name: 'Complete “Send invoice”' });
  assert.equal(await box.isChecked(), false);
  assert.equal(await box.getAttribute('id'), 'task-done-invoice', 'ids in the template are stems');
  const title = page.getByRole('button', { name: 'Edit “Send invoice”' });
  assert.equal((await title.innerText()).trim(), 'Send invoice', 'the visible text is the title (and the notes mark)');
  assert.equal(await title.locator('[dir="auto"]').count(), 1);
  assert.deepEqual(
    await row.evaluate((li) => ({
      tone: li.querySelector('[data-slot="due"]').dataset.tone,
      datetime: li.querySelector('time').getAttribute('datetime'),
      priority: li.querySelector('[data-slot="priority"]').dataset.priority,
      color: li.querySelector('[data-slot="list"]').dataset.color,
    })),
    { tone: 'overdue', datetime: '2026-03-10', priority: '3', color: 'blue' },
  );
  const tones = await page.locator('#tasks [data-slot="due"]:not([hidden])').evaluateAll((all) => all.map((due) => due.dataset.tone));
  assert.deepEqual(tones, ['overdue', 'today', 'soon', 'soon', 'later']);

  // In its own list a task does not repeat the list's name.
  await page.getByRole('link', { name: /^Work/ }).click();
  await heading(page, 'Work').waitFor();
  assert.deepEqual(await lines(page), ['Send invoice Has notes High priority Overdue Tue, Mar 10']);

  // Completed: most recent first, ticked, with the day each was completed where the due date stands.
  await page.getByRole('link', { name: /^Completed/ }).click();
  await heading(page, 'Completed').waitFor();
  assert.deepEqual(await lines(page), ['Book flights Today', 'Old chore Sun, Mar 1']);
  assert.equal(await page.getByRole('checkbox', { name: 'Complete “Old chore”' }).isChecked(), true);
  assert.equal(await page.locator('#tasks [data-done]').count(), 2);
  assert.deepEqual(
    await page.locator('#tasks [data-slot="due"]').evaluateAll((all) => all.map((due) => due.dataset.tone)),
    ['later', 'later'],
    'a completion date is never drawn as overdue',
  );

  await app.close();
});

test('Today shows Overdue and Today sections, Upcoming groups by day under headings that carry the full date, and a row does not repeat its heading', async () => {
  const app = await openApp({ saved: sample(), hash: '#today' });
  const { page } = app;
  await heading(page, 'Today').waitFor();
  assert.deepEqual(await lines(page), [
    'Overdue',
    'Send invoice Has notes Work High priority Overdue Tue, Mar 10',
    'Today Thursday, March 12',
    'Call dentist Low priority',
  ]);

  // With nothing left for today the Today heading stays, over nothing; Overdue would go if it were empty.
  await page.getByRole('checkbox', { name: 'Complete “Call dentist”' }).check();
  await page.clock.fastForward(900);
  await eventually(() => lines(page), [
    'Overdue',
    'Send invoice Has notes Work High priority Overdue Tue, Mar 10',
    'Today Thursday, March 12',
  ]);
  await page.getByRole('checkbox', { name: 'Complete “Send invoice”' }).check();
  await page.clock.fastForward(900);
  await eventually(() => lines(page), []);
  await page.getByText('Nothing due today.').waitFor();
  // Focus went to the add-task field with the last row, where Ctrl+Z belongs to the field: the toast's button it is.
  await page.getByRole('button', { name: 'Undo' }).click();
  await eventually(() => lines(page), [
    'Overdue',
    'Send invoice Has notes Work High priority Overdue Tue, Mar 10',
    'Today Thursday, March 12',
  ]);

  await page.getByRole('link', { name: /^Upcoming/ }).click();
  await heading(page, 'Upcoming').waitFor();
  assert.deepEqual(await lines(page), [
    'Tomorrow Friday, March 13',
    'Plan trip Home',
    'Monday Monday, March 16',
    'Renew passport Medium priority',
    'Apr 20 Monday, April 20',
    'File taxes',
  ]);
  assert.equal(await page.getByRole('heading', { level: 2 }).count(), 3, 'sections are headings');
  assert.equal(await page.locator('#tasks [data-slot="due"]:not([hidden])').count(), 0, 'no row of Upcoming shows a due date');

  // The same rows say their day wherever no heading says it for them.
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await heading(page, 'All tasks').waitFor();
  assert.deepEqual((await lines(page)).slice(-3), ['Plan trip Home Tomorrow', 'Renew passport Medium priority Monday', 'File taxes Apr 20']);

  await app.close();
});

test('each view has its own empty state', async () => {
  const app = await openApp({ saved: savedWith({}, { work: { name: 'Work' } }) });
  const { page } = app;
  const empty = () =>
    page.locator('[data-slot="empty"] p:not([hidden])').evaluateAll((all) => all.map((line) => line.textContent));

  await heading(page, 'All tasks').waitFor();
  await eventually(empty, ['No tasks yet.', 'Add your first one above.']);
  for (const [link, title, text] of [
    [/^Today/, 'Today', ['Nothing due today.']],
    [/^Upcoming/, 'Upcoming', ['Nothing scheduled.', 'Give a task a due date and it appears here.']],
    [/^Completed/, 'Completed', ['No completed tasks yet.']],
    [/^Work/, 'Work', ['No tasks in this list.']],
  ]) {
    await page.getByRole('link', { name: link }).click();
    await heading(page, title).waitFor();
    await eventually(empty, text);
  }
  await app.close();

  const filled = await openApp({ saved: sample() });
  await filled.page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).waitFor();
  assert.equal(await filled.page.locator('[data-slot="empty"]').textContent(), '');
  await filled.close();
});

test('more than 200 rows: the first 200 show, and Show more adds 200 at a time', async () => {
  const tasks = {};
  for (let i = 1; i <= 450; i += 1) tasks[`t${i}`] = { title: `Task ${i}`, order: i };
  const app = await openApp({ saved: savedWith(tasks) });
  const { page } = app;
  const rows = page.getByRole('checkbox');
  const more = page.getByRole('button', { name: 'Show more' });

  await eventually(() => rows.count(), 200);
  await more.focus();
  await page.keyboard.press('Enter');
  await eventually(() => rows.count(), 400);
  assert.equal(await focused(page), 'Edit “Task 201”', 'focus goes to the first row that was added');
  await more.click();
  await eventually(() => rows.count(), 450);
  assert.equal(await more.count(), 0);
  assert.equal(await focused(page), 'Edit “Task 401”');

  // Another view starts again from 200.
  await page.getByRole('link', { name: /^Completed/ }).click();
  await heading(page, 'Completed').waitFor();
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await eventually(() => rows.count(), 200);

  await app.close();
});

test('Skip to tasks is the first control, shows only with focus, and moves focus to the add-task field, or to the main region where there is none', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  const skip = page.getByRole('button', { name: 'Skip to tasks' });
  await heading(page, 'All tasks').waitFor();

  assert.equal(await skip.evaluate((button) => getComputedStyle(button).opacity), '0');
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'skip');
  assert.equal(await skip.evaluate((button) => getComputedStyle(button).opacity), '1');
  await page.keyboard.press('Enter');
  assert.equal(await focused(page), 'new-task');
  assert.equal(await hash(page), '', 'a button, so the address is left alone');
  for (const stop of ['pick-due', 'pick-priority', 'pick-list']) {
    await page.keyboard.press('Tab');
    assert.equal(await focused(page), stop, 'the field’s own pick buttons come first');
  }
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'Complete “Buy milk”', 'the next Tab is in the list');

  // Completed has no add-task field.
  await page.getByRole('link', { name: /^Completed/ }).click();
  await heading(page, 'Completed').waitFor();
  assert.equal(await page.getByRole('form', { name: 'New task' }).count(), 0);
  await skip.focus();
  await page.keyboard.press('Enter');
  assert.equal(await focused(page), 'main');

  await app.close();
});

test('a change of view is announced with the number of tasks in it', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  assert.equal(await announced(page), '', 'nothing is announced at load');

  await page.getByRole('link', { name: /^Today/ }).click();
  await eventually(() => announced(page), 'Today, 2 tasks');
  await page.getByRole('link', { name: /^Home/ }).click();
  await eventually(() => announced(page), 'Home, 1 task');
  await page.goBack();
  await eventually(() => announced(page), 'Today, 2 tasks');
  assert.equal(await focused(page), 'Home 1 open', 'the link that was followed keeps focus');

  await app.close();
});

test('titles, notes and list names are shown as text, never as markup', async () => {
  const hostile = '<img src=x onerror="document.body.dataset.pwned=1"><b>bold</b>';
  const app = await openApp({
    saved: savedWith({ a: { title: hostile, listId: 'l', notes: hostile, due: '2026-03-12' } }, { l: { name: hostile.slice(0, 40) } }),
  });
  const { page } = app;
  await page.getByRole('checkbox', { name: `Complete “${hostile}”` }).waitFor();
  assert.equal((await page.getByRole('button', { name: `Edit “${hostile}”` }).innerText()).trim(), hostile);
  assert.equal(await page.locator('#nav img, #nav b, #main img, #main b').count(), 0);
  await page.getByRole('link', { name: hostile.slice(0, 40) }).click();
  await heading(page, hostile.slice(0, 40)).waitFor();
  assert.equal(await page.locator('#main img, #main b').count(), 0);
  assert.equal(await page.evaluate(() => document.body.dataset.pwned), undefined);
  await app.close();
});

test('controls whose behaviour is not built yet stay out of sight (shorten this list as each one is wired)', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).waitFor();
  await page.getByRole('link', { name: /^Work/ }).hover();
  await page.getByRole('textbox', { name: 'Add a task' }).focus();
  await page.getByRole('button', { name: 'Add task' }).waitFor();

  const notWired = [
    page.getByRole('search'),
    page.getByRole('button', { name: 'New list' }),
    page.getByRole('button', { name: 'List options for “Work”' }),
    page.getByRole('button', { name: /^Sort/ }),
    page.getByRole('button', { name: 'Keyboard shortcuts' }),
    page.getByRole('button', { name: /^Reorder/ }),
  ];
  for (const control of notWired) assert.equal(await control.count(), 0, `${control} is out of sight`);
  await page.getByRole('link', { name: /^Completed/ }).click();
  await heading(page, 'Completed').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Delete completed tasks' }).count(), 0);

  await app.close();
});

test('below 900px the Lists button opens the lists panel, and Escape, a tap outside or choosing a list closes it', async () => {
  const app = await openApp({ saved: sample(), viewport: { width: 390, height: 844 } });
  const { page } = app;
  const lists = page.getByRole('button', { name: 'Lists' });
  const panel = page.locator('#lists-panel');
  const state = () =>
    page.evaluate(() => ({
      expanded: document.getElementById('lists-button').getAttribute('aria-expanded'),
      panelInert: document.getElementById('lists-panel').inert,
      mainInert: document.getElementById('main').inert,
      skipInert: document.getElementById('skip').inert,
    }));
  const closed = { expanded: 'false', panelInert: true, mainInert: false, skipInert: false };
  const open = { expanded: 'true', panelInert: false, mainInert: true, skipInert: true };

  await heading(page, 'All tasks').waitFor();
  assert.equal(await lists.getAttribute('aria-controls'), 'lists-panel');
  assert.deepEqual(await state(), closed);
  assert.equal(await panel.isVisible(), false);
  assert.equal(await page.getByRole('link', { name: /^Today/ }).isVisible(), true, 'the four views are the index bar');

  // Opening moves focus to the panel's first control; Escape closes it and gives focus back.
  // A toast that is showing must not lie over the panel.
  await page.getByRole('checkbox', { name: 'Complete “Buy milk”' }).check();
  await lists.click();
  await eventually(state, open);
  assert.equal(await panel.isVisible(), true);
  assert.equal(await focused(page), 'Work 1 open');
  assert.equal(await page.getByText('Saved in this browser').isVisible(), true, 'the status line is in the panel');
  const onTop = await page.evaluate(() => {
    const box = document.querySelector('[data-slot="status"]').getBoundingClientRect();
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return document.getElementById('lists-panel').contains(top);
  });
  assert.equal(onTop, true, 'nothing covers the panel');
  await page.keyboard.press('Escape');
  await eventually(state, closed);
  assert.equal(await focused(page), 'lists-button');

  // A tap outside the panel.
  await page.keyboard.press('Enter');
  await eventually(state, open);
  await page.mouse.click(195, 200);
  await eventually(state, closed);
  assert.equal(await focused(page), 'lists-button');
  await heading(page, 'All tasks').waitFor();

  // Choosing a list, which also marks the Lists button as where you are.
  await lists.click();
  await page.getByRole('link', { name: /^Home/ }).click();
  await heading(page, 'Home').waitFor();
  await eventually(state, closed);
  assert.equal(await focused(page), 'lists-button');
  assert.equal(await lists.getAttribute('data-current'), '');
  await eventually(() => panel.isVisible(), false);

  // Choosing a view from the index bar while the panel is open closes it too.
  await lists.click();
  await eventually(state, open);
  await page.getByRole('link', { name: /^Today/ }).click();
  await heading(page, 'Today').waitFor();
  await eventually(state, closed);
  assert.equal(await lists.getAttribute('data-current'), null);

  // Widening the window puts everything back in the sidebar, never inert.
  await lists.click();
  await eventually(state, open);
  await page.setViewportSize({ width: 1100, height: 800 });
  await eventually(state, { expanded: 'false', panelInert: false, mainInert: false, skipInert: false });
  assert.equal(await lists.isVisible(), false);
  assert.equal(await page.getByRole('link', { name: /^Home/ }).isVisible(), true);

  await app.close();
});

test('the layout holds from 320px up without horizontal scrolling', async () => {
  const long = 'A title long enough to wrap across several lines on a narrow screen without ever being cut short '.repeat(2).trim();
  const saved = sample();
  saved.tasks.long = { title: long, due: '2026-03-12', priority: 3, listId: 'work', order: 0 };
  const app = await openApp({ saved, viewport: { width: 320, height: 640 } });
  const { page } = app;
  await page.getByRole('checkbox', { name: `Complete “${long}”` }).waitFor();

  for (const width of [320, 390, 899, 900, 1440]) {
    await page.setViewportSize({ width, height: 700 });
    const overflow = await page.evaluate(() => {
      const main = document.getElementById('main');
      return [document.documentElement.scrollWidth - window.innerWidth, main.scrollWidth - main.clientWidth];
    });
    assert.deepEqual(overflow, [0, 0], `no sideways scrolling at ${width}px`);
  }
  assert.equal(await page.getByRole('button', { name: `Edit “${long}”` }).innerText(), long, 'nothing is truncated');

  await app.close();
});
