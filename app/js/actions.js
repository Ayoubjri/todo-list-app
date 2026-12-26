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
 *             app.state             read-only: { view, today, pages, draft, editingId, narrow, listsOpen, ... }
 *             app.set(patch)        change interface state (a render follows)
 *             app.edit(id)          the task whose editor is open, or null for none (a render follows)
 *             app.show(view, hash)  change the view and the address; true when the view did change
 *             app.model()           the view model as it would be drawn now
 *             app.hold(task), app.release(id)   lingering
 *             app.draft()           what the add-task field would add now: { title, due, priority, list }
 *             app.orderAtTop()      the order that puts a new task above every row that reads as open
 *             app.flush()           draw now, so that focus can be given to what was just drawn
 *             app.focusMain()       focus the main region
 *   ui      the interface modules, filled in by app.js once they exist: { toast, nav, banners, composer, editor, tasklist }
 *
 * The actions:
 *   navigate(view)      show a view
 *   toggleDone(id)      complete or un-complete a task
 *   openTask(id), closeEditor()   the in-place editor
 *   saveTask(id, patch) save what the editor changed
 *   moveToNewList(id, name)   create a list and put a task in it
 *   deleteTask(id)      delete a task
 *   undo()              reverse the most recent command that can be undone
 *   setDraft(text), pickDraft(kind, value), removeChip(kind), addTask()   the add-task field
 *   focusAddTask()      put focus where a new task is typed
 *   focusMain()         put focus on the main region, when what held it has gone
 *   removeSamples()     remove the starter tasks
 *   importLeftovers(), discardLeftovers()   tasks an earlier visit left in this browser
 *   saveFailed(error)   tell the person that a change could not be saved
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
 * the keyboard, and Ctrl+Z in the field is the field's own undo.
 *
 * The editor: `app.state.editingId` says which task is open. Whatever closes the editor or
 * opens another task goes through `shutEditor()` below, which first lets the editor save what
 * was typed (`ui.editor.letGo()`), so that typing is never lost on the way out.
 */

import { LIMITS, LIST_COLORS } from './model.js';

/** How many undos are kept. */
const UNDO_KEPT = 20;
/** Titles quoted in toasts and announcements are cut to this many characters. */
const QUOTE_MAX = 40;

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

  const taskById = (id) => store.getState().tasks.find((task) => task.id === id) ?? null;

  /** Whether the store has stopped accepting changes (the connection to the saved tasks was lost). */
  const locked = () => store.getState().problem === 'lost';

  /** Put focus where a new task is typed: the add-task field, or the main region where there is none to type in. */
  function focusAddTask() {
    if (!ui.composer.focus()) app.focusMain();
  }

  /** Put focus on the main region: where it goes when the control that held it has gone and no neighbour stands in. */
  function focusMain() {
    app.focusMain();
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

  return {
    /**
     * Show a view. Called for every change of the hash, and by anything else that changes the
     * view (which then also updates the hash, so that the back button returns).
     * @param {import('./views.js').View} view
     * @param {{ hash?: 'push'|'replace'|'keep' }} [options]  what to do with the address: add a step
     *   to the history (the default), replace the current step, or leave it alone because it is
     *   the hash that changed
     */
    navigate(view, { hash = 'push' } = {}) {
      const changed = app.show(view, hash);
      if (changed) shutEditor();
      if (app.state.listsOpen) {
        // Choosing a list in the panel closes it under the link that was chosen.
        const focusWasInPanel = ui.nav.panelHasFocus();
        app.set({ listsOpen: false });
        app.flush();
        if (focusWasInPanel) ui.nav.focusListsButton();
      }
      if (!changed) return;
      const { header, list } = app.model();
      ui.toast.announce(list.loading ? header.title : `${header.title}, ${tasksCount(list.total)}`);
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
      app.set({ draft: { text: '', picked: {}, ignore: [] } });
      app.flush();
      focusAddTask();
      const words = `Added ${quoted(title)}`;
      const inView = app.model().list.sections.some((section) => section.rows.some((row) => row.id === id));
      if (inView) ui.toast.announce(words);
      else ui.toast.show(words);
    },

    focusAddTask,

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
     * Tell the person that one change could not be saved.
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
      ui.toast.show(`Could not save ${name === undefined ? 'your changes' : quoted(name)}. Check your connection and try again.`);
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
