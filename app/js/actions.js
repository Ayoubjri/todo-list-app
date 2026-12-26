/**
 * Every command a person can give, in one place. Interface modules call these from their
 * event handlers and do nothing else: an action changes the data or the interface state,
 * registers the undo, shows the toast, makes the announcement and settles focus. That is
 * what makes a button, a menu item and a keyboard shortcut behave identically.
 *
 * Exports:
 *   createActions({ store, app, ui })  →  the actions object
 *
 *   store   the data store (store.js)
 *   app     the interface state and the render loop, from app.js:
 *             app.state             read-only: { view, today, pages, draft, editingId, sort, search, searchFrom, naming, narrow, listsOpen, ... }
 *             app.set(patch)        change interface state (a render follows)
 *             app.remember(patch)   keep some preferences for the next visit ('todolist:ui')
 *             app.edit(id)          the task whose editor is open, or null for none (a render follows)
 *             app.show(view, hash, place)   change the view and the address, optionally to `{ scroll, pages }` of it; true when the view did change
 *             app.listIsGone(view)  whether a view is a list that the store knows it does not hold
 *             app.scrollTop()       how far the main region is scrolled
 *             app.model()           the view model as it would be drawn now
 *             app.hold(task), app.release(id)   lingering
 *             app.draft()           what the add-task field would add now: { title, due, priority, list }
 *             app.orderAtTop()      the order that puts a new task above every row that reads as open
 *             app.tasksInView()     every task of the view in the order it shows them, those beyond `Show more` included
 *             app.flush()           draw now, so that focus can be given to what was just drawn
 *             app.focusMain()       focus the main region
 *   ui      the interface modules, filled in by app.js once they exist: { toast, nav, header, banners, composer, editor, tasklist, help }
 *
 * The actions:
 *   navigate(view)      show a view
 *   openView(type)      show one of the four views, closing the open editor first: the keys 1 to 4
 *   setSort(sort)       the order of the rows in All tasks or in the list that is open
 *   setSearch(text), searchNow(), clearSearch()   the search field and its temporary view
 *   toggleDone(id)      complete or un-complete a task
 *   openTask(id), closeEditor()   the in-place editor
 *   saveTask(id, patch) save what the editor changed
 *   moveToNewList(id, name)   create a list and put a task in it
 *   deleteTask(id)      delete a task
 *   moveTask(id, toIndex), moveTaskBy(id, step)   put a task at another place in My order
 *   deleteCompleted()   delete every completed task
 *   newList(), renameList(id), nameList(text), cancelNaming()   the in-place name field of the navigation
 *   setListColor(id, color), deleteList(id)   the rest of a list's options
 *   undo()              reverse the most recent command that can be undone
 *   setDraft(text), pickDraft(kind, value), removeChip(kind), addTask()   the add-task field
 *   focusAddTask()      put focus where a new task is typed
 *   startTask()         go to the add-task field from anywhere: the key N
 *   focusSearch()       put focus in the search field
 *   showShortcuts()     open the keyboard shortcuts dialog
 *   closeInnermost()    close what is open, innermost first: Escape
 *   focusMain()         put focus on the main region, when what held it has gone
 *   removeSamples()     remove the starter tasks
 *   importLeftovers(), discardLeftovers()   tasks an earlier visit left in this browser
 *   saveFailed(error)   tell the person that a change could not be saved
 *   savesConfirmed()    the store has no change left to save
 *   toggleLists(), closeLists()   the lists panel of small screens
 *   showMore()          show the next 200 rows
 *
 * Adding a command that can be undone takes a few lines: change the store, then call
 * `undoable(words, undo, focus)`:
 *
 *   deleteTask(id) {
 *     const removed = store.removeTask(id);
 *     if (!removed) return;
 *     undoable(`Deleted ${quoted(removed.title)}`, () => store.restoreTask(removed), () => ui.tasklist.focusTask(id));
 *   }
 *
 * It shows the toast with `Undo`, announces the words, and keeps the undo for Ctrl+Z after
 * the toast has gone. A command that cannot be undone calls `ui.toast.show(words)`; one that
 * only needs saying calls `ui.toast.announce(words)`.
 *
 * Focus: an action that draws something and then focuses it calls `app.flush()` in between,
 * because rendering otherwise waits for the next animation frame. When the control that held
 * focus goes away (a row that leaves, a banner's button, the toast), focus goes to the main
 * region through `focusMain()`, never to the add-task field: on a phone that would bring up
 * the keyboard, and Ctrl+Z in the field is the field's own undo. A row of the task list or of
 * the navigation that leaves hands focus to its neighbour by itself (tasklist.js, nav.js).
 *
 * The editor: `app.state.editingId` says which task is open. Whatever closes the editor or
 * opens another task goes through `shutEditor()` below, which first lets the editor save what
 * was typed (`ui.editor.letGo()`), so that typing is never lost on the way out.
 */

