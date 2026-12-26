/**
 * Navigation: the search field, the four views with their counts, the lists with their
 * options, `New list`, `Keyboard shortcuts`, the save status line, and on small screens the
 * index bar with the lists panel that the `Lists` button opens.
 *
 * Owns `#nav` and everything inside it. The same markup is a sidebar from 900px and three
 * pieces below that (search strip, index bar, lists panel); the stylesheet does the layout,
 * this module only keeps the state attributes in step (CLASSES.md, "Navigation").
 *
 * Exports:
 *   createNav(root, actions)  →  { render(nav), focusPanel(), focusListsButton(), panelHasFocus(),
 *                                  focusNameField(), focusList(id, part), focusNewList(), focusSearch(),
 *                                  searchHasFocus() }
 *
 * `nav` is the `nav` part of the view model built in app.js:
 *   {
 *     views: [{ key: 'all'|'today'|'upcoming'|'completed', count: string, current: boolean }],
 *     lists: [{ id, name, color, count: string, current: boolean }],
 *     status: { kind: 'account'|'saving'|'browser'|'browser-only'|'memory'|null, text },
 *     search,      what the search field holds
 *     naming,      the name field: null, or { key, name, color } where key is 'new' (it stands in
 *                  for `New list`) or the id of the list that is being renamed
 *     locked,      the store accepts no changes: `New list` and the options buttons are disabled
 *     narrow,      the window is below 900px: the lists are in the panel
 *     listsOpen,   the panel is open (only ever true while narrow)
 *   }
 *
 * Views and lists are real links: following one changes the hash, and app.js turns the
 * `hashchange` into `actions.navigate`. This module never navigates by itself.
 *
 * The search field's text lives in app.js like the add-task field's: typing calls
 * `actions.setSearch(text)`, and the field is written only when it differs from the model,
 * which it never does while the person types.
 *
 * The name field (`tpl-list-name`) is one element, put into the row it stands in for while
 * `nav.naming` says so. What is typed in it stays in the field; Enter or leaving the field
 * hands it to `actions.nameList`, Escape calls `actions.cancelNaming`. Every other Escape is
 * a shortcut like any key (app.js): it closes the panel, then ends a search.
 *
 * A list's options menu floats in the layer outside the navigation (ui/popover.js). It is
 * closed before its row goes. A row that leaves while it holds focus hands focus to the same
 * control of the next list, else the one before, else to `New list`.
 */
