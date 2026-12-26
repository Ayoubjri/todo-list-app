// Shared set-up for the browser tests: one server and one browser per test file, a fresh
// browser context per page, a clock that starts at a known moment, and a record of
// everything the page logs or requests that it should not.
//
// The server serves the project root, so the app is at /app/ (which also proves that the
// app only uses relative addresses, as it must: the real host serves it from a sub-path)
// and test pages under /tests/support/ can load the app's files.
//
//   const { test, before, after } = require('node:test');
//   const { setup, teardown, openApp } = require('../support/harness.cjs');
//   before(setup); after(teardown);
//   test('adds a task', async () => {
//     const app = await openApp();
//     ...
//     await app.close();     // throws if the page logged an error or warning
//   });
const assert = require('node:assert/strict');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { chromium } = require('playwright');

const PROJECT_ROOT = path.join(__dirname, '..', '..');
const FAKE_HOST = path.join(__dirname, 'fake-claude.cjs');
const APP_PATH = 'app/';
const STORAGE_KEY = 'todolist:v1';
/** The moment every test starts at unless it says otherwise: Thursday 12 March 2026, 10:00 UTC. */
const NOW = '2026-03-12T10:00:00Z';
const TODAY = '2026-03-12';
const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);

let server = null;
let browser = null;

async function setup() {
  const { startServer } = await import('./serve.mjs');
  server = await startServer({ root: PROJECT_ROOT });
  browser = await chromium.launch();
}

async function teardown() {
  await browser?.close();
  await server?.close();
  browser = null;
  server = null;
}

/** An empty saved state: a person who has used the app before and has no tasks. */
function emptySaved() {
  return { schema: 1, onboarded: true, tasks: {}, lists: {} };
}

/**
 * A saved browser state holding these tasks and lists, for `openApp({ saved })`. Each is
 * `{ [id]: fields }`; whatever a task or list leaves out gets the defaults of normalizeTask
 * and normalizeList, so `{ a: { title: 'Buy milk' } }` is enough.
 * @param {{ [id: string]: object }} [tasks]
 * @param {{ [id: string]: object }} [lists]
 */
function savedWith(tasks = {}, lists = {}) {
  return { schema: 1, onboarded: true, tasks, lists };
}

/**
 * The same content as documents in the account store, for `openApp({ host: { docs } })`.
 * @param {{ [id: string]: object }} [tasks]
 * @param {{ [id: string]: object }} [lists]
 * @param {string} [uid]  the viewer the documents belong to; the stand-in's default viewer
 * @returns {{ [path: string]: object }}
 */
function hostDocs(tasks = {}, lists = {}, uid = 'u_test') {
  const root = `data/users/${uid}/todo`;
  const docs = { [root]: { schema: 1, onboarded: true } };
  for (const [id, body] of Object.entries(tasks)) docs[`${root}/tasks/${id}`] = body;
  for (const [id, body] of Object.entries(lists)) docs[`${root}/lists/${id}`] = body;
  return docs;
}

/**
 * Wait until `read()` gives `expected` (compared deeply), then assert it, so that a value that
 * never arrives fails with the difference shown. For what no locator can wait for.
 * @param {() => unknown} read  may be async; called again and again
 * @param {unknown} expected
 * @param {{ timeout?: number, message?: string }} [options]  timeout in real milliseconds, default 3000
 */
async function eventually(read, expected, { timeout = 3000, message } = {}) {
  const deadline = Date.now() + timeout;
  let actual = await read();
  while (!isDeepStrictEqual(actual, expected) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    actual = await read();
  }
  assert.deepStrictEqual(actual, expected, message);
}

