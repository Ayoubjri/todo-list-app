/**
 * Navigation: the four views with their counts, the lists, the save status line, and on
 * small screens the index bar with the lists panel that the `Lists` button opens.
 *
 * Owns `#nav` and everything inside it. The same markup is a sidebar from 900px and three
 * pieces below that (search strip, index bar, lists panel); the stylesheet does the layout,
 * this module only keeps the state attributes in step (CLASSES.md, "Navigation").
 *
 * Exports:
 *   createNav(root, actions)  →  { render(nav), focusPanel(), focusListsButton(), panelHasFocus() }
 *
 * `nav` is the `nav` part of the view model built in app.js:
 *   {
 *     views: [{ key: 'all'|'today'|'upcoming'|'completed', count: string, current: boolean }],
 *     lists: [{ id, name, color, count: string, current: boolean }],
 *     status: { kind: 'account'|'saving'|'browser'|'browser-only'|'memory'|null, text },
 *     narrow,      the window is below 900px: the lists are in the panel
 *     listsOpen,   the panel is open (only ever true while narrow)
 *   }
 *
 * Views and lists are real links: following one changes the hash, and app.js turns the
 * `hashchange` into `actions.navigate`. This module never navigates by itself.
 *
 * Not here yet (hidden through NOT_WIRED_YET in app.js): the search form, `New list`, each
 * list's options button, `Keyboard shortcuts`. Whoever wires one adds a branch to the
 * delegated `click` listener below and calls an action.
 */
import { cloneTemplate, control, focusOn, setAttr, setText, slot } from './dom.js';

/**
 * @param {HTMLElement} root  `#nav`
 * @param {object} actions    the commands from actions.js
 */
export function createNav(root, actions) {
  const panel = root.querySelector('#lists-panel');
  const listsButton = root.querySelector('#lists-button');
  const listsElement = slot(root, 'lists');
  const tabs = [...slot(root, 'list-tabs').children];
  const status = slot(root, 'status');
  const statusText = slot(root, 'status-text');
  /** @type {Map<string, { link: HTMLElement, count: HTMLElement|null }>} */
  const views = new Map();
  for (const link of root.querySelectorAll('[data-view]')) views.set(link.dataset.view, { link, count: slot(link, 'count') });
  /** @type {Map<string, { element: HTMLElement, parts: object }>} */
  const rows = new Map();

  const isOpen = () => root.hasAttribute('data-lists-open');

  // ---------------------------------------------------------------- events (delegated)

  root.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'toggle-lists') actions.toggleLists();
    else if (action === 'close-lists') actions.closeLists();
    // A link to another view closes the panel when the hash changes (actions.navigate). One to
    // the view already shown changes nothing, so the choice is honoured here.
    else if (isOpen() && event.target.closest('a')?.hash === window.location.hash) actions.closeLists();
  });

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    event.preventDefault();
    actions.closeLists();
  });

  // ---------------------------------------------------------------- the parts of a render

  function createRow(id) {
    const element = cloneTemplate('tpl-nav-list', id);
    const entry = {
      element,
      parts: { link: slot(element, 'link'), name: slot(element, 'name'), count: slot(element, 'count'), options: control(element, 'list-options') },
    };
    // A list id is letters, digits, hyphens and underscores (model.js), so it needs no escaping here.
    entry.parts.link.setAttribute('href', `#list-${id}`);
    rows.set(id, entry);
    return entry;
  }

  function renderLists(lists) {
    const wanted = new Set(lists.map((list) => list.id));
    for (const [id, entry] of rows) {
      if (wanted.has(id)) continue;
      rows.delete(id);
      entry.element.remove();
    }
    let cursor = listsElement.firstElementChild;
    for (const list of lists) {
      const { element, parts } = rows.get(list.id) ?? createRow(list.id);
      setAttr(element, 'data-color', list.color);
      setText(parts.name, list.name);
      setText(parts.count, list.count);
      setAttr(parts.link, 'aria-current', list.current ? 'page' : null);
      setAttr(parts.options, 'aria-label', `List options for “${list.name}”`);
      if (element === cursor) cursor = element.nextElementSibling;
      else listsElement.insertBefore(element, cursor);
    }
    // The Lists button carries the colours of the first few lists as its mark.
    tabs.forEach((tab, index) => setAttr(tab, 'data-color', lists[index]?.color));
  }

  return {
    /** @param {object} nav  the `nav` part of the view model (see the top of this file) */
    render(nav) {
      for (const view of nav.views) {
        const { link, count } = views.get(view.key);
        setAttr(link, 'aria-current', view.current ? 'page' : null);
        if (count) setText(count, view.count);
      }
      renderLists(nav.lists);
      setAttr(status, 'data-status', nav.status.kind);
      setText(statusText, nav.status.text);

      setAttr(root, 'data-lists-open', nav.listsOpen);
      setAttr(listsButton, 'aria-expanded', String(nav.listsOpen));
      setAttr(listsButton, 'data-current', nav.lists.some((list) => list.current));
      // The closed panel fades out before the stylesheet hides it; inert keeps it out of reach meanwhile.
      const shut = nav.narrow && !nav.listsOpen;
      if (panel.inert !== shut) panel.inert = shut;
    },

    /**
     * Move focus to the first control of the lists panel.
     * @returns {boolean} false when the panel holds no control that can take focus
     */
    focusPanel() {
      for (const candidate of panel.querySelectorAll('a[href], button, input')) {
        if (!candidate.closest('[hidden]') && focusOn(candidate)) return true;
      }
      return false;
    },

    /** Move focus to the `Lists` button (where it returns when the panel closes). */
    focusListsButton() {
      focusOn(listsButton);
    },

    /** Whether keyboard focus is inside the lists panel (it is about to be lost if the panel closes). */
    panelHasFocus: () => panel.contains(document.activeElement),
  };
}
