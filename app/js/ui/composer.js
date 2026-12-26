/**
 * The add-task field: one single-line field, the chips for what its text and the view set
 * (due date, priority, list), and the `Add task` button.
 *
 * Owns `#composer` and everything inside it. The hints and the second line open and close in
 * the stylesheet (focus, `:placeholder-shown`); this module only holds the line open through
 * a press that began while it was open (`data-pressed`, see CLASSES.md).
 *
 * Exports:
 *   createComposer(root, actions)  →  { render(composer), focus() }
 *
 * `composer` is the `composer` part of the view model built in app.js:
 *   {
 *     hidden,        the view has no add-task field (Completed, Search)
 *     disabled,      the tasks are not known yet, or the store accepts no changes
 *     placeholder,   `Add a task`, or `Loading your tasks…`
 *     text,          the draft's text
 *     chips: [{ kind: 'due'|'priority'|'list', label, priority?, color? }],   in that order
 *     canAdd,        the draft has a title
 *   }
 *
 * The draft lives in app.js (text plus what was set aside), not here. Typing calls
 * `actions.setDraft(text)`; the chips are derived from the draft on every render and patched
 * in place by kind, so a chip keeps its element (and its remove button its focus) while its
 * label changes. The field's value is written only when it differs from the draft, which it
 * never does while the person types: nothing that arrives from storage touches the text.
 *
 * Not here yet (hidden through NOT_WIRED_YET in app.js): the pick buttons `#pick-due`,
 * `#pick-priority` and `#pick-list`. Whoever wires them adds branches to the delegated
 * `click` listener below, and `picked` to the draft.
 */
import { cloneTemplate, control, focusOn, setAttr, setText, slot } from './dom.js';

/** What a screen reader hears before a chip's value, and the name of its remove button. */
const CHIP_WORDS = {
  due: { prefix: 'Due ', remove: 'Remove due date' },
  priority: { prefix: 'Priority ', remove: 'Remove priority' },
  list: { prefix: 'List ', remove: 'Remove list' },
};
/** What a keydown reports as its key code while an input method is composing text. */
const COMPOSING_KEY_CODE = 229;

/**
 * @param {HTMLFormElement} root  `#composer`
 * @param {object} actions        the commands from actions.js
 */
export function createComposer(root, actions) {
  const input = root.querySelector('#new-task');
  const addButton = root.querySelector('#add-task');
  const chipsElement = slot(root, 'chips');
  /** @type {Map<string, { element: HTMLElement, label: HTMLElement }>} */
  const chips = new Map();

  // ---------------------------------------------------------------- events (delegated)

  root.addEventListener('input', (event) => {
    if (event.target === input) actions.setDraft(input.value);
  });

  root.addEventListener('keydown', (event) => {
    if (event.target !== input) return;
    if (event.key === 'Enter') {
      // The Enter that confirms a composition belongs to the input method. Some browsers end
      // the composition before the key arrives; the key code still tells.
      if (event.isComposing || event.keyCode === COMPOSING_KEY_CODE) return;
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
    const chip = event.target.closest('[data-action="remove-chip"]')?.closest('[data-kind]');
    if (chip) actions.removeChip(chip.dataset.kind);
  });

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
    control(element, 'remove-chip').setAttribute('aria-label', CHIP_WORDS[kind].remove);
    const entry = { element, label: slot(element, 'label') };
    chips.set(kind, entry);
    return entry;
  }

  function renderChips(wanted) {
    const kinds = new Set(wanted.map((chip) => chip.kind));
    for (const [kind, entry] of chips) {
      if (kinds.has(kind)) continue;
      chips.delete(kind);
      entry.element.remove();
    }
    let cursor = chipsElement.firstElementChild;
    for (const chip of wanted) {
      const { element, label } = chips.get(chip.kind) ?? createChip(chip.kind);
      setText(label, chip.label);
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
      const active = root.contains(document.activeElement) ? document.activeElement : null;

      setAttr(root, 'hidden', composer.hidden);
      if (input.disabled !== composer.disabled) input.disabled = composer.disabled;
      setAttr(input, 'placeholder', composer.placeholder);
      if (input.value !== composer.text) input.value = composer.text;
      if (addButton.disabled === composer.canAdd) addButton.disabled = !composer.canAdd;
      renderChips(composer.chips);

      // What held focus may just have gone: a chip, the button, the field itself, the whole form.
      if (active && (root.hidden || !active.isConnected || active.disabled)) actions.focusAddTask();
    },

    /**
     * Move focus to the field.
     * @returns {boolean} false when the field is hidden or disabled
     */
    focus: () => usable() && focusOn(input),
  };
}
