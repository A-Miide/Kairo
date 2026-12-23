'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('./order_spoken.js');
const brief = (t, how) => { const o = S.order(t, how); return o && o.parts.map((p) => `${p.name} ${p.len}${p.who ? ` / ${p.who}` : ''}`); };

test('parts said in plain words, however they are put', () => {
  assert.deepEqual(brief('make \nprayer 1, 10min\nworship 55min?'), ['Prayer 1 10', 'Worship 55']);
  assert.deepEqual(brief('prayer for 10 minutes then worship for 55 minutes then the word for an hour'), ['Prayer 10', 'Worship 55', 'Word 60']);
  assert.deepEqual(brief('create an order of service with 10 minutes of prayer, 30 minutes of worship and a 45 minute sermon'), ['Prayer 10', 'Worship 30', 'Sermon 45']);
  assert.deepEqual(brief('10 min prayer, 1 hr message by Pastor Ade, closing five minutes'), ['Prayer 10', 'Message 60 / Pastor Ade', 'Closing 5']);
  assert.deepEqual(brief('sermon 1 hour and 15 minutes, carols half an hour, word an hour and a half'), ['Sermon 75', 'Carols 30', 'Word 90']);
  assert.deepEqual(brief('prayer 10, worship 55'), ['Prayer 10', 'Worship 55']);
});
test('the name, the start time, songs and scriptures', () => {
  const o = S.order('set up sunday service starting at 9am: worship 30 min led by Ada: Way Maker, Oceans, reading 5 min: Psalm 23, sermon 45 min: Walking by faith');
  assert.equal(o.name, 'Sunday service'); assert.equal(o.start, '09:00');
  assert.deepEqual(o.parts.map((p) => [p.name, p.who, p.songs, p.verses]), [['Worship', 'Ada', ['Way Maker', 'Oceans'], []], ['Reading', '', [], ['Psalm 23']], ['Sermon: Walking by faith', '', [], []]]);
});
test('a part added to the order there is', () => {
  const o = S.order('add testimony 5 min after worship');
  assert.equal(o.add, true); assert.deepEqual(o.place, { side: 'after', name: 'worship' }); assert.deepEqual(o.parts.map((p) => [p.name, p.len]), [['Testimony', 5]]);
  assert.deepEqual(brief('add a 10 minute prayer to the service'), ['Prayer 10']);
});
test('other things people type are not orders of service', () => {
  for (const t of ['John 3, Luke 10', 'start a 10 minute countdown for Offering', 'add 5 more minutes', 'make a mood for worship and one for the sermon', 'add John 3:16', 'set the frame rate to 60', '9:00 Welcome\n9:10 Worship', 'make a 10 minute countdown', 'the preacher spoke for 45 minutes about faith']) assert.equal(S.order(t), null, t);
});
