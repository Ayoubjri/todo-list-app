/**
 * Drag to reorder: pointer-driven reordering of the rows of one flat list. Owns the gesture (press
 * on a handle, lift, follow, make room, scroll at the edges, drop or cancel) and the state
 * attributes the stylesheet draws it with. It does not know what the rows are: the new position is
 * reported through `onMove`, and moving by keyboard belongs to whoever owns the keys.
 *
 * Exports
 *   enableDragSort(list, { itemSelector, handleSelector, getId, isEnabled, onMove })   returns { cancel(), destroy() }
 *
 * - Rows are the list's own children that match `itemSelector`; they are looked up afresh at the start
 *   of every drag, so rows may come and go between drags. Rows may differ in height.
 * - A drag starts on a `handleSelector` element inside a row, with the primary mouse button, a pen
 *   or a finger, once the pointer has moved 4px. The handle needs `touch-action: none`.
 * - While dragging, the list has `data-sorting` and the lifted row `data-dragging`, `--drag-y` and
 *   `--gap-y`; every row that makes room has `--shift` (all in px). The nearest scrolling box around
 *   the list scrolls while the pointer is within 48px of its top or bottom edge.
 * - Drop: when the position changed, the rows are put in their new order in the page and
 *   `onMove({ id, fromIndex, toIndex })` is called (indexes among the rows, `id` from `getId(row)`).
 *   A renderer that then renders the same order has nothing left to move.
 * - Escape, `pointercancel`, losing the pointer capture or the window losing focus cancels: every row
 *   and the scroll position go back, and `onMove` is not called.
 * - The click that would end the gesture is swallowed, so a drag never opens anything.
 * - Nothing is animated from here; the stylesheet moves the rows and stops doing so under reduced motion.
 */

/** How far the pointer moves before a press becomes a drag, in px. */
const THRESHOLD = 4;
/** How close to the scrolling box's top or bottom edge the pointer starts it scrolling, in px. */
const EDGE = 48;
/** The scrolling speed at the edge itself, in px per second; it falls to nothing 48px inside. */
const TOP_SPEED = 900;

/**
 * @param {Element} element
 * @returns {Element} the nearest box around the element that scrolls up and down
 */
function scrollingBox(element) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === 'auto' || overflowY === 'scroll') return parent;
  }
  return document.scrollingElement ?? document.documentElement;
}

/**
 * Let the rows of a list be reordered by dragging their handles.
 * @param {HTMLElement} list the element whose children are the rows
 * @param {object} options
 * @param {string} options.itemSelector matches a row
 * @param {string} options.handleSelector matches the handle inside a row
 * @param {(row: HTMLElement) => string} options.getId the id reported for a row
 * @param {() => boolean} [options.isEnabled] asked at the start of every drag; default: always
 * @param {(move: { id: string, fromIndex: number, toIndex: number }) => void} options.onMove
 * @returns {{ cancel: () => void, destroy: () => void }} cancel() puts a drag in progress back, for
 *   an owner whose rows are about to change; destroy() does that and removes every listener
 */
