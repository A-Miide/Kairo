'use strict';
// A slide going live must reach the lights and the MIDI out. Both calls live in sendSlide, which is
// not a module, so this guards the source: losing either line once left slides silent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, 'service_live.js'), 'utf8');
const send = src.slice(src.indexOf('async function sendSlide'), src.indexOf('async function sendSlide') + 6000);

test('sendSlide calls the lights and the MIDI out for a slide that is not a refresh', () => {
  const line = send.split('\n').find((l) => l.includes('KairoLighting?.onSlide'));
  assert.ok(line, 'sendSlide no longer calls KairoLighting.onSlide');
  assert.match(line, /sentAs !== 'refresh'/);
  assert.match(line, /KairoMidiOut\?\.onSlide/);
});
