import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickAdd } from '../../app/js/quickadd.js';

const TODAY = '2026-03-12'; // a Thursday
const LISTS = [
  { id: 'list-work', name: 'Work' },
  { id: 'list-personal', name: 'Personal' },
  { id: 'list-side', name: 'Side projects' },
];
const NOTHING = { title: '', due: null, priority: null, list: null, tokens: [] };

/** Parse with the fixtures the specification's examples use. */
function parse(text, extra = {}) {
  return parseQuickAdd(text, { today: TODAY, lists: LISTS, ...extra });
}

/** The same result with nothing recognised: the text is the title. */
function plain(title) {
  return { ...NOTHING, title };
}

// ---------------------------------------------------------------- the title, and rule 5

test('rule 5: empty text returns an empty title and nulls', () => {
  assert.deepEqual(parse(''), NOTHING);
});

test('rule 5: whitespace-only text returns an empty title and nulls', () => {
  for (const text of [' ', '     ', '\t', '\n', ' \t\r\n ', '\u00a0', '\u3000']) {
    assert.deepEqual(parse(text), NOTHING, JSON.stringify(text));
  }
});

test('title: text with nothing to recognise is the title', () => {
  assert.deepEqual(parse('Buy milk'), plain('Buy milk'));
});

test('title: inner whitespace is collapsed and the ends are trimmed', () => {
  assert.deepEqual(parse('  Buy \t oat   milk \n'), plain('Buy oat milk'));
  assert.deepEqual(parse('Buy\u00a0oat\u3000milk'), plain('Buy oat milk'));
});

test('rule 5: text that is not a string is treated as empty', () => {
  for (const text of [undefined, null, 42, true, {}, ['Buy milk'], Symbol('x')]) {
    assert.deepEqual(parse(text), NOTHING);
  }
});

test('rule 5: recognition never throws without usable options', () => {
  for (const options of [undefined, null, {}, 42, 'options', []]) {
    assert.deepEqual(parseQuickAdd('Buy milk', options), plain('Buy milk'));
  }
});

// ---------------------------------------------------------------- rule 1: priority

test('rule 1: !low, !med, !medium and !high are priorities 1, 2, 2 and 3', () => {
  assert.equal(parse('Pay rent !low').priority, 1);
  assert.equal(parse('Pay rent !med').priority, 2);
  assert.equal(parse('Pay rent !medium').priority, 2);
  assert.equal(parse('Pay rent !high').priority, 3);
});

test('rule 1: the priority token is removed from the title', () => {
  assert.equal(parse('Pay rent !high').title, 'Pay rent');
});

test('rule 1: a priority token is recognised anywhere in the text', () => {
  for (const text of ['!high Pay rent', 'Pay !high rent', 'Pay rent !high', 'Pay rent\t!high\n']) {
    const result = parse(text);
    assert.equal(result.title, 'Pay rent', text);
    assert.equal(result.priority, 3, text);
  }
});

test('rule 1: matching is case-insensitive (Pay rent !HIGH gives priority 3)', () => {
  assert.equal(parse('Pay rent !HIGH').priority, 3);
  assert.equal(parse('Pay rent !Medium').priority, 2);
  assert.equal(parse('Pay rent !MED').priority, 2);
  assert.equal(parse('Pay rent !LoW').priority, 1);
});

test('rule 1: if several appear the last one wins and all of them are removed from the title', () => {
  const result = parse('!low Pay !high rent !med');
  assert.equal(result.priority, 2);
  assert.equal(result.title, 'Pay rent');
});

test('rule 1: priority is null when none was typed', () => {
  assert.equal(parse('Pay rent').priority, null);
});