import { LIMITS, LIST_COLORS } from './model.js';
import { moveInOrder } from './views.js';

/** How many undos are kept. */
const UNDO_KEPT = 20;
/** Titles quoted in toasts and announcements are cut to this many characters. */
const QUOTE_MAX = 40;
/** How long the search field waits after the last key before the results show. */
const SEARCH_PAUSE_MS = 120;
const ALL_TASKS = { type: 'all' };

/**
 * A title or name as it is quoted in a toast or an announcement.
 * @param {string} text
 * @returns {string} `“text”`, cut to 40 characters and `…` when longer
 */
function quoted(text) {
  // By code point, so that a cut never splits a character in two.
  const characters = [...text];
  return characters.length > QUOTE_MAX ? `“${characters.slice(0, QUOTE_MAX).join('')}…”` : `“${text}”`;
}

/**
 * @param {number} count
 * @returns {string} `1 task`, `3 tasks`
 */
function tasksCount(count) {
  return count === 1 ? '1 task' : `${count} tasks`;
}

/**
 * The colour a new list gets: the first of LIST_COLORS that no list has yet, and once every
 * colour is taken, round again.
 * @param {readonly { color: string }[]} lists
 * @returns {string}
 */
function nextListColor(lists) {
  return LIST_COLORS.find((color) => !lists.some((list) => list.color === color)) ?? LIST_COLORS[lists.length % LIST_COLORS.length];
}

/**
 * @param {{ store: import('./store.js').Store, app: object,
 *   ui: { toast?: object, nav?: object, banners?: object, composer?: object, tasklist?: object } }} parts
 */
