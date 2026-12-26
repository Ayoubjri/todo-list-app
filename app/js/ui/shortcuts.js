/**
 * Keyboard shortcuts: decides when a key press is a shortcut and runs the binding for it, and opens
 * the help dialog. It does not know what any key does; the bindings say.
 *
 * Exports
 *   installShortcuts(bindings)        returns { destroy() }
 *   openShortcutsHelp(dialogElement)
 *
 * A binding is { keys, run(event), allowInFields?, alt?, mod?, repeat? }:
 *   keys           `KeyboardEvent.key` values: ['j', 'ArrowDown'], ['?'], [' '], ['Delete', 'Backspace'].
 *                  A character matches the character typed, whatever Caps Lock and Shift are doing
 *                  ('j' matches 'J'; '?' matches wherever the layout keeps it). A named key such as
 *                  'Enter' matches only without Shift.
 *   run(event)     returning false means "not mine": the next binding for the key is tried and, when
 *                  none takes it, the browser does what it would have done. Anything else takes the
 *                  key, and its default action is prevented.
 *   mod            needs Ctrl (Cmd on macOS) and nothing else: Ctrl+Z, not Ctrl+Shift+Z.
 *   alt            needs Alt and nothing else.
 *                  Without mod or alt, a binding never runs while Ctrl, Cmd or Alt is held.
 *   allowInFields  also runs while focus is in a text field, a select, or anything marked
 *                  `data-shortcuts="off"` (the task editor). Other bindings are ignored there.
 *   repeat         also runs when the key is held down. Leave it out for anything destructive.
 *
 * Nothing runs at all while focus is inside a dialog, a menu or the floating layer (they have their
 * own keys), during text composition, or for a key something else has already dealt with.
 *
 * After a binding has taken a key, the rest of that key's repeats are swallowed until it is let go,
 * so that a held "/" does not type into the field it has just moved focus to.
 */

/** Where every shortcut is off: these have keys of their own. */
const OWN_KEYS = 'dialog, [role="dialog"], [role="menu"], [data-slot="layer"]';
/** Where only bindings with allowInFields run. */
const FIELDS = 'textarea, select, [contenteditable]:not([contenteditable="false"]), [data-shortcuts="off"]';
/** Inputs that take no text, so single keys stay shortcuts on them. */
const NOT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

/**
 * @typedef {object} Binding
 * @property {string[]} keys
 * @property {(event: KeyboardEvent) => unknown} run
 * @property {boolean} [allowInFields]
 * @property {boolean} [alt]
 * @property {boolean} [mod]
 * @property {boolean} [repeat]
 */

/** @returns {boolean} true where Cmd, not Ctrl, is the key for commands */
function isApple() {
  return /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform || navigator.platform || '');
}

/**
 * @param {EventTarget|null} target
 * @returns {'own'|'field'|'open'} whose keys these are: the place's own, a field's, or anyone's
 */
function placeOf(target) {
  if (!(target instanceof Element)) return 'open';
  if (target.closest(OWN_KEYS)) return 'own';
  if (target.closest(FIELDS)) return 'field';
  return target instanceof HTMLInputElement && !NOT_TEXT.has(target.type) ? 'field' : 'open';
}

/**
 * @param {Binding} binding
 * @param {KeyboardEvent} event
 * @returns {boolean} true when the event is this binding's key with this binding's modifiers
 */
function matches(binding, event) {
  const mod = isApple() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (binding.mod) {
    if (!mod || event.altKey || event.shiftKey) return false;
  } else if (binding.alt) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  } else if (event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }
  const typed = event.key.toLowerCase();
  return binding.keys.some((key) =>
    // Shift is part of typing a character (and may be needed for it), but changes what a named key means.
    key.length === 1 ? key.toLowerCase() === typed : key === event.key && !event.shiftKey,
  );
}

/**
 * Listen for the shortcut keys.
 * @param {Binding[]} bindings tried in order
 * @returns {{ destroy: () => void }} destroy() stops listening
 */
export function installShortcuts(bindings) {
  const life = new AbortController();
  /** The physical key a binding took last, while it is still held down. */
  let taken = '';

  document.addEventListener(
    'keydown',
    (event) => {
      if (event.defaultPrevented || event.isComposing || typeof event.key !== 'string') return;
      const held = event.repeat && event.code === taken;
      if (!event.repeat) taken = '';
      const place = placeOf(event.target);
      if (place !== 'own') {
        for (const binding of bindings) {
          if (place === 'field' && !binding.allowInFields) continue;
          if (event.repeat && !binding.repeat) continue;
          if (!matches(binding, event) || binding.run(event) === false) continue;
          event.preventDefault();
          taken = event.code;
          return;
        }
      }
      if (held) event.preventDefault();
    },
    { signal: life.signal },
  );

  return { destroy: () => life.abort() };
}

/**
 * Open the shortcuts help as a modal dialog. Its Close button, Escape and a click on the backdrop
 * close it. Focus goes back to where it was: the browser does that for a dialog opened with showModal().
 * @param {HTMLDialogElement} dialog the `#shortcuts` dialog
 */
export function openShortcutsHelp(dialog) {
  if (dialog.open) return;
  const listeners = new AbortController();
  const { signal } = listeners;

  dialog.addEventListener(
    'click',
    (event) => {
      const box = dialog.getBoundingClientRect();
      // A click on the backdrop arrives at the dialog itself, from outside its box.
      const onBackdrop =
        event.target === dialog &&
        (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom);
      if (onBackdrop || event.target.closest('[data-action="close-shortcuts"]')) dialog.close();
    },
    { signal },
  );
  // `close` is fired a moment after the dialog has closed. One that arrives once the dialog is
  // open again belongs to the time before, and must not take this opening's listeners with it.
  dialog.addEventListener(
    'close',
    () => {
      if (!dialog.open) listeners.abort();
    },
    { signal },
  );
  dialog.showModal();
}
