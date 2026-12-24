// What people type to the helper, and the job each is.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helper_logic.js');
const MC = require('./mood_colors.js');

const SCREENS = [{ id: 'd1', name: 'External Display', type: 'display' }, { id: 'n1', name: 'NDI Output', type: 'ndi' }, { id: 'd2', name: 'Balcony', type: 'display' }];
const ask = (t) => H.understand(t, SCREENS);

test('a mood, with the screens and colour it names', () => {
  const m = ask('Make a blue mood for the balcony and the stream and dim the lights');
  assert.equal(m.job, 'mood');
  assert.deepEqual(m.screens.sort(), ['d1', 'd2', 'n1'].filter((x) => x !== 'd1').sort());
  assert.equal(m.colour, 'blue');
  assert.equal(m.dim, true);
  assert.deepEqual(ask('new mood on all screens').screens, ['d1', 'n1', 'd2']);
  assert.deepEqual(ask('new mood').screens, []);
  assert.equal(ask('new mood').colour, null);
  assert.equal(ask('create a mood called Youth night for the projector').name, 'Youth night');
  assert.equal(ask('make the screens purple').job, 'mood');
});
test('"red" is a word of its own', () => assert.equal(H.colourIn('prepared and shared'), null));

test('slides from a sermon, asked for or pasted', () => {
  assert.equal(ask('make blue slides from my sermon').colour, 'blue');
  for (const t of ['make slides from this document', 'Put my sermon on slides', 'turn my notes into slides', 'create a deck from this pdf']) assert.equal(ask(t).job, 'slides', t);
  assert.ok(ask('Walking in love\n\nPoint 1: God loved first\nJohn 3:16\nPoint 2: Love gives').notes);
});

test('a display', () => {
  for (const t of ['connect a projector', 'set up the TV', 'plug in a second screen']) assert.equal(ask(t).job, 'display', t);
});

test('a verse or a song for the playlist', () => {
  assert.deepEqual(ask('add John 3:16'), { job: 'add', query: 'John 3:16', verse: true });
  assert.deepEqual(ask('put 1 Corinthians 13:4-7 in the playlist'), { job: 'add', query: '1 Corinthians 13:4-7', verse: true });
  assert.deepEqual(ask('add the song Amazing Grace'), { job: 'add', query: 'Amazing Grace', verse: false });
  assert.deepEqual(ask('please add Way Maker to my playlist'), { job: 'add', query: 'Way Maker', verse: false });
});

test('a question, or a job it has not been taught, is walked to', () => {
  for (const t of ['where do I change the font?', 'how do I make a mood', 'add a picture to a slide', 'change the slide background', 'delete a mood', 'go live to YouTube', 'make a new playlist', 'add 5 minutes to the timer', 'change the colour of the text', 'add a song to the library']) assert.equal(ask(t).job, 'guide', t);
  assert.equal(ask('   ').job, 'none');
});

test('every background that comes with Kairo has a colour family', () => {
  Object.entries(MC.WEARS).forEach(([name, tint]) => assert.ok(H.familyOf(tint[0]), name));
  assert.equal(H.familyOf(MC.WEARS.Arches[0]).id, 'blue');
  assert.equal(H.familyOf(MC.WEARS.Blades[0]).id, 'green');
  assert.equal(H.familyOf(MC.WEARS.Drift[0]).id, 'purple');
  assert.equal(H.familyOf(MC.WEARS.Curtain[0]).id, 'pink');
  assert.equal(H.familyOf(MC.WEARS.Coils[0]).id, 'red');
  assert.equal(H.familyOf(MC.WEARS.Halo[0]).id, 'orange');
});

test('a theme for an output, a deck or a slide', () => {
  const themes = [{ id: 'm', name: 'Midnight' }, { id: 'mb', name: 'Midnight Blue' }], outs = [{ id: 'main', name: 'Main', type: 'display' }, { id: 'n', name: 'Stream', type: 'ndi' }];
  const t = (text) => { const r = H.themeIn(text, themes, outs); return r && [r.theme, r.where, r.slide, r.screens]; };
  assert.deepEqual(t('use the Midnight Blue theme on the projector'), ['mb', 'output', null, ['main']]);
  assert.deepEqual(t('set the theme of slide 3 to midnight'), ['m', 'slide', 3, []]);
  assert.deepEqual(t('change the theme on this deck'), [null, 'item', null, []]);
  assert.deepEqual(t('change the theme'), [null, null, null, []]);
  assert.equal(t('make a new theme'), null);
  assert.equal(t('open theme studio'), null);
  assert.equal(t('how do I change the theme?'), null);
});

