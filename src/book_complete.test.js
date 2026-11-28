'use strict';
// The scripture bar's book completer: the start of a book name lists the books, and nothing else does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bookMatches, uniqueBook, BOOK_CHAPTERS } = require('./book_complete.js');

const names = (q) => bookMatches(q).map((b) => b[0]);

test('the chapter counts add up to the Bible\'s 1,189 chapters', () => {
  assert.equal(BOOK_CHAPTERS.length, 66);
  assert.equal(BOOK_CHAPTERS.reduce((n, b) => n + b[1], 0), 1189);
});

test('the start of a name lists its books, plain ones before numbered ones', () => {
  assert.deepEqual(names('jo'), ['Joshua', 'Job', 'Joel', 'Jonah', 'John', '1 John', '2 John', '3 John']);
  assert.deepEqual(names('sam'), ['1 Samuel', '2 Samuel']);
  assert.deepEqual(names('song'), ['Song of Solomon']);
});

test('a number, digit or word, picks the numbered book', () => {
  assert.deepEqual(names('1 co'), ['1 Corinthians']);
  assert.deepEqual(names('1co'), ['1 Corinthians']);
  assert.deepEqual(names('i cor'), ['1 Corinthians']);
  assert.deepEqual(names('first jo'), ['1 John']);
  assert.deepEqual(names('ii pet'), ['2 Peter']);
});

test('common short forms are understood; "is" is Isaiah, not a numeral', () => {
  assert.deepEqual(names('jn'), ['John']);
  assert.deepEqual(names('mt'), ['Matthew']);
  assert.deepEqual(names('is'), ['Isaiah']);
});

test('references, phrases and one letter list nothing', () => {
  for (const q of ['john 3', 'john 3:16', 'for God so loved', 'the lord', 'j', '']) assert.deepEqual(names(q), [], q);
});

test('Space completes only an abbreviation that is one book', () => {
  const one = (q) => (uniqueBook(q) || [])[0] || null;
  assert.equal(one('lu'), 'Luke');
  assert.equal(one('Ps'), 'Psalms');
  assert.equal(one('ge'), 'Genesis');
  assert.equal(one('rev'), 'Revelation');
  assert.equal(one('1 co'), '1 Corinthians');
  assert.equal(one('2 ti'), '2 Timothy');
  assert.equal(one('1 jo'), '1 John');
});

test('Space leaves it alone when the text is a word, a whole name, or fits several books', () => {
  const one = (q) => (uniqueBook(q) || [])[0] || null;
  for (const q of ['jo', 'ma', 'ez', 'is', 'am', 're', 'act', 'mark', 'Mark', 'john', 'lamb', 'song', 'the', 'john 3', 'j', '']) assert.equal(one(q), null, q);
});
