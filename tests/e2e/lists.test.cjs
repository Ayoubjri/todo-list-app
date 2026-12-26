// Managing lists from the navigation: New list, each list's options menu (rename, colour,
// delete with undo), the same inside the lists panel of small screens, long names, and what
// is disabled while the store accepts no changes.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually, STORAGE_KEY } = require('../support/harness.cjs');

before(setup);
after(teardown);

const AT_8 = Date.parse('2026-03-12T08:00:00Z');
const TASKS = {
  milk: { title: 'Buy milk', order: 1 },
  invoice: { title: 'Send invoice', listId: 'work', order: 2 },
  passport: { title: 'Renew passport', listId: 'work', order: 3 },
  trip: { title: 'Plan trip', listId: 'home', order: 4 },
  flights: { title: 'Book flights', listId: 'work', done: true, doneAt: AT_8, order: 5 },
};
const LISTS = { work: { name: 'Work', color: 'blue', order: 1 }, home: { name: 'Home', color: 'green', order: 2 } };
/** Four open tasks, one completed, and two lists. Today is Thursday 12 March 2026. */
const sample = () => savedWith(TASKS, LISTS);

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const link = (page, name) => page.getByRole('link', { name: new RegExp(`^${name}`) });
const options = (page, name) => button(page, `List options for “${name}”`);
const nameField = (page) => page.getByRole('textbox', { name: 'List name' });
const hash = (page) => page.evaluate(() => location.hash);
const toastText = (page) => page.locator('[data-slot="toasts"] [data-slot="text"]').allTextContents();
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.innerText.replace(/\s+/g, ' ').trim();
  });
/** The lists of the navigation, top to bottom: [name, colour]. */
const lists = (page) =>
  page.locator('[data-slot="lists"] > li').evaluateAll((rows) => rows.map((row) => [row.querySelector('[data-slot="name"]').textContent, row.dataset.color]));
/** Every row of the task list with the list its tag names: `Send invoice | Work`. */
const rows = (page) =>
  page.locator('#tasks > li[data-task-id]:not([data-leaving])').evaluateAll((all) =>
    all.map((row) => {
      const tag = row.querySelector('[data-slot="list"]');
      return `${row.querySelector('[data-slot="title"]').textContent} | ${tag.hidden ? '' : tag.textContent.trim()}`;
    }),
  );
/** Whether anything that shows reaches past the window's edges, or the page scrolls sideways. */
const overflows = (page) =>
  page.evaluate(() => {
    const outside = [...document.querySelectorAll('#nav *, #main *, [data-slot="layer"] *')].filter((element) => {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || element.closest('.vh') || getComputedStyle(element).visibility === 'hidden') return false;
      return box.left < -0.5 || box.right > window.innerWidth + 0.5;
    });
    const sideways = document.documentElement.scrollWidth > window.innerWidth || document.getElementById('main').scrollWidth > document.getElementById('main').clientWidth;
    return { outside: outside.map((element) => element.className || element.tagName), sideways };
  });

