/**
 * The banners above the add-task field: the starter tasks, tasks left over in this browser,
 * and whatever is wrong with saving. Several can stack.
 *
 * Owns `[data-slot="banners"]`, filled with `tpl-banner` clones and their `tpl-banner-action`
 * buttons (CLASSES.md, "Banners").
 *
 * Exports:
 *   createBanners(root, actions)  →  { render(banners), focus(key) }
 *
 * `banners` is the `banners` part of the view model built in app.js, in display order:
 *   [{ key, text, actions: [{ command, label, disabled }] }]
 * `key` says which banner it is (`samples`, `leftovers`, or the store's `problem`); `command`
 * is one of the names in the `click` listener below.
 *
 * Banners and their buttons are kept by key and patched in place, so a banner whose words
 * change (the number of leftover tasks) keeps its buttons and their focus. When a banner
 * goes while focus is on one of its buttons, focus moves to the main region (not to the
 * add-task field: see actions.js on focus).
 *
 * To add a banner: a branch in `bannersModel` in app.js. To add a button: the command's
 * branch here, calling an action.
 */
import { cloneTemplate, focusOn, setText, slot } from './dom.js';

/**
 * @param {HTMLElement} root  `[data-slot="banners"]`
 * @param {object} actions    the commands from actions.js
 */
export function createBanners(root, actions) {
  /** @type {Map<string, { element: HTMLElement, text: HTMLElement, actions: HTMLElement, buttons: Map<string, HTMLButtonElement> }>} */
  const shown = new Map();

  root.addEventListener('click', (event) => {
    const command = event.target.closest('[data-action="banner-action"]')?.dataset.command;
    if (command === 'remove-samples') actions.removeSamples();
    else if (command === 'import-leftovers') actions.importLeftovers();
    else if (command === 'discard-leftovers') actions.discardLeftovers();
    else if (command === 'show-completed') actions.navigate({ type: 'completed' });
  });

  function createBanner(key) {
    const element = cloneTemplate('tpl-banner');
    element.dataset.banner = key;
    const entry = { element, text: slot(element, 'text'), actions: slot(element, 'actions'), buttons: new Map() };
    shown.set(key, entry);
    return entry;
  }

  function renderButtons(entry, wanted) {
    const commands = new Set(wanted.map((action) => action.command));
    for (const [command, button] of entry.buttons) {
      if (commands.has(command)) continue;
      entry.buttons.delete(command);
      button.remove();
    }
    let cursor = entry.actions.firstElementChild;
    for (const action of wanted) {
      let button = entry.buttons.get(action.command);
      if (!button) {
        button = cloneTemplate('tpl-banner-action');
        button.dataset.command = action.command;
        entry.buttons.set(action.command, button);
      }
      setText(button, action.label);
      if (button.disabled !== action.disabled) button.disabled = action.disabled;
      if (button === cursor) cursor = button.nextElementSibling;
      else entry.actions.insertBefore(button, cursor);
    }
  }

  return {
    /** @param {{ key: string, text: string, actions: { command: string, label: string, disabled: boolean }[] }[]} banners */
    render(banners) {
      const active = root.contains(document.activeElement) ? document.activeElement : null;

      const keys = new Set(banners.map((banner) => banner.key));
      for (const [key, entry] of shown) {
        if (keys.has(key)) continue;
        shown.delete(key);
        entry.element.remove();
      }
      let cursor = root.firstElementChild;
      for (const banner of banners) {
        const entry = shown.get(banner.key) ?? createBanner(banner.key);
        setText(entry.text, banner.text);
        renderButtons(entry, banner.actions);
        if (entry.element === cursor) cursor = entry.element.nextElementSibling;
        else root.insertBefore(entry.element, cursor);
      }

      // The button that was pressed may have gone with its banner, or been disabled.
      if (active && (!active.isConnected || active.disabled)) actions.focusMain();
      else if (active && document.activeElement !== active) active.focus({ preventScroll: true });
    },

    /**
     * Move focus to a banner's first button.
     * @param {string} key  which banner
     * @returns {boolean} false when that banner is not showing, or has no button that can take focus
     */
    focus(key) {
      const entry = shown.get(key);
      if (!entry) return false;
      return [...entry.buttons.values()].some((button) => !button.disabled && focusOn(button));
    },
  };
}