/**
 * Open the app in a fresh browser context and wait until it is ready.
 *
 * @param {object} [options]
 * @param {false|object} [options.host]  false (default): a plain web server, tasks live in browser storage.
 *   An object: the page runs inside a stand-in for the host and tasks live in the account store. The object is
 *   passed to createFakeClaude (see fake-claude.cjs); its `docs` member, `{ [path]: body }`, seeds documents.
 *   The stand-in's documents survive page.reload(). The controls are on `window.__fake` in the page.
 * @param {object|null} [options.saved]  value stored under 'todolist:v1' before the first load (not on reloads).
 *   Default: nothing stored (a first visit). Use emptySaved() to start with no tasks and no starter tasks.
 * @param {string} [options.path]        page to open, relative to the project root; default 'app/' (the app).
 *   For any other page set waitReady: false unless that page sets body[data-phase="ready"] itself.
 * @param {string} [options.hash]        e.g. '#today'
 * @param {{width:number,height:number}} [options.viewport]  default 1280 x 800
 * @param {'light'|'dark'} [options.colorScheme]  default 'light'
 * @param {boolean} [options.reducedMotion]  default true (animations off, so tests do not wait for them)
 * @param {boolean} [options.touch]      emulate a touch device
 * @param {string} [options.now]         ISO instant the page's clock starts at; default NOW
 * @param {string} [options.timezoneId]  default 'UTC'
 * @param {boolean} [options.fonts]      let the web fonts load (default false: answered with an empty stylesheet)
 * @param {boolean} [options.waitReady]  default true: wait for body[data-phase="ready"]
 * @returns {Promise<{ page: import('playwright').Page, context: import('playwright').BrowserContext,
 *   problems: string[], url: string, close: (options?: { allowProblems?: boolean }) => Promise<void> }>}
 */
async function openApp(options = {}) {
  if (!browser || !server) throw new Error('call setup() in before() first');
  const {
    host = false,
    saved = null,
    path: pagePath = APP_PATH,
    hash = '',
    viewport = { width: 1280, height: 800 },
    colorScheme = 'light',
    reducedMotion = true,
    touch = false,
    now = NOW,
    timezoneId = 'UTC',
    fonts = false,
    waitReady = true,
  } = options;

  const context = await browser.newContext({
    viewport,
    colorScheme,
    reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
    hasTouch: touch,
    locale: 'en-US',
    timezoneId,
  });
  await context.clock.install({ time: new Date(now) });

  if (!fonts) {
    await context.route(
      (url) => FONT_HOSTS.has(url.hostname),
      (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }),
    );
  }

  if (saved) {
    await context.addInitScript(
      ([key, value]) => {
        if (sessionStorage.getItem('__seeded')) return;
        sessionStorage.setItem('__seeded', '1');
        localStorage.setItem(key, JSON.stringify(value));
      },
      [STORAGE_KEY, saved],
    );
  }

  if (host) {
    await context.addInitScript({ path: FAKE_HOST });
    await context.addInitScript((hostOptions) => {
      const made = window.createFakeClaude(hostOptions);
      let docs = hostOptions.docs || {};
      try {
        const carried = sessionStorage.getItem('__fake_docs');
        if (carried) docs = JSON.parse(carried);
      } catch {
        /* first load */
      }
      for (const [docPath, body] of Object.entries(docs)) made.control.seed(docPath, body);
      window.addEventListener('pagehide', () => {
        sessionStorage.setItem('__fake_docs', JSON.stringify(made.control.dump()));
      });
      window.claude = made.claude;
      window.__fake = made.control;
    }, host);
  }

  const page = await context.newPage();
  const problems = [];
  const origin = new URL(server.url).origin;
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      problems.push(`console ${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:') return;
    if (url.origin !== origin && !FONT_HOSTS.has(url.hostname)) problems.push(`request to another site: ${request.url()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
  });

  const url = server.url + pagePath + hash;
  await page.goto(url);
  if (waitReady) await page.locator('body[data-phase="ready"]').waitFor({ timeout: 10_000 });

  return {
    page,
    context,
    problems,
    url,
    async close({ allowProblems = false } = {}) {
      await context.close();
      if (!allowProblems && problems.length) {
        throw new Error(`The page reported problems:\n  ${problems.join('\n  ')}`);
      }
    },
  };
}

module.exports = { setup, teardown, openApp, emptySaved, savedWith, hostDocs, eventually, NOW, TODAY, STORAGE_KEY, APP_PATH };
