// The script of the widgets page: sample content for popover.js, dragsort.js and shortcuts.js, with
// every callback written to the log on the page. The browser tests under tests/e2e/widget-*.test.cjs
// drive this page; it is also a place to try the widgets by hand (npm run serve does not reach it:
// serve the project root instead).
//
// Query parameters: ?value=YYYY-MM-DD (the date the calendar starts with) and ?today=YYYY-MM-DD
// (what the calendar takes as today; default: the clock).
import { closePopover, isPopoverOpen, openDatePopover, openMenu, openPopover } from '/app/js/ui/popover.js';
import { enableDragSort } from '/app/js/ui/dragsort.js';
import { installShortcuts, openShortcutsHelp } from '/app/js/ui/shortcuts.js';

const byId = (id) => document.getElementById(id);
const clone = (id) => byId(id).content.firstElementChild.cloneNode(true);

const logElement = byId('w-log');
function log(text) {
  const line = document.createElement('li');
  line.textContent = text;
  logElement.append(line);
  logElement.scrollTop = logElement.scrollHeight;
}

// The sprite, the templates and the shortcuts dialog are the app's own, so the widgets are tried on the real markup.
const source = new DOMParser().parseFromString(await (await fetch('/app/index.html')).text(), 'text/html');
for (const node of source.querySelectorAll('body > svg[hidden], template, #shortcuts')) {
  document.body.append(document.adoptNode(node));
}

const query = new URLSearchParams(location.search);
const state = {
  today: query.get('today'),
  due: query.get('value') || null,
  sort: 'manual',
  priority: 2,
  list: 'work',
  color: 'teal',
  lists: [
    { id: 'work', name: 'Work', color: 'teal' },
    { id: 'home', name: 'Home', color: 'orange' },
    { id: 'long', name: 'A list with quite a long name that has to wrap', color: 'purple' },
  ],
};

const closed = (name) => (reason) => log(`${name} closed: ${reason}, open: ${isPopoverOpen()}`);

/* ---------- Popovers ---------- */

function openDue(anchor) {
  openDatePopover(anchor, {
    value: state.due,
    today: state.today,
    onPick(key) {
      state.due = key;
      log(`due: ${key ?? 'none'}`);
    },
    onClose: closed('due'),
  });
}

function openSort(anchor = byId('w-sort')) {
  const choice = (value, label) => ({
    type: 'radio',
    label,
    checked: state.sort === value,
    onSelect() {
      state.sort = value;
      log(`sort: ${value}`);
    },
  });
  openMenu(anchor, [choice('manual', 'My order'), choice('due', 'Due date'), choice('priority', 'Priority')], {
    label: 'Sort',
    onClose: closed('sort'),
  });
}

function openOptions(anchor) {
  openMenu(
    anchor,
    [
      { label: 'Rename', onSelect: () => log('options: rename') },
      {
        type: 'colors',
        value: state.color,
        onSelect(color) {
          state.color = color;
          log(`options: colour ${color}`);
        },
      },
      { type: 'separator' },
      { label: 'Archive list', disabled: true, onSelect: () => log('options: archive') },
      { label: 'Delete list', danger: true, onSelect: () => log('options: delete') },
    ],
    { label: 'List options', onClose: closed('options') },
  );
}

function openPriority(anchor) {
  const names = ['None', 'Low', 'Medium', 'High'];
  openMenu(
    anchor,
    names.map((label, priority) => ({
      type: 'radio',
      label,
      priority,
      checked: state.priority === priority,
      onSelect() {
        state.priority = priority;
        log(`priority: ${priority}`);
      },
    })),
    { label: 'Priority', onClose: closed('priority') },
  );
}

function openList(anchor) {
  const choose = (id) => () => {
    state.list = id;
    log(`list: ${id ?? 'none'}`);
  };
  openMenu(
    anchor,
    [
      { type: 'radio', label: 'No list', color: 'none', checked: state.list === null, onSelect: choose(null) },
      ...state.lists.map((list) => ({
        type: 'radio',
        label: list.name,
        color: list.color,
        checked: state.list === list.id,
        onSelect: choose(list.id),
      })),
      { type: 'separator' },
      {
        type: 'field',
        label: 'New list…',
        onSubmit(name) {
          const id = `list${state.lists.length + 1}`;
          state.lists.push({ id, name, color: 'gray' });
          state.list = id;
          log(`list: new “${name}”`);
        },
      },
    ],
    { label: 'List', onClose: closed('list') },
  );
}

