// popover.js on the widgets page: where a popover is placed, the keys of a menu, how it closes and
// where focus goes afterwards. The calendar has its own file.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('../support/harness.cjs');
const { openWidgets, logOf, focusedName, boxOf, listenerCount } = require('../support/widgets/page.cjs');

before(setup);
after(teardown);

const button = (page, name) => page.getByRole('button', { name, exact: true });
const item = (page, name) => page.getByRole('menuitemradio', { name, exact: true });
const lastLog = async (page) => (await logOf(page)).at(-1);
const count = (lines, line) => lines.filter((entry) => entry === line).length;

test('a popover opens under its anchor, 8px inside the window, and above the anchor when there is no room below', async () => {
  const app = await openWidgets();
  const { page } = app;
  const menu = page.getByRole('menu');
  const window = { width: 1280, height: 800 };

  // In the open: under the anchor, in line with its left edge.
  await button(page, 'Sort').click();
  let anchor = await boxOf(button(page, 'Sort'));
  let box = await boxOf(menu);
  assert.deepEqual([box.x, box.y], [anchor.x, anchor.bottom + 4]);
  assert.equal(await button(page, 'Sort').getAttribute('aria-expanded'), 'true');
  assert.equal(await button(page, 'Sort').getAttribute('aria-haspopup'), 'menu');

  // The anchor touches the left edge: the layer keeps its margin.
  await button(page, 'Due date').click();
  box = await boxOf(page.getByRole('dialog', { name: 'Due date' }));
  anchor = await boxOf(button(page, 'Due date'));
  assert.deepEqual([box.x, box.y], [8, anchor.bottom + 4]);
  assert.equal(await button(page, 'Due date').getAttribute('aria-haspopup'), 'dialog');
  assert.equal(await button(page, 'Sort').getAttribute('aria-expanded'), 'false', 'opening one closes the other');

  // The right edge.
  await button(page, 'Options').click();
  box = await boxOf(menu);
  anchor = await boxOf(button(page, 'Options'));
  assert.deepEqual([box.right, box.y], [window.width - 8, anchor.bottom + 4]);

  // The bottom corners: above the anchor.
  await button(page, 'List').click();
  box = await boxOf(menu);
  anchor = await boxOf(button(page, 'List'));
  assert.deepEqual([box.x, box.bottom], [8, anchor.y - 4]);
  await button(page, 'Due date, end').click();
  box = await boxOf(page.getByRole('dialog', { name: 'Due date' }));
  anchor = await boxOf(button(page, 'Due date, end'));
  assert.deepEqual([box.right, box.bottom], [window.width - 8, anchor.y - 4]);

  // It follows the anchor when the window changes size.
  await page.setViewportSize({ width: 900, height: 600 });
  await page.waitForFunction(() => {
    const layer = document.querySelector('[role="dialog"]').getBoundingClientRect();
    const end = document.getElementById('w-due-end').getBoundingClientRect();
    return Math.round(layer.right) === 892 && Math.round(layer.bottom) === Math.round(end.top) - 4;
  });
  await app.close();
});

test('on a narrow window a menu spans the width with 16px gutters and the calendar stays inside it', async () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    const app = await openWidgets({ viewport });
    const { page } = app;
    await button(page, 'Options').click();
    let box = await boxOf(page.getByRole('menu'));
    assert.deepEqual([box.x, box.right], [16, viewport.width - 16], `menu at ${viewport.width}`);

    for (const name of ['Due date', 'Due date, end']) {
      await button(page, name).click();
      box = await boxOf(page.getByRole('dialog', { name: 'Due date' }));
      assert.ok(box.x >= 16 && box.right <= viewport.width - 16, `${name} at ${viewport.width}: ${box.x} to ${box.right}`);
      assert.ok(box.y >= 8 && box.bottom <= viewport.height - 8, `${name} at ${viewport.width}: ${box.y} to ${box.bottom}`);
    }
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(sideways, 0, 'nothing sticks out sideways');
    await page.keyboard.press('Escape');
    await app.close();
  }
});

test('a popover follows its anchor when a box around it scrolls, and closes when the anchor leaves the view', async () => {
  const app = await openWidgets();
  const { page } = app;
  const menu = page.getByRole('menu', { name: 'Priority' });

  await button(page, 'Priority').click();
  const before = await boxOf(menu);
  await page.locator('#w-strip').evaluate((strip) => { strip.scrollTop = 12; });
  await page.waitForFunction((y) => Math.round(document.querySelector('[role="menu"]').getBoundingClientRect().top) === y, before.y - 12);

  await page.locator('#w-strip').evaluate((strip) => { strip.scrollTop = 160; });
  await menu.waitFor({ state: 'detached' });
  assert.equal(await lastLog(page), 'priority closed: scroll, open: false');
  assert.equal(await focusedName(page), 'Priority', 'focus is not left on nothing');
  assert.equal(await page.locator('#w-strip').evaluate((strip) => strip.scrollTop), 160, 'and taking it did not scroll the anchor back');
  await app.close();
});