test("rule 1: anything else starting with ! is ordinary text ('Wow!', '!important thing')", () => {
  const ordinary = [
    'Wow!', '!important thing', '!', '!!', '!highest', '!high!', '!high,', '!!high', 'x!high', '!hi',
    '!lowkey fun', '! high', '!1', '!médium',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 1: a priority token is recognised even when it leaves no title', () => {
  assert.deepEqual(parse('!high'), {
    ...NOTHING,
    priority: 3,
    tokens: [{ type: 'priority', text: '!high', start: 0, end: 5 }],
  });
});

test('rule 6: every priority token is reported, in input order, with its place in the original text', () => {
  assert.deepEqual(parse('  !low Pay rent  !HIGH').tokens, [
    { type: 'priority', text: '!low', start: 2, end: 6 },
    { type: 'priority', text: '!HIGH', start: 17, end: 22 },
  ]);
});

// ---------------------------------------------------------------- rule 2: list

const WORK = { id: 'list-work', name: 'Work', isNew: false };
const PERSONAL = { id: 'list-personal', name: 'Personal', isNew: false };
const SIDE = { id: 'list-side', name: 'Side projects', isNew: false };

/** What a list token gives when it matches none of the lists. */
function newList(name) {
  return { id: null, name, isNew: true };
}

test('rule 2: a #name token picks the list with that name and is removed from the title', () => {
  assert.deepEqual(parse('Buy milk #work'), {
    title: 'Buy milk',
    due: null,
    priority: null,
    list: WORK,
    tokens: [{ type: 'list', text: '#work', start: 9, end: 14 }],
  });
});

test('rule 2: a list token is recognised anywhere in the text', () => {
  for (const text of ['#work Buy milk', 'Buy #work milk', 'Buy milk #work', 'Buy milk\n#work\t']) {
    const result = parse(text);
    assert.equal(result.title, 'Buy milk', text);
    assert.deepEqual(result.list, WORK, text);
  }
});

test('rule 2: names are compared with listSlug on both sides, so case, accents and separators do not matter', () => {
  const lists = [
    { id: 'side', name: 'Side projects' },
    { id: 'cafe', name: 'Café & Bar' },
  ];
  for (const token of ['#SIDE-PROJECTS', '#side_projects', '#sideprojects', '#Side-Projects']) {
    assert.deepEqual(parse(`x ${token}`, { lists }).list, { id: 'side', name: 'Side projects', isNew: false }, token);
  }
  for (const token of ['#cafebar', '#CAFÉ-BAR', '#Cafe_Bar', '#càfébár']) {
    assert.deepEqual(parse(`x ${token}`, { lists }).list, { id: 'cafe', name: 'Café & Bar', isNew: false }, token);
  }
});

test('rule 2: an exact slug match wins over lists that merely start with it', () => {
  const lists = [
    { id: 'workshop', name: 'Workshop' },
    { id: 'work', name: 'Work' },
    { id: 'trips', name: 'Work trips' },
  ];
  assert.deepEqual(parse('x #work', { lists }).list, { id: 'work', name: 'Work', isNew: false });
});

test("rule 2: otherwise a unique prefix match wins ('Buy milk #side' matches Side projects)", () => {
  assert.deepEqual(parse('Buy milk #side').list, SIDE);
  assert.deepEqual(parse('Buy milk #pers').list, PERSONAL);
  assert.deepEqual(parse('Buy milk #w').list, WORK);
  assert.deepEqual(parse('Buy milk #SIDE-PRO').list, SIDE);
});

test("rule 2: a prefix several lists share is a new list ('#p' with Personal and Projects is new, named p)", () => {
  const lists = [
    { id: 'personal', name: 'Personal' },
    { id: 'projects', name: 'Projects' },
  ];
  assert.deepEqual(parse('Buy milk #p', { lists }).list, newList('p'));
  assert.deepEqual(parse('Buy milk #pe', { lists }).list, { id: 'personal', name: 'Personal', isNew: false });
});

test('rule 2: a prefix must begin the name, not sit inside it', () => {
  assert.deepEqual(parse('x #projects').list, newList('projects'));
  assert.deepEqual(parse('x #ork').list, newList('ork'));
});

test('rule 2: no match is a new list, named with the characters after the # exactly as typed', () => {
  assert.deepEqual(parse('Buy milk #Groceries').list, newList('Groceries'));
  assert.deepEqual(parse('Buy milk #To-Do_2026').list, newList('To-Do_2026'));
  assert.deepEqual(parse('Buy milk #workshop').list, newList('workshop'));
});

test('rule 2: without lists to match, every list token is a new list', () => {
  assert.deepEqual(parseQuickAdd('Buy milk #work', { today: TODAY }).list, newList('work'));
  assert.deepEqual(parse('Buy milk #work', { lists: [] }).list, newList('work'));
});

test('rule 2: if several list tokens appear the last wins and all are removed', () => {
  const result = parse('#work Buy #personal milk #side');
  assert.equal(result.title, 'Buy milk');
  assert.deepEqual(result.list, SIDE);
  assert.deepEqual(parse('Buy milk #work #errands').list, newList('errands'));
  assert.deepEqual(parse('Buy milk #errands #work').list, WORK);
});

test("rule 2: a token that is only digits after the # is ordinary text ('Fix bug #42')", () => {
  for (const text of ['Fix bug #42', 'Fix bug #0', 'See #2026 plan', 'Fix bug #۴۲']) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 2: digits together with a letter, _ or - do make a list token', () => {
  assert.deepEqual(parse('x #q1').list, newList('q1'));
  assert.deepEqual(parse('x #2026-plans').list, newList('2026-plans'));
  assert.deepEqual(parse('x #4-2').list, newList('4-2'));
});

test('rule 2: a bare # is ordinary text', () => {
  for (const text of ['#', 'Buy # milk', 'Room # 5']) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 2: only letters, digits, _ and - may follow the #, to the end of the token', () => {
  const ordinary = [
    '#work!', '#work,', '#work.', '#c++', '#a.b', '#a/b', '#a@b', '##work', '#work#home', "#don't",
    '#🎉', '#work…', '#work:', '(#work)',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(`x ${text}`), plain(`x ${text}`), text);
  }
});

test('rule 2: the # must begin the token', () => {
  for (const text of ['x#work', 'C#', 'issue#work today?']) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 2: 1 to 40 characters may follow the #', () => {
  const forty = 'a'.repeat(40);
  assert.deepEqual(parse('x #a').list, newList('a'));
  assert.deepEqual(parse(`x #${forty}`).list, newList(forty));
  assert.deepEqual(parse(`x #${forty}a`), plain(`x #${forty}a`));
});

test('rule 2: the 40 characters are counted as JavaScript counts them, so letters outside the basic plane count twice', () => {
  // U+20000, a Chinese character stored as two UTF-16 units.
  const twenty = '𠀀'.repeat(20);
  assert.equal(twenty.length, 40);
  assert.deepEqual(parse(`x #${twenty}`).list, newList(twenty));
  assert.deepEqual(parse(`x #${twenty}𠀀`), plain(`x #${twenty}𠀀`));
});

test('rule 2: the list in the result carries id, name and isNew only, whatever else the given list holds', () => {
  const lists = [{ id: 'list-work', name: 'Work', color: 'blue', order: 3, createdAt: 1 }];
  assert.deepEqual(parse('x #work', { lists }).list, WORK);
});

test('rule 2: a token with no letter or digit in it (only _ and -) names nothing and is ordinary text', () => {
  for (const text of ['#-', '#_', '#--', '#_-_']) {
    assert.deepEqual(parse(`x ${text}`), plain(`x ${text}`), text);
  }
});

test("rule 2: names in other scripts are valid list tokens ('#کار')", () => {
  assert.deepEqual(parse('خرید نان #کار').list, newList('کار'));
  const lists = [
    { id: 'fa', name: 'کار' },
    { id: 'ja', name: '仕事' },
    { id: 'ru', name: 'Работа' },
  ];
  assert.deepEqual(parse('خرید نان #کار', { lists }).list, { id: 'fa', name: 'کار', isNew: false });
  assert.deepEqual(parse('牛乳を買う #仕事', { lists }).list, { id: 'ja', name: '仕事', isNew: false });
  assert.deepEqual(parse('Купить молоко #работа', { lists }).list, { id: 'ru', name: 'Работа', isNew: false });
});

test('rule 2: letters keep the marks and joiners their script writes them with', () => {
  // Devanagari vowel signs and virama, a Thai tone mark, a Persian zero-width non-joiner, a decomposed é.
  for (const name of ['काम', 'हिन्दी', 'บ้าน', 'برنامه\u200cها', 'cafe\u0301']) {
    assert.deepEqual(parse(`x #${name}`).list, newList(name), name);
  }
});

test('rule 2: malformed entries in lists are passed over', () => {
  const lists = [
    null, undefined, 42, 'Work', {}, { id: 'nameless' }, { name: 'Work' }, { id: 7, name: 'Work' },
    { id: 'numbered', name: 7 }, { id: 'workshop', name: 'Workshop' },
  ];
  assert.deepEqual(parse('x #work', { lists }).list, { id: 'workshop', name: 'Workshop', isNew: false });
  // A number for a name would have the slug 7, which the token #-7 has too.
  assert.deepEqual(parse('x #-7', { lists }).list, newList('-7'));
  assert.deepEqual(parse('x #work', { lists: 'Work' }).list, newList('work'));
  assert.deepEqual(parse('x #work', { lists: { id: 'list-work', name: 'Work' } }).list, newList('work'));
});

