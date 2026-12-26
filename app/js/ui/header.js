/**
 * The head of the sheet: the view's title, today's date, the Completed view's count, and the
 * day rule with its reading (`3 of 6 done today`).
 *
 * Owns, inside `#main`: the slots `title`, `date`, `completed-count` and `dayrule` (with
 * `divisions` and `progress`). The measure is decoration (`aria-hidden` in the markup); the
 * reading is the same information as text.
 *
 * Exports:
 *   createHeader(root)  →  { render(header) }
 *
 * `header` is the `header` part of the view model built in app.js:
 *   { title, date: { key, text } | null, progress: { done, total, text } | null, completed: string | null }
 *
 * Not here yet: the sort button (`#sort`) and `Delete completed tasks` (`#delete-completed`).
 * They are hidden through NOT_WIRED_YET in app.js. Whoever wires them takes `actions` as a
 * second parameter, adds one delegated `click` listener on `root`, and shows or hides them
 * per view from a new field of `header` (see CLASSES.md, "Header").
 */
import { cloneTemplate, setAttr, setText, slot } from './dom.js';

/** Past this many tasks the rule has no inner ticks, only the inked length. */
const MOST_DIVISIONS = 24;

/**
 * @param {HTMLElement} root  `#main`
 */
export function createHeader(root) {
  const title = slot(root, 'title');
  const date = slot(root, 'date');
  const completed = slot(root, 'completed-count');
  const rule = slot(root, 'dayrule');
  const divisions = slot(root, 'divisions');
  const reading = slot(root, 'progress');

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
     *   progress: { done: number, total: number, text: string }|null, completed: string|null }} header
     */
    render(header) {
      setText(title, header.title);
      setText(date, header.date?.text ?? '');
      setAttr(date, 'datetime', header.date?.key);
      setText(completed, header.completed ?? '');
      setAttr(completed, 'hidden', header.completed === null);

      const { done = 0, total = 0, text = '' } = header.progress ?? {};
      const share = String(total > 0 ? done / total : 0);
      // --p is a length the stylesheet cannot work out by itself: the one inline value this module writes.
      if (rule.style.getPropertyValue('--p') !== share) rule.style.setProperty('--p', share);
      setAttr(rule, 'data-measured', total > 0);
      renderDivisions(done, total);
      setText(reading, text);
      setAttr(reading, 'hidden', header.progress === null);
    },
  };
}
