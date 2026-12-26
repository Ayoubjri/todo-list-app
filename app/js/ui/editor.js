/**
 * The in-place task editor: the form a row opens into (title, notes, due date, priority,
 * list, `Delete task`, `Done`).
 *
 * Owns one clone of `tpl-editor` and everything inside it. Where that element stands is the
 * task list's business: `createTaskList` is given `element` and puts it in the open row.
 * Only one editor exists, so its ids are used as they are.
 *
 * Exports:
 *   createEditor(actions)  →  { element, render(editor), focus(options), focusedField(), commit(), letGo(),
 *                              unsaved(), restore(values) }
 *
 * `editor` is the `editor` part of the view model built in app.js, or null while no task is
 * open (or the open task has no row in the view):
 *   {
 *     id, title, notes,
 *     due,          a day key or null
 *     dueLabel,     `Tomorrow`, or `No due date`
 *     priority,     0 to 3
 *     list: { id, name, color } | null,
 *     lists: [{ id, name, color }],   every list, for the menu
 *     today,        today's day key, for the calendar
 *     locked,       the store accepts no changes: every control that would make one is disabled
 *   }
 *
 * Saving. Due date, priority and list are saved the moment they change. Title and notes are
 * saved when the field loses focus, after 800 ms without typing, and by `commit()`, which
 * actions.js calls before anything that closes the editor or needs the task as it reads.
 * An empty title is not saved.
 *
 * Text that was unsaved before a reload comes back through `restore()`: into the fields when
 * the task's editor is drawn again, or straight to the store (`letGo()`) when the task has no
 * row in the view that came back.
 *
 * Never lose typing, never overwrite it. `typed` says which of the two fields the person has
 * changed since it was last saved. A render writes a field only while it has neither focus
 * nor unsaved typing, so the person's own save coming back, or a change from another device,
 * never touches the text under the caret; and only a field that was typed in is ever saved,
 * so a field that merely had focus cannot write an old value over a newer one from elsewhere.
 *
 * Closing: Escape and Enter in the title (keys inside the editor), `Done`, and a click that
 * both begins and ends outside the open row. A press inside the floating layer does not
 * count as outside: the editor's own menu and calendar live there. The click is not
 * swallowed, so it still does what it was aimed at. Opening another task closes this one in
 * actions.js.
 *
 * To add a control: put it in `tpl-editor`, draw it in `render`, and add a branch to the
 * delegated `click` or `change` listener that calls an action.
 */
import { cloneTemplate, control, focusOn, isComposing, setAttr, setText, slot } from './dom.js';
import { openDatePopover, openMenu } from './popover.js';

/** Title and notes are saved once the person has not typed for this long. */
const SAVE_AFTER_MS = 800;
/** Each line break, however it is written; a new expression per use, since a global one remembers where it stopped. */
const lineBreaks = () => /\r\n|\r|\n/g;
const FIELD_NAMES = ['title', 'notes'];

/**
 * @param {object} actions  the commands from actions.js
 */
