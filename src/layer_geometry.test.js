// Tests for src/layer_geometry.js's picture fills: how a background layer
// filled with a bundled (or the operator's own) picture is painted, and how a
// slide's own fill changes merge over its theme's. The file is a plain browser
// script, so it runs here against a stand-in `window`.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'layer_geometry.js'), 'utf8'), sandbox);
const { imageFillCss, withFillOverride } = sandbox.window;
const { hasRoleLines, rolesHtml } = sandbox;
const { scaleLayerToCanvas } = sandbox.window;

test('a picture fill covers the box, over its loading colour', () => {
  const css = imageFillCss({ fill: 'image', src: 'backgrounds/midnight.jpg', color: '#1a2154' });
  assert.equal(css, 'url("backgrounds/midnight.jpg") center / cover no-repeat #1a2154');
});

test('darkening lays a shade over the picture, capped at 90%', () => {
  const css = imageFillCss({ src: 'backgrounds/ember.jpg', color: '#431a06', dim: 35 });
  assert.match(css, /^linear-gradient\(rgba\(0,0,0,0\.35\), rgba\(0,0,0,0\.35\)\), url\("backgrounds\/ember\.jpg"\)/);
  assert.match(imageFillCss({ src: 'x.jpg', dim: 400 }), /rgba\(0,0,0,0\.9\)/);
  assert.doesNotMatch(imageFillCss({ src: 'x.jpg', dim: 0 }), /linear-gradient/);
});

test('small renders take a bundled picture\'s thumbnail, and only a bundled one', () => {
  assert.match(imageFillCss({ src: 'backgrounds/ocean.jpg' }, { small: true }), /url\("backgrounds\/thumbs\/ocean\.jpg"\)/);
  assert.match(imageFillCss({ src: 'backgrounds/ocean.jpg' }), /url\("backgrounds\/ocean\.jpg"\)/);
  const own = 'data:image/jpeg;base64,AAAA';
  assert.match(imageFillCss({ src: own }, { small: true }), /url\("data:image\/jpeg;base64,AAAA"\)/);
});