export function createActions({ store, app, ui }) {
  /** Undos not used yet, oldest first: { undo, focus, toast }. */
  const undos = [];
  /**
   * Tasks just added whose first save is not confirmed yet: task id → the draft they were added
   * from. If that save fails, the draft goes back into the add-task field (saveFailed).
   */
  const unconfirmed = new Map();
  /** The pause that runs between the last key in the search field and the results. */
  let searchTimer = 0;

  const taskById = (id) => store.getState().tasks.find((task) => task.id === id) ?? null;

  /** Whether the store has stopped accepting changes (the connection to the saved tasks was lost). */
  const locked = () => store.getState().problem === 'lost';

  /** Put focus where a new task is typed: the add-task field, or the main region where there is none to type in. */
  function focusAddTask() {
    if (!ui.composer.focus()) app.focusMain();
  }

  /**
   * Put focus on the main region: where it goes when the control that held it has gone and no
   * neighbour stands in. While the lists panel of small screens is open the main region is out
   * of reach behind it, so focus stays in the panel.
   */
  function focusMain() {
    if (!app.state.listsOpen) app.focusMain();
    else if (!ui.nav.focusPanel()) ui.nav.focusListsButton();
  }

  function runUndo(entry) {
    const index = undos.indexOf(entry);
    // A store that accepts no changes cannot take one back either.
    if (index === -1 || locked()) return;
    undos.splice(index, 1);
    // Pressing Undo in the toast leaves focus on a button that is about to go.
    const fromToast = ui.toast.holdsFocus();
    entry.undo();
    if (fromToast) {
      app.flush();
      if (!entry.focus?.()) focusMain();
    }
    ui.toast.dismiss(entry.toast);
    ui.toast.announce('Undone');
  }

  /**
   * Tell the person what a command just did and let them take it back: a toast with `Undo`,
   * the same words for screen readers, and an entry for Ctrl+Z.
   * @param {string} words        what happened: `Completed “Buy milk”`
   * @param {() => void} undo     restores exactly what the command changed, and nothing else
   * @param {() => boolean} [focus]  gives focus to what the undo brought back and says whether it
   *   could; used only when the undo was pressed in the toast, which then closes under the focus
   */
  function undoable(words, undo, focus) {
    const entry = { undo, focus, toast: null };
    undos.push(entry);
    if (undos.length > UNDO_KEPT) undos.shift();
    entry.toast = ui.toast.show(words, { onUndo: () => runUndo(entry) });
  }

  /**
   * Let go of the open editor: what was typed is saved, its menu or calendar closes, and no
   * task is open any more. The caller draws (`app.flush()`) when it needs the page to follow at once.
   * @returns {boolean} false when no editor was open
   */
  function shutEditor() {
    if (app.state.editingId === null) return false;
    ui.editor.letGo();
    app.edit(null);
    return true;
  }

  /** Close the lists panel and return focus to the `Lists` button. */
  function closeLists() {
    if (!app.state.listsOpen) return;
    app.set({ listsOpen: false });
    app.flush();
    ui.nav.focusListsButton();
  }

  /** Say which view is showing now and how many tasks it holds: `Today, 3 tasks`. */
  function announceView() {
    const { header, list } = app.model();
    ui.toast.announce(list.loading ? header.title : `${header.title}, ${tasksCount(list.total)}`);
  }

  /**
   * Stop the pause that is running and forget where the search would return to.
   * @returns {{ view: object, scroll: number, pages: number }|null} where it would have returned to
   */
  function dropSearch() {
    clearTimeout(searchTimer);
    searchTimer = 0;
    const from = app.state.searchFrom;
    if (from !== null) app.set({ searchFrom: null });
    return from;
  }

  /** Show the results for what the search field holds now. */
  function showResults() {
    clearTimeout(searchTimer);
    searchTimer = 0;
    const query = app.state.search.trim();
    const { view } = app.state;
    if (query === '' || (view.type === 'search' && view.query === query)) return;
    // An open row keeps its place while its editor is open, so the editor closes (and saves) before the rows are filtered.
    shutEditor();
    if (view.type !== 'search') app.set({ searchFrom: { view, scroll: app.scrollTop(), pages: app.state.pages } });
    app.show({ type: 'search', query }, 'keep');
    announceView();
  }

  /** Leave the results for the view the person was in, at the place they were in it. The field's text is the caller's business. */
  function leaveResults() {
    const from = dropSearch();
    if (app.state.view.type !== 'search') return;
    shutEditor();
    // A list that was deleted in the meantime is nowhere to return to, and the address still names it.
    if (from === null || app.listIsGone(from.view)) app.show(ALL_TASKS, 'replace');
    else app.show(from.view, 'keep', from);
    announceView();
  }

  /**
   * Show a view. Called for every change of the hash, and by anything else that changes the
   * view (which then also updates the hash, so that the back button returns).
   * @param {import('./views.js').View} view
   * @param {{ hash?: 'push'|'replace'|'keep' }} [options]  what to do with the address: add a step
   *   to the history (the default), replace the current step, or leave it alone because it is
   *   the hash that changed
   */
  function navigate(view, { hash = 'push' } = {}) {
    // Going anywhere ends a search.
    dropSearch();
    if (app.state.search !== '') app.set({ search: '' });
    const changed = app.show(view, hash);
    if (changed) shutEditor();
    if (app.state.listsOpen) {
      // Choosing a list in the panel closes it under the link that was chosen.
      const focusWasInPanel = ui.nav.panelHasFocus();
      app.set({ listsOpen: false });
      app.flush();
      if (focusWasInPanel) ui.nav.focusListsButton();
    }
    if (changed) announceView();
  }

  /** Empty the search field and return to the view the person was in. Focus stays where it is. */
  function clearSearch() {
    if (app.state.search !== '') app.set({ search: '' });
    leaveResults();
  }

  /**
   * Put a task at another place among the tasks of the view, and say where it now stands:
   * `Moved to position 3 of 8`. Only the task itself is given a new order, unless the orders
   * around its new place have no room left between them.
   * @param {string} id
   * @param {number} toIndex  its place among the view's tasks after the move, counted from 0
   * @returns {boolean} false when nothing moved: the view is not in My order, the task is at
   *   that place already or at the end it was pushed against, or the store accepts no changes
   */
  function moveTask(id, toIndex) {
    if (!app.model().list.sortable) return false;
    const updates = moveInOrder(app.tasksInView(), id, toIndex);
    // At the top or the bottom there is nowhere to go: nothing is changed, and nothing is said.
    if (updates.length === 0) return false;
    store.reorder(updates);
    const tasks = app.tasksInView();
    const position = tasks.findIndex((task) => task.id === id);
    if (position !== toIndex) return false;
    ui.toast.announce(`Moved to position ${position + 1} of ${tasks.length}`);
    return true;
  }

  /** Take the name field of the navigation away and return focus to the control it stood in for. */
  function cancelNaming() {
    const { naming } = app.state;
    if (naming === null) return;
    app.set({ naming: null });
    app.flush();
    const returned = naming.kind === 'new' ? ui.nav.focusNewList() : ui.nav.focusList(naming.id, 'options');
    if (!returned) focusMain();
  }

  return {
    navigate,

    /**
     * Choose the order of the rows: for All tasks, or for the list that is open. Each keeps
     * its own, also for the next visit.
     * @param {'manual'|'due'|'priority'} sort
     */
    setSort(sort) {
      const { view, sort: chosen } = app.state;
      if (view.type !== 'all' && view.type !== 'list') return;
      // An open row keeps its place while its editor is open, so the editor closes (and saves) before the rows are re-ordered.
      shutEditor();
      let next = { ...chosen, all: sort };
      if (view.type === 'list') {
        const lists = { ...chosen.lists };
        // My order is where every list starts, so only the others are worth keeping.
        if (sort === 'manual') delete lists[view.listId];
        else lists[view.listId] = sort;
        next = { ...chosen, lists };
      }
      app.set({ sort: next });
      app.remember({ sort: next });
    },

    /**
     * The text of the search field changed. The results follow once the person has stopped
     * typing for a moment; an emptied field returns to the view they were in at once.
     * @param {string} text
     */
    setSearch(text) {
      clearTimeout(searchTimer);
      searchTimer = 0;
      app.set({ search: text });
      if (text.trim() === '') leaveResults();
      else searchTimer = setTimeout(showResults, SEARCH_PAUSE_MS);
    },

    /** Show the results without waiting for the pause: Enter in the search field. */
    searchNow: showResults,

    clearSearch,

    /**
     * Show one of the four views from the keyboard. An open editor closes first, saving what
     * was typed, as it would on a click elsewhere.
     * @param {'all'|'today'|'upcoming'|'completed'} type
     */
    openView(type) {
      shutEditor();
      navigate({ type });
      // Drawn at once: the next key may come before the next frame, and must find the rows of
      // this view under it, not those of the view that is leaving.
      app.flush();
    },

    /**
     * Complete a task, or un-complete it. The change is saved at once; the row lingers where
     * it is for a moment, and a second toggle within that moment simply puts the first right.
     * @param {string} id
     * @returns {boolean} false when nothing changed (the task is gone, or the store accepts no changes)
     */
    toggleDone(id) {
      // Ticking the box of the open row: what was typed is saved first, so that the toast and the undo speak of the task as it reads.
      if (app.state.editingId === id) ui.editor.commit();
      const task = taskById(id);
      if (!task) return false;
      const done = !task.done;
      store.updateTask(id, { done });
      if (taskById(id)?.done !== done) return false;
      if (!app.release(id)) app.hold(task);
      undoable(
        done ? `Completed ${quoted(task.title)}` : `Marked ${quoted(task.title)} as not done`,
        () => {
          app.release(id);
          // Completing again would stamp it with this moment: give it back the time it was completed at.
          store.updateTask(id, done ? { done: false } : { done: true, doneAt: task.doneAt });
        },
        () => ui.tasklist.focusTask(id, 'toggle'),
      );
      return true;
    },

    /**
     * Open a task's editor in its row and move focus to its title field. Only one is open at
     * a time: the one that was open saves and closes first.
     * @param {string} id
     */
    openTask(id) {
      if (app.state.editingId === id || taskById(id) === null) return;
      shutEditor();
      app.edit(id);
      app.flush();
      ui.editor.focus();
    },

    /** Close the editor, saving what was typed. The task list returns focus to the row's title button. */
    closeEditor() {
      if (shutEditor()) app.flush();
    },

    /**
     * Save what the editor changed on a task. An empty title is not saved: the old one stays.
     * @param {string} id
     * @param {{ title?: string, notes?: string, due?: string|null, priority?: 0|1|2|3, listId?: string|null }} patch
     */
    saveTask(id, patch) {
      store.updateTask(id, patch);
    },

    /**
     * Create a list (in the next colour not in use) and put a task in it. A name that an
     * existing list already has just moves the task to that list.
     * @param {string} id    the task
     * @param {string} name  the new list's name
     */
    moveToNewList(id, name) {
      const listId = store.addList({ name, color: nextListColor(store.getState().lists) });
      if (listId !== null) store.updateTask(id, { listId });
    },

    /**
     * Delete a task at once. The task list moves focus to the next row; Undo puts the task
     * back exactly as it was, under the same id.
     * @param {string} id
     */
    deleteTask(id) {
      const open = app.state.editingId === id;
      // What was typed and not saved yet belongs to the task that Undo brings back.
      if (open) ui.editor.commit();
      const removed = store.removeTask(id);
      if (!removed) return;
      app.release(id);
      if (open) shutEditor();
      app.flush();
      undoable(`Deleted ${quoted(removed.title)}`, () => store.restoreTask(removed), () => ui.tasklist.focusTask(id));
    },

    moveTask,

    /**
     * Move a task one place up or down among the tasks of the view: Alt+ArrowUp, Alt+ArrowDown.
     * Focus stays on the control that has it (the task list keeps it through the move). Where
     * the rows are not in My order, say how to get there instead.
     * @param {string} id
     * @param {1|-1} step
     */
    moveTaskBy(id, step) {
      if (locked()) return;
      const { sortable, shown } = app.model().list;
      if (!sortable) {
        ui.toast.announce('Switch to My order to reorder');
        return;
      }
      const from = app.tasksInView().findIndex((task) => task.id === id);
      if (from === -1 || !moveTask(id, from + step)) return;
      // Moved past the last row shown, among the ones behind `Show more`: those show too, so
      // that the row stays under the focus it holds and is not moved out of sight.
      if (from + step >= shown) app.set({ pages: app.state.pages + 1 });
      app.flush();
      ui.tasklist.reveal(id);
    },

    /**
     * Delete every completed task at once. Undo puts back exactly those, as they were.
     */
    deleteCompleted() {
      // What was typed and not saved yet belongs to the task that Undo brings back.
      if (app.state.editingId !== null) ui.editor.commit();
      const removed = store.clearCompleted() ?? [];
      if (removed.length === 0) return;
      for (const task of removed) app.release(task.id);
      app.flush();
      const count = removed.length === 1 ? '1 completed task' : `${removed.length.toLocaleString('en-US')} completed tasks`;
      undoable(`Deleted ${count}`, () => store.restoreTasks(removed), () => ui.header.focusDeleteCompleted());
    },

    /** Turn `New list` into a name field. */
    newList() {
      if (locked()) return;
      app.set({ naming: { kind: 'new' } });
      app.flush();
      ui.nav.focusNameField();
    },

    /**
     * Turn a list's row in the navigation into a name field holding its name.
     * @param {string} id
     */
    renameList(id) {
      if (locked()) return;
      app.set({ naming: { kind: 'rename', id } });
      app.flush();
      ui.nav.focusNameField();
    },

    /**
     * Take what the name field holds. For a new list: create it, in the next colour not in
     * use, and open it; a name that a list already has just opens that list. For a rename:
     * save the name. An empty name changes nothing.
     * @param {string} text
     * @param {{ leaving?: boolean }} [options]  `leaving`: focus has left the field for somewhere
     *   else, and stays where the person put it
     */
    nameList(text, { leaving = false } = {}) {
      const { naming } = app.state;
      if (naming === null) return;
      const name = text.trim();
      if (name === '' && !leaving) {
        cancelNaming();
      } else if (name === '') {
        app.set({ naming: null });
      } else if (naming.kind === 'rename') {
        store.updateList(naming.id, { name });
        app.set({ naming: null });
        app.flush();
        if (!leaving && !ui.nav.focusList(naming.id, 'options')) focusMain();
      } else {
        const id = store.addList({ name, color: nextListColor(store.getState().lists) });
        // Refused (the limit, or a store that accepts no changes): saveFailed says why.
        if (id === null) {
          cancelNaming();
          return;
        }
        // Opening a list from the panel closes the panel, and navigate() sees to focus then.
        const fromPanel = app.state.listsOpen;
        app.set({ naming: null });
        navigate({ type: 'list', listId: id });
        app.flush();
        if (!leaving && !fromPanel && !ui.nav.focusList(id)) focusMain();
      }
    },

    cancelNaming,

    /**
     * Give a list another colour.
     * @param {string} id
     * @param {string} color  a key of LIST_COLORS
     */
    setListColor(id, color) {
      store.updateList(id, { color });
    },

    /**
     * Delete a list at once. Its tasks are kept, without a list. If it was the view, All tasks
     * takes its place. Undo gives the list back as it was, on the tasks that had it.
     * @param {string} id
     */
    deleteList(id) {
      const removed = store.removeList(id);
      if (!removed) return;
      const { view } = app.state;
      if (view.type === 'list' && view.listId === id) navigate(ALL_TASKS, { hash: 'replace' });
      // The navigation hands focus from the row that goes to a neighbour.
      app.flush();
      undoable(`Deleted list ${quoted(removed.list.name)}`, () => store.restoreList(removed), () => ui.nav.focusList(id, 'options'));
    },

    /** Reverse the most recent command that can be undone and has not been undone yet. */
    undo() {
      const entry = undos.at(-1);
      if (entry) runUndo(entry);
    },

    /**
     * The text of the add-task field changed.
     * @param {string} text
     */
    setDraft(text) {
      // A field emptied by hand is a fresh start: what was set aside for the old text says nothing about the next.
      // What was picked by hand was not about the text, and stays.
      app.set({ draft: { ...app.state.draft, text, ignore: text === '' ? [] : app.state.draft.ignore } });
    },

    /**
     * Set a value of the new task by hand, from one of the add-task field's pick buttons. It
     * wins over what the text says. Choosing nothing (`No date`, `None`, `No list`) changes
     * nothing: a pick button only shows while its value is not set.
     * @param {'due'|'priority'|'list'} kind
     * @param {string|number|null} value  a day key, a priority from 1 to 3, a list id, or null
     */
    pickDraft(kind, value) {
      const { draft } = app.state;
      if (value !== null) app.set({ draft: { ...draft, picked: { ...draft.picked, [kind]: value } } });
      // The button that opened the choice goes once its chip stands in for it.
      app.flush();
      focusAddTask();
    },

    /**
     * Remove a chip from the add-task field: the new task gets none of that, whether it was
     * typed (the words stay in the title) or came from the view.
     * @param {'due'|'priority'|'list'} kind
     */
    removeChip(kind) {
      const { draft } = app.state;
      const { [kind]: dropped, ...picked } = draft.picked;
      const ignore = draft.ignore.includes(kind) ? draft.ignore : [...draft.ignore, kind];
      if (dropped !== undefined || ignore !== draft.ignore) app.set({ draft: { ...draft, picked, ignore } });
      // The button that was pressed goes with its chip.
      app.flush();
      focusAddTask();
    },

    /**
     * Add the task the add-task field describes, at the top, creating its list first when the
     * list is new. An empty title adds nothing. A task that the current view does not show
     * (its due date or its list puts it elsewhere) is said in a toast, so that a sighted
     * person sees where it went.
     */
    addTask() {
      const { title, due, priority, list } = app.draft();
      if (title === '') return;
      let listId = list?.id ?? null;
      if (list?.isNew) {
        listId = store.addList({ name: list.name, color: nextListColor(store.getState().lists) });
        if (listId === null) return;
      }
      const id = store.addTask({ title, due, priority: priority ?? 0, listId, order: app.orderAtTop() });
      // Refused (the limit, or a store that accepts no changes): the draft stays, saveFailed says why.
      if (id === null) return;
      unconfirmed.set(id, app.state.draft);
      app.set({ draft: { text: '', picked: {}, ignore: [] } });
      app.flush();
      focusAddTask();
      const words = `Added ${quoted(title)}`;
      const inView = app.model().list.sections.some((section) => section.rows.some((row) => row.id === id));
      if (inView) ui.toast.announce(words);
      else ui.toast.show(words);
    },

    focusAddTask,

    /**
     * Go to where a new task is typed, from anywhere: an open editor closes first (saving what
     * was typed), a view without an add-task field gives way to All tasks, and the lists panel
     * of small screens closes over the field.
     */
    startTask() {
      shutEditor();
      const { type } = app.state.view;
      if (type === 'completed' || type === 'search') navigate(ALL_TASKS);
      if (app.state.listsOpen) app.set({ listsOpen: false });
      app.flush();
      focusAddTask();
    },

    /** Put focus in the search field. */
    focusSearch() {
      ui.nav.focusSearch();
    },

    /** Open the keyboard shortcuts dialog. Closing it returns focus to where it was. */
    showShortcuts() {
      ui.help.open();
    },

    /**
     * Close what is open, innermost first: the editor, then the lists panel of small screens,
     * then a search (clearing it). A menu, a popover, the name field of the navigation and the
     * add-task field take their own Escape before this is asked.
     * @returns {boolean} false when nothing was open
     */
    closeInnermost() {
      if (shutEditor()) app.flush();
      else if (app.state.listsOpen) closeLists();
      else if (app.state.search !== '') clearSearch();
      else return false;
      return true;
    },

    focusMain,

    /** Remove the starter tasks: the ones not yet stored, or the stored ones that still carry the flag. */
    removeSamples() {
      const before = store.getState();
      let removed = [];
      if (before.samplePreview) {
        store.dismissSamples();
        if (!store.getState().samplePreview) removed = before.tasks.filter((task) => task.sample === true);
      } else {
        removed = store.removeSamples() ?? [];
      }
      if (removed.length === 0) return;
      undoable('Removed starter tasks', () => store.restoreTasks(removed), () => ui.banners.focus('samples'));
    },

    /** Copy the tasks an earlier visit left in this browser into the account. */
    importLeftovers() {
      const count = store.getState().leftovers;
      if (count === 0) return;
      store.importLeftovers().then(() => {
        // Whatever could not be copied stays offered, and saveFailed has said so.
        if (store.getState().leftovers === 0) ui.toast.announce(`Added ${tasksCount(count)} to your list`);
      });
    },

    /** Forget the tasks an earlier visit left in this browser. */
    discardLeftovers() {
      const count = store.getState().leftovers;
      store.discardLeftovers();
      if (count > 0 && store.getState().leftovers === 0) ui.toast.announce(`Discarded ${tasksCount(count)}`);
    },

    /**
     * Tell the person that one change could not be saved, and what to do about it: try again,
     * or reload the page when the connection to the saved tasks is gone. A task that was just
     * added and never reached storage is about to go: what was typed for it goes back into the
     * add-task field, unless the person has typed something else there since.
     * @param {import('./store.js').StoreError} error
     */
    saveFailed({ op, id, code }) {
      if (code === 'limit') {
        const lists = op === 'addList';
        const most = (lists ? LIMITS.lists : LIMITS.tasks).toLocaleString('en-US');
        ui.toast.show(lists ? `You have reached ${most} lists. Delete a list to make room.` : `You have reached ${most} tasks. Delete completed tasks to make room.`);
        return;
      }
      // The store reports before it lets go of the change, so what could not be saved is still there to be named.
      const { tasks, lists } = store.getState();
      const name = tasks.find((task) => task.id === id)?.title ?? lists.find((list) => list.id === id)?.name;
      const what = `Could not save ${name === undefined ? 'your changes' : quoted(name)}.`;
      const typed = op === 'addTask' ? unconfirmed.get(id) : undefined;
      unconfirmed.delete(id);
      const givenBack = typed !== undefined && name !== undefined && app.state.draft.text === '';
      if (givenBack) app.set({ draft: typed });
      // Whether the connection went with the change shows in the store's state only once it has
      // finished reporting: a moment later. Trying again is no advice for a page that has to be reloaded.
      queueMicrotask(() => {
        if (locked()) ui.toast.show(`${what} Reload the page to keep working.`);
        else if (givenBack) ui.toast.show(`${what} It is back in the add-task field.`);
        else ui.toast.show(`${what} Check your connection and try again.`);
      });
    },

    /** Every change has reached storage: nothing that was added can fail to save any more. */
    savesConfirmed() {
      unconfirmed.clear();
    },

    /** Open the lists panel of small screens and move focus into it, or close it. */
    toggleLists() {
      if (app.state.listsOpen) {
        closeLists();
      } else if (app.state.narrow) {
        app.set({ listsOpen: true });
        app.flush();
        ui.nav.focusPanel();
      }
    },

    closeLists,

    /** Show the next 200 rows of a long view, and move focus to the first of them. */
    showMore() {
      const shownBefore = app.model().list.shown;
      app.set({ pages: app.state.pages + 1 });
      app.flush();
      const rows = app.model().list.sections.flatMap((section) => section.rows);
      if (rows[shownBefore]) ui.tasklist.focusTask(rows[shownBefore].id);
    },
  };
}
