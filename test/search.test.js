import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuery, decorate, dedupe, buildIndex, lexicalSearch, fuse, stem, editDistance, safeUrl } from '../public/search.js';
import { matchProfile } from '../public/collections.js';

const NOW = new Date(2026, 9, 23); // Oct 23 2026
const rows = [
  { id: 1, Text: 'Onboarding takes 14 days on average #metrics', Created: '2026-10-05T10:00:00Z', Source: { value: 'Arthur' } },
  { id: 2, Text: 'Podcast guest suggested using retrospectives monthly', Created: '2026-09-12T10:00:00Z', Source: { value: 'Relay' } },
  { id: 3, Text: 'Renewal rate target is 92%', Created: '2025-03-01T10:00:00Z', Source: { value: 'Arthur' } },
];
const QUINN = matchProfile(['Text', 'Created', 'Archived', 'Source']);
const idx = buildIndex(rows.map((r) => decorate(r, QUINN, 1)));
const run = (q) => lexicalSearch(idx, parseQuery(q, NOW)).map((r) => +r.doc.id.split(':')[1]);

test('stem + edit distance', () => {
  assert.equal(stem('retrospectives'), 'retrospective');
  assert.equal(editDistance('onbaording', 'onboarding', 2) <= 2, true);
});
test('keyword + stemming', () => assert.deepEqual(run('retrospective'), [2]));
test('prefix', () => assert.deepEqual(run('onboard'), [1]));
test('typo tolerance', () => assert.deepEqual(run('onbaording'), [1]));
test('source filter', () => assert.deepEqual(run('source:relay'), [2]));
test('tag filter', () => assert.deepEqual(run('#metrics'), [1]));
test('date: last month', () => assert.deepEqual(run('last month'), [2]));
test('date: year', () => assert.deepEqual(run('renewal in 2025'), [3]));
test('phrase and exclude', () => {
  assert.deepEqual(run('"14 days"'), [1]);
  assert.deepEqual(run('rate -renewal'), []);
});
test('fusion boosts docs found by both', () => {
  const a = [{ doc: { id: 1 } }, { doc: { id: 2 } }];
  const b = [{ doc: { id: 2 } }, { doc: { id: 3 } }];
  assert.equal(fuse(a, b)[0].doc.id, 2);
});

const SENECA = matchProfile(['Quote', 'Author', 'My Comments', 'Created']);
const WINSTON = matchProfile(['highlight_text', 'book_title', 'highlight_uid']);
const CANNON = matchProfile(['passage_text', 'note_text', 'source_location']);
const DALLIN = matchProfile(['title', 'quote', 'note', 'URL', 'tags']);
const DOMAINS = matchProfile(['URL', 'Registrar', 'Expiration', 'Status']);
const SUBS = matchProfile(['URL', 'Notes', 'Switchy', 'Routes']);
const QUOTE = 'The impediment to action advances action. What stands in the way becomes the way.';

test('profiles are recognised by field names', () => {
  assert.deepEqual([SENECA, WINSTON, CANNON, DALLIN, DOMAINS, SUBS].map((p) => p.key),
    ['seneca', 'winston', 'cannon', 'dallin', 'domains', 'domains']);
  assert.equal(matchProfile(['Text', 'Created', 'Archived']), null); // a Bits-shaped table is not Quinn
  assert.equal(matchProfile(['label', 'status', 'last_error']), null);
});
test('archived and empty rows are hidden', () => {
  assert.equal(decorate({ id: 1, Text: 'x', Archived: true }, QUINN, 1), null);
  assert.equal(decorate({ id: 2, Quote: '', 'My Comments': '' }, SENECA, 2), null);
});
test('card falls back to the next field and does not repeat it', () => {
  const d = decorate({ id: 1, passage_text: '', note_text: 'My note', title: 'A talk', tags: 'faith; hope' }, CANNON, 3);
  assert.equal(d.text, 'My note');
  assert.deepEqual(d.extras, ['faith; hope']);
  assert.deepEqual(d.tags, ['faith', 'hope']);
});
test('secondary fields are searchable', () => {
  const docs = [decorate({ id: 1, Quote: 'Waste no more time.', Author: 'Marcus Aurelius' }, SENECA, 2)];
  assert.equal(lexicalSearch(buildIndex(docs), parseQuery('aurelius', NOW)).length, 1);
});
test('domains: parts of a name are searchable, links are safe, no semantic', () => {
  const d = decorate({ id: 1, URL: 'quiet-garden.com', Status: { value: 'Active' }, Expiration: '2027-03-01' }, DOMAINS, 4);
  assert.equal(lexicalSearch(buildIndex([d]), parseQuery('garden', NOW)).length, 1);
  assert.equal(d.url, 'https://quiet-garden.com');
  assert.equal(d.byline, 'Active');
  assert.deepEqual(d.extras, ['Expiration: 2027-03-01']);
  assert.equal(d.semantic, false);
  assert.equal(safeUrl('javascript:alert(1)'), '');
});
test('same row id in two tables stays distinct', () => {
  const a = decorate({ id: 1, Text: 'one' }, QUINN, 10);
  const b = decorate({ id: 1, quote: 'two' }, DALLIN, 11);
  assert.notEqual(a.id, b.id);
});
test('identical quotes across collections merge, keeping both notes', () => {
  const a = decorate({ id: 1, Quote: QUOTE, 'My Comments': 'favourite' }, SENECA, 2);
  const b = decorate({ id: 9, highlight_text: `"${QUOTE}"`, book_title: 'Meditations', comment: 'reread' }, WINSTON, 5);
  const out = dedupe([a, b]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].collections, ['Seneca', 'Winston']);
  assert.equal(out[0].byline, 'Meditations');
  assert.equal(lexicalSearch(buildIndex(out), parseQuery('reread', NOW)).length, 1);
  assert.equal(a.collections.length, 1); // originals untouched, so switching a collection off undoes the merge
});
test('short or same-collection repeats are not merged', () => {
  const short = [decorate({ id: 1, Quote: 'Be kind.' }, SENECA, 2), decorate({ id: 2, highlight_text: 'Be kind.' }, WINSTON, 5)];
  assert.equal(dedupe(short).length, 2);
  const same = [decorate({ id: 1, Quote: QUOTE }, SENECA, 2), decorate({ id: 2, Quote: QUOTE }, SENECA, 2)];
  assert.equal(dedupe(same).length, 2);
});
test('date-only fields keep their calendar day', () => {
  const d = decorate({ id: 1, passage_text: 'x', last_updated: '2026-03-01' }, CANNON, 3);
  assert.deepEqual([d.created.getMonth(), d.created.getDate()], [2, 1]);
});
