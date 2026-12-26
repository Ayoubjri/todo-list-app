/**
 * The add-task field: one single-line field, the chips for what its text, the view and the
 * person's own picks set (due date, priority, list), the three pick buttons that set them by
 * hand, and the `Add task` button.
 *
 * Owns `#composer` and everything inside it. The hints and the second line open and close in
 * the stylesheet (focus, `:placeholder-shown`); this module only holds the line open through
 * a press that began while it was open (`data-pressed`, see CLASSES.md), and while a menu or
 * the calendar of one of its pick buttons is open (`data-open`).
 *
 * Exports:
 *   createComposer(root, actions)  →  { render(composer), focus(), hasFocus() }
 *
 * `composer` is the `composer` part of the view model built in app.js:
 *   {
 *     hidden,        the view has no add-task field (Completed, Search)
 *     disabled,      the tasks are not known yet, or the store accepts no changes
 *     placeholder,   `Add a task`, or `Loading your tasks…`
 *     text,          the draft's text
 *     chips: [{ kind: 'due'|'priority'|'list', label, priority?, color? }],   in that order
 *     canAdd,        the draft has a title
 *     lists: [{ id, name, color }],   every list, for the `List` menu
 *     today,         today's day key, for the calendar
 *   }
 *
 * The draft lives in app.js (text plus what was set aside), not here. Typing calls
 * `actions.setDraft(text)`; the chips are derived from the draft on every render and patched
 * in place by kind, so a chip keeps its element (and its remove button its focus) while its
 * label changes. The field's value is written only when it differs from the draft, which it
 * never does while the person types: nothing that arrives from storage touches the text.
 *
 * The pick buttons open the date popover or a menu (ui/popover.js) and call
 * `actions.pickDraft(kind, value)` with the choice. A pick button shows only while its value
 * is not set, that is, while no chip of its kind exists.
 */
import { PRIORITIES } from '../model.js';
import { cloneTemplate, control, focusOn, isComposing, setAttr, setText, slot } from './dom.js';
import { openDatePopover, openMenu } from './popover.js';

/** What a screen reader hears before a chip's value, and the name of its remove button. */
const CHIP_WORDS = {
  due: { prefix: 'Due ', remove: 'Remove due date' },
  priority: { prefix: 'Priority ', remove: 'Remove priority' },
  list: { prefix: 'List ', remove: 'Remove list' },
};

/**
 * @param {HTMLFormElement} root  `#composer`
 * @param {object} actions        the commands from actions.js
 */