function openNote(anchor) {
  const note = clone('w-tpl-note');
  note.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'close-note') closePopover();
    if (action === 'switch-to-sort') openSort();
  });
  openPopover(anchor, note, { label: 'Note', onClose: closed('note') });
}

const openers = {
  'w-due': openDue,
  'w-due-end': openDue,
  'w-sort': openSort,
  'w-options': openOptions,
  'w-priority': openPriority,
  'w-list': openList,
  'w-note': openNote,
};
document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  const open = button && openers[button.id];
  if (open) {
    log(`click: ${button.id}`);
    open(button);
  }
});

/* ---------- Drag to reorder ---------- */

const list = byId('w-tasks');
const titles = [
  'Call the plumber',
  'Write up the notes from Tuesday’s planning meeting and send them round to everyone who was there, with the open questions at the top',
  'Buy milk',
  'Renew the passport',
  'Book the train to Lyon, and check whether the early one still stops at Dijon or whether it is the direct service now',
  'Water the plants',
  'Reply to the landlord',
  'Back up the laptop',
  'Sort the receipts for the first quarter, scan the ones that are fading, and put the folder back where it can be found',
  'Fix the bike light',
  'Return the library books',
  'Plan the weekend',
];
let rows = 0;

function addRow(title) {
  rows += 1;
  const id = `t${rows}`;
  const row = clone('tpl-task');
  row.dataset.taskId = id;
  for (const part of row.querySelectorAll('[id]')) part.id = `${part.id}-${id}`;
  row.querySelector('[data-slot="title"]').textContent = title;
  row.querySelector('[data-action="drag"]').setAttribute('aria-label', `Reorder “${title}”`);
  row.querySelector('[data-action="toggle"]').setAttribute('aria-label', `Complete “${title}”`);
  row.querySelector('[data-action="open"]').setAttribute('aria-label', `Edit “${title}”`);
  list.append(row);
}
titles.forEach(addRow);

const order = () => Array.from(list.children, (row) => row.dataset.taskId).join(' ');

enableDragSort(list, {
  itemSelector: '[data-task-id]',
  handleSelector: '[data-action="drag"]',
  getId: (row) => row.dataset.taskId,
  isEnabled: () => byId('w-enabled').checked,
  onMove: ({ id, fromIndex, toIndex }) => log(`move: ${id} ${fromIndex} -> ${toIndex} | ${order()}`),
});
list.addEventListener('click', (event) => {
  const row = event.target.closest('[data-task-id]');
  if (row) log(`row click: ${row.dataset.taskId}`);
});
byId('w-add').addEventListener('click', () => addRow(`Added row ${rows + 1}`));

/* ---------- Keyboard shortcuts ---------- */

const key = (name) => () => log(`key: ${name}`);
installShortcuts([
  { keys: ['j', 'ArrowDown'], repeat: true, run: key('next') },
  { keys: ['k', 'ArrowUp'], repeat: true, run: key('previous') },
  { keys: ['x'], run: key('complete') },
  { keys: ['Delete', 'Backspace'], run: key('delete') },
  { keys: ['1'], run: key('1') },
  {
    keys: ['/'],
    run() {
      log('key: search');
      byId('w-text').focus();
    },
  },
  {
    keys: ['?'],
    run() {
      log('key: help');
      openShortcutsHelp(byId('shortcuts'));
    },
  },
  { keys: ['z'], mod: true, run: key('undo') },
  { keys: ['ArrowUp'], alt: true, allowInFields: true, run: key('move up') },
  { keys: ['Escape'], allowInFields: true, run: key('escape') },
  {
    keys: [' '],
    run() {
      log('key: space declined');
      return false;
    },
  },
  { keys: ['q'], run: () => false },
  { keys: ['q'], run: key('q, second binding') },
]);

// What a widget lets through to the rest of the page: an Escape it has used must not arrive here.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') log('escape reached the page');
});

document.body.dataset.phase = 'ready';
