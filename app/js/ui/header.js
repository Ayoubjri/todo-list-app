/**
 * The head of the sheet: the view's title, today's date (in Completed and Search a count in
 * its place), the view's tools (the sort button, `Delete completed tasks`), and the day rule
 * with its reading (`3 of 6 done today`).
 *
 * Owns, inside `#main`: the slots `title`, `date`, `completed-count` and `dayrule` (with
 * `divisions` and `progress`), `#sort` and `#delete-completed`. The measure is decoration
 * (`aria-hidden` in the markup); the reading is the same information as text.
 *
 * Exports:
 *   createHeader(root, actions)  →  { render(header), focusDeleteCompleted() }
 *
 * `header` is the `header` part of the view model built in app.js:
 *   {
 *     title,
 *     date: { key, text } | null,
 *     progress: { done, total, text } | null,     null where nothing is measured: the rule is a plain hairline
 *     count: string | null,                        what stands in the date's place: `23 completed`, `3 results`
 *     sort: { label, choices: [{ value, label, checked }] } | null,   null where the view has no orders to choose from
 *     deleteCompleted: { disabled } | null,                           null except in Completed
 *   }
 *
 * The sort button opens a menu (ui/popover.js) and calls `actions.setSort(value)` with the
 * choice; `Delete completed tasks` calls `actions.deleteCompleted()`.
 */
import { cloneTemplate, control, focusOn, setAttr, setText, slot } from './dom.js';
import { openMenu } from './popover.js';

/** Past this many tasks the rule has no inner ticks, only the inked length. */
const MOST_DIVISIONS = 24;

/**
 * @param {HTMLElement} root  `#main`
 * @param {object} actions    the commands from actions.js
 */
export function createHeader(root, actions) {
  const title = slot(root, 'title');
  const date = slot(root, 'date');
  const count = slot(root, 'completed-count');
  const rule = slot(root, 'dayrule');
  const divisions = slot(root, 'divisions');
  const reading = slot(root, 'progress');
  const sortButton = control(root, 'sort');
  const sortText = slot(root, 'sort');
  const deleteButton = control(root, 'delete-completed');
  /** The model last drawn. */
  let drawn = null;
  /** The sort menu while it is open. */
  let menu = null;

  // ---------------------------------------------------------------- events (delegated)

  root.addEventListener('click', (event) => {
    const pressed = event.target.closest('[data-action]');
    if (pressed === sortButton) openSort();
    else if (pressed === deleteButton) actions.deleteCompleted();
  });

  function openSort() {
    if (!drawn?.sort) return;
    const mine = openMenu(
      sortButton,
      drawn.sort.choices.map(({ value, label, checked }) => ({ type: 'radio', label, checked, onSelect: () => actions.setSort(value) })),
      {
        label: 'Sort',
        onClose: () => {
          if (menu === mine) menu = null;
        },
      },
    );
    menu = mine;
  }

  // ---------------------------------------------------------------- the parts of a render

  /** Show or hide the view's tools. One that goes, or goes quiet, while it holds focus hands the focus to the main region. */
  function renderTools(header) {
    // A menu must not outlive the button it hangs from.
    if (header.sort === null) menu?.close();
    const active = [sortButton, deleteButton].find((button) => button === document.activeElement);
    setAttr(sortButton, 'hidden', header.sort === null);
    if (header.sort !== null) setText(sortText, header.sort.label);
    setAttr(deleteButton, 'hidden', header.deleteCompleted === null);
    const disabled = header.deleteCompleted?.disabled === true;
    if (deleteButton.disabled !== disabled) deleteButton.disabled = disabled;
    if (active && (active.hidden || active.disabled)) actions.focusMain();
  }

  /** One division per task that counts for today, the first `done` of them inked. */
  function renderDivisions(done, total) {
    const wanted = total >= 1 && total <= MOST_DIVISIONS ? total : 0;
    while (divisions.childElementCount > wanted) divisions.lastElementChild.remove();
    while (divisions.childElementCount < wanted) divisions.append(cloneTemplate('tpl-division'));
    [...divisions.children].forEach((division, index) => setAttr(division, 'data-done', index < done));
  }

  return {
    /**
     * @param {{ title: string, date: { key: string, text: string }|null,
     *   progress: { done: number, total: number, text: string }|null, count: string|null }} header
     */
    render(header) {
      drawn = header;
      setText(title, header.title);
      setText(date, header.date?.text ?? '');
      setAttr(date, 'datetime', header.date?.key);
      setText(count, header.count ?? '');
      setAttr(count, 'hidden', header.count === null);

      const { done = 0, total = 0, text = '' } = header.progress ?? {};
      const share = String(total > 0 ? done / total : 0);
      // --p is a length the stylesheet cannot work out by itself: the one inline value this module writes.
      if (rule.style.getPropertyValue('--p') !== share) rule.style.setProperty('--p', share);
      setAttr(rule, 'data-measured', total > 0);
      setAttr(rule, 'data-plain', header.progress === null);
      renderDivisions(done, total);
      setText(reading, text);
      setAttr(reading, 'hidden', header.progress === null);
      renderTools(header);
    },

    /**
     * Move focus to `Delete completed tasks`.
     * @returns {boolean} false when the button is not there to be pressed
     */
    focusDeleteCompleted: () => focusOn(deleteButton),
  };
}
