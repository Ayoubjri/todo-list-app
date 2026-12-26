// shortcuts.js on the widgets page, where every binding writes a line to the log.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown } = require('../support/harness.cjs');
const { openWidgets, logOf, focusedName } = require('../support/widgets/page.cjs');

before(setup);
after(teardown);

const keysOf = async (page) => (await logOf(page)).filter((line) => line.startsWith('key: ')).map((line) => line.slice(5));

test('a key runs its binding: letters whatever Shift and Caps Lock do or by the key’s place where the layout has no Latin letters, “?” by the character, Ctrl or Cmd for mod, Alt for alt, and nothing else held', async () => {
  const app = await openWidgets();
  const { page } = app;

  const presses = [
    ['j', 'next'], ['Shift+J', 'next'], ['ArrowDown', 'next'], ['k', 'previous'], ['ArrowUp', 'previous'], ['x', 'complete'],
    ['Delete', 'delete'], ['Backspace', 'delete'], ['1', '1'], ['Control+z', 'undo'], ['Meta+z', 'undo'], ['Alt+ArrowUp', 'move up'],
    // Held with something the binding does not ask for: not a shortcut.
    ['Control+j', null], ['Alt+j', null], ['Meta+j', null], ['Control+Shift+Z', null], ['Control+Meta+z', null], ['Alt+Control+ArrowUp', null],
    ['Shift+ArrowDown', null], ['Shift+Delete', null], ['Control+Alt+z', null], ['Meta+Shift+Z', null],
    // A binding that returns false passes the key on to the next one.
    ['q', 'q, second binding'],
  ];
  const expected = [];
  for (const [keys, name] of presses) {
    await page.keyboard.press(keys);
    if (name) expected.push(name);
    assert.deepEqual(await keysOf(page), expected, `after ${keys}`);
  }

  // A layout without Latin letters types its own character: the key's place on the keyboard decides
  // (Cyrillic о and Persian ط on J and X, я with Ctrl on Z, a Persian digit). A layout that types
  // another ASCII character or a Latin letter there goes by the character (Dvorak has ";" on Z
  // and "q" on X; a French keyboard has "é" on a digit key).
  await page.evaluate(() => {
    const send = (key, code, more = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...more }));
    send('о', 'KeyJ');
    send('ط', 'KeyX');
    send('я', 'KeyZ', { ctrlKey: true });
    send('۱', 'Digit1');
    send(';', 'KeyZ', { ctrlKey: true });
    send('q', 'KeyX');
    send('é', 'Digit1');
    send('؟', 'Slash', { shiftKey: true });
  });
  expected.push('next', 'complete', 'undo', '1', 'q, second binding');
  assert.deepEqual(await keysOf(page), expected);

  // Text being composed is not a shortcut, nor is a key something else has already dealt with.
  await page.evaluate(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true, isComposing: true }));
    const handled = new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
  });
  assert.deepEqual(await keysOf(page), expected);
  await app.close();
});

test('a binding that runs prevents the key’s default action, one that returns false leaves it, and a held key repeats only where asked', async () => {
  const app = await openWidgets();
  const { page } = app;

  // "/" moves focus to the field: neither that press nor the ones that follow while it is held type into it.
  await page.keyboard.down('/');
  assert.equal(await focusedName(page), 'Text field');
  await page.keyboard.down('/');
  await page.keyboard.down('/');
  await page.keyboard.up('/');
  assert.equal(await page.getByRole('textbox', { name: 'Text field' }).inputValue(), '');
  assert.deepEqual(await keysOf(page), ['search']);
  await page.keyboard.press('/');
  assert.equal(await page.getByRole('textbox', { name: 'Text field' }).inputValue(), '/', 'pressed again, it is typing');

  // Declined: Space still ticks the checkbox.
  await page.getByRole('checkbox', { name: 'Checkbox' }).focus();
  await page.keyboard.press('Space');
  assert.equal(await page.getByRole('checkbox', { name: 'Checkbox' }).isChecked(), true);
  assert.deepEqual(await keysOf(page), ['search', 'space declined']);

  // Held down: "complete" runs once, "next" keeps going.
  for (const key of ['x', 'x', 'x', 'j', 'j', 'j']) await page.keyboard.down(key);
  await page.keyboard.up('x');
  await page.keyboard.up('j');
  assert.deepEqual(await keysOf(page), ['search', 'space declined', 'complete', 'next', 'next', 'next']);
  await app.close();
});