test('rule 2: a list whose name has no letters or digits is never matched', () => {
  assert.deepEqual(parse('x #a', { lists: [{ id: 'odd', name: '!!!' }] }).list, newList('a'));
});

test('rule 2: when two lists share a slug, the first one given is the exact match', () => {
  const lists = [
    { id: 'first', name: 'Work' },
    { id: 'second', name: 'work' },
  ];
  assert.equal(parse('x #work', { lists }).list.id, 'first');
});

test('rule 2: list is null when no list token was typed', () => {
  assert.equal(parse('Buy milk').list, null);
});

test('rule 2: a list token is recognised even when it leaves no title', () => {
  assert.deepEqual(parse('#work'), {
    ...NOTHING,
    list: WORK,
    tokens: [{ type: 'list', text: '#work', start: 0, end: 5 }],
  });
});

test('rule 6: every list token is reported, in input order, with its place in the original text', () => {
  assert.deepEqual(parse('#work Buy milk  #Side-Projects').tokens, [
    { type: 'list', text: '#work', start: 0, end: 5 },
    { type: 'list', text: '#Side-Projects', start: 16, end: 30 },
  ]);
});

// ---------------------------------------------------------------- rule 3: due date, one-word phrases

/** What `text` gives when its ending is recognised as a due date and the rest is the title. */
function dated(title, due, phrase, start) {
  return {
    title,
    due,
    priority: null,
    list: null,
    tokens: [{ type: 'due', text: phrase, start, end: start + phrase.length }],
  };
}

test('rule 3: today and tod at the end of the text mean today', () => {
  for (const word of ['today', 'tod', 'Today', 'TOD']) {
    assert.deepEqual(parse(`Call mom ${word}`), dated('Call mom', '2026-03-12', word, 9), word);
  }
});

test('rule 3: tomorrow, tmr and tmrw mean the day after today', () => {
  for (const word of ['tomorrow', 'tmr', 'tmrw', 'Tomorrow', 'TMRW']) {
    assert.deepEqual(parse(`Call mom ${word}`), dated('Call mom', '2026-03-13', word, 9), word);
  }
});

test('rule 3: a weekday name or its common abbreviation means the next such day', () => {
  const cases = [
    ['fri', '2026-03-13'], ['friday', '2026-03-13'],
    ['sat', '2026-03-14'], ['saturday', '2026-03-14'],
    ['sun', '2026-03-15'], ['sunday', '2026-03-15'],
    ['mon', '2026-03-16'], ['monday', '2026-03-16'],
    ['tue', '2026-03-17'], ['tues', '2026-03-17'], ['tuesday', '2026-03-17'],
    ['wed', '2026-03-18'], ['weds', '2026-03-18'], ['wednesday', '2026-03-18'],
    ['thu', '2026-03-19'], ['thur', '2026-03-19'], ['thurs', '2026-03-19'], ['thursday', '2026-03-19'],
  ];
  for (const [word, due] of cases) {
    assert.deepEqual(parse(`Call mom ${word}`), dated('Call mom', due, word, 9), word);
  }
});

test("rule 3: typing today's weekday means a week from today ('thursday' after text means 2026-03-19)", () => {
  assert.equal(parse('Standup thursday').due, '2026-03-19');
  const cases = [
    ['2026-03-08', 'sunday', '2026-03-15'],
    ['2026-03-09', 'monday', '2026-03-16'],
    ['2026-03-10', 'tuesday', '2026-03-17'],
    ['2026-03-11', 'wednesday', '2026-03-18'],
    ['2026-03-13', 'friday', '2026-03-20'],
    ['2026-03-14', 'saturday', '2026-03-21'],
  ];
  for (const [today, word, due] of cases) {
    assert.equal(parseQuickAdd(`Standup ${word}`, { today }).due, due, `${word} typed on ${today}`);
  }
});

test('rule 3: a weekday is always strictly after today: tomorrow at the nearest, six days on at the furthest', () => {
  assert.equal(parseQuickAdd('x sunday', { today: '2026-03-14' }).due, '2026-03-15');
  assert.equal(parseQuickAdd('x saturday', { today: '2026-03-15' }).due, '2026-03-21');
  assert.equal(parseQuickAdd('x monday', { today: '2026-03-15' }).due, '2026-03-16');
});

test('rule 3: a weekday rolls over month ends, year ends and leap days', () => {
  const cases = [
    ['2026-03-30', 'mon', '2026-04-06'],
    ['2026-03-30', 'wed', '2026-04-01'],
    ['2026-12-31', 'fri', '2027-01-01'],
    ['2026-12-31', 'thu', '2027-01-07'],
    ['2024-02-28', 'thu', '2024-02-29'],
    ['2024-02-28', 'fri', '2024-03-01'],
    ['2023-02-28', 'wed', '2023-03-01'],
  ];
  for (const [today, word, due] of cases) {
    assert.equal(parseQuickAdd(`x ${word}`, { today }).due, due, `${word} typed on ${today}`);
  }
});

test('rule 3: matching is case-insensitive for weekday names', () => {
  for (const word of ['FRIDAY', 'Friday', 'fRi', 'Thurs', 'WEDS']) {
    assert.notEqual(parse(`Call mom ${word}`).due, null, word);
  }
});

test('rule 3: an ISO date YYYY-MM-DD that is a real date, past dates allowed', () => {
  assert.deepEqual(parse('File taxes 2026-04-15'), dated('File taxes', '2026-04-15', '2026-04-15', 11));
  assert.equal(parse('Backfill 2020-02-29').due, '2020-02-29');
  assert.equal(parse('Renew 2031-01-01').due, '2031-01-01');
  assert.equal(parse('Was due 2026-03-11').due, '2026-03-11');
});

