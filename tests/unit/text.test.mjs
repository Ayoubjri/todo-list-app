import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, listSlug } from '../../app/js/text.js';

test('fold lower-cases and strips diacritics', () => {
  assert.equal(fold('Café RÉSUMÉ'), 'cafe resume');
  assert.equal(fold('Ångström'), 'angstrom');
});

test('fold leaves non-Latin letters in place', () => {
  assert.equal(fold('خرید نان'), 'خرید نان');
  assert.equal(fold('Übung macht den Meister'), 'ubung macht den meister');
});

test('fold never throws on missing values', () => {
  assert.equal(fold(undefined), '');
  assert.equal(fold(null), '');
  assert.equal(fold(42), '42');
});

test('listSlug drops everything but letters and digits', () => {
  assert.equal(listSlug('Side projects'), 'sideprojects');
  assert.equal(listSlug('side-projects'), 'sideprojects');
  assert.equal(listSlug('  Q1 / Budget  '), 'q1budget');
});

test('listSlug keeps non-Latin names usable', () => {
  assert.equal(listSlug('کار'), 'کار');
  assert.equal(listSlug('Zuhause & Büro'), 'zuhauseburo');
});

test('listSlug of a name with no letters or digits is empty', () => {
  assert.equal(listSlug('---'), '');
  assert.equal(listSlug(''), '');
});
