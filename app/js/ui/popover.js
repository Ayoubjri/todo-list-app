/**
 * Popovers and menus: the one floating layer that can be open at a time, placed beside the control
 * that opened it. Owns the layer's place in the window, its keys, how it closes and where focus goes
 * afterwards. It knows nothing about tasks or lists: what an item does is a callback.
 *
 * Exports
 *   openPopover(anchor, content, { label, role, focus, onClose })   any content, as a dialog
 *   openMenu(anchor, items, { label, onClose })                     a role="menu" built from `tpl-menu`
 *   openDatePopover(anchor, { value, today, onPick, onClose, label, locale })   quick choices and a calendar
 *   closePopover(reason)                                            closes whatever is open
 *   isPopoverOpen()
 *
 * Each open… function returns a handle: { element, close(reason), reposition() }.
 *
 * Shared behaviour
 * - The element is appended to `[data-slot="layer"]` and placed through `--x` and `--y`: under the
 *   anchor and in line with its left edge, kept 8px inside the window, above the anchor when there
 *   is no room below. It is placed again when the window is resized, when it changes size, and when
 *   anything that holds the anchor scrolls. Call `reposition()` after moving the anchor yourself.
 * - One at a time: opening a second closes the first with the reason 'replaced'.
 * - The anchor gets `aria-haspopup` ('menu' or 'dialog') and `aria-expanded` ('true' while open).
 * - `onClose(reason)` is called once, after the element has gone and focus has settled:
 *     'select'    a choice was made (its own callback runs straight after onClose)
 *     'escape'    Escape
 *     'tab'       Tab in a menu
 *     'outside'   a press outside it, or on the anchor
 *     'replaced'  another popover opened
 *     'scroll'    the anchor was scrolled or resized out of view
 *     'api'       closePopover() or handle.close()
 *   Focus returns to the anchor after 'select', 'escape' and 'tab'. After 'outside' it stays with
 *   what was pressed (a press on the anchor leaves it on the anchor). After 'api' and 'scroll' it
 *   returns to the anchor only if it was inside the popover, so that it is never lost.
 * - A press outside closes the popover and still does whatever it was aimed at. A press on the
 *   anchor closes it, and the click that follows is kept from the anchor so that a plain
 *   "click opens" handler does not open it again.
 * - Escape is taken before anything else in the page sees it and goes no further.
 * - A dialog keeps Tab inside itself. A menu closes on Tab.
 *
 * Menu items (labels are untrusted text and only ever become textContent)
 *   { label, onSelect, disabled?, danger? }                         a command (`menuitem`)
 *   { type: 'radio', label, checked, onSelect, disabled?, color?, priority? }   one of a set (`menuitemradio`);
 *       color: a list colour key or 'none' (shows the tab); priority: 0 to 3 (shows the tally)
 *   { type: 'colors', value, onSelect(color) }                      the row of eight colour choices
 *   { type: 'separator' }
 *   { type: 'field', label, onSubmit(text), color?, fieldLabel? }   a command that swaps the menu for a one-line
 *       field (`tpl-list-name`). Enter with text closes the menu ('select') and calls onSubmit with the
 *       trimmed text; Escape, or Enter with nothing typed, goes back to the menu.
 *   Focus starts on the checked item, else the first; in a menu with a colour row (a list's options),
 *   where the colours sit among commands, on the first command. Up, Down, Home and End move between
 *   items and wrap; Left and Right move along the colour row; a letter jumps to the next item starting
 *   with it; Enter and Space choose. A disabled item is skipped. `danger` only sets `data-danger`.
 *
 * Date popover
 *   `value` and `today` are day keys ('YYYY-MM-DD'; value may be null). `onPick(key)` gets the chosen
 *   day key, or null for "No date". It opens on the month of `value`, else of `today`, with focus on
 *   that day. Keys in the grid: arrows by a day or a week, Home and End to the Monday and Sunday of
 *   the week, PageUp and PageDown by a month, Enter or Space to pick.
 *
 * The open popover is this module's one piece of state: "one at a time" is a rule of the page, so
 * it cannot belong to any single caller.
 */
import { addDays, diffDays, firstOfNextMonth, isKey, nextMonday, todayKey, weekdayOf } from '../dates.js';
import { isComposing } from './dom.js';

