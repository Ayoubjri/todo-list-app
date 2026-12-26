// Helpers shared by the widget tests (tests/e2e/widget-*.test.cjs), which drive tests/support/widgets/index.html.
const { openApp } = require('../harness.cjs');

const WIDGETS_PATH = 'tests/support/widgets/index.html';

/**
 * Open the widgets page. Takes openApp's options, plus `query` for the page's own parameters
 * (`{ value: '2028-02-10' }` starts the calendar on that date).
 */
function openWidgets({ query, ...options } = {}) {
  const search = query ? `?${new URLSearchParams(query)}` : '';
  return openApp({ path: WIDGETS_PATH + search, ...options });
}

/** Every line the page has logged so far. */
function logOf(page) {
  return page.getByRole('log').locator('li').allTextContents();
}

/** The accessible name of whatever has focus, as far as these pages need it: its aria-label, else its text. */
function focusedName(page) {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return '(nothing)';
    return (active.getAttribute('aria-label') ?? active.labels?.[0]?.textContent ?? active.textContent).trim();
  });
}

/** Position and size of a locator's element in the window, in whole pixels. */
async function boxOf(locator) {
  const box = await locator.boundingBox();
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
    right: Math.round(box.x + box.width),
    bottom: Math.round(box.y + box.height),
  };
}

/** How many event listeners the window and the document carry: a widget that has closed must leave none behind. */
async function listenerCount(page) {
  // Playwright puts listeners of its own on the window the first time a locator runs in the page.
  // Make sure they are there before counting, so that two counts differ only by what the page added.
  await page.locator('body').evaluate(() => {});
  const session = await page.context().newCDPSession(page);
  let count = 0;
  for (const expression of ['window', 'document']) {
    const { result } = await session.send('Runtime.evaluate', { expression });
    const { listeners } = await session.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
    count += listeners.length;
  }
  await session.detach();
  return count;
}

module.exports = { openWidgets, logOf, focusedName, boxOf, listenerCount };