test('New list turns into a field in place: Enter or leaving it with a name creates the list in the next colour not in use and opens it; Escape or an empty name cancels', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await link(page, 'Work').waitFor();

  await button(page, 'New list').click();
  await nameField(page).waitFor();
  assert.equal(await focused(page), 'List name');
  assert.equal(await nameField(page).getAttribute('maxlength'), '40');
  assert.equal(await button(page, 'New list').count(), 0, 'the field stands in for the button');

  // Escape cancels, and so does an empty name; focus returns to the button.
  await page.keyboard.type('Nothing');
  await page.keyboard.press('Escape');
  await button(page, 'New list').waitFor();
  assert.equal(await nameField(page).count(), 0);
  assert.equal(await focused(page), 'new-list');
  await page.keyboard.press('Enter');
  await nameField(page).waitFor();
  await page.keyboard.type('   ');
  await page.keyboard.press('Enter');
  await button(page, 'New list').waitFor();
  assert.equal(await focused(page), 'new-list');
  assert.deepEqual(await lists(page), [['Work', 'blue'], ['Home', 'green']]);

  // Enter creates the list, in the first colour no list has yet, and opens it.
  await page.keyboard.press('Enter');
  await nameField(page).waitFor();
  await page.keyboard.type('Errands');
  await page.keyboard.press('Enter');
  await heading(page, 'Errands').waitFor();
  assert.deepEqual(await lists(page), [['Work', 'blue'], ['Home', 'green'], ['Errands', 'gray']]);
  assert.equal(await nameField(page).count(), 0);
  assert.equal(await link(page, 'Errands').getAttribute('aria-current'), 'page');
  assert.equal(await focused(page), 'Errands 0 open', 'focus goes to the new list in the navigation');
  const errandsId = (await hash(page)).replace('#list-', '');
  await eventually(async () => {
    const list = (await stored(page)).lists[errandsId];
    return list && [list.name, list.color];
  }, ['Errands', 'gray']);

  // A name that an existing list has, however it is written, just opens that list.
  await button(page, 'New list').click();
  await nameField(page).fill('WORK');
  await page.keyboard.press('Enter');
  await heading(page, 'Work').waitFor();
  assert.equal(await hash(page), '#list-work');
  assert.equal((await lists(page)).length, 3);

  // Leaving the field with a name in it creates the list too; focus stays where the person put it.
  await button(page, 'New list').click();
  await nameField(page).fill('Garden');
  await page.getByRole('textbox', { name: 'Add a task' }).click();
  await heading(page, 'Garden').waitFor();
  assert.deepEqual(await lists(page), [['Work', 'blue'], ['Home', 'green'], ['Errands', 'gray'], ['Garden', 'red']]);
  assert.equal(await focused(page), 'new-task');
  // Leaving it empty creates nothing.
  await button(page, 'New list').click();
  await nameField(page).waitFor();
  await page.getByRole('textbox', { name: 'Add a task' }).click();
  await button(page, 'New list').waitFor();
  assert.equal((await lists(page)).length, 4);

  await app.close();
});

test('a list’s options menu holds Rename, a radio group of the eight colours and Delete list, and starts on Rename; choosing a colour recolours the list', async () => {
  const app = await openApp({ saved: sample() });
  const { page } = app;
  await link(page, 'Work').waitFor();

  await options(page, 'Work').focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'List options' });
  await menu.waitFor();
  assert.equal(await options(page, 'Work').getAttribute('aria-expanded'), 'true');
  assert.equal(await focused(page), 'Rename', 'not on the checked colour');
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents().then((all) => all.map((text) => text.trim())), ['Rename', 'Delete list']);
  assert.deepEqual(
    await menu.getByRole('menuitemradio').evaluateAll((all) => all.map((item) => `${item.getAttribute('aria-label')}${item.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`)),
    ['Gray', 'Red', 'Orange', 'Yellow', 'Green', 'Teal', 'Blue ✓', 'Purple'],
  );
  assert.equal(await menu.getByRole('group', { name: 'Colour' }).count(), 1);

  // Down to the colour row, along it, and Enter.
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'Blue');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await eventually(() => lists(page), [['Work', 'purple'], ['Home', 'green']]);
  assert.equal(await page.getByRole('menu').count(), 0);
  assert.equal(await focused(page), 'List options for “Work”');
  await eventually(async () => (await stored(page)).lists.work.color, 'purple');
  assert.equal(await page.locator('#tasks > li[data-task-id="invoice"] [data-slot="list"]').getAttribute('data-color'), 'purple', 'the tag on its tasks follows');

  // With the pointer; Escape closes the menu and changes nothing.
  await options(page, 'Home').click();
  await menu.getByRole('menuitemradio', { name: 'Teal' }).click();
  await eventually(() => lists(page), [['Work', 'purple'], ['Home', 'teal']]);
  await options(page, 'Home').click();
  assert.equal(await menu.getByRole('menuitemradio', { name: 'Teal' }).getAttribute('aria-checked'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('menu').count(), 0);
  assert.equal(await focused(page), 'List options for “Home”');
  assert.deepEqual(await lists(page), [['Work', 'purple'], ['Home', 'teal']]);

  await app.close();
});

