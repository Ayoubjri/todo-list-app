// Putting tasks in your own order: dragging a row by its handle (mouse and finger) and moving
// it with Alt+arrows, where that is allowed and where it is not, what is announced, and that
// the order is still there after a reload.
// Each test is named after the rule in docs/SPEC-ui.md that it checks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, openApp, savedWith, hostDocs, eventually } = require('../support/harness.cjs');

before(setup);
after(teardown);

const AT_8 = Date.parse('2026-03-12T08:00:00Z');
const LISTS = { work: { name: 'Work', color: 'blue', order: 1 } };

/** Five open tasks in this order, three of them in Work, and a completed one. Today is Thursday 12 March 2026. */
function tasks() {
  return {
    milk: { title: 'Buy milk', order: 1 },
    invoice: { title: 'Send invoice', listId: 'work', due: '2026-03-20', order: 2 },
    dentist: { title: 'Call dentist', due: '2026-03-12', order: 3 },
    trip: { title: 'Plan trip', listId: 'work', due: '2026-03-12', order: 4 },
    taxes: { title: 'File taxes', listId: 'work', notes: 'Receipts are in the blue folder', order: 5 },
    flights: { title: 'Book flights', done: true, doneAt: AT_8, order: 6 },
  };
}
const START = ['Buy milk', 'Send invoice', 'Call dentist', 'Plan trip', 'File taxes'];

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const row = (page, title) => page.locator('#tasks > li[data-task-id]').filter({ has: page.getByRole('checkbox', { name: `Complete “${title}”` }) });
const handle = (page, title) => page.getByRole('button', { name: `Reorder “${title}”` });
const box = (page, title) => page.getByRole('checkbox', { name: `Complete “${title}”` });
const edit = (page, title) => page.getByRole('button', { name: `Edit “${title}”` });
const editor = (page) => page.getByRole('group', { name: 'Edit task' });
const announced = (page) => page.locator('[data-slot="announcer"]').textContent();
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el.getAttribute('aria-label') || el.id || el.tagName;
  });
const titles = (page) =>
  page.locator('#tasks > li[data-task-id]:not([data-leaving])').evaluateAll((rows) => rows.map((item) => item.querySelector('[data-slot="title"]').textContent));
/** What a drag leaves behind when it has not been cleared away. */
const dragLeft = (page) =>
  page.locator('#tasks').evaluate((list) => ({
    sorting: list.hasAttribute('data-sorting'),
    dragging: list.querySelectorAll('[data-dragging]').length,
    styled: [...list.children].filter((item) => item.getAttribute('style')).length,
    selected: String(window.getSelection()),
  }));
const NOTHING_LEFT = { sorting: false, dragging: 0, styled: 0, selected: '' };

async function centreOf(locator) {
  const area = await locator.boundingBox();
  return { x: area.x + area.width / 2, y: area.y + area.height / 2 };
}

/** Press a row's handle with the mouse and carry the row to where another row lies. Returns once it is held there. */
async function carry(page, title, ontoTitle) {
  const from = await centreOf(handle(page, title));
  const onto = await centreOf(row(page, ontoTitle));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, onto.y + Math.sign(onto.y - from.y) * 3, { steps: 8 });
}

async function drag(page, title, ontoTitle) {
  await carry(page, title, ontoTitle);
  await page.mouse.up();
}

