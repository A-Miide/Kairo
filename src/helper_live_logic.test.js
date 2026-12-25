// What a request about what is running now asks for, and what it must never be taken for.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('./helper_live_logic.js');

const here = {
  items: [{ id: 'w', name: 'Way Maker' }, { id: 'a', name: 'Announcements' }],
  moods: [{ id: 'b', name: 'Blue worship' }, { id: 'r', name: 'Altar call' }],
  playlists: [{ id: 's', name: 'Sunday Service' }, { id: 'm', name: 'Midweek' }],
  macros: [{ id: 'x', name: 'Welcome' }],
  screens: [{ id: 'd', name: 'External Display', type: 'display' }, { id: 'n', name: 'Lower thirds', type: 'ndi' }],
  views: [{ id: 'mon', name: 'Monitor' }],
  versions: ['NIV', 'KJV', 'Berean Standard Bible'],
};
const live = (t) => L.read(t, here);

test('a verse, a song or a slide goes up', () => {
  for (const [t, q] of [['show John 3:16', 'John 3:16'], ['put psalm 23 on the screen', 'psalm 23'], ['display romans 8:28', 'romans 8:28'], ['send 1 Corinthians 13:4-7 to the screens', '1 Corinthians 13:4-7']]) assert.deepEqual(live(t), { live: 'verse', query: q }, t);
  assert.deepEqual(live('show way maker'), { live: 'item', id: 'w', name: 'Way Maker' });
  assert.deepEqual(live('go to slide 5'), { live: 'slide', n: 5 });
});
test('"put John 3:16" could be the playlist’s, so it is not put up', () => {
  for (const t of ['put John 3:16', 'put 1 Corinthians 13:4-7 in the playlist', 'add John 3:16']) assert.equal(live(t), null, t);
});
test('next and previous', () => {
  for (const t of ['next', 'next verse', 'next slide please', 'go to the next slide']) assert.deepEqual(live(t), { live: 'step', dir: 1 }, t);
  for (const t of ['previous slide', 'go back', 'back one slide']) assert.deepEqual(live(t), { live: 'step', dir: -1 }, t);
});
test('listening, the stream and the recording', () => {
  assert.deepEqual(live('start listening'), { live: 'listen', run: true });
  assert.deepEqual(live('stop listening'), { live: 'listen', run: false });
  assert.deepEqual(live('stop the stream'), { live: 'stream', run: false });
  assert.deepEqual(live('go live'), { live: 'stream', run: true });
  assert.deepEqual(live('stop recording'), { live: 'record', run: false });
});
test('a mood there is goes on or off; a new one is left to be made', () => {
  assert.deepEqual(live('turn off the mood'), { live: 'mood', does: 'off', id: null, name: '' });
  assert.deepEqual(live('turn on the altar call mood'), { live: 'mood', does: 'on', id: 'r', name: 'Altar call' });
  assert.deepEqual(live('delete the blue worship mood'), { live: 'mood', does: 'delete', id: 'b', name: 'Blue worship' });
  assert.equal(live('switch the moods off').does, 'off');
  for (const t of ['make a blue mood', 'new mood', 'moods for every order of service', 'start a red mood']) assert.equal(live(t), null, t);
});
test('playlists, macros, music, screens, lights and the version', () => {
  assert.deepEqual(live('switch to the midweek playlist'), { live: 'playlist', id: 'm', name: 'Midweek' });
  assert.deepEqual(live('run the welcome macro'), { live: 'macro', id: 'x', name: 'Welcome' });
  assert.deepEqual(live('play background music'), { live: 'music', does: 'play' });
  assert.deepEqual(live('turn off the stage screens'), { live: 'screens', group: 'stage', run: false });
  assert.deepEqual(live('dim the lights to 50'), { live: 'level', to: 50 });
  assert.equal(live('turn the lights red').live, 'lights');
  assert.deepEqual(live('switch to NIV'), { live: 'version', name: 'NIV' });
  assert.deepEqual(live('stop the countdown'), { live: 'countdown' });
});
test('what is no such request is left alone', () => {
  for (const t of ['show the bible layer', 'show the slide layer', 'show everything on the screen', 'show me the settings', 'switch to camera 2', 'where do I start listening?', 'use the Midnight theme on the projector', 'turn the lights down', '']) assert.equal(live(t), null, t);
});
test('taking things off the screens', () => {
  for (const t of ['clear the screen', 'black out the screens', 'take everything off the screen']) assert.deepEqual(live(t), { live: 'clear', layer: 'all' }, t);
  assert.equal(live('take the verse off the screen').layer, 'bible');
  assert.equal(live('stop the video on the screen').layer, 'media');
  for (const t of ['clear the transcript', 'remove the background', 'clear the playlist']) assert.equal(live(t), null, t);
});
test('what each screen shows', () => {
  assert.deepEqual(live('hide lyrics on lower thirds'), { live: 'layers', screens: ['n'], keys: ['slide'], does: 'off' });
  assert.deepEqual(live('set lower thirds to show only verses'), { live: 'layers', screens: ['n'], keys: ['bible'], does: 'only' });
  assert.deepEqual(live('turn off slides on the main screen').screens, ['d']);
  assert.equal(live('show John 3:16 on the projector').live, 'verse');
});
test('transitions, the preview, languages and finding', () => {
  assert.deepEqual(live('change the screen transition to fade'), { live: 'transition', of: 'words', to: 'fade' });
  assert.deepEqual(live('show me the monitor in the preview'), { live: 'preview', id: 'mon', name: 'Monitor' });
  assert.deepEqual(live('the preacher speaks French'), { live: 'language', of: 'preacher', to: 'French' });
  assert.deepEqual(live('show Yoruba under the verses'), { live: 'language', of: 'second', to: 'Yoruba' });
  assert.deepEqual(live('find romans 8:28'), { live: 'look', query: 'romans 8:28' });
  assert.deepEqual(live('change the bible to NASB'), { live: 'version', name: null, asked: 'NASB' });
});