import { cloneTemplate, control, focusOn, isComposing, setAttr, setText, slot } from './dom.js';
import { openMenu } from './popover.js';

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
  const searchInput = root.querySelector('#search');
  const newListRow = slot(root, 'new-list');
  const newListButton = control(root, 'new-list');
  /** @type {Map<string, { link: HTMLElement, count: HTMLElement|null }>} */
  const views = new Map();
  for (const link of root.querySelectorAll('[data-view]')) views.set(link.dataset.view, { link, count: slot(link, 'count') });
  /** @type {Map<string, { element: HTMLElement, parts: object }>} */
  const rows = new Map();
  /** The model last drawn. */
  let drawn = null;
  /** The name field while it is in the page: { key, form, input, host }, `host` being the row it stands in. */
  let nameField = null;
  /** The options menu that is open: { id, handle }. */
  let menu = null;

  const isOpen = () => root.hasAttribute('data-lists-open');

  // ---------------------------------------------------------------- events (delegated)

  root.addEventListener('click', (event) => {
    const pressed = event.target.closest('[data-action]');
    const action = pressed?.dataset.action;
    if (action === 'toggle-lists') {
      actions.toggleLists();
    } else if (action === 'close-lists') {
      actions.closeLists();
    } else if (action === 'clear-search') {
      actions.clearSearch();
      focusOn(searchInput);
    } else if (action === 'new-list') {
      actions.newList();
    } else if (action === 'list-options') {
      openOptions(pressed);
    } else if (action === 'show-shortcuts') {
      actions.showShortcuts();
    } else if (event.target.closest('a')) {
      // Choosing a view ends a search, also when it is the view the search would return to.
      if (drawn.search !== '') actions.clearSearch();
      // A link to another view closes the panel when the hash changes (actions.navigate). One to
      // the view already shown changes nothing, so the choice is honoured here.
      if (isOpen() && event.target.closest('a').hash === window.location.hash) actions.closeLists();
    }
  });

  root.addEventListener('input', (event) => {
    if (event.target === searchInput) actions.setSearch(searchInput.value);
  });

  // Enter in a field: there is nowhere to submit to.
  root.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.target === nameField?.form) actions.nameList(nameField.input.value);
    else if (event.target.dataset.form === 'search') actions.searchNow();
  });

  root.addEventListener('focusout', (event) => {
    // A window that goes to the background takes focus from the field without the person
    // leaving it: the field is then still the page's active element, and nothing is decided.
    if (event.target !== nameField?.input || document.activeElement === nameField.input) return;
    const wasOpen = isOpen();
    actions.nameList(nameField.input.value, { leaving: true });
    // A tap on nothing that created a list closed the panel under a focus that went nowhere.
    if (wasOpen && !isOpen() && event.relatedTarget === null) focusOn(listsButton);
  });

  // Escape in the name field takes the field away and nothing more.
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || isComposing(event) || event.target !== nameField?.input) return;
    actions.cancelNaming();
    event.preventDefault();
  });

  /** Open a list's options beside its button: Rename, the colours, Delete list. */
  function openOptions(button) {
    const id = button.closest('[data-list-id]').dataset.listId;
    const list = drawn.lists.find((item) => item.id === id);
    if (!list) return;
    const mine = { id, handle: null };
    menu = mine;
    mine.handle = openMenu(
      button,
      [
        { label: 'Rename', onSelect: () => actions.renameList(id) },
        { type: 'colors', value: list.color, onSelect: (color) => actions.setListColor(id, color) },
        { type: 'separator' },
        { label: 'Delete list', danger: true, onSelect: () => actions.deleteList(id) },
      ],
      {
        label: 'List options',
        onClose: () => {
          if (menu === mine) menu = null;
        },
      },
    );
  }

  // ---------------------------------------------------------------- the parts of a render

  function createRow(id) {
    const element = cloneTemplate('tpl-nav-list', id);
    element.dataset.listId = id;
    const entry = {
      element,
      parts: { link: slot(element, 'link'), name: slot(element, 'name'), count: slot(element, 'count'), options: control(element, 'list-options') },
    };
    // A list id is letters, digits, hyphens and underscores (model.js), so it needs no escaping here.
    entry.parts.link.setAttribute('href', `#list-${id}`);
    rows.set(id, entry);
    return entry;
  }

  /** The nearest list after `element`, else before it, that stays. */
  function neighbourOf(element, staying) {
    for (const step of ['nextElementSibling', 'previousElementSibling']) {
      for (let other = element[step]; other; other = other[step]) {
        if (staying.has(other.dataset.listId)) return other.dataset.listId;
      }
    }
    return null;
  }

  function takeNameFieldOut() {
    const { form, host } = nameField;
    // Cleared first, so that the field's own `focusout` finds nothing left to decide.
    nameField = null;
    form.remove();
    setAttr(host, 'data-editing', false);
  }

  function putNameFieldIn(naming) {
    const host = naming.key === 'new' ? newListRow : rows.get(naming.key)?.element;
    if (!host) return;
    const form = cloneTemplate('tpl-list-name');
    const input = form.querySelector('#list-name');
    input.value = naming.name;
    host.append(form);
    setAttr(host, 'data-editing', true);
    nameField = { key: naming.key, form, input, host };
  }

  function renderLists(lists, locked) {
    const wanted = new Set(lists.map((list) => list.id));
    const active = listsElement.contains(document.activeElement) ? document.activeElement : null;
    /** Set when the row that holds focus is about to go: where focus should land instead. */
    let handOver = null;
    for (const [id, entry] of rows) {
      if (wanted.has(id)) continue;
      if (menu?.id === id) menu.handle.close();
      if (active && entry.element.contains(active)) {
        handOver = { id: neighbourOf(entry.element, wanted), part: active === entry.parts.link ? 'link' : 'options' };
      }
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
      // A button that goes quiet while it holds focus hands the focus to its row's link.
      if (locked && document.activeElement === parts.options) focusOn(parts.link);
      if (parts.options.disabled !== locked) parts.options.disabled = locked;
      if (element === cursor) cursor = element.nextElementSibling;
      else listsElement.insertBefore(element, cursor);
    }
    // The Lists button carries the colours of the first few lists as its mark.
    tabs.forEach((tab, index) => setAttr(tab, 'data-color', lists[index]?.color));
    if (handOver && !(handOver.id !== null && focusList(handOver.id, handOver.part)) && !focusOn(newListButton)) actions.focusMain();
  }

  /**
   * Move focus to a list's row.
   * @param {string} id
   * @param {'link'|'options'} [part]  the row's link, or its options button
   * @returns {boolean} false when the list has no row, or the row cannot take focus (the closed panel)
   */
  function focusList(id, part = 'link') {
    return focusOn(rows.get(id)?.parts[part]);
  }

  return {
    /** @param {object} nav  the `nav` part of the view model (see the top of this file) */
    render(nav) {
      drawn = nav;
      for (const view of nav.views) {
        const { link, count } = views.get(view.key);
        setAttr(link, 'aria-current', view.current ? 'page' : null);
        if (count) setText(count, view.count);
      }
      if (searchInput.value !== nav.search) searchInput.value = nav.search;

      // Nothing can be changed any more: a menu of changes closes, and focus leaves `New list` before it goes quiet.
      if (nav.locked) menu?.handle.close();
      if (nav.locked && document.activeElement === newListButton) actions.focusMain();
      if (newListButton.disabled !== nav.locked) newListButton.disabled = nav.locked;
      // The name field leaves before the rows are sorted out (its row may be going), and arrives after.
      if (nameField !== null && nameField.key !== nav.naming?.key) takeNameFieldOut();
      renderLists(nav.lists, nav.locked);
      if (nav.naming !== null && nameField === null) putNameFieldIn(nav.naming);
      if (nameField !== null) setAttr(nameField.form, 'data-color', nav.naming.color);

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

    /**
     * Move focus to the name field, with its text selected, ready to be typed over.
     * @returns {boolean} false when no name is being asked for
     */
    focusNameField() {
      if (!focusOn(nameField?.input)) return false;
      nameField.input.select();
      return true;
    },

    focusList,

    /**
     * Move focus to `New list`.
     * @returns {boolean} false when the button cannot take focus (disabled, or in the closed panel)
     */
    focusNewList: () => focusOn(newListButton),

    /**
     * Move focus to the search field.
     * @returns {boolean}
     */
    focusSearch: () => focusOn(searchInput),

    /** Whether the person is in the search field (for the snapshot a reload keeps). */
    searchHasFocus: () => document.activeElement === searchInput,
  };
}
