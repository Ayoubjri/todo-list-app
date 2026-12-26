/**
 * Text comparison helpers shared by the shorthand parser, search and list handling.
 * Pure: no DOM, no storage, no clock.
 */

/**
 * Lower-case a string and strip its diacritics, so text can be compared
 * regardless of case and accents ("Café" and "cafe" fold to the same value).
 * @param {unknown} text
 * @returns {string}
 */
export function fold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

/**
 * The form of a list name used to match `#name` shorthand and to spot
 * duplicate lists: folded, with everything but letters and digits removed
 * ("Side projects" and "#side-projects" both give "sideprojects").
 * @param {unknown} name
 * @returns {string}
 */
export function listSlug(name) {
  return fold(name).replace(/[^\p{L}\p{N}]+/gu, '');
}