test('menu keys: focus starts on the checked item, or on the first command of a menu that mixes commands with the colour row; arrows, Home, End and letters move it; Enter and Space choose; Tab closes', async () => {
  const app = await openWidgets();
  const { page } = app;

  await button(page, 'Sort').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.getByRole('menu', { name: 'Sort' }).count(), 1);
  assert.equal(await item(page, 'My order').getAttribute('aria-checked'), 'true');
  assert.equal(await item(page, 'Due date').getAttribute('aria-checked'), 'false');
  assert.equal(await focusedName(page), 'My order');

  const moves = [
    ['ArrowDown', 'Due date'], ['ArrowDown', 'Priority'], ['ArrowDown', 'My order'], ['ArrowUp', 'Priority'],
    ['Home', 'My order'], ['End', 'Priority'], ['d', 'Due date'], ['m', 'My order'], ['p', 'Priority'], ['z', 'Priority'],
  ];
  for (const [key, expected] of moves) {
    await page.keyboard.press(key);
    assert.equal(await focusedName(page), expected, `after ${key}`);
  }

  // Enter chooses, closes and gives focus back; the same key press must not open the menu again.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  assert.deepEqual((await logOf(page)).slice(-2), ['sort closed: select, open: false', 'sort: due']);
  assert.equal(await focusedName(page), 'Sort');
  assert.equal(await page.getByRole('menu').count(), 0);
  assert.equal(await button(page, 'Sort').getAttribute('aria-expanded'), 'false');

  // Space opens it from the anchor and chooses inside it.
  await page.keyboard.press('Space');
  assert.equal(await focusedName(page), 'Due date', 'the choice is now the checked item');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  assert.equal(await lastLog(page), 'sort: priority');
  assert.equal(await page.getByRole('menu').count(), 0);
  assert.equal(count(await logOf(page), 'click: w-sort'), 2, 'opened twice, never by the key that chose');

  // A mixed menu starts on its first command, not on the checked colour. The colour row is one
  // stop, entered at the chosen colour; Left and Right move along it; a disabled item is skipped.
  await button(page, 'Options').click();
  assert.equal(await page.getByRole('menuitem', { name: 'Archive list' }).isDisabled(), true);
  assert.equal(await page.getByRole('separator').count(), 1);
  assert.equal(await focusedName(page), 'Rename');
  const mixed = [
    ['ArrowDown', 'Teal'], ['ArrowRight', 'Blue'], ['ArrowRight', 'Purple'], ['ArrowRight', 'Gray'], ['ArrowLeft', 'Purple'],
    ['ArrowUp', 'Rename'], ['ArrowUp', 'Delete list'], ['ArrowUp', 'Teal'], ['ArrowDown', 'Delete list'],
    ['ArrowDown', 'Rename'], ['End', 'Delete list'], ['a', 'Delete list'], ['o', 'Orange'],
  ];
  for (const [key, expected] of mixed) {
    await page.keyboard.press(key);
    assert.equal(await focusedName(page), expected, `after ${key}`);
  }
  await page.keyboard.press('Enter');
  assert.equal(await lastLog(page), 'options: colour orange');

  await button(page, 'Options').click();
  assert.equal(await page.getByRole('menuitemradio', { name: 'Orange' }).getAttribute('aria-checked'), 'true');
  await page.keyboard.press('Tab');
  assert.equal(await lastLog(page), 'options closed: tab, open: false');
  assert.equal(await focusedName(page), 'Options');
  await app.close();
});

