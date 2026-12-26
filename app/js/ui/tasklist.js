/**
 * The task list: section headings, rows, the empty state, `Show more`, `aria-busy` while
 * loading (the placeholder rows themselves are the stylesheet's, by `data-phase`), and
 * dragging a row by its handle to another place (ui/dragsort.js owns the gesture).
 *
 * Owns, inside `#main`: `#tasks`, `[data-slot="empty"]` and `[data-slot="more"]`.
 *
 * Exports:
 *   createTaskList(root, actions, editorElement)  →  { render(list), focusTask(id, control), taskAt(element),
 *                                                      focusBeside(step), reveal(id) }
 *
 * `list` is the `list` part of the view model built in app.js:
 *   {
 *     key,          which view this is; rows close up with an animation only while it stays the same
 *     loading,      true until the tasks are known
 *     sections: [{ key, name, date, rows }],   name null = no heading (the flat views)
 *     empty: { title, text } | null,
 *     more,         true when there are rows beyond the ones shown
 *     locked,       the store accepts no changes: the checkboxes are disabled
 *     sortable,     the rows are in My order and can be put in another: the handles show
 *     openId,       the task whose editor is open, when it has a row here; else null
 *   }
 * and a row is
 *   { id, title, done, lingering, notes, priority, priorityLabel, list: { name, color } | null,
 *     due: { key, label, tone } | null }
 *
 * How it renders. Rows and headings are siblings in one <ul>, kept in two maps by task id and
 * section key. A render removes what is gone, then walks the wanted sequence and moves an
 * element only when it is not already in place, so an unchanged list is not touched at all.
 * app.js hands over the same row object for a task that did not change, so `entry.row === row`
 * means the row needs no work. Elements are reused across views: a row that is in both keeps
 * its focus. app.js also hands over the same `list` object while nothing it is made from has
 * changed (typing in the add-task field, for one), and then nothing is done at all.
 *
 * The editor. Its element belongs to ui/editor.js, which fills it; this module only decides
 * where it stands: inside the row of `list.openId` (which gets `data-open`), or nowhere. It
 * is taken out of a row before that row is patched or leaves, and when it goes while it holds
 * focus, focus returns to the row's title button, or to a neighbour when the row leaves too.
 *
 * Focus is never dropped: a row that leaves hands focus to the same control of the next row,
 * else the previous one, else to the main region (`actions.focusMain()`).
 *
 * Reordering. While `list.sortable`, `#tasks` has `data-sortable` and a handle can be dragged.
 * The drop has already put the row elements in their new order when `actions.moveTask` is
 * called, so the render that follows finds nothing to move. A render that arrives during a
 * drag and changes which rows there are, their order or the open one ends the drag first: the
 * rows it measured are about to move or go. Any other render (a title saved by the editor
 * that lost focus to the handle) leaves the drag alone.
 *
 * To show something new on a row: add the field to the row in app.js (`rowOf`), give `parts`
 * its element, and write it in `patchRow` with the comparing setters from dom.js.
 * To make a row do something new: add a branch to the delegated listeners below and call an
 * action. There are no listeners per row.
 */
import { cloneTemplate, control, focusOn, setAttr, setText, slot } from './dom.js';
import { enableDragSort } from './dragsort.js';

/** A row's own controls, by their `data-action`. */
const CONTROLS = ['toggle', 'open', 'drag'];
/** A row that is in the list to stay: one that is closing up is on its way out. */
const ROW = '[data-task-id]:not([data-leaving])';

/**
 * Whether two lists have the same rows in the same places, the same one open and the same
 * answer to "can they be reordered": then a drag in progress still stands on what it measured.
 */
function sameRows(one, other) {
  if (one === null || one.key !== other.key || one.sortable !== other.sortable || one.openId !== other.openId) return false;
  if (one.sections.length !== other.sections.length) return false;
  return one.sections.every((section, at) => {
    const { rows } = other.sections[at];
    return section.rows.length === rows.length && section.rows.every((row, index) => row.id === rows[index].id);
  });
}

/**
 * @param {HTMLElement} root           `#main`
 * @param {object} actions             the commands from actions.js
 * @param {HTMLElement} editorElement  the editor's root (ui/editor.js), placed in the open row
 */