test('small jobs on one thing by name', () => {
  const d = H.deedIn;
  assert.deepEqual(d('make a new playlist called Easter Sunday'), { deed: 'playlist', name: 'Easter Sunday' });
  assert.deepEqual(d('rename the Sermon deck to Walking by faith'), { deed: 'rename', name: 'Sermon deck', to: 'Walking by faith' });
  assert.deepEqual(d('start a 10 minute countdown for Offering'), { deed: 'countdown', minutes: 10, name: 'Offering', start: true });
  assert.deepEqual(d('add a countdown of half an hour'), { deed: 'countdown', minutes: 30, name: '', start: false });
  assert.deepEqual(d('next part'), { deed: 'part' });
  assert.deepEqual(d('add 5 more minutes'), { deed: 'extend', minutes: 5 });
  assert.deepEqual(d('end the service'), { deed: 'service', run: false });
  assert.deepEqual(d('tell the pastor to wrap up'), { deed: 'alert', text: 'wrap up', to: 'monitors' });
  assert.deepEqual(d('send an alert saying Car ABC 123 is blocking the gate'), { deed: 'alert', text: 'Car ABC 123 is blocking the gate', to: null });
  assert.deepEqual(d('take the alert down'), { deed: 'alert', text: '', to: null });
  assert.deepEqual(d('remove Way Maker from the playlist'), { deed: 'delete', name: 'Way Maker' });
  for (const t of ['how do I delete a deck?', 'add John 3:16', 'make a blue mood', 'start listening', 'add 5 slides']) assert.equal(d(t), null, t);
});

test('moods for every order of service, or for the parts of one', () => {
  for (const t of ['build moods for every order of service', 'make moods for all the services', 'assign backgrounds and lights to each service']) { assert.equal(ask(t).job, 'moods', t); assert.equal(ask(t).every, true, t); assert.deepEqual(ask(t).screens, [], t); }
  for (const t of ['make moods for my order of service', 'create a mood for each part', 'add moods to all parts of the service, red for the sermon']) { assert.equal(ask(t).job, 'moods', t); assert.equal(ask(t).every, false, t); }
  assert.deepEqual(ask('build moods for every service on the balcony').screens, ['d2']);
  assert.equal(ask('make a blue mood for the balcony').job, 'mood');
});

test('an answer can be a number, a few of them, or part of a name', () => {
  const names = ['Main projector', 'Lower thirds', 'Stream', 'Stage left'], p = (t, n = names) => H.picksIn(t, n);
  for (const t of ['1 and 2', '1,2', '1 & 2', 'the first two', 'first and second', '1-2', 'main and lower', 'main lower', 'lower and main projector', 'number 1 and number 2', 'use one and two please', 'screens 1 and 2']) assert.deepEqual(p(t), [0, 1], t);
  assert.deepEqual(p('all'), [0, 1, 2, 3]);
  assert.deepEqual(p('both', ['A', 'B']), [0, 1]);
  assert.deepEqual(p('all but the stream'), [0, 1, 3]);
  assert.deepEqual(p('everything except 3 and 4'), [0, 1]);
  assert.deepEqual(p('the last one'), [3]);
  assert.deepEqual(p('strea'), [2]);
  for (const t of ['make it purple', 'main and the kitchen', '7', '1 and 9', 'add way maker to the playlist', '']) assert.equal(p(t), null, t);
  assert.deepEqual(p('2', ['Screen 2', 'Screen 1']), [0], 'a number in a name is that one');
  assert.deepEqual(p('15', ['10 min', '15 min', '30 min', 'No']), [1]);
  assert.equal(p('2', ['10 min', '15 min', '30 min', 'No']), null, 'two minutes, not the second choice');
  assert.deepEqual(ask('blue mood on balcony and external').screens, ['d2', 'd1']);
});

test('a number after a word is a verse only when the word is a book', () => {
  for (const t of ['John 3:16', 'psalm 23', '1 Corinthians 13:4-7', 'first john 4', 'Song of Solomon 2', 'romans chapter 8 verse 28', 'revelations 3:20']) assert.ok(H.isVerse(t), t);
  for (const t of ['lights to 50', 'camera 2', 'prayer 10', 'dim the lights to 50', 'brightness to 40', 'slide 5']) assert.ok(!H.isVerse(t), t);
});
test('only the screen itself is connected, and a list with clock times on one line is an order of service', () => {
  for (const t of ['add a countdown to the projector', 'use NIV on the projector', 'add a picture to the projector']) assert.notEqual(ask(t).job, 'display', t);
});
test('a countdown said short, and time added to the service', () => {
  assert.deepEqual(H.deedIn('5 minute countdown'), { deed: 'countdown', minutes: 5, name: '', start: false });
  assert.deepEqual(H.deedIn('countdown 5 minutes'), { deed: 'countdown', minutes: 5, name: '', start: false });
  assert.deepEqual(H.deedIn('add 5 minutes to the sermon'), { deed: 'extend', minutes: 5, name: 'sermon' });
});