/** The closest a layer comes to the window's edge, in px. */
const MARGIN = 8;
/** The space between the anchor and the layer, in px. */
const GAP = 4;
const TABBABLE = 'button, input, select, textarea, a[href], [tabindex]';

/** @typedef {'select'|'escape'|'tab'|'outside'|'replaced'|'scroll'|'api'} CloseReason */
/** @typedef {{ element: HTMLElement, close: (reason?: CloseReason) => boolean, reposition: () => void }} PopoverHandle */

/** @type {PopoverHandle|null} */
let current = null;

/**
 * @param {string} id a template's id
 * @returns {HTMLElement}
 */
function clone(id) {
  return /** @type {HTMLElement} */ (document.getElementById(id).content.firstElementChild.cloneNode(true));
}

/**
 * @param {Element} root
 * @returns {HTMLElement[]} what Tab stops at inside root, in order
 */
function tabStops(root) {
  return Array.from(root.querySelectorAll(TABBABLE)).filter(
    (element) => element.tabIndex >= 0 && !element.disabled && !element.closest('[hidden]'),
  );
}

/**
 * True while any part of the element can be seen: inside the window and inside every box that clips it.
 * @param {Element} element
 * @returns {boolean}
 */
function inView(element) {
  const box = element.getBoundingClientRect();
  const within = (frame) =>
    box.bottom > frame.top && box.top < frame.bottom && box.right > frame.left && box.left < frame.right;
  if (!within({ top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth })) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if ((overflowX !== 'visible' || overflowY !== 'visible') && !within(parent.getBoundingClientRect())) return false;
  }
  return true;
}

/**
 * Keep the click that ends the current press away from an element. The press closed the popover;
 * its click would otherwise reach the anchor's own handler and open the popover again.
 * @param {Element} element
 */