test('in My order, dragging a handle puts the row where it is dropped: in All tasks, and in a list among the tasks it shows; nothing opens, the position is announced, and the order survives a reload', async () => {
  for (const where of ['this browser', 'the account']) {
    const app = await openApp(where === 'the account' ? { host: { docs: hostDocs(tasks(), LISTS) } } : { saved: savedWith(tasks(), LISTS) });
    const { page } = app;
    await heading(page, 'All tasks').waitFor();
    assert.deepEqual(await titles(page), START);
    assert.equal(await handle(page, 'Buy milk').evaluate((grip) => getComputedStyle(grip).touchAction), 'none');

    // Down two places, past rows of other heights (a row with a list tag, one with a due date).
    await carry(page, 'Buy milk', 'Call dentist');
    assert.equal(await page.locator('#tasks').getAttribute('data-sorting'), '', 'the row is lifted');
    await page.mouse.up();
    assert.deepEqual(await titles(page), ['Send invoice', 'Call dentist', 'Buy milk', 'Plan trip', 'File taxes'], where);
    assert.equal(await announced(page), 'Moved to position 3 of 5');
    assert.equal(await editor(page).count(), 0, 'the drop is not a click on the row');
    assert.deepEqual(await dragLeft(page), NOTHING_LEFT);

    // Escape during a drag puts the row back, and closes nothing else.
    await carry(page, 'Plan trip', 'Send invoice');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.deepEqual(await titles(page), ['Send invoice', 'Call dentist', 'Buy milk', 'Plan trip', 'File taxes']);
    assert.deepEqual(await dragLeft(page), NOTHING_LEFT);

    // A list reorders within the tasks it shows; the others keep their places around them.
    await page.getByRole('link', { name: /^Work/ }).click();
    await heading(page, 'Work').waitFor();
    assert.deepEqual(await titles(page), ['Send invoice', 'Plan trip', 'File taxes']);
    await drag(page, 'File taxes', 'Send invoice');
    assert.deepEqual(await titles(page), ['File taxes', 'Send invoice', 'Plan trip']);
    assert.equal(await announced(page), 'Moved to position 1 of 3');
    await page.getByRole('link', { name: /^All tasks/ }).click();
    await heading(page, 'All tasks').waitFor();
    const reordered = ['File taxes', 'Send invoice', 'Call dentist', 'Buy milk', 'Plan trip'];
    assert.deepEqual(await titles(page), reordered);

    if (where === 'the account') await page.getByText('Saved to your account').waitFor();
    await page.reload();
    await page.locator('body[data-phase="ready"]').waitFor();
    await eventually(() => titles(page), reordered, { message: `the order is kept in ${where}` });
    await app.close();
  }
});