test('rule 3: an ISO-looking token that is not a real date is ordinary text', () => {
  const ordinary = [
    'x 2026-02-30', 'x 2025-02-29', 'x 2026-13-01', 'x 2026-3-12', 'x 26-03-12', 'x 2026/03/12',
    'x 2026-03-12T10:00', 'x 2026-03-12.',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: a due phrase is recognised only at the end of the text', () => {
  const ordinary = [
    'tomorrow call mom', 'Call tomorrow mom', 'Call mom tomorrow please', 'friday night dinner',
    '2026-04-15 file taxes', 'today is the day',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test("rule 3: the phrase must be a whole token ('Call Friday's client' has no due date)", () => {
  assert.deepEqual(parse("Call Friday's client"), plain("Call Friday's client"));
  const ordinary = [
    'Call mom tomorrow.', 'Call mom tomorrow!', 'Call mom (tomorrow)', 'Call mom tomorrow,', 'Call mom fri.',
    'Call mom fridays', 'Call mom to-morrow', 'Call mom #tomorrow?', 'Call mom tomorrow"',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: Read "Tomorrow and tomorrow and tomorrow" has no due date (the last token is tomorrow")', () => {
  const text = 'Read "Tomorrow and tomorrow and tomorrow"';
  assert.deepEqual(parse(text), plain(text));
});

test("rule 3: a due phrase is recognised only if a non-empty title remains ('tomorrow' alone is a task titled tomorrow)", () => {
  for (const text of ['tomorrow', 'today', 'friday', 'tmrw', '2026-04-15']) {
    assert.deepEqual(parse(text), plain(text), text);
    assert.deepEqual(parse(`  ${text}  `), plain(text), text);
  }
});

test('rule 3: only the phrase at the very end is the due date; an earlier one stays in the title', () => {
  assert.deepEqual(parse('Call mom tomorrow friday'), dated('Call mom tomorrow', '2026-03-13', 'friday', 18));
  assert.deepEqual(parse('tomorrow tomorrow'), dated('tomorrow', '2026-03-13', 'tomorrow', 9));
});

test('rule 3: without a valid today no due date is recognised', () => {
  for (const today of [undefined, null, '', '2026-02-30', 'today', 20260312]) {
    assert.deepEqual(parseQuickAdd('Call mom tomorrow', { today }), plain('Call mom tomorrow'));
    assert.deepEqual(parseQuickAdd('File taxes 2026-04-15', { today }), plain('File taxes 2026-04-15'));
  }
});

test('rule 3: keywords are compared by case only, so an accented look-alike stays text', () => {
  // Vietnamese "món" is a dish, not Monday.
  assert.deepEqual(parse('Nấu món'), plain('Nấu món'));
  assert.deepEqual(parse('Call mom tomörrow'), plain('Call mom tomörrow'));
});

test("rule 3: right-to-left and non-Latin titles pass through untouched ('خرید نان tomorrow')", () => {
  assert.deepEqual(parse('خرید نان tomorrow'), dated('خرید نان', '2026-03-13', 'tomorrow', 9));
  assert.deepEqual(parse('牛乳を買う friday'), dated('牛乳を買う', '2026-03-13', 'friday', 6));
  assert.deepEqual(parse('Купить молоко tmrw'), dated('Купить молоко', '2026-03-13', 'tmrw', 14));
});

// ---------------------------------------------------------------- rule 3: the word before the phrase

test("rule 3: one of on, by, due, for, until, till before the phrase is removed with it ('Plan trip for tomorrow')", () => {
  assert.deepEqual(parse('Plan trip for tomorrow'), dated('Plan trip', '2026-03-13', 'for tomorrow', 10));
  for (const word of ['on', 'by', 'due', 'for', 'until', 'till']) {
    assert.deepEqual(parse(`Plan trip ${word} friday`), dated('Plan trip', '2026-03-13', `${word} friday`, 10), word);
  }
});

test('rule 3: the word before the phrase is matched case-insensitively', () => {
  assert.deepEqual(parse('Plan trip BY Friday'), dated('Plan trip', '2026-03-13', 'BY Friday', 10));
  assert.deepEqual(parse('Plan trip Until tmrw'), dated('Plan trip', '2026-03-13', 'Until tmrw', 10));
});

test('rule 3: exactly one such word is removed; a second one stays in the title', () => {
  assert.deepEqual(parse('Report due on friday'), dated('Report due', '2026-03-13', 'on friday', 11));
  assert.deepEqual(parse('Pay for for tomorrow'), dated('Pay for', '2026-03-13', 'for tomorrow', 8));
});

test('rule 3: any other word before the phrase stays in the title', () => {
  for (const word of ['in', 'at', 'before', 'this', 'next', 'to', 'of', 'from', 'fore', 'bye']) {
    const expected = dated(`Plan trip ${word}`, '2026-03-13', 'friday', 11 + word.length);
    assert.deepEqual(parse(`Plan trip ${word} friday`), expected, word);
  }
});

test('rule 6: the due token covers the word before the phrase and the whitespace between, as typed', () => {
  assert.deepEqual(parse('Plan trip  for \t tomorrow ').tokens, [
    { type: 'due', text: 'for \t tomorrow', start: 11, end: 25 },
  ]);
});

test("rule 3: with such a word in front, the phrase still needs a title ('for tomorrow' alone is a title)", () => {
  for (const text of ['for tomorrow', 'due friday', 'by 2026-04-15', 'On Monday']) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: one of those words with no phrase after it is ordinary text', () => {
  for (const text of ['Wait for', 'Homework due', 'Stand by me', 'Pay for lunch', 'Hold on']) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

// ---------------------------------------------------------------- rule 3: next week, next month

test("rule 3: next week means the Monday after today ('Review next week' is Monday 2026-03-16)", () => {
  assert.deepEqual(parse('Review next week'), dated('Review', '2026-03-16', 'next week', 7));
});

test('rule 3: next week typed on a Sunday, a Monday or at the year end is the Monday strictly after', () => {
  assert.equal(parseQuickAdd('Review next week', { today: '2026-03-15' }).due, '2026-03-16');
  assert.equal(parseQuickAdd('Review next week', { today: '2026-03-16' }).due, '2026-03-23');
  assert.equal(parseQuickAdd('Review next week', { today: '2026-12-31' }).due, '2027-01-04');
});

test("rule 3: next month means the first day of next month ('Invoice next month' is 2026-04-01)", () => {
  assert.deepEqual(parse('Invoice next month'), dated('Invoice', '2026-04-01', 'next month', 8));
});

test('rule 3: next month from the 31st, from December and from a leap day', () => {
  assert.equal(parseQuickAdd('Invoice next month', { today: '2026-01-31' }).due, '2026-02-01');
  assert.equal(parseQuickAdd('Invoice next month', { today: '2026-12-15' }).due, '2027-01-01');
  assert.equal(parseQuickAdd('Invoice next month', { today: '2024-02-29' }).due, '2024-03-01');
});

test('rule 3: next week and next month are matched case-insensitively, across any whitespace', () => {
  assert.equal(parse('Review Next Week').due, '2026-03-16');
  assert.equal(parse('Review NEXT\tMONTH').due, '2026-04-01');
  assert.deepEqual(parse('Review next   week').tokens, [{ type: 'due', text: 'next   week', start: 7, end: 18 }]);
});

test('rule 3: next week and next month take a lead-in word and need a title, like any phrase', () => {
  assert.deepEqual(parse('Plan trip for next week'), dated('Plan trip', '2026-03-16', 'for next week', 10));
  assert.deepEqual(parse('next week'), plain('next week'));
  assert.deepEqual(parse('by next month'), plain('by next month'));
});

test('rule 3: next with any other word, or week and month on their own, are not phrases', () => {
  const ordinary = [
    'Review next year', 'Review next weeks', 'Review next', 'Review week', 'Review month',
    'Review the next month plan', 'Review nextweek', 'Review next-week', 'Review this week', 'Review the month',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: next before a weekday is not part of the phrase; the weekday alone is', () => {
  assert.deepEqual(parse('Meet next friday'), dated('Meet next', '2026-03-13', 'friday', 10));
});

// ---------------------------------------------------------------- rule 3: a month and a day

test("rule 3: a month and a day, month first ('Renew passport mar 24' is 2026-03-24)", () => {
  assert.deepEqual(parse('Renew passport mar 24'), dated('Renew passport', '2026-03-24', 'mar 24', 15));
  assert.deepEqual(parse('Renew passport March 24'), dated('Renew passport', '2026-03-24', 'March 24', 15));
});

test("rule 3: a month and a day, day first ('Renew passport 24 March')", () => {
  assert.deepEqual(parse('Renew passport 24 March'), dated('Renew passport', '2026-03-24', '24 March', 15));
  assert.deepEqual(parse('Renew passport 24 mar'), dated('Renew passport', '2026-03-24', '24 mar', 15));
});

test("rule 3: an optional st, nd, rd or th on the day ('Renew passport on march 24th')", () => {
  assert.deepEqual(parse('Renew passport on march 24th'), dated('Renew passport', '2026-03-24', 'on march 24th', 15));
  assert.deepEqual(parse('Renew passport March 24th'), dated('Renew passport', '2026-03-24', 'March 24th', 15));
  const cases = [
    ['apr 1st', '2026-04-01'],
    ['apr 2nd', '2026-04-02'],
    ['apr 3rd', '2026-04-03'],
    ['apr 4th', '2026-04-04'],
    ['apr 11th', '2026-04-11'],
    ['21st apr', '2026-04-21'],
    ['22nd April', '2026-04-22'],
    ['23RD APRIL', '2026-04-23'],
    ['30TH apr', '2026-04-30'],
  ];
  for (const [phrase, due] of cases) {
    assert.equal(parse(`Renew passport ${phrase}`).due, due, phrase);
  }
});

test('rule 3: any of the four endings is accepted on any day, since people mistype them (22th)', () => {
  assert.equal(parse('Renew passport apr 22th').due, '2026-04-22');
  assert.equal(parse('Renew passport 1th apr').due, '2026-04-01');
});

test('rule 3: every month by its full English name and by its three-letter abbreviation, and sept', () => {
  const months = [
    ['jan', 'january', '2027-01-15'],
    ['feb', 'february', '2027-02-15'],
    ['mar', 'march', '2026-03-15'],
    ['apr', 'april', '2026-04-15'],
    ['may', 'may', '2026-05-15'],
    ['jun', 'june', '2026-06-15'],
    ['jul', 'july', '2026-07-15'],
    ['aug', 'august', '2026-08-15'],
    ['sep', 'september', '2026-09-15'],
    ['oct', 'october', '2026-10-15'],
    ['nov', 'november', '2026-11-15'],
    ['dec', 'december', '2026-12-15'],
  ];
  for (const [short, full, due] of months) {
    assert.equal(parse(`Pay ${short} 15`).due, due, short);
    assert.equal(parse(`Pay 15 ${short}`).due, due, short);
    assert.equal(parse(`Pay ${full} 15`).due, due, full);
    assert.equal(parse(`Pay 15th ${full.toUpperCase()}`).due, due, full);
  }
  assert.equal(parse('Pay sept 15').due, '2026-09-15');
  assert.equal(parse('Pay 15 Sept').due, '2026-09-15');
});

test("rule 3: a month and day already past this year mean next year ('Taxes jan 5' is 2027-01-05)", () => {
  assert.deepEqual(parse('Taxes jan 5'), dated('Taxes', '2027-01-05', 'jan 5', 6));
  assert.equal(parse('Taxes mar 11').due, '2027-03-11');
  assert.equal(parse('Taxes 11 march').due, '2027-03-11');
});

test("rule 3: a month and day mean the next such date on or after today, so today's own date is today", () => {
  assert.equal(parse('Taxes mar 12').due, '2026-03-12');
  assert.equal(parse('Taxes 12th march').due, '2026-03-12');
  assert.equal(parse('Taxes mar 13').due, '2026-03-13');
});

test('rule 3: a month and day at the year end', () => {
  assert.equal(parseQuickAdd('x dec 31', { today: '2026-12-31' }).due, '2026-12-31');
  assert.equal(parseQuickAdd('x jan 1', { today: '2026-12-31' }).due, '2027-01-01');
  assert.equal(parseQuickAdd('x dec 30', { today: '2026-12-31' }).due, '2027-12-30');
});

test('rule 3: an invalid day for the month is not a date', () => {
  const ordinary = [
    'x feb 30', 'x feb 31', 'x 30 feb', 'x apr 31', 'x jun 31', 'x sep 31', 'x nov 31', 'x 31 april',
    'x mar 32', 'x mar 0', 'x mar 00', 'x 0 mar', 'x jan 99',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: every month accepts its own last day', () => {
  const lastDays = [
    ['jan', 31], ['feb', 28], ['mar', 31], ['apr', 30], ['may', 31], ['jun', 30],
    ['jul', 31], ['aug', 31], ['sep', 30], ['oct', 31], ['nov', 30], ['dec', 31],
  ];
  for (const [month, day] of lastDays) {
    assert.notEqual(parse(`x ${month} ${day}`).due, null, `${month} ${day}`);
  }
});

test('rule 3: 29 February means the next 29 February there is, today included', () => {
  assert.equal(parse('Leap party feb 29').due, '2028-02-29');
  assert.equal(parseQuickAdd('Leap party feb 29', { today: '2024-02-10' }).due, '2024-02-29');
  assert.equal(parseQuickAdd('Leap party feb 29', { today: '2024-02-29' }).due, '2024-02-29');
  assert.equal(parseQuickAdd('Leap party feb 29', { today: '2024-03-01' }).due, '2028-02-29');
  assert.equal(parseQuickAdd('Leap party 29th february', { today: '2027-06-01' }).due, '2028-02-29');
  assert.equal(parseQuickAdd('Leap party feb 29', { today: '2096-03-01' }).due, '2104-02-29');
});

test('rule 3: the day is one or two digits, a leading zero allowed', () => {
  assert.equal(parse('x apr 05').due, '2026-04-05');
  assert.equal(parse('x 05 apr').due, '2026-04-05');
  assert.equal(parse('x apr 5').due, '2026-04-05');
  for (const text of ['x apr 005', 'x apr 100', 'x apr 5.', 'x apr five', 'x apr 5e', 'x apr -5', 'x apr ٥']) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: only the listed month names are months', () => {
  const ordinary = [
    'x marc 24', 'x mar. 24', 'x 24 mar.', 'x ma 24', 'x sept. 24', 'x septem 24', 'x janu 5', 'x mar 24,',
    'x mars 24', 'x märz 24', 'x 3/24', 'x 24/3', 'x mar-24', 'x mar24',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: a month without a day, or a day without a month, is not a phrase', () => {
  for (const text of ['See you in march', 'Ask if we may', 'Read chapter 24', 'Queue for the 24th', 'x march april']) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: a year after the month and day is not in the grammar, so nothing is recognised', () => {
  assert.deepEqual(parse('Renew passport mar 24 2027'), plain('Renew passport mar 24 2027'));
});

test('rule 3: a month and day need a title, like any phrase', () => {
  assert.deepEqual(parse('mar 24'), plain('mar 24'));
  assert.deepEqual(parse('on 24th march'), plain('on 24th march'));
});

// ---------------------------------------------------------------- rule 3: in N days, in N weeks

test("rule 3: in N days ('Meeting in 3 days' is 2026-03-15)", () => {
  assert.deepEqual(parse('Meeting in 3 days'), dated('Meeting', '2026-03-15', 'in 3 days', 8));
});

test("rule 3: in N weeks ('Report in 2 weeks' is 2026-03-26)", () => {
  assert.deepEqual(parse('Report in 2 weeks'), dated('Report', '2026-03-26', 'in 2 weeks', 7));
});

test('rule 3: day(s) and week(s) are accepted in the singular and the plural, whatever N is', () => {
  const cases = [
    ['in 1 day', '2026-03-13'],
    ['in 1 days', '2026-03-13'],
    ['in 3 day', '2026-03-15'],
    ['in 1 week', '2026-03-19'],
    ['in 1 weeks', '2026-03-19'],
    ['in 2 week', '2026-03-26'],
    ['IN 10 DAYS', '2026-03-22'],
    ['In 4 Weeks', '2026-04-09'],
  ];
  for (const [phrase, due] of cases) {
    assert.deepEqual(parse(`Report ${phrase}`), dated('Report', due, phrase, 7), phrase);
  }
});

test('rule 3: N runs from 1 to 365', () => {
  assert.equal(parse('Report in 365 days').due, '2027-03-12');
  assert.equal(parse('Report in 365 weeks').due, '2033-03-10');
  assert.equal(parse('Report in 100 days').due, '2026-06-20');
  for (const text of ['Report in 0 days', 'Report in 366 days', 'Report in 0 weeks', 'Report in 366 weeks', 'Report in 999 days']) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: N is a whole number written in one to three digits, a leading zero allowed', () => {
  assert.equal(parse('Report in 03 days').due, '2026-03-15');
  assert.equal(parse('Report in 007 days').due, '2026-03-19');
  const ordinary = [
    'Report in 1000 days', 'Report in 0003 days', 'Report in 3.5 days', 'Report in -3 days', 'Report in +3 days',
    'Report in three days', 'Report in 3e1 days', 'Report in ٣ days', 'Report in 3rd days', 'Report in a week',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: only days and weeks are counted, and only after the word in', () => {
  const ordinary = [
    'Report in 3 months', 'Report in 3 years', 'Report in 3 hours', 'Report in 3 d', 'Report in 3days',
    'Report in3 days', 'Wait 3 days', 'Report within 3 days', 'Report 3 weeks', 'Report in 3 dayss',
    'Report in 3 days.',
  ];
  for (const text of ordinary) {
    assert.deepEqual(parse(text), plain(text), text);
  }
});

test('rule 3: in N days counts across month ends, year ends and leap days', () => {
  const cases = [
    ['2026-12-30', 'in 2 days', '2027-01-01'],
    ['2026-01-31', 'in 1 day', '2026-02-01'],
    ['2024-02-28', 'in 1 day', '2024-02-29'],
    ['2024-02-28', 'in 2 days', '2024-03-01'],
    ['2025-02-28', 'in 1 day', '2025-03-01'],
    ['2024-02-29', 'in 52 weeks', '2025-02-27'],
    ['2023-12-31', 'in 365 days', '2024-12-30'],
  ];
  for (const [today, phrase, due] of cases) {
    assert.equal(parseQuickAdd(`x ${phrase}`, { today }).due, due, `${phrase} typed on ${today}`);
  }
});

test('rule 3: in N days takes a lead-in word and needs a title, like any phrase', () => {
  assert.deepEqual(parse('Report due in 2 weeks'), dated('Report', '2026-03-26', 'due in 2 weeks', 7));
  assert.deepEqual(parse('in 3 days'), plain('in 3 days'));
  assert.deepEqual(parse('due in 3 days'), plain('due in 3 days'));
});

test('rule 3: a date past the last year a key can hold is not recognised', () => {
  const lastDay = { today: '9999-12-31' };
  for (const text of ['x tomorrow', 'x friday', 'x in 3 days', 'x next week', 'x next month', 'x jan 5']) {
    assert.deepEqual(parseQuickAdd(text, lastDay), plain(text), text);
  }
  assert.equal(parseQuickAdd('x today', lastDay).due, '9999-12-31');
  assert.equal(parseQuickAdd('x dec 31', lastDay).due, '9999-12-31');
});

test('rules 1 and 2: priority and list tokens are both taken out, wherever they sit', () => {
  assert.deepEqual(parse('#work Pay !high rent'), {
    title: 'Pay rent',
    due: null,
    priority: 3,
    list: WORK,
    tokens: [
      { type: 'list', text: '#work', start: 0, end: 5 },
      { type: 'priority', text: '!high', start: 10, end: 15 },
    ],
  });
});

// ---------------------------------------------------------------- rule 3 with rules 1 and 2

test("the specification's first example: Send invoice to Northwind friday !high #work", () => {
  assert.deepEqual(parse('Send invoice to Northwind friday !high #work'), {
    title: 'Send invoice to Northwind',
    due: '2026-03-13',
    priority: 3,
    list: WORK,
    tokens: [
      { type: 'due', text: 'friday', start: 26, end: 32 },
      { type: 'priority', text: '!high', start: 33, end: 38 },
      { type: 'list', text: '#work', start: 39, end: 44 },
    ],
  });
});

test('rule 3: the due phrase ends the text that remains once priority and list tokens are removed', () => {
  for (const text of ['Pay rent tomorrow !high #work', 'Pay rent !high tomorrow #work', '#work Pay rent !high tomorrow']) {
    const result = parse(text);
    assert.equal(result.title, 'Pay rent', text);
    assert.equal(result.due, '2026-03-13', text);
    assert.equal(result.priority, 3, text);
    assert.deepEqual(result.list, WORK, text);
  }
});

test('rule 3: a phrase that is not at the end of the remaining text is not a due date, whatever tokens follow', () => {
  const result = parse('Pay tomorrow rent !high #work');
  assert.equal(result.title, 'Pay tomorrow rent');
  assert.equal(result.due, null);
  assert.equal(result.priority, 3);
});

test('rule 3: priority and list tokens do not count as the title a due phrase needs', () => {
  assert.deepEqual(parse('!high #work tomorrow'), {
    title: 'tomorrow',
    due: null,
    priority: 3,
    list: WORK,
    tokens: [
      { type: 'priority', text: '!high', start: 0, end: 5 },
      { type: 'list', text: '#work', start: 6, end: 11 },
    ],
  });
  assert.equal(parse('for tomorrow !low').title, 'for tomorrow');
  assert.equal(parse('for tomorrow !low').due, null);
});

test('rule 6: priority and list tokens typed side by side are reported one by one', () => {
  assert.deepEqual(parse('Pay rent !low !high #work #side').tokens, [
    { type: 'priority', text: '!low', start: 9, end: 13 },
    { type: 'priority', text: '!high', start: 14, end: 19 },
    { type: 'list', text: '#work', start: 20, end: 25 },
    { type: 'list', text: '#side', start: 26, end: 31 },
  ]);
});

test('rule 6: a due phrase with a priority or list token inside it is reported as the pieces around that token', () => {
  assert.deepEqual(parse('Plan trip for !high tomorrow'), {
    title: 'Plan trip',
    due: '2026-03-13',
    priority: 3,
    list: null,
    tokens: [
      { type: 'due', text: 'for', start: 10, end: 13 },
      { type: 'priority', text: '!high', start: 14, end: 19 },
      { type: 'due', text: 'tomorrow', start: 20, end: 28 },
    ],
  });
  assert.deepEqual(parse('Review next #work week').tokens, [
    { type: 'due', text: 'next', start: 7, end: 11 },
    { type: 'list', text: '#work', start: 12, end: 17 },
    { type: 'due', text: 'week', start: 18, end: 22 },
  ]);
  assert.deepEqual(parse('Report in !low 2 #work weeks').tokens, [
    { type: 'due', text: 'in', start: 7, end: 9 },
    { type: 'priority', text: '!low', start: 10, end: 14 },
    { type: 'due', text: '2', start: 15, end: 16 },
    { type: 'list', text: '#work', start: 17, end: 22 },
    { type: 'due', text: 'weeks', start: 23, end: 28 },
  ]);
});

// ---------------------------------------------------------------- rule 4: ignore

test("rule 4: with ignore ['due'], Plan trip for tomorrow keeps its whole text as the title", () => {
  assert.deepEqual(parse('Plan trip for tomorrow', { ignore: ['due'] }), plain('Plan trip for tomorrow'));
});

test("rule 4: with ignore ['priority'], a priority token stays in the title", () => {
  assert.deepEqual(parse('Pay rent !high', { ignore: ['priority'] }), plain('Pay rent !high'));
});

test("rule 4: with ignore ['list'], a list token stays in the title", () => {
  assert.deepEqual(parse('Buy milk #work', { ignore: ['list'] }), plain('Buy milk #work'));
});

test('rule 4: ignoring one type leaves the others recognised', () => {
  const text = 'Send invoice friday !high #work';
  assert.deepEqual(parse(text, { ignore: ['due'] }), {
    title: 'Send invoice friday',
    due: null,
    priority: 3,
    list: WORK,
    tokens: [
      { type: 'priority', text: '!high', start: 20, end: 25 },
      { type: 'list', text: '#work', start: 26, end: 31 },
    ],
  });
  assert.deepEqual(parse(text, { ignore: ['priority'] }), {
    title: 'Send invoice friday !high',
    due: null,
    priority: null,
    list: WORK,
    tokens: [{ type: 'list', text: '#work', start: 26, end: 31 }],
  });
  assert.deepEqual(parse(text, { ignore: ['list'] }), {
    title: 'Send invoice friday #work',
    due: null,
    priority: 3,
    list: null,
    tokens: [{ type: 'priority', text: '!high', start: 20, end: 25 }],
  });
});

test('rule 4: an ignored token is ordinary text, so a due phrase before it is no longer at the end', () => {
  assert.deepEqual(parse('Call mom tomorrow !high', { ignore: ['priority'] }), plain('Call mom tomorrow !high'));
  assert.deepEqual(parse('Call mom tomorrow #work', { ignore: ['list'] }), plain('Call mom tomorrow #work'));
});

test('rule 4: an ignored token is ordinary text, so it can be the title a due phrase needs', () => {
  assert.deepEqual(parse('!high tomorrow', { ignore: ['priority'] }), dated('!high', '2026-03-13', 'tomorrow', 6));
  assert.deepEqual(parse('#work tomorrow', { ignore: ['list'] }), dated('#work', '2026-03-13', 'tomorrow', 6));
});

test('rule 4: several types can be ignored at once', () => {
  const text = 'Send invoice friday !high #work';
  assert.deepEqual(parse(text, { ignore: ['due', 'priority', 'list'] }), plain(text));
  assert.deepEqual(parse(text, { ignore: ['list', 'due'] }), {
    title: 'Send invoice friday #work',
    due: null,
    priority: 3,
    list: null,
    tokens: [{ type: 'priority', text: '!high', start: 20, end: 25 }],
  });
});

test('rule 4: an empty ignore list, unknown entries and a value that is not a list ignore nothing', () => {
  const text = 'Send invoice friday !high #work';
  const everything = parse(text);
  assert.equal(everything.tokens.length, 3);
  for (const ignore of [[], ['dates', 'DUE', '', null, 7], undefined, null, 'due', 42, { 0: 'due', length: 1 }, new Set(['due'])]) {
    assert.deepEqual(parse(text, { ignore }), everything);
  }
});

// ---------------------------------------------------------------- rules 5 and 6 over many inputs

const SAMPLE_INPUTS = [
  'Send invoice to Northwind friday !high #work',
  'Plan trip for tomorrow',
  "Call Friday's client",
  'Read "Tomorrow and tomorrow and tomorrow"',
  'Standup thursday',
  'Renew passport mar 24',
  'Renew passport 24 March',
  'Renew passport on march 24th',
  'Taxes jan 5',
  'Buy milk #side',
  'Buy milk #p',
  'Fix bug #42',
  'Pay rent !HIGH',
  'Wow!',
  '!important thing',
  'Meeting in 3 days',
  'Report in 2 weeks',
  'Review next week',
  'Invoice next month',
  'خرید نان tomorrow',
  'خرید نان #کار',
  '  !low  Water   the\tplants  by  \n next   week  #Garden-2  !med ',
  'Plan trip for !high tomorrow',
  'Report in !low 2 #work weeks',
  '🎉 Party 🎈 on 21st june #🎉 #fun !high',
  'tomorrow',
  '#work',
  '!high',
  '',
  '   ',
  'File taxes 2026-04-15 #personal',
  'a'.repeat(600),
  `${'word '.repeat(300)}tomorrow`,
];

test('rule 6: every token is the exact slice of the original text that start and end name', () => {
  for (const text of SAMPLE_INPUTS) {
    for (const token of parse(text).tokens) {
      assert.equal(text.slice(token.start, token.end), token.text, text);
      assert.match(token.text, /^\S(?:[^]*\S)?$/, text);
    }
  }
});

test('rule 6: tokens come in input order and never overlap', () => {
  for (const text of SAMPLE_INPUTS) {
    let previousEnd = 0;
    for (const token of parse(text).tokens) {
      assert.ok(token.start >= previousEnd && token.end > token.start, text);
      previousEnd = token.end;
    }
  }
});

test('the title is the text with every token cut out, inner whitespace collapsed and the ends trimmed', () => {
  for (const text of SAMPLE_INPUTS) {
    const { title, tokens } = parse(text);
    let left = '';
    let from = 0;
    for (const token of tokens) {
      left += `${text.slice(from, token.start)} `;
      from = token.end;
    }
    left += text.slice(from);
    assert.equal(title, left.trim().split(/\s+/).join(' '), text);
  }
});

test('rule 6: indexes count UTF-16 units, as JavaScript strings do, so emoji before a token do not shift it', () => {
  assert.deepEqual(parse('🎉 Party 🎈 on 21st june #fun !high').tokens, [
    { type: 'due', text: 'on 21st june', start: 12, end: 24 },
    { type: 'list', text: '#fun', start: 25, end: 29 },
    { type: 'priority', text: '!high', start: 30, end: 35 },
  ]);
});

test('the result always has the five properties of the contract, with values of the promised kinds', () => {
  for (const text of SAMPLE_INPUTS) {
    const result = parse(text);
    assert.deepEqual(Object.keys(result), ['title', 'due', 'priority', 'list', 'tokens'], text);
    assert.equal(typeof result.title, 'string', text);
    assert.ok(result.due === null || /^\d{4}-\d{2}-\d{2}$/.test(result.due), text);
    assert.ok([null, 1, 2, 3].includes(result.priority), text);
    assert.ok(result.list === null || typeof result.list.name === 'string', text);
    assert.ok(Array.isArray(result.tokens), text);
  }
});

test('rule 5: recognition never throws, whatever the text', () => {
  const odd = [
    '\u0000', '\ud800', '\udc00 tomorrow', 'x \ud83c', '#\ud800', '!\u0000high', '\u202e tomorrow', '#'.repeat(5000),
    '!'.repeat(5000), `#${'a'.repeat(100000)}`, `${'# '.repeat(20000)}tomorrow`, 'x '.repeat(50000),
    `x ${'9'.repeat(400)} days`, 'x in 99999999999999999999 days', 'x 99999999999999999999 mar', 'x 0000-00-00',
    'x constructor', 'x __proto__', '#__proto__', '#constructor x', 'toString tomorrow', 'x hasOwnProperty',
  ];
  for (const text of odd) {
    assert.doesNotThrow(() => parse(text), text.slice(0, 20));
  }
});

test('rule 5: words that name built-in properties are ordinary words', () => {
  assert.deepEqual(parse('x constructor'), plain('x constructor'));
  assert.deepEqual(parse('x __proto__'), plain('x __proto__'));
  assert.deepEqual(parse('x toString'), plain('x toString'));
  assert.deepEqual(parse('constructor valueOf 5'), plain('constructor valueOf 5'));
  assert.deepEqual(parse('x #constructor').list, newList('constructor'));
});

test('rule 5: recognition never throws, whatever the options', () => {
  const text = 'Send invoice friday !high #work';
  const hostile = [
    { today: TODAY, lists: [null, { id: 'a', name: null }, { id: null, name: 'Work' }] },
    { today: {}, lists: 7, ignore: 7 },
    { today: ['2026-03-12'], lists: [[]], ignore: [[]] },
    { today: TODAY, lists: [{ id: 'a', get name() { return 'Work'; } }] },
    { today: NaN }, { today: Infinity }, { today: () => TODAY }, { today: new Date(0) },
  ];
  for (const options of hostile) {
    assert.doesNotThrow(() => parseQuickAdd(text, options));
  }
});

test('the inputs are never changed', () => {
  const lists = Object.freeze(LISTS.map((list) => Object.freeze({ ...list })));
  const ignore = Object.freeze(['due']);
  const options = Object.freeze({ today: TODAY, lists, ignore });
  const result = parseQuickAdd('Send invoice friday !high #work', options);
  assert.deepEqual(result.list, WORK);
  assert.notEqual(result.list, lists[0]);
});

test('each call returns its own objects, so a caller may change one result without touching the next', () => {
  const first = parse('Buy milk #work !high tomorrow');
  first.list.name = 'changed';
  first.tokens.length = 0;
  const second = parse('Buy milk #work !high tomorrow');
  assert.equal(second.list.name, 'Work');
  assert.equal(second.tokens.length, 3);
  assert.equal(LISTS[0].name, 'Work');
});
