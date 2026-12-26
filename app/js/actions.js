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
 *             app.state             read-only: { view, today, pages, narrow, listsOpen, ... }
 *             app.set(patch)        change interface state (a render follows)
 *             app.show(view, hash)  change the view and the address; true when the view did change
 *             app.model()           the view model as it would be drawn now
 *             app.hold(task), app.release(id)   lingering
 *             app.flush()           draw now, so that focus can be given to what was just drawn
 *             app.focusMain()       focus the main region
 *   ui      the interface modules, filled in by app.js once they exist: { toast, nav, tasklist }
 *
 * The actions:
 *   navigate(view)      show a view
 *   toggleDone(id)      complete or un-complete a task
 *   openTask(id)        open a task's editor (not built yet)
 *   undo()              reverse the most recent command that can be undone
 *   focusAddTask()      put focus where a new task is typed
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
 * because rendering otherwise waits for the next animation frame.
 */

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
 * @param {{ store: import('./store.js').Store, app: object, ui: { toast?: object, nav?: object, tasklist?: object } }} parts
 */
export function createActions({ store, app, ui }) {
  /** Undos not used yet, oldest first: { undo, focus, toast }. */
  const undos = [];

  const taskById = (id) => store.getState().tasks.find((task) => task.id === id) ?? null;

  /** Put focus where a new task is typed. Until the add-task field is wired, and in views without it, that is the main region. */
  function focusAddTask() {
    app.focusMain();
  }

  function runUndo(entry) {
    const index = undos.indexOf(entry);
    if (index === -1) return;
    undos.splice(index, 1);
    // Pressing Undo in the toast leaves focus on a button that is about to go.
    const fromToast = ui.toast.holdsFocus();
    entry.undo();
    if (fromToast) {
      app.flush();
      if (!entry.focus?.()) focusAddTask();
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
          store.updateTask(id, { done: !done });
        },
        () => ui.tasklist.focusTask(id, 'toggle'),
      );
      return true;
    },

    /**
     * Open a task's editor. The title button and a click on a row already call this with the
     * task's id; the editor itself is not built yet, so for now it does nothing.
     */
    openTask() {},

    /** Reverse the most recent command that can be undone and has not been undone yet. */
    undo() {
      const entry = undos.at(-1);
      if (entry) runUndo(entry);
    },

    focusAddTask,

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