test('Alt+ArrowUp and Alt+ArrowDown move the focused task one place, keep focus on the same control and announce the new position', async () => {
  const app = await openApp({ saved: savedWith(tasks(), LISTS) });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();

  await box(page, 'Call dentist').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Send invoice', 'Plan trip', 'File taxes']);
  assert.equal(await focused(page), 'Complete “Call dentist”');
  assert.equal(await announced(page), 'Moved to position 2 of 5');
  await page.keyboard.press('Alt+ArrowUp');
  assert.equal(await announced(page), 'Moved to position 1 of 5');
  // At the top there is nowhere further to go.
  await page.keyboard.press('Alt+ArrowUp');
  assert.deepEqual(await titles(page), ['Call dentist', 'Buy milk', 'Send invoice', 'Plan trip', 'File taxes']);
  assert.equal(await focused(page), 'Complete “Call dentist”');

  // From the title button and from the handle, downwards.
  await edit(page, 'Plan trip').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await eventually(() => titles(page), ['Call dentist', 'Buy milk', 'Send invoice', 'File taxes', 'Plan trip']);
  assert.equal(await focused(page), 'Edit “Plan trip”');
  assert.equal(await announced(page), 'Moved to position 5 of 5');
  await handle(page, 'Buy milk').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await eventually(() => titles(page), ['Call dentist', 'Send invoice', 'Buy milk', 'File taxes', 'Plan trip']);
  assert.equal(await focused(page), 'Reorder “Buy milk”');

  // In the open editor the row moves from a button, with the editor still open; in a text field
  // the keys stay the field's own.
  await edit(page, 'File taxes').click();
  await editor(page).waitFor();
  await page.keyboard.press('Alt+ArrowUp');
  assert.deepEqual(await titles(page), ['Call dentist', 'Send invoice', 'Buy milk', 'File taxes', 'Plan trip'], 'not from the title field');
  await editor(page).getByRole('button', { name: 'Done' }).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await eventually(() => titles(page), ['Call dentist', 'Send invoice', 'File taxes', 'Buy milk', 'Plan trip']);
  assert.equal(await focused(page), 'edit-done');
  assert.equal(await editor(page).count(), 1);
  // The same words as two moves ago: the region is cleared first, so that they are said again.
  await eventually(() => announced(page), 'Moved to position 3 of 5');
  await page.keyboard.press('Escape');

  // The open row shows no handle, so it is never the row that is dragged; dragging another row
  // leaves the editor and what was typed in it as they are.
  await edit(page, 'Plan trip').click();
  await editor(page).getByRole('textbox', { name: 'Notes' }).fill('Typed and not saved yet');
  assert.equal(await handle(page, 'Plan trip').isVisible(), false);
  await drag(page, 'Buy milk', 'Call dentist');
  await eventually(() => titles(page), ['Buy milk', 'Call dentist', 'Send invoice', 'File taxes', 'Plan trip']);
  assert.equal(await editor(page).getByRole('textbox', { name: 'Notes' }).inputValue(), 'Typed and not saved yet');
  await drag(page, 'Buy milk', 'File taxes');
  await eventually(() => titles(page), ['Call dentist', 'Send invoice', 'File taxes', 'Buy milk', 'Plan trip']);
  assert.equal(await editor(page).count(), 1);
  await editor(page).getByRole('button', { name: 'Done' }).click();
  await eventually(() => editor(page).count(), 0);

  // Outside any row the keys are nobody's.
  const said = await announced(page);
  await page.locator('#sort').focus();
  await page.keyboard.press('Alt+ArrowDown');
  assert.equal(await announced(page), said, 'nothing new was said');

  await page.reload();
  await heading(page, 'All tasks').waitFor();
  assert.deepEqual(await titles(page), ['Call dentist', 'Send invoice', 'File taxes', 'Buy milk', 'Plan trip']);
  await app.close();
});

test('in other sorts and views there is no handle, and Alt+arrows announce Switch to My order to reorder', async () => {
  const app = await openApp({ saved: savedWith(tasks(), LISTS) });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  assert.equal(await page.getByRole('button', { name: /^Reorder/ }).count(), 5);

  await page.getByRole('button', { name: 'Sort: My order' }).click();
  await page.getByRole('menuitemradio', { name: 'Due date' }).click();
  await eventually(() => titles(page), ['Call dentist', 'Plan trip', 'Send invoice', 'Buy milk', 'File taxes']);
  assert.equal(await page.getByRole('button', { name: /^Reorder/ }).count(), 0);
  await box(page, 'Plan trip').focus();
  await page.keyboard.press('Alt+ArrowUp');
  assert.equal(await announced(page), 'Switch to My order to reorder');
  assert.deepEqual(await titles(page), ['Call dentist', 'Plan trip', 'Send invoice', 'Buy milk', 'File taxes']);
  assert.equal(await focused(page), 'Complete “Plan trip”');

  // Said again when asked again, and in a view that has no order of its own to change.
  await page.getByRole('link', { name: /^Today/ }).click();
  await heading(page, 'Today').waitFor();
  assert.equal(await page.getByRole('button', { name: /^Reorder/ }).count(), 0);
  await edit(page, 'Plan trip').focus();
  await page.keyboard.press('Alt+ArrowDown');
  assert.equal(await announced(page), 'Switch to My order to reorder');
  assert.deepEqual(await titles(page), ['Call dentist', 'Plan trip']);

  // A list keeps its own sort: Work is still in My order.
  await page.getByRole('link', { name: /^Work/ }).click();
  await heading(page, 'Work').waitFor();
  assert.equal(await page.getByRole('button', { name: /^Reorder/ }).count(), 3);
  await app.close();
});

