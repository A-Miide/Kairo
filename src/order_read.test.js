'use strict';
const test = require('node:test');
const assert = require('node:assert');
const O = require('./order_read.js');
const { colourIn } = require('./helper_logic.js');
const of = (t) => O.read(O.rowsOfText(t));
const brief = (o) => o.parts.map((p) => [p.name, p.len, p.who]);

const SHEET = `Grace Chapel
Order of Service - Sunday 27 December 2026
9:00 AM  Opening Prayer - Pastor John
9:10 AM  Praise & Worship - Choir
   Way Maker
   Great Are You Lord (Key of G)
9:40 AM  Scripture Reading: Psalm 23:1-6 - Sis. Ada Obi
9:45  Tithes and Offering - "Goodness of God"
9:55  Sermon: Walking by Faith - Pastor Mary Ojo
10:40  Benediction`;

test('each time starts a part, as long as the time to the next', () => {
  const o = of(SHEET);
  assert.deepStrictEqual([o.name, o.start, O.isOrder(o)], ['Sunday 27 December 2026', '09:00', true]);
  assert.deepStrictEqual(brief(o), [['Opening Prayer', 10, 'Pastor John'], ['Praise & Worship', 30, 'Choir'], ['Scripture Reading', 5, 'Sis. Ada Obi'], ['Tithes and Offering', 10, ''], ['Sermon: Walking by Faith', 45, 'Pastor Mary Ojo'], ['Benediction', 0, '']]);
  assert.deepStrictEqual(o.parts.flatMap((p) => p.songs), ['Way Maker', 'Great Are You Lord', 'Goodness of God']);
  assert.deepStrictEqual(o.parts.flatMap((p) => p.verses), ['Psalm 23:1-6']);
  assert.match(o.parts[5].check, /No length/);
});

test('a table is read by its headings', () => {
  const o = of('Time | Activity | Duration | Led by\n6.00pm | 5 minute countdown | 5 | Media Team\n6.05pm | Hymn 245 – Amazing Grace | 10 | Choir\n6.15pm | Message | 40 | Rev. Dr. Paul Smith');
  assert.strictEqual(o.start, '18:00');
  assert.deepStrictEqual(brief(o), [['5 minute countdown', 5, 'Media Team'], ['Hymn 245', 10, 'Choir'], ['Message', 40, 'Rev. Dr. Paul Smith']]);
  assert.deepStrictEqual(o.parts[1].songs, ['Amazing Grace']);
});

test('lengths alone are enough, and a gap between times is kept', () => {
  assert.deepStrictEqual(brief(of('Welcome (5 mins)\nWorship (20 mins): Oceans, Way Maker\nSermon – 1 hr 10 mins')), [['Welcome', 5, ''], ['Worship', 20, ''], ['Sermon', 70, '']]);
  const o = of('9:00 - 9:15 Prayer meeting\n10:15 - 10:30 Praise\n12:50 - 1:05 Closing\nPlease be on time');
  assert.deepStrictEqual(o.parts.map((p) => [p.len, p.fixed, p.include]), [[15, '', true], [15, '10:15', true], [15, '12:50', true]]);
  assert.deepStrictEqual(o.leftOut, ['Please be on time'], 'a line with no time is no part, and is named');
});

test('an evening service without a.m. or p.m. is an evening one when the page says so once', () => {
  assert.strictEqual(of('5:30 Welcome\n5:40 Praise\n6:00 PM Sermon').start, '17:30');
  assert.strictEqual(of('11:30 Welcome\n12:10 Sermon\n1:00 Closing').parts[1].len, 50);
});

test('a page without times is read by the names of its parts, and sermon notes are not an order of service', () => {
  const o = of('Order of service\n1. Call to worship\n2. Opening hymn: How Great Thou Art\n3. Bible reading (John 3:16-18)\n4. Sermon');
  assert.ok(O.isOrder(o));
  assert.deepStrictEqual(o.parts.map((p) => p.name), ['Call to worship', 'Opening hymn', 'Bible reading', 'Sermon']);
  assert.ok(!O.isOrder(of('Theme: The God who keeps\nText: Isaiah 43:1-3\nIntroduction\nGod keeps his people.\n1. He knows your name\nExodus 33:17\nConclusion')));
});