test('closing: each reason is reported, and focus returns to the anchor except after a press elsewhere', async () => {
  const app = await openWidgets();
  const { page } = app;
  const menu = page.getByRole('menu');

  // Escape: closes, returns focus, and goes no further (the page has a shortcut on Escape).
  await button(page, 'Sort').click();
  await page.keyboard.press('Escape');
  assert.equal(await lastLog(page), 'sort closed: escape, open: false');
  assert.equal(await focusedName(page), 'Sort');
  assert.equal(count(await logOf(page), 'escape reached the page'), 0);

  // A press outside closes it and still does what it was aimed at; focus stays where the person put it.
  await button(page, 'Sort').click();
  await page.getByRole('checkbox', { name: 'Checkbox' }).click();
  assert.equal(await lastLog(page), 'sort closed: outside, open: false');
  assert.equal(await page.getByRole('checkbox', { name: 'Checkbox' }).isChecked(), true);
  assert.equal(await focusedName(page), 'Checkbox');
  assert.equal(await menu.count(), 0);

  // A press on the anchor closes it and does not open it again; the next one opens it.
  await button(page, 'Sort').click();
  await button(page, 'Sort').click();
  assert.equal(await menu.count(), 0);
  assert.equal(await lastLog(page), 'sort closed: outside, open: false');
  assert.equal(await focusedName(page), 'Sort');
  await button(page, 'Sort').click();
  assert.equal(await menu.count(), 1);

  // Choosing with the pointer.
  await item(page, 'Due date').click();
  assert.deepEqual((await logOf(page)).slice(-2), ['sort closed: select, open: false', 'sort: due']);
  assert.equal(await focusedName(page), 'Sort');

  // A plain popover is a dialog that takes focus and keeps Tab inside itself.
  await button(page, 'Note').click();
  assert.equal(await page.getByRole('dialog', { name: 'Note' }).count(), 1);
  assert.equal(await focusedName(page), 'Close note');
  for (const [key, expected] of [['Tab', 'Switch to sort'], ['Tab', 'Close note'], ['Shift+Tab', 'Switch to sort']]) {
    await page.keyboard.press(key);
    assert.equal(await focusedName(page), expected, `after ${key}`);
  }

  // Opening another replaces it.
  await page.keyboard.press('Enter');
  assert.equal(await page.getByRole('dialog', { name: 'Note' }).count(), 0);
  assert.equal(await menu.count(), 1);
  assert.equal(count(await logOf(page), 'note closed: replaced, open: false'), 1);
  assert.equal(await button(page, 'Note').getAttribute('aria-expanded'), 'false');
  assert.equal(await button(page, 'Sort').getAttribute('aria-expanded'), 'true');
  assert.equal(await focusedName(page), 'Due date');
  await page.keyboard.press('Escape');

  // Closed by the page itself: focus was inside, so it goes to the anchor instead of nowhere.
  await button(page, 'Note').click();
  await button(page, 'Close note').click();
  assert.equal(await lastLog(page), 'note closed: api, open: false');
  assert.equal(await focusedName(page), 'Note');
  await app.close();
});

test('an item can swap the menu for a text field: Enter submits what was typed, Escape goes back to the menu', async () => {
  const app = await openWidgets();
  const { page } = app;
  const field = page.getByRole('textbox', { name: 'List name' });

  await button(page, 'List').click();
  assert.equal(await focusedName(page), 'Work');
  await page.keyboard.press('End');
  assert.equal(await focusedName(page), 'New list…');
  await page.keyboard.press('Enter');
  assert.equal(await focusedName(page), 'List name');
  assert.equal(await page.getByRole('menuitemradio').count(), 0, 'the items make way for the field');
  assert.equal(await page.getByRole('menu').count(), 0, 'and it is no longer a menu');

  await page.keyboard.press('Escape');
  assert.equal(await focusedName(page), 'New list…', 'Escape goes back, the popover stays open');
  assert.equal(await page.getByRole('menuitemradio').count(), 4);

  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  assert.equal(await focusedName(page), 'New list…', 'Enter with nothing typed goes back too');

  await page.keyboard.press('Space');
  await page.keyboard.type('Weekend jobs');
  assert.equal(await field.inputValue(), 'Weekend jobs', 'letters and spaces are typed, not taken as menu keys');
  await page.keyboard.press('Enter');
  assert.deepEqual((await logOf(page)).slice(-2), ['list closed: select, open: false', 'list: new “Weekend jobs”']);
  assert.equal(await focusedName(page), 'List');

  await button(page, 'List').click();
  assert.equal(await focusedName(page), 'Weekend jobs');
  await page.keyboard.press('Escape');
  await app.close();
});

test('closing a popover removes every listener it added', async () => {
  const app = await openWidgets();
  const { page } = app;
  const baseline = await listenerCount(page);

  await button(page, 'Sort').click();
  assert.ok((await listenerCount(page)) > baseline, 'the count sees an open popover');
  await page.keyboard.press('Escape');
  await button(page, 'Due date').click();
  await page.keyboard.press('PageDown');
  await page.getByRole('checkbox', { name: 'Checkbox' }).click();
  await button(page, 'Options').click();
  await button(page, 'Options').click();
  await button(page, 'List').click();
  await page.getByRole('menuitem', { name: 'New list…' }).click();
  await page.keyboard.press('Tab');
  await button(page, 'Note').click();
  await button(page, 'Switch to sort').click();
  await item(page, 'Priority').click();

  assert.equal(await page.getByRole('menu').count(), 0);
  assert.equal(await listenerCount(page), baseline);
  await app.close();
});