test('a drag in a list of 300 rows lands where it was dropped, after Show more and at the end of the rows shown before it', async () => {
  const many = {};
  for (let n = 1; n <= 300; n += 1) many[`t${n}`] = { title: `Task ${n}`, order: n };
  const app = await openApp({ saved: savedWith(many) });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  const middle = (title) => row(page, title).evaluate((item) => item.scrollIntoView({ block: 'center' }));
  const numbers = async (from, to) => (await titles(page)).slice(from, to).map((title) => Number(title.slice(5)));

  // The last of the 200 rows shown: its new order must put it before the rows not shown yet.
  assert.equal((await titles(page)).length, 200);
  await middle('Task 199');
  await drag(page, 'Task 199', 'Task 200');
  assert.deepEqual(await numbers(196, 200), [197, 198, 200, 199]);
  assert.equal(await announced(page), 'Moved to position 200 of 300');

  await page.getByRole('button', { name: 'Show more' }).click();
  await eventually(async () => (await titles(page)).length, 300);
  assert.deepEqual(await numbers(196, 203), [197, 198, 200, 199, 201, 202, 203]);

  await middle('Task 254');
  await drag(page, 'Task 251', 'Task 254');
  assert.deepEqual(await numbers(249, 256), [250, 252, 253, 254, 251, 255, 256]);
  assert.equal(await announced(page), 'Moved to position 254 of 300');
  await middle('Task 252');
  await drag(page, 'Task 254', 'Task 250');
  assert.deepEqual(await numbers(248, 256), [249, 254, 250, 252, 253, 251, 255, 256]);
  assert.deepEqual(await dragLeft(page), NOTHING_LEFT);

  await page.reload();
  await heading(page, 'All tasks').waitFor();
  await page.getByRole('button', { name: 'Show more' }).click();
  await eventually(async () => (await titles(page)).length, 300);
  assert.deepEqual(await numbers(196, 203), [197, 198, 200, 199, 201, 202, 203]);
  assert.deepEqual(await numbers(248, 256), [249, 254, 250, 252, 253, 251, 255, 256]);
  await app.close();
});

test('a row that leaves during a drag ends the drag, and leaves nothing behind', async () => {
  const app = await openApp({ saved: savedWith(tasks(), LISTS) });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();

  // Completed a moment ago, the last row is still lingering when another row is picked up.
  await box(page, 'File taxes').check();
  await carry(page, 'Buy milk', 'Call dentist');
  assert.equal(await page.locator('#tasks').getAttribute('data-sorting'), '');
  await page.clock.fastForward(900);
  await eventually(() => titles(page), ['Buy milk', 'Send invoice', 'Call dentist', 'Plan trip']);
  await page.mouse.up();
  assert.deepEqual(await titles(page), ['Buy milk', 'Send invoice', 'Call dentist', 'Plan trip']);
  assert.deepEqual(await dragLeft(page), NOTHING_LEFT);
  assert.equal(await editor(page).count(), 0);
  await app.close();
});