test('Rename edits the name in place: Enter or leaving the field saves, Escape cancels, an empty name keeps the old one; the new name shows on rows, in the header, on the add-task field’s chip and in the menus', async () => {
  const app = await openApp({ saved: sample(), hash: '#list-work' });
  const { page } = app;
  await heading(page, 'Work').waitFor();
  const rename = async () => {
    await options(page, await page.locator('[data-slot="lists"] > li').first().locator('[data-slot="name"]').textContent()).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await nameField(page).waitFor();
  };

  await rename();
  assert.equal(await focused(page), 'List name');
  assert.equal(await nameField(page).inputValue(), 'Work');
  assert.equal(await page.evaluate(() => window.getSelection().toString()), 'Work', 'the old name is selected, ready to be typed over');
  assert.equal(await link(page, 'Work').isVisible(), false, 'the field stands in for the row');
  await page.keyboard.type('Office');
  await page.keyboard.press('Enter');
  await heading(page, 'Office').waitFor();
  assert.deepEqual(await lists(page), [['Office', 'blue'], ['Home', 'green']]);
  assert.equal(await nameField(page).count(), 0);
  assert.equal(await focused(page), 'List options for “Office”');
  assert.equal(await hash(page), '#list-work', 'the same list under a new name');
  await eventually(async () => (await stored(page)).lists.work.name, 'Office');
  assert.equal(await page.locator('#composer [data-kind="list"] [data-slot="label"]').textContent(), 'Office', 'the chip of the add-task field');

  // On every row that carries the tag, and in the menus.
  await link(page, 'All tasks').click();
  await heading(page, 'All tasks').waitFor();
  assert.deepEqual(await rows(page), ['Buy milk | ', 'Send invoice | Office', 'Renew passport | Office', 'Plan trip | Home']);
  await page.getByRole('textbox', { name: 'Add a task' }).focus();
  await button(page, 'List').click();
  assert.deepEqual(await page.getByRole('menuitemradio').allTextContents().then((all) => all.map((text) => text.trim())), ['No list', 'Office', 'Home']);
  await page.keyboard.press('Escape');

  // Escape cancels; an empty name keeps the old one.
  await rename();
  await page.keyboard.type('Never');
  await page.keyboard.press('Escape');
  await link(page, 'Office').waitFor();
  assert.equal(await nameField(page).count(), 0);
  assert.equal(await focused(page), 'List options for “Office”');
  await rename();
  await nameField(page).fill('  ');
  await page.keyboard.press('Enter');
  await link(page, 'Office').waitFor();
  assert.equal((await stored(page)).lists.work.name, 'Office');

  // Leaving the field saves.
  await rename();
  await nameField(page).fill('Studio');
  await heading(page, 'All tasks').click();
  await link(page, 'Studio').waitFor();
  assert.deepEqual(await rows(page), ['Buy milk | ', 'Send invoice | Studio', 'Renew passport | Studio', 'Plan trip | Home']);

  await app.close();
});