test('a src cannot break out of its url()', () => {
  const css = imageFillCss({ src: 'a") red, url("b' });
  assert.equal(css.match(/"/g).length, 2);
  assert.match(css, /%22/);
  // A colour that isn't a hex colour falls back to black.
  assert.match(imageFillCss({ src: 'x.jpg', color: 'red; x' }), / #000$/);
});

test('a slide\'s fill changes merge over the theme\'s without touching it', () => {
  const theme = { id: 'bg', type: 'background', fill: 'gradient', color: '#0b0b0f', color2: '#1c1c30', angle: 160, opacity: 100 };
  assert.equal(withFillOverride(theme, {}), theme);
  assert.equal(withFillOverride(theme, null), theme);
  assert.equal(withFillOverride(theme, { fill: 'gradient' }), theme);
  const slide = withFillOverride(theme, { fill: 'image', src: 'backgrounds/royal.jpg', dim: 20, pos: { x: 1 } });
  assert.notEqual(slide, theme);
  assert.equal(slide.fill, 'image');
  assert.equal(slide.src, 'backgrounds/royal.jpg');
  assert.equal(slide.dim, 20);
  assert.equal(slide.pos, undefined, 'only fill fields merge');
  assert.equal(theme.fill, 'gradient', 'the theme layer is untouched');
});

test('an end time reads however it is typed, "9:30 a.m." included', () => {
  const { resolveFlexibleTime } = sandbox.window;
  assert.equal(resolveFlexibleTime('9:30 a.m.'), '09:30');
  assert.equal(resolveFlexibleTime('11:45 PM'), '23:45');
  assert.equal(resolveFlexibleTime('21:30'), '21:30');
  assert.equal(resolveFlexibleTime('9.30pm'), '21:30');
  assert.equal(resolveFlexibleTime('25:00'), null);
});

test('a slide\'s rotation, accent and photo look merge over the theme\'s; null takes one away', () => {
  const { withLayerOverride, animOverride } = sandbox.window;
  const theme = { id: 'photo', type: 'image', rotation: 0, grayscale: 100, fade: { side: 'left', amount: 60 }, build: { type: 'fade' } };
  assert.equal(withLayerOverride(theme, {}), theme);
  const slide = withLayerOverride(theme, { rotation: 12, grayscale: null, fade: { side: 'right', amount: 40 }, pos: { x: 1 } });
  assert.equal(slide.rotation, 12);
  assert.equal('grayscale' in slide, false, 'null removes the theme\'s value');
  assert.equal(JSON.stringify(slide.fade), JSON.stringify({ side: 'right', amount: 40 }));
  assert.equal(slide.pos, undefined, 'only the listed keys merge');
  assert.equal(theme.grayscale, 100, 'the theme layer is untouched');
  // Build-in and idle: the slide's own when it has one, null = none. (Objects
  // from the script's own context compare by value, not by prototype.)
  const plain = (o) => JSON.stringify(o);
  assert.equal(plain(animOverride(theme, {})), plain({ build: { type: 'fade' } }));
  assert.equal(plain(animOverride(theme, { build: null, idle: { type: 'float' } })), plain({ build: null, idle: { type: 'float' } }));
});

const { gradientCss } = sandbox.window;

test('a gradient paints its stops at its angle', () => {
  const css = gradientCss({ angle: 180, gradientStops: [{ pos: 100, color: '#003ea1' }, { pos: 0, color: '#00a3fe' }] });
  assert.equal(css, 'linear-gradient(180deg, #00a3fe 0%, #003ea1 100%)');
});

test('a mesh gradient\'s glows paint over its base, first glow on top', () => {
  const css = gradientCss({
    angle: 60,
    gradientStops: [{ pos: 0, color: '#0b97df' }, { pos: 100, color: '#5a34ec' }],
    gradientGlows: [{ x: 0, y: 0, rx: 38, ry: 30, color: '#7d00d8' }, { x: 90, y: 95, rx: 40, ry: 25, color: '#6ae0ff' }],
  });
  assert.equal(css,
    'radial-gradient(ellipse 38% 30% at 0% 0%, #7d00d8 0%, transparent 100%), '
    + 'radial-gradient(ellipse 40% 25% at 90% 95%, #6ae0ff 0%, transparent 100%), '
    + 'linear-gradient(60deg, #0b97df 0%, #5a34ec 100%)');
});

test('the layer\'s opacity reaches the glows as well as the stops', () => {
  const css = gradientCss({ gradientStops: [{ pos: 0, color: '#000000' }, { pos: 100, color: '#ffffff' }], gradientGlows: [{ x: 50, y: 50, rx: 10, ry: 10, color: '#ff0000' }] }, c => `${c}80`);
  assert.match(css, /#ff000080 0%, transparent 100%/);
  assert.match(css, /#00000080 0%, #ffffff80 100%/);
});

const ROLES = { caller: '#ffffff', responder: '#f2c46d', both: '#9fd3b6' };

test('call-and-response lines are found by their speaker, any common name for it', () => {
  assert.equal(hasRoleLines('Leader: The Lord be with you.\nPeople: And also with you.', ROLES), true);
  assert.equal(hasRoleLines('Minister: Lift up your hearts.\nCongregation: We lift them up.', ROLES), true);
  assert.equal(hasRoleLines('Praise God, from whom all blessings flow;', ROLES), false);
  assert.equal(hasRoleLines('Note: this is not a speaker', ROLES), false);
  assert.equal(hasRoleLines('Leader: hello', null), false);   // a layer with no role colours draws text as it is
});

test('each voice is drawn in its colour with its name above, and an unlabelled line stays with the part above it', () => {
  const html = rolesHtml('Leader: Praise God\nPeople: 2026 is my year\nof open doors\nAll: Amen', ROLES);
  assert.match(html, /color:#ffffff[^>]*><span class="kairo-role-tag"[^>]*>Leader<\/span>Praise God</);
  assert.match(html, /color:#f2c46d[^>]*>.*People<\/span>2026 is my year<br>of open doors</);
  assert.match(html, /color:#9fd3b6;font-weight:800;/);
  assert.equal((html.match(/kairo-role kairo-role-/g) || []).length, 3);
});

test('the words are escaped, never read as markup', () => {
  assert.doesNotMatch(rolesHtml('Leader: <b>x</b>', ROLES), /<b>/);
});

test('changing the canvas scales a layer by one factor and keeps it centred', () => {
  const text = { pos: { x: 260, y: 200, w: 1400, h: 790 }, font: { size: 60, letterSpacing: 4 }, shadow: { blur: 8, y: 2 }, outline: { width: 2 } };
  const square = scaleLayerToCanvas(text, { w: 1920, h: 1080 }, { w: 1080, h: 1080 });
  // f = 1080/1920: a 1400-wide box is 787.5 px of a 1080-wide canvas, 1920/1080 of that in design units = 1400
  assert.equal(square.pos.w, 1400);
  assert.equal(square.pos.h, 444);   // 790 × 0.5625, on a canvas still 1080 high
  assert.equal(square.pos.x, 260);   // its centre was the middle of the canvas, and still is
  assert.equal(square.font.size, 33.8);
  assert.equal(text.font.size, 60, 'the layer given is not changed');
});

test('a layer that fills the old canvas fills the new one', () => {
  const bg = { pos: { x: 0, y: 0, w: 1920, h: 1080 } };
  assert.equal(JSON.stringify(scaleLayerToCanvas(bg, { w: 1920, h: 1080 }, { w: 1080, h: 1920 }).pos), JSON.stringify({ x: 0, y: 0, w: 1920, h: 1080 }));
});

test('the same canvas leaves a layer as it was', () => {
  const l = { pos: { x: 100, y: 120, w: 800, h: 300 }, font: { size: 48, letterSpacing: 0 } };
  const same = scaleLayerToCanvas(l, { w: 1920, h: 1080 }, { w: 1920, h: 1080 });
  assert.equal(JSON.stringify(same.pos), JSON.stringify(l.pos));
  assert.equal(same.font.size, 48);
});