test('on a phone the handles always show, and a finger drags the starter task that says so; the page does not scroll and nothing opens', async () => {
  const app = await openApp({ viewport: { width: 390, height: 844 }, touch: true });
  const { page } = app;
  const starter = 'Drag the handle to put tasks in your own order';
  await handle(page, starter).waitFor();
  const before = await titles(page);
  const grip = await handle(page, starter).evaluate((button) => {
    const style = getComputedStyle(button);
    const area = button.getBoundingClientRect();
    return { opacity: style.opacity, touchAction: style.touchAction, width: area.width, height: area.height };
  });
  assert.deepEqual(grip, { opacity: '1', touchAction: 'none', width: 44, height: 44 });

  const from = await centreOf(handle(page, starter));
  const session = await page.context().newCDPSession(page);
  const touch = (type, y) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(from.x), y: Math.round(y) }] });
  await touch('touchStart', from.y);
  for (let step = 1; step <= 8; step += 1) await touch('touchMove', from.y - step * 15);
  assert.equal(await page.locator('#tasks [data-dragging]').count(), 1);
  await touch('touchEnd');
  await session.detach();

  const moved = await titles(page);
  assert.equal(moved.indexOf(starter) < before.indexOf(starter), true, `it moved up: ${moved.join(' | ')}`);
  assert.equal(await editor(page).count(), 0);
  assert.equal(await page.evaluate(() => document.getElementById('main').scrollTop + window.scrollY), 0);
  assert.deepEqual(await dragLeft(page), NOTHING_LEFT);

  // The first change of a first visit stores the starter tasks, in the new order.
  await page.reload();
  await handle(page, starter).waitFor();
  assert.deepEqual(await titles(page), moved);
  await app.close();
});

test('Alt+ArrowDown on the last row shown, while more wait behind Show more, shows the next 200 so that the row stays under its focus', async () => {
  const many = {};
  for (let n = 1; n <= 450; n += 1) many[`t${n}`] = { title: `Task ${n}`, order: n };
  const app = await openApp({ saved: savedWith(many) });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  const numbers = async (from, to) => (await titles(page)).slice(from, to).map((title) => Number(title.slice(5)));
  assert.equal((await titles(page)).length, 200);

  await edit(page, 'Task 200').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await eventually(async () => (await titles(page)).length, 400);
  assert.deepEqual(await numbers(197, 203), [198, 199, 201, 200, 202, 203]);
  assert.equal(await announced(page), 'Moved to position 201 of 450');
  assert.equal(await focused(page), 'Edit “Task 200”');
  const place = await row(page, 'Task 200').evaluate((item) => {
    const area = item.getBoundingClientRect();
    return area.top >= 0 && area.bottom <= window.innerHeight;
  });
  assert.equal(place, true, 'the row is in view');
  assert.equal(await page.getByRole('button', { name: 'Show more' }).count(), 1, 'fifty more are still behind it');

  // Back up again: nothing is taken away, and the keys go on working across the old edge.
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('Alt+ArrowUp');
  assert.deepEqual(await numbers(197, 203), [198, 200, 199, 201, 202, 203]);
  assert.equal(await announced(page), 'Moved to position 199 of 450');
  assert.equal((await titles(page)).length, 400);

  await page.reload();
  await heading(page, 'All tasks').waitFor();
  assert.deepEqual(await numbers(197, 200), [198, 200, 199]);
  await app.close();
});

test('nothing can be reordered while nothing may change: with the connection lost there are no handles, Alt+arrows move nothing and say nothing, and a drag under way is put back; while loading there are no rows', async () => {
  const LOST = 'The connection to your saved tasks was lost. Reload the page to keep working.';
  const app = await openApp({ host: { docs: hostDocs(tasks(), LISTS) } });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  await handle(page, 'Buy milk').waitFor();
  assert.equal(await page.locator('#tasks').getAttribute('data-sortable'), '');

  // The connection goes while a row is in the air.
  await carry(page, 'Buy milk', 'Call dentist');
  assert.equal(await page.locator('#tasks').getAttribute('data-sorting'), '');
  await page.evaluate(() => window.__fake.listenerError('revoked'));
  await eventually(() => announced(page), LOST);
  await eventually(() => page.locator('#tasks').getAttribute('data-sortable'), null);
  await page.mouse.up();
  assert.deepEqual(await titles(page), START);
  assert.deepEqual(await dragLeft(page), NOTHING_LEFT);
  assert.equal(await page.getByRole('button', { name: /^Reorder/ }).count(), 0, 'no handle is left to take hold of');

  for (const control of [edit(page, 'Send invoice'), page.getByRole('link', { name: /^Work/ })]) {
    await control.focus();
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Alt+ArrowUp');
  }
  assert.deepEqual(await titles(page), START);
  assert.equal(await announced(page), LOST, 'nothing was said: not a position, not how to get to My order');
  assert.equal(await page.locator('[data-slot="toasts"] > *').count(), 0, 'and no complaint about a move that was never tried');
  const orders = Object.values(await page.evaluate(() => window.__fake.dump())).map((body) => body.order).filter((order) => order !== undefined);
  assert.deepEqual(orders.sort(), [1, 1, 2, 3, 4, 5, 6], 'the account holds the order it had');
  await app.close();

  // While the tasks are still arriving there is no row to move, and the keys are nobody's.
  const loading = await openApp({ host: { hang: true }, waitReady: false });
  await loading.page.locator('body[data-phase="connecting"] #tasks[aria-busy="true"]').waitFor({ state: 'attached' });
  assert.equal(await loading.page.locator('#tasks > li').count(), 0);
  assert.equal(await loading.page.locator('#tasks').getAttribute('data-sortable'), null);
  await loading.page.keyboard.press('Alt+ArrowDown');
  assert.equal(await announced(loading.page), '');
  await loading.close();
});

