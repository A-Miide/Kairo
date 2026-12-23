// What people type to change a design, and what it does to the layers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const E = require('./helper_edit_logic.js');
const H = require('./helper_logic.js');

const fonts = ['Manrope', 'Montserrat', 'Playfair Display', 'Inter'];
const ask = (t, last) => E.understand(t, { fonts, last });
const pick = (t, last) => { const { part, where, one, slide, ...rest } = ask(t, last); return rest; };
const verse = () => [
  { id: 'canvas', type: 'background', role: 'backdrop', fill: 'gradient', color: '#000000', angle: 135, gradientStops: [{ pos: 0, color: '#101741' }, { pos: 100, color: '#000000' }], gradientGlows: [{ x: 1, y: 1, rx: 1, ry: 1, color: '#333333' }] },
  { id: 'verse', type: 'text', binding: 'verse', color: '#ffffff', align: 'center', font: { family: 'Manrope', size: 64, weight: 500, lineHeight: 1.35 } },
  { id: 'ref', type: 'text', binding: 'reference', color: '#ffffff', font: { family: 'Manrope', size: 28, weight: 700 } },
];
const after = (t, last) => { const l = verse(); E.apply(l, ask(t, last)); return l; };

test('text size: by a word, a percentage or a number', () => {
  assert.deepEqual(pick('make the verse text bigger'), { what: 'size', by: 1.25 });
  assert.equal(pick('make the text a bit smaller').by, 1 / 1.1);
  assert.equal(pick('increase the font size by 20%').by, 1.2);
  assert.equal(pick('set the font size to 96').to, 96);
  assert.equal(pick('make the lyrics 80px').to, 80);
  assert.deepEqual(pick('change the font size'), { what: 'size' });
  assert.equal(after('verse font size 96')[1].font.size, 96);
  assert.equal(after('verse font size 96')[2].font.size, 28);
  assert.equal(after('make the reference bigger')[2].font.size, 35);
});
test('where and which part', () => {
  assert.equal(ask('make the verse text bigger').where, 'bible');
  assert.equal(ask('make the lyrics bold').where, 'song');
  assert.equal(ask('make the title on this slide bigger').where, 'slides');
  assert.equal(ask('make the title on this slide bigger').one, true);
  assert.equal(ask('make all the text white').part, 'all');
  assert.equal(ask('make the text bigger').where, null);
  assert.equal(ask('make the text on slide 12 bigger').slide, 12);
  assert.equal(ask('make the text on slide 12 bigger').by, 1.25);
});
test('fonts, bold, capitals, alignment, shadow, spacing', () => {
  assert.deepEqual(pick('change the font to playfair display'), { what: 'font', to: 'Playfair Display' });
  assert.deepEqual(pick('change the font'), { what: 'font', to: null });
  assert.equal(after('make the verses bold')[1].font.weight, 700);
  assert.equal(after('make the verse not bold')[1].font.weight, 400);
  assert.equal(after('put the verse in all caps')[1].font.transform, 'uppercase');
  assert.deepEqual(pick('align the text to the left'), { what: 'align', to: 'left' });
  assert.deepEqual(pick('centre the text'), { what: 'align', to: 'center' });
  assert.equal(after('add a shadow to the verse')[1].shadow.enabled, true);
  assert.equal(after('remove the shadow from the verse')[1].shadow.enabled, false);
  assert.equal(after('more line spacing in the verse')[1].font.lineHeight, 1.5);
});
test('colours by name, shade and code', () => {
  assert.deepEqual(E.colours('navy to purple'), [E.NAMED.navy, E.NAMED.purple]);
  assert.deepEqual(E.colours('royal blue'), [E.NAMED.royal]);
  assert.deepEqual(E.colours('#fff and #1A2b3c'), ['#ffffff', '#1a2b3c']);
  assert.ok(E.contrast(E.colours('dark green')[0], '#000000') < E.contrast(E.NAMED.green, '#000000'));
  assert.equal(after('make the verse gold')[1].color, E.NAMED.gold);
  assert.deepEqual(pick('change the colour of the text'), { what: 'color', color: null });
  assert.deepEqual(E.colours('the constructor shared'), []);
});
test('backgrounds and gradients', () => {
  assert.deepEqual(pick('make a gradient'), { what: 'gradient', on: 'background', colours: [] });
  assert.equal(ask('gradient on the text from gold to orange').on, 'text');
  assert.deepEqual(pick('change the background'), { what: 'background' });
  const g = after('make the background a gradient from blue to purple, top to bottom')[0];
  assert.deepEqual([g.fill, g.angle, g.gradientStops.length, g.gradientGlows], ['gradient', 180, 2, undefined]);
  assert.equal(after('black background')[0].fill, 'solid');
  const clear = [verse()[1]];
  assert.equal(E.apply(clear, ask('black background')), 0);
  assert.equal(E.apply(clear, { ...ask('black background'), addGround: true }), 1);
});
test('short follow-ups build on the last edit, and mean nothing without one', () => {
  for (const t of ['darker', 'more', 'purple', 'diagonal', 'bigger', '80']) assert.equal(ask(t), null, t);
  const size = { what: 'size', by: 1.25 }, grad = { what: 'gradient', on: 'background', colours: [] };
  assert.equal(pick('a bit bigger', size).by, 1.1);
  assert.equal(pick('make it 80', size).to, 80);
  assert.equal(pick('a bit more', size).by, 1.25);
  assert.equal(ask('do the reference too', size).part, 'reference');
  assert.equal(ask('same on my slides', size).where, 'slides');
  assert.deepEqual(pick('purple instead', grad), { what: 'gradient', on: 'background', colours: [E.NAMED.purple] });
  assert.deepEqual(pick('left to right', grad), { what: 'angle', on: 'background', to: 90 });
  assert.equal(pick('darker', grad).on, 'background');
  assert.deepEqual(pick('white', { what: 'color' }), { what: 'color', color: '#ffffff' });
});
test('requests for other jobs are left alone', () => {
  for (const t of ['make a blue mood', 'new mood', 'make slides from my sermon', 'add John 3:16', 'add the song Big Big God', 'connect a projector', 'dim the lights', 'add 5 minutes to the timer', 'make the screens purple', 'bake me a cake', 'add a song called Red Sea Road', 'turn my notes into slides']) assert.equal(ask(t), null, t);
});
test('words that disappear into their background are noticed', () => {
  const l = verse();
  assert.equal(E.betterWords(l), null);
  E.apply(l, { what: 'fill', color: '#fbf3d9' });
  assert.equal(E.betterWords(l), '#111111');
  l[0].fill = 'image';
  assert.equal(E.betterWords(l), null);
});
test('gradients to choose from', () => {
  const fam = (hex) => (H.familyOf(hex) || {}).id, bundled = [['Sea', '#0697ce'], ['Sky', '#00a3fe'], ['Fire', '#f12d2e']].map(([name, c]) => ({ name, angle: 180, stops: [{ pos: 0, color: c }, { pos: 100, color: '#000000' }] }));
  assert.deepEqual(E.choices([], bundled, fam).map((x) => x.name), ['Sea', 'Fire', 'Sky']);
  assert.ok(E.choices([E.NAMED.blue], bundled, fam).some((x) => x.name === 'Sea'));
  assert.ok(!E.choices([E.NAMED.blue], bundled, fam).some((x) => x.name === 'Fire'));
  assert.equal(E.choices([E.NAMED.blue, E.NAMED.gold], bundled, fam).length, 6);
});
