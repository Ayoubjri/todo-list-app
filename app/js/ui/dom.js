/**
 * Small DOM helpers shared by the interface modules. They are the only way markup is made
 * and filled: templates from index.html are cloned, and text reaches the page through
 * `textContent` and attributes, never as HTML. docs/CLASSES.md lists every template, slot
 * and action.
 *
 * Exports:
 *   cloneTemplate(id, suffix)   a copy of a <template>'s one root element
 *   slot(root, name)            the element inside `root` that a module fills
 *   control(root, name)         the element inside `root` that a person activates
 *   setText(element, text)      write text, only when it differs
 *   setAttr(element, name, v)   set or remove an attribute, only when it differs
 *   isTextField(element)        whether typing into the element writes text
 *   isComposing(event)          whether a key press belongs to an input method
 *   focusOn(element)            move focus, and say whether it arrived
 *
 * The setters compare before they write, so a render that changes nothing touches nothing:
 * that is what keeps a caret, a selection and a running transition alive through updates.
 * Add a helper here when two modules need the same few lines; keep one-off code in its module.
 */

/** Input types that take typed text (the others are buttons, boxes and pickers). */
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);
/** What a keydown reports as its key code while an input method is composing text. */
const COMPOSING_KEY_CODE = 229;

/**
 * Clone the single root element of a template.
 * @param {string} id      the template's id, such as 'tpl-task'
 * @param {string} [suffix] ids inside a template are stems: with a suffix, each becomes `stem-suffix`
 *   (the task id, the list id or the chip kind), so that ids stay unique in the page
 * @returns {HTMLElement}
 */
export function cloneTemplate(id, suffix) {
  const root = document.getElementById(id).content.firstElementChild.cloneNode(true);
  if (suffix !== undefined) {
    for (const element of root.querySelectorAll('[id]')) element.id = `${element.id}-${suffix}`;
  }
  return root;
}

/**
 * The element marked `data-slot="name"` inside `root`.
 * @param {ParentNode} root
 * @param {string} name a slot name from CLASSES.md (a literal in the code, never data)
 * @returns {HTMLElement|null}
 */
export function slot(root, name) {
  return root.querySelector(`[data-slot="${name}"]`);
}

/**
 * The element marked `data-action="name"` inside `root`.
 * @param {ParentNode} root
 * @param {string} name an action name from CLASSES.md (a literal in the code, never data)
 * @returns {HTMLElement|null}
 */
export function control(root, name) {
  return root.querySelector(`[data-action="${name}"]`);
}

/**
 * Give an element its text, leaving it alone when it already reads that way.
 * @param {Element} element
 * @param {string} text
 */
export function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

/**
 * Set an attribute, leaving it alone when it already has that value.
 * @param {Element} element
 * @param {string} name
 * @param {string|number|boolean|null|undefined} value  null, undefined or false removes the attribute;
 *   true sets it to the empty string, the form presence attributes take
 */
export function setAttr(element, name, value) {
  if (value === null || value === undefined || value === false) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
    return;
  }
  const text = value === true ? '' : String(value);
  if (element.getAttribute(name) !== text) element.setAttribute(name, text);
}

/**
 * Whether typing into the element writes text, so that keys pressed there belong to the field.
 * @param {EventTarget|null} element
 * @returns {boolean}
 */
export function isTextField(element) {
  if (!(element instanceof HTMLElement)) return false;
  if (element instanceof HTMLTextAreaElement || element.isContentEditable) return true;
  return element instanceof HTMLInputElement && TEXT_INPUTS.has(element.type);
}

/**
 * Whether a key press belongs to an input method that is composing text: the Enter that
 * confirms a composition and the Escape that cancels it are not the page's keys. Some
 * browsers end the composition before the key arrives; the key code still tells.
 * @param {KeyboardEvent} event  a `keydown`
 * @returns {boolean}
 */
export function isComposing(event) {
  return event.isComposing || event.keyCode === COMPOSING_KEY_CODE;
}

/**
 * Move keyboard focus to an element.
 * @param {HTMLElement|null|undefined} element
 * @returns {boolean} whether it now has focus (false for nothing, and for an element that cannot take it, such as a hidden one)
 */
export function focusOn(element) {
  if (!element) return false;
  element.focus();
  return document.activeElement === element;
}