test('single keys are left alone in text fields, selects and the editor, and nothing runs inside a menu, a popover or a dialog', async () => {
  const app = await openWidgets();
  const { page } = app;

  await page.getByRole('textbox', { name: 'Text field' }).focus();
  await page.keyboard.type('jx1?');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Control+z');
  assert.equal(await page.getByRole('textbox', { name: 'Text field' }).inputValue(), 'jx1?');
  assert.deepEqual(await keysOf(page), []);

  // Bindings marked allowInFields still run there.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+ArrowUp');
  assert.deepEqual(await keysOf(page), ['escape', 'move up']);

  await page.getByRole('combobox', { name: 'Select' }).focus();
  await page.keyboard.press('x');
  await page.getByRole('button', { name: 'Editor button' }).focus();
  await page.keyboard.press('x');
  await page.keyboard.press('j');
  assert.deepEqual(await keysOf(page), ['escape', 'move up']);
  await page.keyboard.press('Escape');
  assert.deepEqual(await keysOf(page), ['escape', 'move up', 'escape']);

  // A checkbox and a button are not text fields.
  await page.getByRole('checkbox', { name: 'Sorting enabled' }).focus();
  await page.keyboard.press('x');
  await page.getByRole('button', { name: 'Plain button' }).focus();
  await page.keyboard.press('j');
  const sofar = ['escape', 'move up', 'escape', 'complete', 'next'];
  assert.deepEqual(await keysOf(page), sofar);

  // Inside a menu, the date popover and the help dialog the keys belong to them, Escape and Alt+arrows included.
  for (const [name, role] of [['Sort', 'menu'], ['Due date', 'dialog']]) {
    await page.getByRole('button', { name, exact: true }).click();
    assert.equal(await page.getByRole(role).count(), 1);
    for (const key of ['x', 'j', '1', 'Delete', 'Alt+ArrowUp', 'ArrowDown']) await page.keyboard.press(key);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole(role).count(), 0);
    assert.deepEqual(await keysOf(page), sofar, `inside the ${role}`);
  }
  await page.keyboard.press('?');
  sofar.push('help');
  for (const key of ['x', 'j', '?', 'Alt+ArrowUp']) await page.keyboard.press(key);
  assert.deepEqual(await keysOf(page), sofar, 'inside the help dialog');
  await page.keyboard.press('Escape');
  assert.deepEqual(await keysOf(page), sofar, 'Escape closed the dialog and did nothing more');
  await app.close();
});

test('the help dialog opens as a modal; Close, Escape and a click on the backdrop close it, and focus goes back to where it was', async () => {
  const app = await openWidgets();
  const { page } = app;
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  const origin = page.getByRole('button', { name: 'Plain button' });

  const closers = [
    ['the Close button', () => dialog.getByRole('button', { name: 'Close' }).click()],
    ['Escape', () => page.keyboard.press('Escape')],
    ['a click on the backdrop', () => page.mouse.click(6, 6)],
  ];
  for (const [name, close] of closers) {
    await origin.focus();
    await page.keyboard.press('?');
    await dialog.waitFor();
    assert.equal(await dialog.evaluate((element) => element.matches(':modal')), true, name);
    assert.equal(await focusedName(page), 'Close', 'focus moves into the dialog');
    // A click inside the dialog, away from any control, leaves it open.
    await dialog.getByRole('rowheader', { name: 'Undo' }).click();
    assert.equal(await dialog.isVisible(), true, name);
    await close();
    assert.equal(await dialog.isVisible(), false, name);
    assert.equal(await focusedName(page), 'Plain button', name);
  }
  await app.close();
});
