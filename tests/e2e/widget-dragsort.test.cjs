// dragsort.js on the widgets page: a dozen rows of mixed heights in a box that scrolls.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('../support/harness.cjs');
const { openWidgets, logOf, focusedName, listenerCount } = require('../support/widgets/page.cjs');

before(setup);
after(teardown);

const START = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10', 't11', 't12'];
const row = (page, id) => page.locator(`[data-task-id="${id}"]`);
const handle = (page, id) => row(page, id).getByRole('button', { name: /^Reorder/ });
const orderOf = (page) => page.locator('[data-task-id]').evaluateAll((rows) => rows.map((item) => item.dataset.taskId));
const moved = (ids, from, to) => {
  const next = ids.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

async function centreOf(locator) {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Press a row's handle and move the pointer up or down by `by` px, without letting go. */
async function lift(page, id, by) {
  const from = await centreOf(handle(page, id));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 1, from.y + by, { steps: 6 });
  return from;
}

/** What a drag in progress has set on the list and its rows. */
function dragStateOf(page) {
  return page.getByRole('list', { name: 'Tasks' }).evaluate((list) => ({
    sorting: list.hasAttribute('data-sorting'),
    dragging: Array.from(list.querySelectorAll('[data-dragging]'), (item) => item.dataset.taskId),
    shifts: Object.fromEntries(
      Array.from(list.children)
        .filter((item) => item.style.getPropertyValue('--shift'))
        .map((item) => [item.dataset.taskId, item.style.getPropertyValue('--shift')]),
    ),
    styled: Array.from(list.children).filter((item) => item.getAttribute('style')).length,
  }));
}

const AT_REST = { sorting: false, dragging: [], shifts: {}, styled: 0 };

test('dragging a handle moves the row: down, up and to the top, past rows of different heights', async () => {
  const app = await openWidgets();
  const { page } = app;
  const heightOf = async (id) => (await row(page, id).boundingBox()).height;
  const baseline = await listenerCount(page);

  // A tall row down past two short ones; the rows it passes close up by its height.
  const tall = await heightOf('t2');
  assert.ok(tall > (await heightOf('t3')), 'the sample has rows of different heights');
  await lift(page, 't2', (await heightOf('t3')) + (await heightOf('t4')));
  assert.deepEqual(await dragStateOf(page), { sorting: true, dragging: ['t2'], shifts: { t3: `-${tall}px`, t4: `-${tall}px` }, styled: 3 });
  await page.mouse.up();
  let order = moved(START, 1, 3);
  assert.deepEqual(await orderOf(page), order);
  assert.equal((await logOf(page)).at(-1), `move: t2 1 -> 3 | ${order.join(' ')}`);
  assert.deepEqual(await dragStateOf(page), AT_REST);
  assert.match(await focusedName(page), /^Reorder “Write up the notes/, 'focus stays on the handle that was dragged');
  assert.equal(await listenerCount(page), baseline, 'the drag left no listener behind');

  // A short row up past the tall one: it has to cross the tall row's middle, not just its edge.
  const short = await heightOf('t5');
  await lift(page, 't5', -(tall / 2 - 4));
  assert.deepEqual((await dragStateOf(page)).shifts, {}, 'not yet past the middle of the row above');
  await page.mouse.move(0, (await centreOf(row(page, 't2'))).y - 4);
  assert.deepEqual((await dragStateOf(page)).shifts, { t2: `${short}px` });
  await page.mouse.up();
  order = moved(order, 4, 3);
  assert.deepEqual(await orderOf(page), order);
  assert.equal((await logOf(page)).at(-1), `move: t5 4 -> 3 | ${order.join(' ')}`);

  // Far above the list: the row stops at the top.
  await lift(page, 't4', -600);
  const top = await page.getByRole('list', { name: 'Tasks' }).boundingBox();
  assert.equal((await row(page, 't4').boundingBox()).y, top.y, 'the lifted row is held inside the list');
  await page.mouse.up();
  order = moved(order, 2, 0);
  assert.deepEqual(await orderOf(page), order);
  assert.equal((await logOf(page)).at(-1), `move: t4 2 -> 0 | ${order.join(' ')}`);

  // None of the three drags was taken for a click on the row.
  assert.deepEqual((await logOf(page)).filter((line) => line.startsWith('row click')), []);
  await app.close();
});

test('holding a row near the bottom edge scrolls the box, and it can be dropped at the very end', async () => {
  const app = await openWidgets();
  const { page } = app;
  const box = page.locator('#w-box');
  const edge = await box.boundingBox();

  const from = await centreOf(handle(page, 't1'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, edge.y + edge.height - 60, { steps: 4 });
  assert.equal(await box.evaluate((element) => element.scrollTop), 0, 'no scrolling 60px from the edge');
  await page.mouse.move(from.x, edge.y + edge.height - 12, { steps: 2 });
  await page.waitForFunction(() => {
    const element = document.getElementById('w-box');
    return element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
  });
  await page.mouse.up();
  const order = moved(START, 0, 11);
  assert.deepEqual(await orderOf(page), order);
  assert.equal((await logOf(page)).at(-1), `move: t1 0 -> 11 | ${order.join(' ')}`);
  assert.deepEqual(await dragStateOf(page), AT_REST);
  await app.close();
});

test('a 2px wobble is a click, not a drag; Escape, a lost pointer and a window that loses focus put everything back', async () => {
  const app = await openWidgets();
  const { page } = app;
  const down = (await row(page, 't2').boundingBox()).height + 10;

  await lift(page, 't1', 2);
  assert.deepEqual(await dragStateOf(page), AT_REST);
  await page.mouse.up();
  assert.equal((await logOf(page)).at(-1), 'row click: t1', 'the click goes through');

  const cancels = [
    ['Escape', () => page.keyboard.press('Escape')],
    // The browser reports a lost capture at the pointer's next event.
    ['losing the pointer', async () => {
      await handle(page, 't1').evaluate((grip) => grip.releasePointerCapture(1));
      await page.mouse.move(300, 300);
    }],
    ['the window losing focus', () => page.evaluate(() => window.dispatchEvent(new Event('blur')))],
  ];
  for (const [name, cancel] of cancels) {
    await lift(page, 't1', down);
    assert.deepEqual((await dragStateOf(page)).dragging, ['t1'], name);
    await cancel();
    assert.deepEqual(await dragStateOf(page), AT_REST, name);
    await page.mouse.up();
    assert.deepEqual(await orderOf(page), START, name);
  }
  assert.deepEqual(await logOf(page), ['row click: t1'], 'no move was reported, no click got through, and Escape went no further');

  // Cancelling also undoes the scrolling the drag caused.
  const edge = await page.locator('#w-box').boundingBox();
  const from = await centreOf(handle(page, 't1'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, edge.y + edge.height - 4, { steps: 4 });
  await page.waitForFunction(() => document.getElementById('w-box').scrollTop > 40);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#w-box').evaluate((element) => element.scrollTop), 0);
  await page.mouse.up();
  await app.close();
});

test('isEnabled is asked at every drag, and rows added between drags can be dragged', async () => {
  const app = await openWidgets();
  const { page } = app;

  await page.getByRole('checkbox', { name: 'Sorting enabled' }).uncheck();
  await lift(page, 't1', 80);
  assert.deepEqual(await dragStateOf(page), AT_REST);
  await page.mouse.up();
  assert.deepEqual(await orderOf(page), START);

  await page.getByRole('checkbox', { name: 'Sorting enabled' }).check();
  await page.getByRole('button', { name: 'Add row' }).click();
  await handle(page, 't13').scrollIntoViewIfNeeded();
  await lift(page, 't13', -30);
  await page.mouse.up();
  const order = moved([...START, 't13'], 12, 11);
  assert.deepEqual(await orderOf(page), order);
  assert.equal((await logOf(page)).at(-1), `move: t13 12 -> 11 | ${order.join(' ')}`);

  // Only the primary button drags.
  const from = await centreOf(handle(page, 't13'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(from.x, from.y - 40, { steps: 4 });
  assert.deepEqual(await dragStateOf(page), AT_REST);
  await page.mouse.up({ button: 'middle' });
  await app.close();
});

test('a finger drags a row too', async () => {
  const app = await openWidgets({ touch: true });
  const { page } = app;
  assert.equal(await handle(page, 't1').evaluate((grip) => getComputedStyle(grip).touchAction), 'none');

  const from = await centreOf(handle(page, 't3'));
  const session = await page.context().newCDPSession(page);
  const touch = (type, y) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(from.x), y: Math.round(y) }] });
  await touch('touchStart', from.y);
  for (let step = 1; step <= 6; step += 1) await touch('touchMove', from.y - step * 12);
  assert.deepEqual((await dragStateOf(page)).dragging, ['t3']);
  await touch('touchEnd');
  await session.detach();

  const order = await orderOf(page);
  assert.notDeepEqual(order, START);
  assert.equal(order.indexOf('t3') < 2, true, `t3 moved up: ${order.join(' ')}`);
  assert.match((await logOf(page)).at(-1), /^move: t3 2 -> [01] \|/);
  assert.deepEqual(await dragStateOf(page), AT_REST);
  await app.close();
});