test('a long drag: a row carried past the bottom edge of the window, with the list scrolling under the pointer, lands where the gap was some 40 rows down, and stays there after a reload', async () => {
  const many = {};
  for (let n = 1; n <= 300; n += 1) many[`t${n}`] = { title: `Task ${n}`, order: n };
  const app = await openApp({ saved: savedWith(many) });
  const { page } = app;
  await heading(page, 'All tasks').waitFor();
  await page.getByRole('button', { name: 'Show more' }).click();
  await eventually(async () => (await titles(page)).length, 300);
  await page.evaluate(() => (document.getElementById('main').scrollTop = 0));
  const scrolled = () => page.evaluate(() => document.getElementById('main').scrollTop);
  /** Where the lifted row would land: its own place, plus every row that has made room for it. */
  const gap = () =>
    page.locator('#tasks > li[data-task-id]').evaluateAll((rows) => rows.findIndex((item) => item.hasAttribute('data-dragging')) + rows.filter((item) => item.style.getPropertyValue('--shift') !== '').length);

  const from = await centreOf(handle(page, 'Task 3'));
  const { height } = page.viewportSize();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, height - 10, { steps: 10 });
  // Held at the edge, the list scrolls by itself.
  await page.waitForFunction(() => document.getElementById('main').scrollTop >= 1100, null, { timeout: 15_000 });
  // Away from the edge it stops, and the row hangs over the place it would take.
  await page.mouse.move(from.x, height - 120, { steps: 4 });
  const stopped = await scrolled();
  const landing = await gap();
  assert.equal(await scrolled(), stopped, 'the list has stopped scrolling');
  assert.equal(landing >= 37 && landing <= 55, true, `some 40 rows down: ${landing}`);
  await page.mouse.up();

  const expected = [];
  for (let n = 1; n <= 300; n += 1) if (n !== 3) expected.push(`Task ${n}`);
  expected.splice(landing, 0, 'Task 3');
  assert.deepEqual(await titles(page), expected);
  assert.equal(await announced(page), `Moved to position ${landing + 1} of 300`);
  assert.deepEqual(await dragLeft(page), NOTHING_LEFT);
  assert.equal(await editor(page).count(), 0);
  assert.equal(await scrolled(), stopped, 'the list stays where the drop was made');
  const dropped = await row(page, 'Task 3').evaluate((item) => {
    const area = item.getBoundingClientRect();
    return area.top >= 0 && area.bottom <= window.innerHeight;
  });
  assert.equal(dropped, true, 'and the row is there, in view');

  await page.reload();
  await heading(page, 'All tasks').waitFor();
  assert.deepEqual(await titles(page), expected.slice(0, 200));
  await app.close();
});