test('a photo: the rows are found though not quite level, columns stay apart, and a letter O in a time is a nought', () => {
  const piece = (text, x, y, w) => ({ text, x, y: y + x / 200, w, h: 20 });
  const rows = O.rowsOf([piece('9:OO', 0, 100, 50), piece('Welcome', 200, 100, 90), piece('Pastor John', 1200, 100, 120), piece('l0:15', 0, 140, 50), piece('Sermon', 200, 140, 80), piece('Bishop Ade', 1200, 140, 110)]);
  assert.deepStrictEqual(rows.map((r) => r.map((c) => c.text)), [['9:OO', 'Welcome', 'Pastor John'], ['l0:15', 'Sermon', 'Bishop Ade']]);
  assert.deepStrictEqual(brief(O.read(rows)), [['Welcome', 75, 'Pastor John'], ['Sermon', 0, 'Bishop Ade']]);
});

test('a Word table is read row by row', () => {
  const p = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`, tr = (...c) => `<w:tr>${c.map((x) => `<w:tc>${p(x)}</w:tc>`).join('')}</w:tr>`;
  const o = O.read(O.rowsOfWord(`${p('Easter Service')}<w:tbl>${tr('Time', 'Item', 'By')}${tr('9:00', 'Welcome &amp; prayer', 'Ada Obi')}${tr('9:10', 'Praise', 'Choir')}</w:tbl>`));
  assert.strictEqual(o.name, 'Easter Service');
  assert.deepStrictEqual(brief(o), [['Welcome & prayer', 10, 'Ada Obi'], ['Praise', 0, 'Choir']]);
});

test('colours are given to the parts they are said for', () => {
  const names = ['Welcome', 'Praise & Worship', 'Sermon', 'Benediction'], say = (t) => O.coloursFor(t, names, (x) => (colourIn(x) || {}).id || null);
  assert.deepStrictEqual(say('blue for worship, red for the sermon and the rest purple'), ['purple', 'blue', 'red', 'purple']);
  assert.deepStrictEqual(say('blue, red'), ['blue', 'red', 'blue', 'red']);
  assert.deepStrictEqual(say('sermon in green'), [null, null, 'green', null]);
  assert.deepStrictEqual(say('all orange'), ['orange', 'orange', 'orange', 'orange']);
  assert.strictEqual(say('no thanks'), null);
});

test('two services on one sheet are two orders of service', () => {
  const all = (t) => O.readAll(O.rowsOfText(t)).map((o) => [o.name, o.start, o.parts.length]);
  assert.deepStrictEqual(all('First Service\n7:00 Prayer\n7:10 Praise\n7:40 Sermon\nSecond Service\n9:00 Prayer\n9:10 Praise\n9:40 Sermon\n10:20 Closing'), [['First Service', '07:00', 3], ['Second Service', '09:00', 4]]);
  assert.deepStrictEqual(all('Time | Item\n9:00 | Prayer\n9:10 | Praise\nTime | Item\n11:00 | Prayer\n11:10 | Praise'), [['Service 1', '09:00', 2], ['Service 2', '11:00', 2]]);
  assert.strictEqual(all(SHEET).length, 1);
  assert.strictEqual(all('9:00 Welcome\n9:10 Praise\n9:30 Thanksgiving service\n9:50 Sermon').length, 1);
});

test('a smudged time in a photo is still a time', () => {
  const [o] = O.readAll(O.rowsOfText('9:00am\tOpening Prayer\n9,10am\tPraise\n9.\'40am\tScripture\n9.5Sam\tOffering\n10:05am\tSermon'));
  assert.deepEqual(o.parts.map((p) => [p.name, p.len]), [['Opening Prayer', 10], ['Praise', 30], ['Scripture', 15], ['Offering', 10], ['Sermon', 0]]);
});

test('smudged church words are put right, and names are left alone', () => {
  const fix = (t) => O.mended(O.rowsOfText(t).map((r) => r.map((c) => ({ ...c, sure: 0.8 }))), true)[0].map((c) => c.text).join('|');
  assert.equal(fix('Tithes and Offenng\tch.oir'), 'Tithes and Offering|choir');
  assert.equal(fix('Praise 8 Worship: Way Maker. Goodness of God'), 'Praise & Worship: Way Maker, Goodness of God');
  assert.equal(fix('Benedithon\tPastor John Bello'), 'Benediction|Pastor John Bello');
  assert.equal(fix('weLooMe - MC'), 'Welcome - MC');
  assert.equal(fix('Sis. Ada Obi, Bro. Tunde, Rev. Paul Smith, Pastor Hope Ward'), 'Sis. Ada Obi, Bro. Tunde, Rev. Paul Smith, Pastor Hope Ward');
});

test('what reading a picture leaves behind is tidied', () => {
  const tidy = (t) => O.tidied(O.rowsOfText(t))[0].map((c) => c.text).join('|');
  for (const [seen, right] of [['9.00 Opening prayer _ Bro John', '9.00 Opening prayer - Bro John'], ['9.55 Offering " ushers', '9.55 Offering - ushers'], ['Message- Bishop Ade', 'Message - Bishop Ade'], ['Message-Bishop Ade', 'Message - Bishop Ade'], ['9:00-9:10 Welcome-MC', '9:00-9:10 Welcome - MC'], ['Offering" ushers', 'Offering - ushers'],
    ['FIRSTSERVICE', 'FIRST SERVICE'], ['Openingprayer', 'Opening prayer'], ['PastorAde', 'Pastor Ade'], ['Praise& worship', 'Praise & worship'], ['Praise g worship', 'Praise & worship'], ['8:30 - 8:40 closing', '8:30 - 8:40 Closing'],
    ['Rev. McDonald', 'Rev. McDonald'], ['Pre-service', 'Pre-service'], ['Psalm 23:1-6', 'Psalm 23:1-6'], ['Q&A', 'Q&A'], ['Sister MacArthur', 'Sister MacArthur']]) assert.equal(tidy(seen), right);
});

test('on a page that read well, only a doubted word one letter out is mended', () => {
  const fix = (t, sure) => O.mended([[{ text: t, x: 0, right: 9, sure }]], false)[0][0].text;
  assert.equal(fix('9.00 Pening prayer', 0.92), '9.00 Opening prayer'); assert.equal(fix('Oradea', 0.99), 'Oradea'); assert.equal(fix('The Priest', 0.9), 'The Priest');
});

test('lines that start with times are an order of service, and the body text under them is no part', () => {
  const o = of(`Sunday Celebration
9:00 AM Opening Prayer
Everyone stands as we pray for the city and for the nations of the world.
We ask that all phones be put away for the next 10 minutes.
9:10 AM Praise and Worship
Please remain standing until the last song is finished at 9:45.
9:50 AM Announcements. Sister Mary shares what is coming up this week and next.
Offering envelopes are at the back of the hall for anyone who needs one.
10:00 AM Sermon: Walking by Faith
Hebrews 11:1 tells us what faith is and why it matters to us today.
10:45 AM Closing Prayer - Everyone holds hands and prays for the person next to them today`);
  assert.ok(o.clear && O.isOrder(o));
  assert.deepStrictEqual(o.parts.map((p) => [p.name, p.len]), [['Opening Prayer', 10], ['Praise and Worship', 40], ['Announcements', 10], ['Sermon: Walking by Faith', 45], ['Closing Prayer', 0]]);
  assert.deepStrictEqual([o.parts[3].verses, o.leftOut, o.parts[1].songs], [['Hebrews 11:1'], [], []]);
  assert.ok(O.isOrder(of('9:00 Prayer\n9:30 Worship')), 'two are enough');
  assert.ok(of('Sunday Service\n9:00 AM\nWelcome\nWorship\nSermon').clear, 'one, above the parts');
});

test('a time inside sermon notes, or verse numbers at the start of lines, is no order of service', () => {
  for (const t of ['Walking in Love\nWe meet at 9:00 every week to learn about love.\nPoint 1: God loved first\nJohn 3:16\nPrayer\nPoint 2: Love gives',
    'The love of God\n3:16 For God so loved the world\n3:17 For God sent not his Son\n3:18 He that believeth\nPrayer', 'Grace\n5:12 Sin entered the world\n3:23 All have sinned\nPrayer\nWorship']) {
    assert.ok(!O.readAll(O.rowsOfText(t)).some((o) => o.clear || O.isOrder(o)), t);
  }
});