export function enableDragSort(list, { itemSelector, handleSelector, getId, isEnabled = () => true, onMove }) {
  const life = new AbortController();
  /** A press on a handle that has not moved far enough to be a drag. */
  let press = null;
  /** The drag in progress. */
  let drag = null;
  /** Stops waiting for the click to swallow. */
  let swallowing = null;

  const setPx = (element, name, value) => {
    if (value) element.style.setProperty(name, `${value}px`);
    else element.style.removeProperty(name);
  };

  /** Keep the click that ends this gesture from reaching anything. */
  const swallowClick = () => {
    swallowing?.abort();
    const once = new AbortController();
    swallowing = once;
    const options = { capture: true, signal: once.signal };
    window.addEventListener(
      'click',
      (event) => {
        once.abort();
        event.preventDefault();
        event.stopPropagation();
      },
      options,
    );
    // A drag that ends without a click (touch, or released after Escape) must not cost the next one.
    window.addEventListener('pointerdown', () => once.abort(), options);
    window.addEventListener('keydown', () => once.abort(), options);
  };

  /** Move the lifted row to where the pointer is and open the gap where it would land. */
  const follow = () => {
    const { boxes, from, item, items, scroller } = drag;
    const own = boxes[from];
    const last = boxes.at(-1);
    const wanted = drag.clientY + scroller.scrollTop - drag.startY;
    const offset = Math.max(boxes[0].top - own.top, Math.min(wanted, last.top + last.height - own.height - own.top));
    const top = own.top + offset;
    let to = from;
    let gap = 0;
    items.forEach((row, index) => {
      if (index === from) return;
      const middle = boxes[index].top + boxes[index].height / 2;
      const steps = index < from ? top < middle : top + own.height > middle;
      if (steps) {
        to = index < from ? Math.min(to, index) : Math.max(to, index);
        gap += index < from ? -boxes[index].height : boxes[index].height;
      }
      setPx(row, '--shift', steps ? (index < from ? own.height : -own.height) : 0);
    });
    drag.to = to;
    setPx(item, '--drag-y', offset);
    setPx(item, '--gap-y', gap);
  };

  /** Scroll the box while the pointer is near its top or bottom edge, faster the nearer it is. */
  const scroll = (now) => {
    if (!drag) return;
    const { scroller } = drag;
    const elapsed = Math.min(now - (drag.lastFrame ?? now), 50);
    drag.lastFrame = now;
    const box = scroller.getBoundingClientRect();
    const top = Math.max(box.top, 0);
    const bottom = Math.min(box.bottom, window.innerHeight);
    const depth = Math.max(top + EDGE - drag.clientY, drag.clientY - (bottom - EDGE));
    if (depth > 0) {
      const direction = drag.clientY < top + EDGE ? -1 : 1;
      // Whole pixels only: a box does not scroll by less, so the fractions are carried over.
      drag.carry += (direction * TOP_SPEED * Math.min(depth / EDGE, 1) * elapsed) / 1000;
      const whole = Math.trunc(drag.carry);
      if (whole) {
        drag.carry -= whole;
        const before = scroller.scrollTop;
        scroller.scrollTop = before + whole;
        if (scroller.scrollTop !== before) follow();
      }
    } else {
      drag.carry = 0;
    }
    drag.frame = requestAnimationFrame(scroll);
  };

  /** End the drag and clear everything it set. @returns the drag that ended */
  const finish = () => {
    const ended = drag;
    drag = null;
    cancelAnimationFrame(ended.frame);
    ended.gesture.abort();
    list.removeAttribute('data-sorting');
    ended.item.removeAttribute('data-dragging');
    for (const row of ended.items) row.style.removeProperty('--shift');
    ended.item.style.removeProperty('--drag-y');
    ended.item.style.removeProperty('--gap-y');
    swallowClick();
    return ended;
  };

  const cancel = () => {
    press = null;
    if (!drag) return;
    const { handle, pointerId, scroller, scrollStart } = finish();
    scroller.scrollTop = scrollStart;
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  };

  const drop = () => {
    const { from, item, items, to } = finish();
    if (to === from) return;
    const focused = document.activeElement;
    // The other rows move around the lifted one, which stays put and so keeps focus and the pointer.
    if (to > from) item.before(...items.slice(from + 1, to + 1));
    else item.after(...items.slice(to, from));
    if (focused instanceof HTMLElement && focused !== document.activeElement && focused.isConnected) {
      focused.focus({ preventScroll: true });
    }
    onMove({ id: getId(item), fromIndex: from, toIndex: to });
  };

  const lift = (event) => {
    const { handle, item, pointerId, startY } = press;
    press = null;
    const items = Array.from(list.children).filter((row) => row.matches(itemSelector));
    const scroller = scrollingBox(list);
    const scrollStart = scroller.scrollTop;
    // Measured in the scrolling box's own terms, so that scrolling during the drag changes nothing.
    const boxes = items.map((row) => {
      const box = row.getBoundingClientRect();
      return { top: box.top + scrollStart, height: box.height };
    });
    const gesture = new AbortController();
    drag = {
      handle, item, items, boxes, pointerId, scroller, scrollStart, gesture,
      from: items.indexOf(item),
      to: items.indexOf(item),
      startY: startY + scrollStart,
      clientY: event.clientY,
      carry: 0,
      frame: 0,
    };
    list.toggleAttribute('data-sorting', true);
    item.toggleAttribute('data-dragging', true);
    window.addEventListener(
      'keydown',
      (keyEvent) => {
        if (keyEvent.key !== 'Escape') return;
        // Escape belongs to the drag alone: nothing behind it closes as well.
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cancel();
      },
      { capture: true, signal: gesture.signal },
    );
    window.addEventListener('blur', cancel, { signal: gesture.signal });
    document.addEventListener('selectstart', (selectEvent) => selectEvent.preventDefault(), { signal: gesture.signal });
    follow();
    drag.frame = requestAnimationFrame(scroll);
  };

  list.addEventListener(
    'pointerdown',
    (event) => {
      if (press || drag || !event.isPrimary || event.button !== 0) return;
      const handle = event.target.closest(handleSelector);
      const item = handle?.closest(itemSelector);
      if (!item || item.parentElement !== list || !isEnabled()) return;
      // Captured from the start: the first 4px may already leave a small handle.
      handle.setPointerCapture(event.pointerId);
      press = { handle, item, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
    },
    { signal: life.signal },
  );

  list.addEventListener(
    'pointermove',
    (event) => {
      if (drag && event.pointerId === drag.pointerId) {
        drag.clientY = event.clientY;
        follow();
      } else if (press && event.pointerId === press.pointerId) {
        if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) >= THRESHOLD) lift(event);
      }
    },
    { signal: life.signal },
  );

  list.addEventListener(
    'pointerup',
    (event) => {
      if (drag && event.pointerId === drag.pointerId) drop();
      else if (press && event.pointerId === press.pointerId) press = null;
    },
    { signal: life.signal },
  );

  const cancelFor = (event) => {
    if ((drag ?? press)?.pointerId === event.pointerId) cancel();
  };
  list.addEventListener('pointercancel', cancelFor, { signal: life.signal });
  // After a drop the capture goes by itself, and by then there is no drag left to cancel.
  list.addEventListener('lostpointercapture', cancelFor, { signal: life.signal });

  return {
    cancel,
    destroy() {
      cancel();
      swallowing?.abort();
      life.abort();
    },
  };
}