export function createComposer(root, actions) {
  const input = root.querySelector('#new-task');
  const addButton = root.querySelector('#add-task');
  const chipsElement = slot(root, 'chips');
  /** @type {Map<string, { element: HTMLElement, label: HTMLElement, remove: HTMLButtonElement }>} */
  const chips = new Map();
  const picks = { due: control(root, 'pick-due'), priority: control(root, 'pick-priority'), list: control(root, 'pick-list') };
  /** The model last drawn. */
  let drawn = null;
  /** The menu or calendar of a pick button while it is open: { handle }. */
  let popover = null;

  // ---------------------------------------------------------------- events (delegated)

  root.addEventListener('input', (event) => {
    if (event.target === input) actions.setDraft(input.value);
  });

  root.addEventListener('keydown', (event) => {
    // The Enter that confirms a composition and the Escape that cancels it belong to the input method.
    if (event.target !== input || isComposing(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      actions.addTask();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      input.blur();
    }
  });

  // The button, and whatever else submits a form: there is nowhere to submit to.
  root.addEventListener('submit', (event) => {
    event.preventDefault();
    actions.addTask();
  });

  root.addEventListener('click', (event) => {
    const pressed = event.target.closest('[data-action]');
    if (!pressed) return;
    if (pressed.dataset.action === 'remove-chip') actions.removeChip(pressed.closest('[data-kind]').dataset.kind);
    else if (pressed === picks.due) openPick((options) => openDatePopover(pressed, { ...options, today: drawn.today, onPick: (key) => actions.pickDraft('due', key) }));
    else if (pressed === picks.priority) openPick((options) => openMenu(pressed, priorityItems(), { ...options, label: 'Priority' }));
    else if (pressed === picks.list) openPick((options) => openMenu(pressed, listItems(), { ...options, label: 'List' }));
  });

  /** The choices of the `Priority` menu. Nothing is set while the button shows, so `None` is the one checked. */
  function priorityItems() {
    return PRIORITIES.map(({ value, label }) => ({
      type: 'radio',
      label,
      priority: value,
      checked: value === 0,
      onSelect: () => actions.pickDraft('priority', value === 0 ? null : value),
    }));
  }

  /** The choices of the `List` menu: `No list`, then every list. */
  function listItems() {
    const choice = (id, label, color) => ({ type: 'radio', label, color, checked: id === null, onSelect: () => actions.pickDraft('list', id) });
    return [choice(null, 'No list', 'none'), ...drawn.lists.map((list) => choice(list.id, list.name, list.color))];
  }

  /**
   * Open a pick button's menu or calendar, holding the second line open under it: focus
   * moves into the floating layer, and without the hold the line and its button would go.
   * @param {(options: { onClose: () => void }) => object} open  opens it and returns its handle
   */
  function openPick(open) {
    const mine = { handle: null };
    popover = mine;
    root.setAttribute('data-open', '');
    mine.handle = open({
      onClose: () => {
        if (popover !== mine) return;
        popover = null;
        root.removeAttribute('data-open');
      },
    });
  }

  // A press takes focus from the field before it is a click, and the second line would close
  // under it: the list below would move up between the press and the release, and the click
  // would land on another row, or on nothing (as would a press on one of the line's own
  // buttons where the browser does not focus a pressed button). So the line is held open
  // from the press until the click is over (`data-pressed`; `data-open` is for the menus
  // and popovers anchored to the form).
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (root.hasAttribute('data-pressed') || !(root.contains(document.activeElement) || root.contains(event.target))) return;
      root.setAttribute('data-pressed', '');
      const release = () => {
        window.removeEventListener('pointerup', release, true);
        window.removeEventListener('pointercancel', release, true);
        // The click follows the release; the line has to be there for it.
        setTimeout(() => root.removeAttribute('data-pressed'), 0);
      };
      window.addEventListener('pointerup', release, true);
      window.addEventListener('pointercancel', release, true);
    },
    true,
  );

  // ---------------------------------------------------------------- the parts of a render

  function createChip(kind) {
    const element = cloneTemplate('tpl-chip', kind);
    element.dataset.kind = kind;
    setText(slot(element, 'kind'), CHIP_WORDS[kind].prefix);
    const remove = control(element, 'remove-chip');
    remove.setAttribute('aria-label', CHIP_WORDS[kind].remove);
    const entry = { element, label: slot(element, 'label'), remove };
    chips.set(kind, entry);
    return entry;
  }

  function renderChips(wanted, disabled) {
    const kinds = new Set(wanted.map((chip) => chip.kind));
    for (const [kind, entry] of chips) {
      if (kinds.has(kind)) continue;
      chips.delete(kind);
      entry.element.remove();
    }
    let cursor = chipsElement.firstElementChild;
    for (const chip of wanted) {
      const { element, label, remove } = chips.get(chip.kind) ?? createChip(chip.kind);
      setText(label, chip.label);
      // A chip of a field that cannot be typed in stays to be read, and cannot be removed.
      if (remove.disabled !== disabled) remove.disabled = disabled;
      setAttr(element, 'data-priority', chip.priority);
      setAttr(element, 'data-color', chip.color);
      if (element === cursor) cursor = element.nextElementSibling;
      else chipsElement.insertBefore(element, cursor);
    }
  }

  /** Whether the field is there to be typed in. */
  const usable = () => !root.hidden && !input.disabled;

  return {
    /** @param {object} composer  the `composer` part of the view model (see the top of this file) */
    render(composer) {
      drawn = composer;
      // A menu must not outlive the button it hangs from.
      if (popover !== null && (composer.hidden || composer.disabled)) popover.handle?.close();
      const active = root.contains(document.activeElement) ? document.activeElement : null;

      setAttr(root, 'hidden', composer.hidden);
      if (input.disabled !== composer.disabled) input.disabled = composer.disabled;
      setAttr(input, 'placeholder', composer.placeholder);
      if (input.value !== composer.text) input.value = composer.text;
      if (addButton.disabled === composer.canAdd) addButton.disabled = !composer.canAdd;
      renderChips(composer.chips, composer.disabled);
      for (const [kind, button] of Object.entries(picks)) {
        setAttr(button, 'hidden', composer.chips.some((chip) => chip.kind === kind));
        if (button.disabled !== composer.disabled) button.disabled = composer.disabled;
      }

      // What held focus may just have gone: a chip, a pick button, the button, the field itself, the whole form.
      if (active && (root.hidden || !active.isConnected || active.disabled || active.hidden)) actions.focusAddTask();
    },

    /**
     * Move focus to the field.
     * @returns {boolean} false when the field is hidden or disabled
     */
    focus: () => usable() && focusOn(input),

    /** Whether the person is in the field (for the snapshot a reload keeps). */
    hasFocus: () => document.activeElement === input,
  };
}
