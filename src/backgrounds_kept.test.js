// Pictures the gallery once offered are saved by path inside churches' themes and slides, so the files stay
// after a picture leaves the gallery.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ONCE_OFFERED = [
  'aurora.jpg', 'charcoal.jpg', 'crimson.jpg', 'dawn.jpg', 'ember-1.jpg', 'ember-2.jpg', 'ember-3.jpg',
  'ember-4.jpg', 'ember-tree.webp', 'ember.jpg', 'emerald.jpg', 'linen.jpg', 'mesh-ember-glow.jpg',
  'mesh-lagoon.jpg', 'mesh-nebula.jpg', 'mesh-northern-lights.jpg', 'mesh-tropical.jpg', 'mesh-twilight.jpg',
  'midnight.jpg', 'mist.jpg', 'ocean.jpg', 'royal.jpg', 'scrim-left.webp', 'scrim-top.webp', 'soon1-backdrop.jpg',
  'soon1-orbsback.jpg', 'soon1-orbsfront.jpg', 'soon2-backdrop.jpg', 'soon2-orbsback.jpg',
  'soon2-orbsfront.jpg', 'soon3-backdrop.jpg', 'soon3-orbsback.jpg', 'soon3-orbsfront.jpg',
  'soon4-backdrop.jpg', 'soon4-orbsback.jpg', 'soon4-orbsfront.jpg', 'studio-bokeh.jpg', 'studio-dust.jpg',
  'studio-haze.jpg', 'studio-scrim.jpg', 'teal-studio.jpg',
];

test('a background that left the gallery still ships for the themes and slides that use it', () => {
  const missing = ONCE_OFFERED.filter((f) => !fs.existsSync(path.join(__dirname, 'backgrounds', f)));
  assert.deepStrictEqual(missing, []);
});