function swallowClick(element) {
  const once = new AbortController();
  const options = { capture: true, signal: once.signal };
  window.addEventListener(
    'click',
    (event) => {
      once.abort();
      if (event.target instanceof Node && element.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    options,
  );
  // A press that never becomes a click (released somewhere else) must not cost the next one.
  window.addEventListener('pointerdown', () => once.abort(), options);
  window.addEventListener('keydown', () => once.abort(), options);
}

/**
 * The shared part of every popover.
 * @param {HTMLElement} anchor
 * @param {HTMLElement} content the popover's root element
 * @param {object} options
 * @param {'dialog'|'menu'} options.role
 * @param {string} [options.label]
 * @param {(reason: CloseReason) => void} [options.onClose]
 * @param {() => (HTMLElement|null|undefined)} [options.focus] what takes focus on opening; default: the first tab stop
 * @param {(event: KeyboardEvent) => boolean} [options.onKeydown] sees every key pressed inside the popover first,
 *   and Escape wherever it is pressed; returns true when it has dealt with the key
 * @returns {PopoverHandle}
 */
function open(anchor, content, { role, label, onClose, focus, onKeydown }) {
  closePopover('replaced');

  const layer = document.querySelector('[data-slot="layer"]');
  const listeners = new AbortController();
  const { signal } = listeners;

  content.setAttribute('role', role);
  if (label) content.setAttribute('aria-label', label);
  anchor.setAttribute('aria-haspopup', role);
  anchor.setAttribute('aria-expanded', 'true');
  layer.append(content);

  const place = () => {
    // The width a layer takes depends on where it starts, so it is measured from the corner.
    content.style.setProperty('--x', '0px');
    const box = anchor.getBoundingClientRect();
    const width = content.offsetWidth;
    const height = content.offsetHeight;
    const maxX = layer.clientWidth - width - MARGIN;
    const maxY = layer.clientHeight - height - MARGIN;
    const x = box.left <= maxX ? box.left : box.right - width;
    const below = box.bottom + GAP;
    const above = box.top - GAP - height;
    let y = below;
    if (below > maxY) y = above >= MARGIN || box.top > layer.clientHeight - box.bottom ? above : below;
    content.style.setProperty('--x', `${Math.round(Math.max(MARGIN, Math.min(x, maxX)))}px`);
    content.style.setProperty('--y', `${Math.round(Math.max(MARGIN, Math.min(y, maxY)))}px`);
  };

  // The calendar changes height with the month, and a menu when its field takes over.
  const resizes = new ResizeObserver(place);

  /** @type {PopoverHandle} */
  const handle = { element: content, close, reposition: place };

  /**
   * @param {CloseReason} [reason]
   * @returns {boolean} false when it was closed already
   */
  function close(reason = 'api') {
    if (current !== handle) return false;
    current = null;
    listeners.abort();
    resizes.disconnect();
    const heldFocus = content.contains(document.activeElement);
    content.remove();
    anchor.setAttribute('aria-expanded', 'false');
    const chosen = reason === 'select' || reason === 'escape' || reason === 'tab';
    const rescued = heldFocus && (reason === 'api' || reason === 'scroll');
    // An anchor that was scrolled out of view is not pulled back into it.
    if ((chosen || rescued) && anchor.isConnected) anchor.focus({ preventScroll: reason === 'scroll' });
    onClose?.(reason);
    return true;
  }

  const follow = () => {
    if (anchor.isConnected && inView(anchor)) place();
    else close('scroll');
  };

  document.addEventListener(
    'pointerdown',
    (event) => {
      const target = event.target;
      if (!(target instanceof Node) || content.contains(target)) return;
      const onAnchor = anchor.contains(target);
      close('outside');
      if (onAnchor) {
        swallowClick(anchor);
        // Not every browser focuses a button that is pressed.
        anchor.focus({ preventScroll: true });
      }
    },
    { capture: true, signal },
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (isComposing(event)) return;
      const inside = event.target instanceof Node && content.contains(event.target);
      const stop = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if ((inside || event.key === 'Escape') && onKeydown?.(event)) return stop();
      if (event.key === 'Escape') {
        stop();
        close('escape');
      } else if (event.key === 'Tab' && inside) {
        const stops = tabStops(content);
        const edge = event.shiftKey ? stops[0] : stops.at(-1);
        const here = document.activeElement;
        if (here === edge || here === content || stops.length === 0) {
          stop();
          (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
        }
      }
    },
    { capture: true, signal },
  );

  window.addEventListener('resize', follow, { signal });
  // Scroll events do not bubble; capturing on the window hears every scrolling box.
  window.addEventListener(
    'scroll',
    (event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) follow();
    },
    { capture: true, passive: true, signal },
  );

  current = handle;
  place();
  resizes.observe(content);
  (focus?.() ?? tabStops(content)[0] ?? content).focus({ preventScroll: true });
  return handle;
}

/**
 * Open any content as a popover beside an anchor.
 * @param {HTMLElement} anchor the control it belongs to; it gets `aria-expanded` and takes focus back
 * @param {HTMLElement} content the popover's root element, normally a clone of a template whose root is a
 *   floating layer in the stylesheet, as `tpl-menu` and `tpl-datepop` are. It is removed from the page on closing.
 * @param {object} [options]
 * @param {string} [options.label] accessible name
 * @param {'dialog'|'menu'} [options.role] default 'dialog'
 * @param {() => (HTMLElement|null|undefined)} [options.focus] what takes focus on opening; default: the first control inside
 * @param {(reason: CloseReason) => void} [options.onClose]
 * @returns {PopoverHandle}
 */
export function openPopover(anchor, content, { label, role = 'dialog', focus, onClose } = {}) {
  return open(anchor, content, { label, role, focus, onClose });
}

/**
 * Close the open popover, if there is one.
 * @param {CloseReason} [reason] what onClose is told; default 'api'
 * @returns {boolean} true when one was open
 */
export function closePopover(reason = 'api') {
  return current ? current.close(reason) : false;
}

/**
 * @returns {boolean} true while a popover or menu is open
 */
export function isPopoverOpen() {
  return current !== null;
}

/* ---------- Menu ---------- */

/**
 * @typedef {object} MenuItem
 * @property {'radio'|'colors'|'separator'|'field'} [type] absent for a plain command
 * @property {string} [label]
 * @property {boolean} [checked] radio
 * @property {boolean} [disabled]
 * @property {boolean} [danger]
 * @property {string} [color] radio and field: a list colour key or 'none'
 * @property {number} [priority] radio: 0 to 3
 * @property {string} [value] colors: the colour chosen now
 * @property {string} [fieldLabel] field: the field's accessible name, when not "List name"
 * @property {(color?: string) => void} [onSelect]
 * @property {(text: string) => void} [onSubmit] field
 */

/**
 * Open a menu beside an anchor.
 * @param {HTMLElement} anchor
 * @param {MenuItem[]} items see the module comment
 * @param {object} [options]
 * @param {string} [options.label] accessible name
 * @param {(reason: CloseReason) => void} [options.onClose]
 * @returns {PopoverHandle}
 */
export function openMenu(anchor, items, { label, onClose } = {}) {
  const menu = clone('tpl-menu');
  /** The name field and the item it came from, while the field stands in for the menu. */
  let field = null;
  /** @type {PopoverHandle} */
  let handle;

  items.forEach((item, index) => {
    if (item.type === 'separator') return menu.append(clone('tpl-menu-separator'));
    if (item.type === 'colors') {
      const group = clone('tpl-menu-colors');
      for (const swatch of group.querySelectorAll('[data-color]')) {
        swatch.dataset.menuItem = String(index);
        swatch.setAttribute('aria-checked', String(swatch.dataset.color === item.value));
      }
      return menu.append(group);
    }
    const element = clone(item.type === 'radio' ? 'tpl-menu-radio' : 'tpl-menu-item');
    element.dataset.menuItem = String(index);
    element.querySelector('[data-slot="label"]').textContent = item.label;
    element.disabled = Boolean(item.disabled);
    element.toggleAttribute('data-danger', Boolean(item.danger));
    if (item.type === 'radio') {
      element.setAttribute('aria-checked', String(Boolean(item.checked)));
      if (item.color) element.dataset.color = item.color;
      if (item.priority !== undefined) element.dataset.priority = String(item.priority);
    }
    return menu.append(element);
  });

  /** @returns {HTMLElement[]} every item that can be chosen, in order (the colour row counts eight) */
  const choices = () =>
    Array.from(menu.querySelectorAll('[data-menu-item]')).filter((element) => !element.disabled && !element.closest('[hidden]'));

  /** @returns {HTMLElement[]} one stop per item: the colour row is entered at its chosen colour */
  const stops = () => {
    const found = new Map();
    for (const element of choices()) {
      const id = element.dataset.menuItem;
      if (!found.has(id) || element.getAttribute('aria-checked') === 'true') found.set(id, element);
    }
    return Array.from(found.values());
  };

  const focused = () => {
    const active = document.activeElement;
    return active instanceof HTMLElement && menu.contains(active) && active.dataset.menuItem !== undefined ? active : null;
  };

  /**
   * @param {HTMLElement[]} among
   * @param {number} from index of the starting point; -1 when focus is on none of them
   * @param {number} by 1 or -1
   */
  const step = (among, from, by) => {
    if (among.length === 0) return;
    const start = from === -1 && by < 0 ? 0 : from;
    among[(start + by + among.length) % among.length].focus();
  };

  const showField = (item, origin) => {
    const form = clone('tpl-list-name');
    const input = form.querySelector('#list-name');
    form.dataset.color = item.color ?? 'none';
    if (item.fieldLabel) input.setAttribute('aria-label', item.fieldLabel);
    for (const child of menu.children) child.hidden = true;
    // A menu may hold nothing but menu items, so while the field stands in it is a small dialog.
    menu.setAttribute('role', 'dialog');
    menu.append(form);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return hideField();
      handle.close('select');
      return item.onSubmit?.(text);
    });
    field = { form, origin };
    input.focus();
  };

  const hideField = () => {
    const { form, origin } = field;
    field = null;
    form.remove();
    for (const child of menu.children) child.hidden = false;
    menu.setAttribute('role', 'menu');
    origin.focus();
  };

  const choose = (element) => {
    const item = items[Number(element.dataset.menuItem)];
    if (item.type === 'field') return showField(item, element);
    // Closing first puts focus on the anchor, so that whatever the choice does next can move it on.
    handle.close('select');
    return item.type === 'colors' ? item.onSelect?.(element.dataset.color) : item.onSelect?.();
  };

  menu.addEventListener('click', (event) => {
    const element = event.target.closest('[data-menu-item]');
    if (element && !element.disabled) choose(element);
  });

  const onKeydown = (event) => {
    const { key } = event;
    if (field) {
      if (key === 'Escape') hideField();
      else if (key === 'Tab') handle.close('tab');
      else return false;
      return true;
    }
    if (key === 'Escape') return false;
    if (key === 'Tab') return handle.close('tab');
    if (event.ctrlKey || event.metaKey || event.altKey) return false;

    const here = focused();
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const among = stops();
      step(among, among.findIndex((element) => element.dataset.menuItem === here?.dataset.menuItem), key === 'ArrowDown' ? 1 : -1);
    } else if (key === 'Home') {
      stops()[0]?.focus();
    } else if (key === 'End') {
      stops().at(-1)?.focus();
    } else if (key === 'ArrowRight' || key === 'ArrowLeft') {
      const row = choices().filter((element) => element.dataset.menuItem === here?.dataset.menuItem);
      if (row.length > 1) step(row, row.indexOf(here), key === 'ArrowRight' ? 1 : -1);
    } else if (key === 'Enter' || key === ' ') {
      if (here) choose(here);
    } else if (key.length === 1) {
      const among = choices();
      const from = among.indexOf(here);
      const letter = key.toLowerCase();
      for (let i = 1; i <= among.length; i += 1) {
        const element = among[(from + i) % among.length];
        const name = element.getAttribute('aria-label') ?? element.textContent;
        if (name.trim().toLowerCase().startsWith(letter)) {
          element.focus();
          break;
        }
      }
    } else {
      return false;
    }
    return true;
  };

  // A menu of choices opens on the one in force. One that mixes commands with the colour row is
  // a menu of commands first: it opens on the first of them, not in the middle of the colours.
  const mixed = items.some((item) => item.type === 'colors');
  const first = () =>
    mixed
      ? choices().find((element) => element.getAttribute('role') === 'menuitem')
      : choices().find((element) => element.getAttribute('aria-checked') === 'true');

  handle = open(anchor, menu, { role: 'menu', label, onClose, onKeydown, focus: () => first() ?? stops()[0] });
  return handle;
}