export function createTaskList(root, actions, editorElement) {
  const listElement = root.querySelector('#tasks');
  const emptyElement = slot(root, 'empty');
  const moreElement = slot(root, 'more');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  /** @type {Map<string, { element: HTMLElement, row: object|null, parts: object }>} */
  const rows = new Map();
  /** @type {Map<string, HTMLElement>} */
  const headings = new Map();
  /** Rows that are closing up: out of the model, still in the page until their animation ends. */
  const leaving = new Map();
  let viewKey = null;
  /** The model last drawn. */
  let drawn = null;
  let locked = false;
  /** The task whose row holds the editor now. */
  let openId = null;

  // ---------------------------------------------------------------- events (delegated)

  listElement.addEventListener('change', (event) => {
    const checkbox = event.target.closest('[data-action="toggle"]');
    const id = checkbox?.closest('[data-task-id]')?.dataset.taskId;
    if (id === undefined) return;
    // The click has already ticked the box. If the change was refused, the model will not
    // change and no render would put the box right, so it is put back here.
    if (!actions.toggleDone(id)) checkbox.checked = !checkbox.checked;
  });

  listElement.addEventListener('click', (event) => {
    const rowElement = event.target.closest('[data-task-id]');
    if (!rowElement) return;
    const onControl = event.target.closest('button, input, label, a');
    if (!onControl || onControl.dataset.action === 'open') actions.openTask(rowElement.dataset.taskId);
  });

  moreElement.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="show-more"]')) actions.showMore();
  });

  const sorter = enableDragSort(listElement, {
    itemSelector: ROW,
    handleSelector: '[data-action="drag"]',
    getId: (element) => element.dataset.taskId,
    isEnabled: () => drawn !== null && drawn.sortable,
    onMove({ id, toIndex }) {
      // A move that was refused leaves the model as it was, and no render would put the rows back.
      if (!actions.moveTask(id, toIndex)) renderRows(drawn);
    },
  });

  function dropLeaver(event) {
    const element = event.target;
    if (element.parentNode !== listElement || !element.hasAttribute('data-leaving')) return;
    leaving.delete(element.dataset.taskId);
    element.remove();
  }
  listElement.addEventListener('animationend', dropLeaver);
  listElement.addEventListener('animationcancel', dropLeaver);

  // ---------------------------------------------------------------- rows and headings

  function createRow(id) {
    leaving.get(id)?.remove();
    leaving.delete(id);
    const element = cloneTemplate('tpl-task', id);
    element.dataset.taskId = id;
    const entry = {
      element,
      row: null,
      parts: {
        toggle: control(element, 'toggle'),
        open: control(element, 'open'),
        drag: control(element, 'drag'),
        title: slot(element, 'title'),
        list: slot(element, 'list'),
        listName: slot(element, 'list-name'),
        priority: slot(element, 'priority'),
        priorityLabel: slot(element, 'priority-label'),
        due: slot(element, 'due'),
        dueLabel: slot(element, 'due-label'),
      },
    };
    entry.parts.toggle.disabled = locked;
    rows.set(id, entry);
    return entry;
  }

  /** Disable every checkbox, or enable them again. A box that holds focus hands it to its title first. */
  function lock(on) {
    if (locked === on) return;
    locked = on;
    for (const { parts } of rows.values()) {
      // The title button of the open row is not there to take it.
      if (on && document.activeElement === parts.toggle && !focusOn(parts.open)) actions.focusMain();
      parts.toggle.disabled = on;
    }
  }

  function patchRow(entry, row) {
    if (entry.row === row) return;
    entry.row = row;
    const { element, parts } = entry;

    setText(parts.title, row.title);
    setAttr(parts.toggle, 'aria-label', `Complete “${row.title}”`);
    setAttr(parts.open, 'aria-label', `Edit “${row.title}”`);
    setAttr(parts.drag, 'aria-label', `Reorder “${row.title}”`);
    if (parts.toggle.checked !== row.done) parts.toggle.checked = row.done;
    setAttr(element, 'data-done', row.done);
    setAttr(element, 'data-lingering', row.lingering);
    setAttr(element, 'data-notes', row.notes);

    setAttr(parts.list, 'hidden', row.list === null);
    setAttr(parts.list, 'data-color', row.list?.color);
    setText(parts.listName, row.list?.name ?? '');

    setAttr(parts.priority, 'hidden', row.priority === 0);
    setAttr(parts.priority, 'data-priority', row.priority === 0 ? null : row.priority);
    setText(parts.priorityLabel, row.priorityLabel);

    setAttr(parts.due, 'hidden', row.due === null);
    setAttr(parts.due, 'data-tone', row.due?.tone);
    setAttr(parts.dueLabel, 'datetime', row.due?.key);
    setText(parts.dueLabel, row.due?.label ?? '');
  }

  function headingFor(section) {
    let element = headings.get(section.key);
    if (!element) {
      element = cloneTemplate('tpl-section');
      headings.set(section.key, element);
    }
    setText(slot(element, 'name'), section.name);
    setText(slot(element, 'date'), section.date);
    return element;
  }

  /** Take rows out of the page: closing up where motion is wanted, at once where it is not. */
  function discard(gone, animate) {
    if (!animate || still.matches) {
      for (const { element } of gone) element.remove();
      return;
    }
    // Every height is read before anything is written, so that many rows leaving cost one layout.
    const heights = gone.map(({ element }) => element.offsetHeight);
    gone.forEach(({ id, element }, index) => {
      element.style.setProperty('--row-h', `${heights[index]}px`);
      element.inert = true;
      element.setAttribute('data-leaving', '');
      leaving.set(id, element);
    });
  }

  /** The nearest row after `element`, else before it, that stays in the list. */
  function neighbourOf(element, staying) {
    for (const step of ['nextElementSibling', 'previousElementSibling']) {
      for (let other = element[step]; other; other = other[step]) {
        const id = other.dataset.taskId;
        if (id !== undefined && staying.has(id) && rows.get(id)?.element === other) return id;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- the editor's place

  /**
   * Take the editor out of its row, which reads as any other row again.
   * @returns {boolean} whether keyboard focus was inside the editor
   */
  function takeEditorOut() {
    const entry = rows.get(openId);
    const heldFocus = editorElement.contains(document.activeElement);
    editorElement.remove();
    if (entry) {
      setAttr(entry.element, 'data-open', false);
      setAttr(entry.parts.open, 'aria-expanded', 'false');
    }
    openId = null;
    return heldFocus;
  }

  function putEditorIn(id) {
    const entry = rows.get(id);
    if (!entry) return;
    entry.element.append(editorElement);
    setAttr(entry.element, 'data-open', true);
    setAttr(entry.parts.open, 'aria-expanded', 'true');
    openId = id;
  }

  // ---------------------------------------------------------------- the parts of a render

  function renderRows(list) {
    const sameView = list.key === viewKey;
    viewKey = list.key;
    const staying = new Set();
    for (const section of list.sections) for (const row of section.rows) staying.add(row.id);
    const titled = new Set(list.sections.filter((section) => section.name !== null).map((section) => section.key));

    // The editor leaves first, so that a row that goes closes up at a row's height.
    const closed = openId !== null && openId !== list.openId ? openId : null;
    const editorHeldFocus = closed !== null && takeEditorOut();

    const active = listElement.contains(document.activeElement) ? document.activeElement : null;
    /** Set when the row that holds focus is about to go: where focus should land instead. */
    let handOver = null;

    if (!sameView) {
      for (const element of leaving.values()) element.remove();
      leaving.clear();
    }
    const gone = [];
    for (const [id, entry] of rows) {
      if (staying.has(id)) continue;
      if (id === closed && editorHeldFocus) {
        handOver = { id: sameView ? neighbourOf(entry.element, staying) : null, control: 'open' };
      } else if (active && entry.element.contains(active)) {
        handOver = { id: sameView ? neighbourOf(entry.element, staying) : null, control: active.dataset.action };
      }
      rows.delete(id);
      gone.push({ id, element: entry.element });
    }
    discard(gone, sameView);
    for (const [key, element] of headings) {
      if (titled.has(key)) continue;
      headings.delete(key);
      element.remove();
    }

    const skipLeaving = (element) => {
      let next = element;
      while (next?.hasAttribute('data-leaving')) next = next.nextElementSibling;
      return next;
    };
    let cursor = skipLeaving(listElement.firstElementChild);
    const place = (element) => {
      if (element === cursor) cursor = skipLeaving(element.nextElementSibling);
      else listElement.insertBefore(element, cursor);
    };
    for (const section of list.sections) {
      if (section.name !== null) place(headingFor(section));
      for (const row of section.rows) {
        const entry = rows.get(row.id) ?? createRow(row.id);
        patchRow(entry, row);
        place(entry.element);
      }
    }

    if (list.openId !== null && openId !== list.openId) putEditorIn(list.openId);

    if (handOver) {
      if (!(handOver.id !== null && focusTask(handOver.id, handOver.control))) actions.focusMain();
    } else if (closed !== null && (editorHeldFocus || document.activeElement === document.body)) {
      // The editor closed under the focus, or a press on nothing took focus away as it closed.
      focusTask(closed);
    } else if (active?.isConnected && document.activeElement !== active) {
      // Moving an element within the page drops its focus; the person did not ask for that.
      active.focus({ preventScroll: true });
    }
  }

  function renderEmpty(empty) {
    if (!empty) {
      if (emptyElement.firstChild) emptyElement.replaceChildren();
      return;
    }
    const element = emptyElement.firstElementChild ?? emptyElement.appendChild(cloneTemplate('tpl-empty'));
    setText(slot(element, 'title'), empty.title);
    setText(slot(element, 'text'), empty.text ?? '');
    setAttr(slot(element, 'text'), 'hidden', empty.text === null);
  }

  function renderMore(more) {
    if (more && !moreElement.firstChild) moreElement.append(cloneTemplate('tpl-show-more'));
    else if (!more && moreElement.firstChild) moreElement.replaceChildren();
  }

  /**
   * Move focus to a control of a task's row.
   * @param {string} id
   * @param {'toggle'|'open'|'drag'} [name]  the control's `data-action`; the title button when the
   *   named control cannot take focus (a handle that is not shown)
   * @returns {boolean} false when the task has no row in this view
   */
  function focusTask(id, name = 'open') {
    const entry = rows.get(id);
    if (!entry) return false;
    return focusOn(entry.parts[name]) || focusOn(entry.parts.open);
  }

  /**
   * The task in whose row an element stands.
   * @param {EventTarget|null} element  where a key was pressed, say
   * @returns {{ id: string, control: 'toggle'|'open'|'drag'|null }|null} `control` says which of the
   *   row's own controls the element is, null for anything else in the row (its editor); null
   *   when the element is in no row, or in one that is leaving
   */
  function taskAt(element) {
    const rowElement = element instanceof Element ? element.closest('[data-task-id]') : null;
    const entry = rows.get(rowElement?.dataset.taskId);
    if (!entry || entry.element !== rowElement) return null;
    return { id: rowElement.dataset.taskId, control: CONTROLS.find((name) => entry.parts[name] === element) ?? null };
  }

  /**
   * Move focus to the next row or the previous one: from a checkbox to the checkbox, from
   * anything else to the title button. From outside the list, the next row is the first.
   * @param {1|-1} step
   * @returns {boolean} false when there is no such row, so that the key can do what it otherwise does
   */
  function focusBeside(step) {
    const here = taskAt(document.activeElement);
    let target = null;
    if (here !== null) {
      const sibling = step > 0 ? 'nextElementSibling' : 'previousElementSibling';
      target = rows.get(here.id).element[sibling];
      while (target && !target.matches(ROW)) target = target[sibling];
    } else if (step > 0 && !listElement.contains(document.activeElement)) {
      target = listElement.querySelector(`:scope > ${ROW}`);
    }
    const parts = rows.get(target?.dataset.taskId)?.parts;
    if (!parts) return false;
    // The title button of the open row is not there to take it.
    return (here?.control === 'toggle' && focusOn(parts.toggle)) || focusOn(parts.open) || focusOn(parts.toggle);
  }

  return {
    /** @param {object} list  the `list` part of the view model (see the top of this file) */
    render(list) {
      if (list === drawn) return;
      if (!sameRows(drawn, list)) sorter.cancel();
      drawn = list;
      setAttr(listElement, 'aria-busy', list.loading ? 'true' : null);
      setAttr(listElement, 'data-sortable', list.sortable);
      lock(list.locked);
      renderRows(list);
      renderEmpty(list.empty);
      renderMore(list.more);
    },
    focusTask,
    taskAt,
    focusBeside,

    /**
     * Scroll a task's row into view, as little as it takes: after a move, which leaves focus
     * on a control that may have gone past the edge with its row.
     * @param {string} id
     */
    reveal(id) {
      rows.get(id)?.element.scrollIntoView({ block: 'nearest' });
    },
  };
}