test('Delete list keeps its tasks and falls back to All tasks when that list was open; Undo gives the list back with its colour and position, on the tasks that had it and still have none', async () => {
  const app = await openApp({ saved: sample(), hash: '#list-work' });
  const { page } = app;
  await heading(page, 'Work').waitFor();

  await options(page, 'Work').click();
  await page.getByRole('menuitem', { name: 'Delete list' }).click();
  await heading(page, 'All tasks').waitFor();
  assert.equal(await hash(page), '#all');
  assert.deepEqual(await toastText(page), ['Deleted list “Work”']);
  assert.equal(await button(page, 'Undo').isVisible(), true);
  assert.deepEqual(await lists(page), [['Home', 'green']]);
  assert.deepEqual(await rows(page), ['Buy milk | ', 'Send invoice | ', 'Renew passport | ', 'Plan trip | Home'], 'its tasks are kept, without a list');
  assert.equal(await focused(page), 'List options for “Home”', 'focus moves to the next list');
  await eventually(async () => {
    const saved = await stored(page);
    return [Object.keys(saved.lists), saved.tasks.invoice.listId, saved.tasks.flights.listId];
  }, [['home'], null, null]);

  // One of its tasks gets another list in the meantime: the undo leaves that one alone.
  await page.getByRole('button', { name: 'Edit “Renew passport”' }).click();
  await button(page, 'List: No list').click();
  await page.getByRole('menuitemradio', { name: 'Home' }).click();
  await button(page, 'Done').click();
  await eventually(() => rows(page), ['Buy milk | ', 'Send invoice | ', 'Renew passport | Home', 'Plan trip | Home']);

  await button(page, 'Undo').click();
  await eventually(() => lists(page), [['Work', 'blue'], ['Home', 'green']]);
  assert.equal(await announced(page), 'Undone');
  assert.equal(await focused(page), 'List options for “Work”');
  assert.deepEqual(await rows(page), ['Buy milk | ', 'Send invoice | Work', 'Renew passport | Home', 'Plan trip | Home']);
  await eventually(async () => {
    const saved = await stored(page);
    const { work } = saved.lists;
    return [work && [work.name, work.color, work.order], saved.tasks.invoice.listId, saved.tasks.passport.listId, saved.tasks.flights.listId];
  }, [['Work', 'blue', 1], 'work', 'home', 'work']);
  assert.equal(await heading(page, 'All tasks').count(), 1, 'the view stays where it is');

  // A list that is not open: the view stays, and Ctrl+Z brings it back as well.
  await options(page, 'Home').click();
  await page.getByRole('menuitem', { name: 'Delete list' }).click();
  await eventually(() => lists(page), [['Work', 'blue']]);
  assert.deepEqual(await toastText(page), ['Deleted list “Home”']);
  assert.equal(await focused(page), 'List options for “Work”', 'the last list: focus moves to the one before');
  await page.keyboard.press('Control+z');
  await eventually(() => lists(page), [['Work', 'blue'], ['Home', 'green']]);
  assert.deepEqual(await rows(page), ['Buy milk | ', 'Send invoice | Work', 'Renew passport | Home', 'Plan trip | Home']);

  await app.close();
});

test('below 900px New list, the options menu, renaming and deleting all work inside the lists panel', async () => {
  const app = await openApp({ saved: sample(), viewport: { width: 390, height: 844 } });
  const { page } = app;
  const panelOpen = () => page.evaluate(() => document.getElementById('nav').hasAttribute('data-lists-open'));
  await heading(page, 'All tasks').waitFor();
  await button(page, 'Lists').click();
  await eventually(panelOpen, true);

  // The menu floats outside the navigation, and can be used all the same.
  await options(page, 'Work').click();
  const menu = page.getByRole('menu', { name: 'List options' });
  await menu.waitFor();
  assert.deepEqual(await page.evaluate(() => [document.getElementById('main').inert, document.querySelector('[data-slot="layer"]').inert]), [true, false]);
  assert.equal(await focused(page), 'Rename');
  await menu.getByRole('menuitemradio', { name: 'Teal' }).click();
  await eventually(() => lists(page), [['Work', 'teal'], ['Home', 'green']]);
  assert.equal(await panelOpen(), true, 'the panel stays open');
  assert.equal(await focused(page), 'List options for “Work”');

  // Rename, in the panel.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await nameField(page).waitFor();
  await page.keyboard.type('Office');
  await page.keyboard.press('Enter');
  await eventually(() => lists(page), [['Office', 'teal'], ['Home', 'green']]);
  assert.equal(await panelOpen(), true);
  assert.equal(await focused(page), 'List options for “Office”');
  // Escape in the name field cancels the name and leaves the panel open.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await nameField(page).waitFor();
  await page.keyboard.press('Escape');
  await options(page, 'Office').waitFor();
  assert.equal(await panelOpen(), true);
  assert.equal(await focused(page), 'List options for “Office”');

  // Deleting a list that is not open: the panel stays, focus stays inside it.
  await options(page, 'Home').click();
  await menu.getByRole('menuitem', { name: 'Delete list' }).click();
  await eventually(() => lists(page), [['Office', 'teal']]);
  assert.equal(await panelOpen(), true);
  assert.equal(await focused(page), 'List options for “Office”');

  // New list creates the list and opens it, which closes the panel as choosing a list does.
  await button(page, 'New list').click();
  await nameField(page).fill('Errands');
  await page.keyboard.press('Enter');
  await heading(page, 'Errands').waitFor();
  await eventually(panelOpen, false);
  assert.equal(await focused(page), 'lists-button');

  // Deleting the list that is open falls back to All tasks and closes the panel.
  await button(page, 'Lists').click();
  await options(page, 'Errands').click();
  await menu.getByRole('menuitem', { name: 'Delete list' }).click();
  await heading(page, 'All tasks').waitFor();
  await eventually(panelOpen, false);
  assert.equal(await focused(page), 'lists-button');
  assert.deepEqual(await toastText(page), ['Deleted list “Errands”']);

  await app.close();
});

