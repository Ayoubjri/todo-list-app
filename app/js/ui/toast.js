/**
 * The toast and the live region.
 *
 * Owns `[data-slot="toasts"]` (one toast at a time, cloned from `tpl-toast`) and
 * `[data-slot="announcer"]`, the page's single `aria-live` region. A toast's words go
 * through that region too, so the toast itself needs no live role.
 *
 * Exports:
 *   createToast(container, announcer, onFocusLost)  →  { show, dismiss, withdrawUndo, announce, holdsFocus }
 *
 * The module knows nothing about undo: `show` takes the function to call when `Undo` is
 * pressed, and actions.js decides what that does. Commands never call this module directly
 * for an undoable change; they go through `undoable()` in actions.js.
 */
import { cloneTemplate, control, setText, slot } from './dom.js';

/** How long a toast stays, not counting the time the pointer is over it or focus is inside it. */
const STAY_MS = 6000;

/**
 * @param {HTMLElement} container     `[data-slot="toasts"]`
 * @param {HTMLElement} announcer     `[data-slot="announcer"]`
 * @param {() => void} onFocusLost    called when a toast went away while focus was inside it, so
 *   that the caller can put focus somewhere sensible
 */
export function createToast(container, announcer, onFocusLost) {
  /** @type {{ element: HTMLElement, onUndo: (() => void)|null, left: number, since: number, timer: number|null }|null} */
  let current = null;
  let hovered = false;
  let focused = false;
  let pendingWords = 0;

  function run() {
    if (!current || current.timer !== null || hovered || focused) return;
    current.since = Date.now();
    current.timer = setTimeout(() => close(), current.left);
  }

  function pause() {
    if (!current || current.timer === null) return;
    clearTimeout(current.timer);
    current.timer = null;
    current.left -= Date.now() - current.since;
  }

  function close() {
    if (!current) return;
    const { element, timer } = current;
    if (timer !== null) clearTimeout(timer);
    current = null;
    hovered = false;
    focused = false;
    const hadFocus = element.contains(document.activeElement);
    element.remove();
    if (hadFocus) onFocusLost();
  }

  container.addEventListener('click', (event) => {
    if (current?.onUndo && event.target.closest('[data-action="undo"]')) current.onUndo();
  });
  // pointerenter and pointerleave do not bubble, so the pairs that do are read against the toast's edge.
  container.addEventListener('pointerover', (event) => {
    if (!current?.element.contains(event.target)) return;
    hovered = true;
    pause();
  });
  container.addEventListener('pointerout', (event) => {
    if (!current || current.element.contains(event.relatedTarget)) return;
    hovered = false;
    run();
  });
  container.addEventListener('focusin', () => {
    focused = true;
    pause();
  });
  container.addEventListener('focusout', (event) => {
    if (container.contains(event.relatedTarget)) return;
    focused = false;
    run();
  });

  /**
   * Say something to screen readers through the one polite live region.
   * @param {string} text
   */
  function announce(text) {
    cancelAnimationFrame(pendingWords);
    if (announcer.textContent !== text) {
      announcer.textContent = text;
      return;
    }
    // The same words again would change nothing and so be passed over: clear the region, then say them afresh.
    announcer.textContent = '';
    pendingWords = requestAnimationFrame(() => {
      announcer.textContent = text;
    });
  }

  return {
    /**
     * Show a toast in place of any other, and announce its words. It never takes focus.
     * @param {string} text
     * @param {{ onUndo?: () => void }} [options]  with `onUndo` the toast offers `Undo` and calls it when pressed
     * @returns {object} a handle for `dismiss`
     */
    show(text, { onUndo = null } = {}) {
      close();
      const element = cloneTemplate('tpl-toast');
      setText(slot(element, 'text'), text);
      control(element, 'undo').hidden = onUndo === null;
      current = { element, onUndo, left: STAY_MS, since: 0, timer: null };
      container.append(element);
      run();
      announce(text);
      return element;
    },

    /**
     * Take a toast away before its time.
     * @param {object} handle  what `show` returned: only that toast is closed, a newer one stays
     */
    dismiss(handle) {
      if (current?.element === handle) close();
    },

    /**
     * Take `Undo` out of the toast that is showing and leave its words: for when nothing can
     * be undone any more (the store accepts no changes).
     */
    withdrawUndo() {
      if (!current || current.onUndo === null) return;
      const button = control(current.element, 'undo');
      const hadFocus = document.activeElement === button;
      current.onUndo = null;
      button.hidden = true;
      if (hadFocus) onFocusLost();
    },

    announce,

    /** Whether keyboard focus is inside the toast (it is about to be lost if the toast closes). */
    holdsFocus: () => current !== null && current.element.contains(document.activeElement),
  };
}
