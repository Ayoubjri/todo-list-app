# To-do list

A personal to-do list web app: add a task in seconds, give it a due date, a priority and a list, and tick it off. Plain HTML, CSS and JavaScript modules. No build step, and the app itself has no dependencies.

**Status: under construction.** The data and logic layer is being built first. The interface does not exist yet, so there is nothing to open in a browser at the moment. This file is updated as parts land.

## What is here

| Path | What it is |
|------|------------|
| `app/` | The site itself. Only the files the page needs go in this folder. |
| `app/js/` | Data and logic modules: dates, the shorthand parser, data shapes, storage |
| `tests/unit/` | Unit tests for those modules (`node:test`) |
| `tests/support/` | Test helpers: a static server, the browser-test set-up, a stand-in for the host page |
| `docs/SPEC-core.md` | Specification of the data and logic modules |
| `docs/SPEC-ui.md` | Specification of the interface |

## Where tasks are kept

The app is designed to run in two places:

- as a page hosted inside Claude (an artifact), where each person's tasks are saved to their own private storage in their account;
- on any static web server, where tasks are saved in the browser's local storage.

## Running the tests

Node 22 or newer.

```
npm test
```

The browser tests (`npm run test:e2e`, none yet) use Playwright: run `npm install` and `npx playwright install chromium` first.