test('while the lists panel is open on a small screen the toast lies above it and stays usable: a list deleted in the panel is undone with a tap on Undo', async () => {
  const app = await openApp({ saved: sample(), viewport: { width: 390, height: 844 }, touch: true });
  const { page } = app;
  const panelOpen = () => page.evaluate(() => document.getElementById('nav').hasAttribute('data-lists-open'));
  await heading(page, 'All tasks').waitFor();
  await button(page, 'Lists').tap();
  await eventually(panelOpen, true);
  await options(page, 'Home').tap();
  await page.getByRole('menu', { name: 'List options' }).getByRole('menuitem', { name: 'Delete list' }).tap();
  await eventually(() => lists(page), [['Work', 'blue']]);
  assert.deepEqual(await toastText(page), ['Deleted list “Home”']);
  assert.equal(await panelOpen(), true);

  // Nothing lies over the toast, the toast lies over nothing of the panel, and it is not shut away.
  const undo = button(page, 'Undo');
  const layout = () =>
    page.evaluate(() => {
      const toasts = document.querySelector('[data-slot="toasts"]');
      const action = toasts.querySelector('[data-action="undo"]').getBoundingClientRect();
      const top = document.elementFromPoint(action.left + action.width / 2, action.top + action.height / 2);
      const panel = document.getElementById('lists-panel').getBoundingClientRect();
      return {
        onTop: top?.closest('[data-action]')?.dataset.action,
        inert: toasts.inert,
        mainInert: document.getElementById('main').inert,
        panelEndsAboveToast: Math.round(panel.bottom) <= Math.round(toasts.getBoundingClientRect().top),
        undoHeight: action.height,
      };
    });
  await eventually(layout, { onTop: 'undo', inert: false, mainInert: true, panelEndsAboveToast: true, undoHeight: 44 });
  assert.equal(await page.getByText('Saved in this browser').isVisible(), true, 'the status line still shows above it');

  await undo.tap();
  await eventually(() => lists(page), [['Work', 'blue'], ['Home', 'green']]);
  assert.deepEqual(await rows(page), ['Buy milk | ', 'Send invoice | Work', 'Renew passport | Work', 'Plan trip | Home']);
  assert.equal(await panelOpen(), true, 'the panel stays open');
  assert.equal(await focused(page), 'List options for “Home”', 'focus goes to what came back, inside the panel');
  assert.equal(await undo.count(), 0);
  // With the toast gone the panel reaches down to the index bar again.
  await eventually(
    () => page.evaluate(() => Math.round(document.getElementById('lists-panel').getBoundingClientRect().bottom) === Math.round(document.getElementById('lists-button').getBoundingClientRect().top)),
    true,
  );
  await app.close();
});