export function createEditor(actions) {
  const element = cloneTemplate('tpl-editor');
  const fields = { title: element.querySelector('#edit-title'), notes: element.querySelector('#edit-notes') };
  const dueButton = control(element, 'pick-due');
  const dueText = slot(element, 'due');
  const listButton = control(element, 'pick-list');
  const listText = slot(element, 'list');
  const deleteButton = control(element, 'delete-task');
  const doneButton = control(element, 'close-editor');
  const radios = [...element.querySelectorAll('input[name="edit-priority"]')];

  /** The model last drawn: the task that is open, as the store has it. */
  let current = null;
  /** The fields the person has typed in since they were last saved. */
  const typed = { title: false, notes: false };
  let saveTimer = 0;
  /** The menu or calendar this editor opened, if any. */
  let popover = null;
  /** Unsaved text from before a reload, waiting for its task to be drawn: { id, title?, notes? }. */
  let restored = null;
  /** Whether the press that is under way began inside the open row or the floating layer. */
  let pressBeganInside = false;
  /** The width the fields were last fitted at; -1 while they hold text that was never measured. */
  let fittedWidth = -1;

  // ---------------------------------------------------------------- fields

  /**
   * Make fields as tall as their text (the stylesheet caps the notes and scrolls them). All of
   * them are measured together: each measurement after a change lays the whole list out again,
   * which is what opening a row costs in a long list.
   * @param {HTMLTextAreaElement[]} [which]  both fields unless given
   */
  function fit(which = FIELD_NAMES.map((name) => fields[name])) {
    if (!element.isConnected) {
      fittedWidth = -1;
      return;
    }
    for (const field of which) field.style.height = 'auto';
    const heights = which.map((field) => field.scrollHeight);
    fittedWidth = fields.title.clientWidth;
    which.forEach((field, index) => {
      field.style.height = `${heights[index]}px`;
    });
  }

  // Lines wrap differently at another width, and nothing can be measured before the editor is
  // in the page. Only the width is followed: fitting changes the height, and must not call itself.
  new ResizeObserver(() => {
    if (fields.title.clientWidth !== fittedWidth) fit();
  }).observe(element);

  /** Put text into a field. It is fitted with the others, once all are written (see render). */
  function write(name, text) {
    const field = fields[name];
    if (field.value === text) return;
    field.value = text;
    fittedWidth = -1;
  }

  /** Bring the fields in line with the task, leaving alone what the person is in the middle of. */
  function drawFields() {
    for (const name of FIELD_NAMES) {
      if (!typed[name] && document.activeElement !== fields[name]) write(name, current[name]);
    }
  }

  /**
   * Save what was typed in the title and the notes, if anything was.
   * @returns {boolean} whether something was saved
   */
  function commit() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    // While the store accepts nothing, what was typed stays in its field, marked as unsaved.
    if (current === null || current.locked) return false;
    const patch = {};
    if (typed.title && fields.title.value.trim() !== '' && fields.title.value !== current.title) patch.title = fields.title.value;
    if (typed.notes && fields.notes.value !== current.notes) patch.notes = fields.notes.value;
    typed.title = false;
    typed.notes = false;
    if (Object.keys(patch).length === 0) return false;
    actions.saveTask(current.id, patch);
    return true;
  }

  function noteTyping(name) {
    typed[name] = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(commit, SAVE_AFTER_MS);
  }

  function closePopover() {
    popover?.close();
    popover = null;
  }

  // ---------------------------------------------------------------- menus

  function pickDue() {
    const { id, due, today } = current;
    popover = openDatePopover(dueButton, { value: due, today, onPick: (key) => actions.saveTask(id, { due: key }) });
  }

  function pickList() {
    const { id, list, lists } = current;
    const here = list?.id ?? null;
    const choice = (listId, label, color) => ({
      type: 'radio',
      label,
      color,
      checked: listId === here,
      onSelect: () => actions.saveTask(id, { listId }),
    });
    popover = openMenu(
      listButton,
      [
        choice(null, 'No list', 'none'),
        ...lists.map((item) => choice(item.id, item.name, item.color)),
        { type: 'separator' },
        { type: 'field', label: 'New list…', onSubmit: (name) => actions.moveToNewList(id, name) },
      ],
      { label: 'List' },
    );
  }

  // ---------------------------------------------------------------- events (delegated)

  element.addEventListener('input', (event) => {
    const name = FIELD_NAMES.find((key) => fields[key] === event.target);
    if (name === undefined) return;
    const field = fields[name];
    if (name === 'title' && lineBreaks().test(field.value)) {
      // A title is one line: line breaks that were pasted become spaces, with the caret where it was.
      const caret = field.value.slice(0, field.selectionStart).replace(lineBreaks(), ' ').length;
      field.value = field.value.replace(lineBreaks(), ' ');
      field.setSelectionRange(caret, caret);
    }
    fit([field]);
    noteTyping(name);
  });

  element.addEventListener('focusout', (event) => {
    if (current === null || !FIELD_NAMES.some((name) => fields[name] === event.target)) return;
    // A save is followed by a render, which brings the field in line. Without one (nothing
    // typed, or a title left empty) the field goes back to what the task holds here.
    if (!commit()) drawFields();
  });

  element.addEventListener('keydown', (event) => {
    if (isComposing(event)) return;
    if (event.key === 'Escape' || (event.key === 'Enter' && event.target === fields.title)) {
      event.preventDefault();
      actions.closeEditor();
    }
  });

  element.addEventListener('change', (event) => {
    if (current !== null && radios.includes(event.target)) actions.saveTask(current.id, { priority: Number(event.target.value) });
  });

  element.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (current === null || action === undefined) return;
    if (action === 'pick-due') pickDue();
    else if (action === 'pick-list') pickList();
    else if (action === 'delete-task') actions.deleteTask(current.id);
    else if (action === 'close-editor') actions.closeEditor();
  });

  /** Inside the open row, or inside the layer where the editor's menu and calendar float. */
  const isInside = (target) =>
    target instanceof Element && (element.parentElement?.contains(target) === true || target.closest('[data-slot="layer"]') !== null);

  document.addEventListener(
    'pointerdown',
    (event) => {
      pressBeganInside = isInside(event.target);
    },
    true,
  );

  // On the click, not on the press: closing folds the row, and a press that closed it would
  // move the rows below away from under the pointer before the click landed. In the capturing
  // phase, so that the editor has saved and closed before the click does what it was aimed at.
  document.addEventListener(
    'click',
    (event) => {
      // A selection dragged from a field and let go outside the row is not a click outside it.
      const beganInside = pressBeganInside;
      pressBeganInside = false;
      if (current === null || !element.isConnected || beganInside || isInside(event.target)) return;
      actions.closeEditor();
    },
    true,
  );

  // ---------------------------------------------------------------- the parts of a render

  function drawControls(editor) {
    setText(dueText, editor.dueLabel);
    setAttr(dueButton, 'aria-label', `Due date: ${editor.dueLabel}`);
    for (const radio of radios) {
      const checked = Number(radio.value) === editor.priority;
      if (radio.checked !== checked) radio.checked = checked;
    }
    const listName = editor.list?.name ?? 'No list';
    setText(listText, listName);
    setAttr(listButton, 'aria-label', `List: ${listName}`);
    setAttr(listButton, 'data-color', editor.list?.color ?? 'none');
  }

  /** Disable every control that would change the task, or enable them again. Text stays readable and can be copied. */
  function lock(on) {
    const active = element.contains(document.activeElement) ? document.activeElement : null;
    const inPopover = popover?.element.contains(document.activeElement) === true;
    for (const name of FIELD_NAMES) {
      if (fields[name].readOnly !== on) fields[name].readOnly = on;
    }
    for (const button of [dueButton, listButton, deleteButton, ...radios]) {
      if (button.disabled !== on) button.disabled = on;
    }
    if (on) closePopover();
    // A control that was disabled under the focus, or a calendar or menu that was closed under
    // it, hands the focus to the one control that still works.
    if (active?.disabled || (on && inPopover)) focusOn(doneButton);
  }

  /** Put back what was typed and not saved before a reload, and see that it is saved. */
  function applyRestored() {
    const values = restored;
    restored = null;
    if (values === null || values.id !== current.id) return;
    for (const name of FIELD_NAMES) {
      if (typeof values[name] !== 'string' || values[name] === current[name]) continue;
      write(name, values[name]);
      noteTyping(name);
    }
  }

  /**
   * Save what was typed before a reload for a task whose editor was never drawn again (its row
   * is not in the view that came back): the text is saved at once, since no field will hold it.
   */
  function saveRestored() {
    const values = restored;
    restored = null;
    if (values === null) return;
    const patch = {};
    if (typeof values.title === 'string' && values.title.trim() !== '') patch.title = values.title;
    if (typeof values.notes === 'string') patch.notes = values.notes;
    if (Object.keys(patch).length > 0) actions.saveTask(values.id, patch);
  }

  return {
    /** The editor's root element, for the task list to place in the open row. */
    element,

    /** @param {object|null} editor  the `editor` part of the view model (see the top of this file) */
    render(editor) {
      const fresh = editor !== null && editor.id !== current?.id;
      // Callers save before they close or change task; this is for a task that vanished.
      if (current !== null && (editor === null || fresh)) {
        commit();
        closePopover();
      }
      current = editor;
      if (editor === null) return;
      if (fresh) {
        typed.title = false;
        typed.notes = false;
        for (const name of FIELD_NAMES) write(name, editor[name]);
        applyRestored();
      } else {
        drawFields();
      }
      if (fittedWidth === -1) fit();
      drawControls(editor);
      lock(editor.locked);
    },

    /**
     * Move focus to the title field, or to the notes, with the caret at the end.
     * @param {{ field?: 'title'|'notes', preventScroll?: boolean }} [options]
     * @returns {boolean} false when the editor is not in the page
     */
    focus({ field: name = 'title', preventScroll = false } = {}) {
      const field = fields[name];
      field.focus({ preventScroll });
      if (document.activeElement !== field) return false;
      field.setSelectionRange(field.value.length, field.value.length);
      return true;
    },

    /**
     * The field the person is in (for the snapshot a reload keeps).
     * @returns {'title'|'notes'|null}
     */
    focusedField: () => FIELD_NAMES.find((name) => fields[name] === document.activeElement) ?? null,

    commit,

    /** Save what was typed and close the editor's own menu or calendar: before the editor closes or another task opens. */
    letGo() {
      commit();
      saveRestored();
      closePopover();
    },

    /**
     * What was typed and is not saved yet, for the snapshot a reload keeps.
     * @returns {{ title?: string, notes?: string }}
     */
    unsaved() {
      const values = {};
      for (const name of FIELD_NAMES) {
        // Text handed over by restore() stays unsaved until its task has been drawn.
        if (restored !== null && typeof restored[name] === 'string') values[name] = restored[name];
        else if (restored === null && typed[name]) values[name] = fields[name].value;
      }
      return values;
    },

    /**
     * Hand over what unsaved() returned before a reload. It is put back into the fields when
     * that task's editor is first drawn, and saved like anything typed.
     * @param {{ id: string, title?: string, notes?: string }} values
     */
    restore(values) {
      restored = values;
    },
  };
}
