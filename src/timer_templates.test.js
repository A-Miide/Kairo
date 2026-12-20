'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { restyleScenes } = require('./timer_templates.js');

const text = (id, name, customText, extra = {}) => ({ id, type: 'text', name, binding: 'custom', customText, pos: { x: 0, y: 0, w: 10, h: 10 }, ...extra });

test("a template gives a timer's slides its own layout and layer order, keeping the church's words and pictures", () => {
  const template = [{ id: 't1', name: 'Welcome', durationSec: 30, layers: [
    { id: 'bg', type: 'background', src: 'backgrounds/reach-photo.jpg' },
    text('headline', 'Big word', 'WELCOME', { pos: { x: 60, y: 230, w: 1800, h: 540 } }),
    { id: 'subject', type: 'image', src: 'backgrounds/reach-hand.webp' },
    { id: 'countdown', type: 'text', name: 'Countdown', binding: 'timer', pos: { x: 126, y: 830, w: 700, h: 220 } },
  ] }];
  const timer = [{ id: 's1', name: 'Hello', durationSec: 45, layers: [
    { id: 'bg', type: 'background', src: 'backgrounds/highlands-3.jpg' },
    { id: 'logo', type: 'image', src: '/api/media/logo.png' },
    { id: 'countdown', type: 'text', name: 'Countdown', binding: 'timer', pos: { x: 0, y: 30, w: 1740, h: 960 } },
    text('headline', 'Big word', 'HELLO FRIENDS', { pos: { x: 0, y: 900, w: 100, h: 40 } }),
  ] }];

  const [out] = restyleScenes(timer, template);
  assert.deepStrictEqual(out.layers.map(l => l.id), ['bg', 'logo', 'headline', 'subject', 'countdown'], "the template's order, the church's own picture just above the backdrop");
  assert.strictEqual(out.layers[0].src, 'backgrounds/reach-photo.jpg');
  const headline = out.layers.find(l => l.id === 'headline');
  assert.strictEqual(headline.customText, 'HELLO FRIENDS', "the church's words stay");
  assert.deepStrictEqual(headline.pos, { x: 60, y: 230, w: 1800, h: 540 }, "in the template's place");
  assert.deepStrictEqual(out.layers.find(l => l.id === 'countdown').pos, { x: 126, y: 830, w: 700, h: 220 });
  assert.deepStrictEqual([out.id, out.name, out.durationSec], ['s1', 'Hello', 45], "the slide keeps its name and length");
  assert.strictEqual(template[0].layers[1].customText, 'WELCOME', 'the template itself is not changed');
});

test('a timer with more slides than the template repeats its last slide; unmatched words keep the template text', () => {
  const template = [{ layers: [text('a', 'Title', 'One')] }, { layers: [text('b', 'Title', 'Two')] }];
  const timer = [1, 2, 3].map(n => ({ id: 's' + n, layers: [text('x', 'Other', 'mine')] }));
  const out = restyleScenes(timer, template);
  assert.deepStrictEqual(out.map(s => s.layers[0].customText), ['One', 'Two', 'Two']);
});