test('a list name of 40 characters and right-to-left names fit the sidebar, the lists panel, the row tags and the menus at 390px and at 320px', async () => {
  const long = 'Quarterly planning and budgeting reviews';
  const unbroken = 'Supercalifragilisticexpialidocious-lists';
  const rtl = 'کارهای خانه و خرید هفتگی';
  assert.equal(long.length, 40);
  const saved = savedWith(
    {
      a: { title: 'Send invoice', listId: 'long', due: '2026-03-10', priority: 3, order: 1 },
      b: { title: 'خرید نان', listId: 'rtl', order: 2 },
      c: { title: 'Plan trip', listId: 'unbroken', due: '2026-03-13', priority: 1, order: 3 },
    },
    { long: { name: long, color: 'blue', order: 1 }, rtl: { name: rtl, color: 'green', order: 2 }, unbroken: { name: unbroken, color: 'red', order: 3 } },
  );

  const wide = await openApp({ saved });
  await link(wide.page, long).waitFor();
  await options(wide.page, long).click();
  await wide.page.getByRole('menu').waitFor();
  assert.deepEqual(await overflows(wide.page), { outside: [], sideways: false });
  const sidebar = await wide.page.evaluate(() => {
    const nav = document.getElementById('nav');
    return [nav.scrollWidth, nav.clientWidth, [...nav.querySelectorAll('[data-slot="name"]')].every((name) => name.getBoundingClientRect().right <= nav.getBoundingClientRect().right)];
  });
  assert.deepEqual(sidebar, [sidebar[1], sidebar[1], true], 'the sidebar does not scroll sideways');
  assert.equal(await wide.page.locator('[data-slot="lists"] > li').nth(1).locator('[data-slot="name"]').getAttribute('dir'), 'auto');
  await wide.close();

  for (const width of [390, 320]) {
    const app = await openApp({ saved, viewport: { width, height: 700 }, touch: true });
    const { page } = app;
    await heading(page, 'All tasks').waitFor();
    assert.deepEqual(await overflows(page), { outside: [], sideways: false }, `row tags at ${width}px`);

    // The List menu of the add-task field.
    await page.getByRole('textbox', { name: 'Add a task' }).focus();
    await button(page, 'List').click();
    await page.getByRole('menu', { name: 'List' }).waitFor();
    assert.deepEqual(await overflows(page), { outside: [], sideways: false }, `the List menu at ${width}px`);
    await page.keyboard.press('Escape');

    // The panel, the options menu over it, and the rename field.
    await button(page, 'Lists').click();
    await options(page, long).waitFor();
    assert.deepEqual(await overflows(page), { outside: [], sideways: false }, `the lists panel at ${width}px`);
    await options(page, unbroken).click();
    await page.getByRole('menu', { name: 'List options' }).waitFor();
    assert.deepEqual(await overflows(page), { outside: [], sideways: false }, `the options menu at ${width}px`);
    const swatches = await page.getByRole('menuitemradio').evaluateAll((all) =>
      all.map((item) => {
        const box = item.getBoundingClientRect();
        return { top: Math.round(box.top), width: box.width, height: box.height };
      }),
    );
    const perRow = [...new Set(swatches.map((swatch) => swatch.top))].map((top) => swatches.filter((swatch) => swatch.top === top).length);
    assert.deepEqual(perRow, [4, 4], `the eight colours stand in two rows of four at ${width}px`);
    assert.deepEqual(swatches.filter((swatch) => swatch.width < 44 || swatch.height < 44), [], `each is a 44px target at ${width}px`);
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await nameField(page).waitFor();
    assert.deepEqual(await overflows(page), { outside: [], sideways: false }, `the name field at ${width}px`);
    await page.keyboard.press('Escape');

    // The header of the list itself.
    await link(page, long).click();
    await heading(page, long).waitFor();
    assert.deepEqual(await overflows(page), { outside: [], sideways: false }, `the list's own view at ${width}px`);
    await app.close();
  }
});

test('while the connection to the saved tasks is lost, every control that would change a list or delete tasks is disabled', async () => {
  const app = await openApp({ host: { docs: hostDocs(TASKS, LISTS) } });
  const { page } = app;
  await link(page, 'Work').waitFor();
  await button(page, 'New list').click();
  await nameField(page).fill('Half a name');

  await page.evaluate(() => window.__fake.listenerError('revoked'));
  await eventually(() => button(page, 'New list').isDisabled(), true);
  assert.equal(await nameField(page).count(), 0, 'a name that could not be saved is not asked for');
  assert.equal(await options(page, 'Work').isDisabled(), true);
  assert.equal(await options(page, 'Home').isDisabled(), true);
  assert.equal(await page.evaluate(() => document.activeElement !== document.body), true, 'focus is not lost');
  assert.deepEqual(await lists(page), [['Work', 'blue'], ['Home', 'green']]);

  // Looking is still allowed: the order of the rows, a search, another view.
  await page.getByRole('button', { name: 'Sort: My order' }).click();
  await page.getByRole('menuitemradio', { name: 'Priority' }).click();
  await page.getByRole('button', { name: 'Sort: Priority' }).waitFor();
  await page.getByRole('searchbox', { name: 'Search' }).fill('milk');
  await heading(page, 'Search').waitFor();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await link(page, 'Completed').click();
  await heading(page, 'Completed').waitFor();
  assert.equal(await button(page, 'Delete completed tasks').isDisabled(), true);

  await app.close();
});
