const test = require('node:test');
const assert = require('node:assert/strict');
const { sizeText, remaining, labelOf, failure } = require('./background_downloads.js');
const copies = require('./video_copies.js');

test('sizes read in MB, and in GB from one', () => {
  assert.equal(sizeText(12507545), '13 MB');
  assert.equal(sizeText(200), '1 MB');
  assert.equal(sizeText(1.5e9), '1.5 GB');
});

test('what is left counts only the ones not here, with their size and how many are coming', () => {
  const items = [
    { name: 'A.mp4', here: true, bytes: 10e6 },
    { name: 'B.mp4', here: false, bytes: 20e6, downloading: true, pct: 40 },
    { name: 'C.mp4', here: false, bytes: 30e6 },
    { name: 'Starfield.jpg' },
  ];
  assert.deepEqual(remaining(items), { count: 2, bytes: 50e6, busy: 1 });
  assert.deepEqual(remaining([]), { count: 0, bytes: 0, busy: 0 });
  assert.deepEqual(remaining(undefined), { count: 0, bytes: 0, busy: 0 });
});

test('a tile is named without its extension', () => {
  assert.equal(labelOf('Arches.mp4'), 'Arches');
});

test('a saved address names its background the same way the server list does', () => {
  assert.equal(copies.builtInName('/api/media/folders/kairo/file/Arches.mp4'), 'Arches.mp4');
  assert.equal(copies.builtInName('/api/media/folders/kairo/file/Arches.mp4?poster=640'), 'Arches.mp4');
  assert.equal(copies.builtInName('/api/media/folders/kairo/file/Starfield.jpg'), null, 'a picture is not a download');
  assert.equal(copies.builtInName('/api/media/folders/abc/file/Arches.mp4'), null, 'another folder is not one of ours');
  assert.equal(copies.builtInName(null), null);
  assert.equal(copies.builtInName('/api/media/folders/kairo/file/Rings.mp4'), 'Arches.mp4', 'one no longer in the list is the one that took its place');
});

test('a background waits for the server until the list says it is here', () => {
  const url = '/api/media/folders/kairo/file/Rays.mp4';
  assert.equal(copies.mayWait(url), true, 'not known yet: its still stands in');
  copies.setBackgrounds([{ name: 'Rays.mp4', here: true }, { name: 'Silk.mp4', here: false }]);
  assert.equal(copies.mayWait(url), false);
  assert.equal(copies.mayWait('/api/media/folders/kairo/file/Silk.mp4'), true);
  assert.equal(copies.mayWait('/api/media/bin/file/mine.mp4'), false, 'the operator’s own files play as they are');
  assert.equal(copies.mayWait('backgrounds/x.jpg'), false);
});

test('the internet connection is blamed only when it is the reason', () => {
  assert.match(failure('Pillars', 'Download failed after 6 attempts: HTTP 404'), /^Pillars isn’t available/);
  assert.match(failure('Pillars', 'The downloaded file did not match the expected one (checksum).'), /isn’t available/);
  assert.match(failure('Pillars', 'Download failed after 6 attempts: error sending request'), /internet connection/);
  const full = "There isn't enough free space on this computer for that background.";
  assert.equal(failure('Pillars', full), full);
});