/* ---------- Date popover ---------- */

/**
 * The same calendar date at midnight UTC, for printing only. Every calculation stays on day keys.
 * @param {string} key a valid day key
 * @returns {Date}
 */
function printable(key) {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

/** @param {string} key @returns {string} the first day of the key's month */
const firstOfMonth = (key) => `${key.slice(0, 8)}01`;

/** @param {string} key @returns {number} 0 (Monday) to 6 (Sunday) */
const weekColumn = (key) => (weekdayOf(key) + 6) % 7;

/**
 * Open the date popover beside an anchor.
 * @param {HTMLElement} anchor
 * @param {object} [options]
 * @param {string|null} [options.value] the date chosen now, as a day key
 * @param {string} [options.today] today's day key; default: the clock's
 * @param {(key: string|null) => void} [options.onPick] the chosen day key, or null for "No date"
 * @param {(reason: CloseReason) => void} [options.onClose]
 * @param {string} [options.label] accessible name; default 'Due date'
 * @param {string} [options.locale] for month and weekday names; default 'en-US'
 * @returns {PopoverHandle}
 */
export function openDatePopover(anchor, { value = null, today: givenToday, onPick, onClose, label = 'Due date', locale = 'en-US' } = {}) {
  const root = clone('tpl-datepop');
  const today = isKey(givenToday) ? givenToday : todayKey();
  const chosen = isKey(value) ? value : null;
  const monthLabel = root.querySelector('[data-slot="month"]');
  const weeks = Array.from(root.querySelector('[data-slot="weeks"]').children);
  const days = Array.from(root.querySelectorAll('[data-action="pick-day"]'));
  // Printable dates sit at midnight UTC, so they are printed in UTC whatever zone the page is in.
  const print = (parts) => {
    const format = new Intl.DateTimeFormat(locale, { ...parts, timeZone: 'UTC' });
    return (key) => format.format(printable(key));
  };
  const monthName = print({ month: 'long', year: 'numeric' });
  const fullDate = print({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const weekday = print({ weekday: 'short' });
  const weekdayAndDate = print({ weekday: 'short', month: 'short', day: 'numeric' });
  /** The first day of the month on show. */
  let shown = '';
  /** @type {PopoverHandle} */
  let handle;

  const choices = { today, tomorrow: addDays(today, 1), 'next-week': nextMonday(today), none: null };
  for (const [choice, key] of Object.entries(choices)) {
    const hint = root.querySelector(`[data-choice="${choice}"] [data-slot="hint"]`);
    if (hint && key) hint.textContent = choice === 'next-week' ? weekdayAndDate(key) : weekday(key);
  }

  /** @param {string} key @returns {HTMLElement} the button of a day in the month on show */
  const buttonOf = (key) => days[weekColumn(shown) + diffDays(shown, key)];

  /**
   * @param {string|null} first the first day of the month to show; anything else (a month outside the years 0000 to 9999) changes nothing
   * @param {string} [stop] the day that Tab reaches; default: the chosen day, else today, else the 1st
   */
  const show = (first, stop) => {
    if (!isKey(first)) return;
    shown = first;
    const next = firstOfNextMonth(first);
    const length = next ? diffDays(first, next) : 31;
    const offset = weekColumn(first);
    const inMonth = (key) => key !== null && firstOfMonth(key) === first;
    const tabStop = stop ?? (inMonth(chosen) ? chosen : inMonth(today) ? today : first);
    monthLabel.textContent = monthName(first);
    days.forEach((button, index) => {
      const number = index - offset + 1;
      const key = number >= 1 && number <= length ? addDays(first, number - 1) : null;
      button.hidden = key === null;
      button.textContent = key ? String(number) : '';
      button.tabIndex = key === tabStop ? 0 : -1;
      if (key) button.setAttribute('aria-label', fullDate(key));
      else button.removeAttribute('aria-label');
      if (key === today) button.setAttribute('aria-current', 'date');
      else button.removeAttribute('aria-current');
      if (key !== null && key === chosen) button.setAttribute('aria-pressed', 'true');
      else button.removeAttribute('aria-pressed');
      if (key) button.dataset.date = key;
      else delete button.dataset.date;
    });
    weeks.forEach((week, row) => {
      week.hidden = row * 7 + 7 <= offset || row * 7 >= offset + length;
    });
  };

  /** @param {string|null} key the day to move focus to, showing its month first if need be */
  const focusDay = (key) => {
    if (!key) return;
    if (firstOfMonth(key) !== shown) {
      show(firstOfMonth(key), key);
    } else {
      // Within the month only the tab stop moves; rewriting the month's name would announce it again.
      for (const button of days) button.tabIndex = button.dataset.date === key ? 0 : -1;
    }
    buttonOf(key).focus();
  };

  /**
   * @param {string} key
   * @param {number} by months
   * @returns {string|null} the same day number a month away, or that month's last day when it is shorter
   */
  const monthAway = (key, by) => {
    const here = firstOfMonth(key);
    const first = by > 0 ? firstOfNextMonth(here) : firstOfMonth(addDays(here, -1) ?? '');
    const after = firstOfNextMonth(first);
    if (!isKey(first) || !after) return null;
    return addDays(first, Math.min(diffDays(here, key), diffDays(first, after) - 1));
  };

  const pick = (key) => {
    handle.close('select');
    onPick?.(key);
  };

  root.addEventListener('click', (event) => {
    const control = event.target.closest('[data-action]');
    if (!control) return;
    const { action } = control.dataset;
    if (action === 'pick-date') pick(choices[control.dataset.choice]);
    else if (action === 'pick-day') pick(control.dataset.date);
    else if (action === 'prev-month') show(firstOfMonth(addDays(shown, -1) ?? ''));
    else if (action === 'next-month') show(firstOfNextMonth(shown));
  });

  const onKeydown = (event) => {
    const key = event.target.closest?.('[data-action="pick-day"]')?.dataset.date;
    if (!key || event.ctrlKey || event.metaKey || event.altKey) return false;
    switch (event.key) {
      case 'ArrowLeft': focusDay(addDays(key, -1)); break;
      case 'ArrowRight': focusDay(addDays(key, 1)); break;
      case 'ArrowUp': focusDay(addDays(key, -7)); break;
      case 'ArrowDown': focusDay(addDays(key, 7)); break;
      case 'Home': focusDay(addDays(key, -weekColumn(key))); break;
      case 'End': focusDay(addDays(key, 6 - weekColumn(key))); break;
      case 'PageUp': focusDay(monthAway(key, -1)); break;
      case 'PageDown': focusDay(monthAway(key, 1)); break;
      case 'Enter':
      case ' ': pick(key); break;
      default: return false;
    }
    return true;
  };

  const start = chosen ?? today;
  show(firstOfMonth(start));
  handle = open(anchor, root, { role: 'dialog', label, onClose, onKeydown, focus: () => buttonOf(start) });
  return handle;
}
