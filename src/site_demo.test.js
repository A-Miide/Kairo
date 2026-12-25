'use strict';
// The website's "Try it" (docs/demo/finder.js): what a visitor says, and the verse it should find.
const test = require('node:test');
const assert = require('node:assert');
const { createFinder } = require('../docs/demo/finder.js');
const finder = createFinder(require('../docs/demo/kjv.json'));

const found = (text, at) => { const r = finder.find(text, at); return r && `${finder.label(r)} ${r.how}`; };

test('a reference, however it is said', () => {
  for (const [said, want] of [
    ['Turn with me to John chapter three, verse sixteen', 'John 3:16'],
    ['John 3:16', 'John 3:16'],
    ['Romans eight twenty eight', 'Romans 8:28'],
    ['Turn with me to Psalm twenty three verses one to three', 'Psalm 23:1–3'],
    ['first Corinthians thirteen verse four', '1 Corinthians 13:4'],
    ['Psalm one hundred and nineteen verse one hundred and five', 'Psalm 119:105'],
    ['Psalm one ten verse two', 'Psalm 110:2'],
    ['Mathew 5 and verse 14', 'Matthew 5:14'],
  ]) assert.equal(found(said), `${want} cited`, said);
});

test('the words of a verse, read without its reference', () => {
  assert.equal(found('For God so loved the world that he gave his only begotten Son'), 'John 3:16 quoted');
  assert.equal(found('the Lord is my shepherd I shall not want'), 'Psalm 23:1 quoted');
  assert.equal(found('I can do all things through Christ who strengthens me'), 'Philippians 4:13 quoted');
});

test('in the preacher\u2019s own words it is only likely', () => {
  assert.equal(found('God works everything together for good for those who love him'), 'Romans 8:28 alike');
});

test('a verse in other words is offered after one that is up', () => {
  const r = finder.find('Psalm 23 verse 4, and weeping may last for the night but joy comes in the morning');
  assert.equal(finder.label(r), 'Psalm 23:4');
  assert.equal(finder.label(r.likely), 'Psalm 30:5');
});

test('a verse named from where the sermon is', () => {
  assert.equal(found('John three sixteen, now verse seventeen'), 'John 3:17 cited');
  assert.equal(found('John three sixteen and then the next verse'), 'John 3:17 cited');
  assert.equal(found('Genesis twenty-one, verse one, and then we go to verse six'), 'Genesis 21:6 cited');
  assert.equal(found('For God so loved the world that he gave his only begotten Son, look at the next verse'), 'John 3:17 cited');
  assert.equal(found('the next verse', finder.find('Psalm 23 verse 1')), 'Psalm 23:2 cited');
  assert.equal(found('next chapter', finder.find('John 3:16')), 'John 4:1 cited');
});

test('asked again as more is said, the answer does not run on', () => {
  const said = 'John three sixteen and then the next verse';
  assert.equal(found(said), found(`${said} says something wonderful`));
});

test('nothing where there is no verse', () => {
  for (const said of ['', 'good morning church', 'the next verse', 'please find your seats and turn your phones off', 'John ninety nine verse two']) assert.equal(found(said), null, said);
});

test('the words it was heard in', () => {
  const said = 'so turn with me to John chapter three verse sixteen please';
  const { span } = finder.find(said);
  assert.equal(said.split(' ').slice(span[0], span[1] + 1).join(' '), 'John chapter three verse sixteen');
});
