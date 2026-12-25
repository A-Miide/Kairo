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
const { hasNotes, notesHtml, notesOf } = sandbox.window;
const plain = (o) => JSON.parse(JSON.stringify(o));

test('sermon notes: the first line is the heading, the rest are points', () => {
  assert.deepEqual(plain(notesOf('Faith\n\nTrust Him\n• Wait on Him\n3. Walk with Him')), {
    heading: 'Faith',
    points: [{ mark: '', text: 'Trust Him', marked: false }, { mark: '', text: 'Wait on Him', marked: true }, { mark: '3.', text: 'Walk with Him', marked: true }],
  });
});

test('sermon notes: points with no heading, and a long first sentence, stay points', () => {
  assert.equal(notesOf('1. One\n2. Two').heading, '');
  assert.equal(notesOf(`${'word '.repeat(20)}\nnext`).heading, '');
});

test('sermon notes: a long single line is drawn plainly, a short one as a statement, and only by a theme made for notes', () => {
  assert.equal(hasNotes('For God so loved the world, '.repeat(4), {}), false);
  assert.equal(notesOf('God is faithful').heading, 'God is faithful');
  assert.equal(hasNotes('', {}), false);
  assert.equal(hasNotes('Faith\nTrust Him', undefined), false);
  assert.equal(hasNotes('Faith\nTrust Him', {}), true);
});

test('sermon notes: typed text cannot add markup', () => {
  const html = notesHtml('<img src=x>\n<b>a</b>', { color: 'red;x', font: "a';}" });
  assert.ok(!html.includes('<img') && !html.includes('<b>') && !html.includes('red;x') && !html.includes("';}"));
});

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
  assert.equal(slide.align, undefined, 'only fill fields merge');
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
  const slide = withLayerOverride(theme, { rotation: 12, grayscale: null, fade: { side: 'right', amount: 40 }, align: 'left' });
  assert.equal(slide.rotation, 12);
  assert.equal('grayscale' in slide, false, 'null removes the theme\'s value');
  assert.equal(JSON.stringify(slide.fade), JSON.stringify({ side: 'right', amount: 40 }));
  assert.equal(slide.align, undefined, 'only the listed keys merge');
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

test('the countdown keeps its place in the layers unless it would cost the words', () => {
  const { timerStaysBack } = sandbox.window;
  const top = { left: 50, top: 20, right: 1230, bottom: 230 }, middle = { left: 450, top: 260, right: 830, bottom: 460 };
  const at = (o) => timerStaysBack({ words: true, timerBoxes: [middle], wordBoxes: [top], gap: 8, ...o });
  assert.equal(at({ words: false, timerFull: true }), false, 'nothing else on screen');
  assert.equal(at({}), false, 'words above it, both in view');
  assert.equal(at({ wordBoxes: [{ ...top, bottom: 300 }] }), true, 'they run into each other');
  assert.equal(at({ wordBoxes: [{ ...top, bottom: 255 }] }), true, 'too close to read apart');
  assert.equal(at({ timerFull: true }), true, 'its background would cover the words');
  assert.equal(at({ bibleFull: true }), true, 'the verse fills the screen');
  assert.equal(at({ picture: true }), true, 'a picture slide');
  assert.equal(at({ timerBoxes: [] }), true, 'only the small corner time');
});

test('typed text that sits clear is left alone; text over a title or off the slide gets the free part of its box', () => {
  const { textRoom } = sandbox.window, slide = { x: 0, y: 0, w: 1920, h: 1080 };
  const r = (x, y, w, h) => ({ x, y, w, h }), plain = (v) => JSON.parse(JSON.stringify(v));
  const title = r(400, 10, 1100, 110), box = r(150, 0, 1620, 1080);
  assert.equal(textRoom(box, r(200, 300, 1500, 480), [title], slide), null);
  const room = textRoom(box, r(200, 50, 1500, 980), [title], slide);
  assert.ok(room.y >= 120 && room.y + room.h <= 1080 && room.w === 1620, JSON.stringify(room));
  assert.deepEqual(plain(textRoom(box, r(200, -100, 1500, 1280), [], slide)), box);
  const under = textRoom(box, r(200, 50, 1500, 1000), [title, r(700, 980, 500, 60)], slide);
  assert.ok(under.y >= 120 && under.y + under.h <= 980, JSON.stringify(under));
  // Inside a screen's text area, the room never leaves the area.
  const area = r(480, 270, 960, 540), kept = textRoom(r(480, 200, 960, 700), r(500, 200, 900, 700), [], area);
  assert.deepEqual(plain(kept), area);
});

test('a picture changed on one slide is moved, stretched and cropped there by every renderer', () => {
  const { withLayerOverride } = sandbox.window;
  const pic = { id: 'p', type: 'image', src: 'a.jpg', fit: 'cover', pos: { x: 0, y: 0, w: 900, h: 900 } };
  const out = withLayerOverride(pic, { src: 'b.jpg', fit: 'fill', pos: { x: 5, y: 6, w: 70, h: 80 }, crop: { l: 0.1, ar: 1 } });
  assert.deepEqual({ ...out, pos: { ...out.pos }, crop: { ...out.crop } }, { id: 'p', type: 'image', src: 'b.jpg', fit: 'fill', pos: { x: 5, y: 6, w: 70, h: 80 }, crop: { l: 0.1, ar: 1 } });
  assert.equal(withLayerOverride({ id: 't', type: 'text', pos: { x: 1 } }, { pos: { x: 9 } }).pos.x, 1);   // a text box's own place is read where it is drawn
});

test('a song line too wide for its box is made smaller to stay on one row, down to a readable size', () => {
  const { songLineSize } = sandbox.window;
  assert.equal(songLineSize(96, 1500, 1640, 44), 96);                       // it fits
  const px = songLineSize(96, 2500, 1640, 44);
  assert.ok(px > 60 && 2500 * px / 96 <= 1640, String(px));                 // one row, as large as it goes
  assert.equal(songLineSize(96, 3600, 1640, 44), 96);                       // under half the size: it wraps instead
  assert.equal(songLineSize(60, 2500, 1640, 44), 60);                       // under the readable size: it wraps instead
});

test('a countdown in pieces: hours, minutes and seconds of the time as it is written', () => {
  const { timerPartText } = sandbox.window;
  const withHours = [{ binding: 'timer-h' }, { binding: 'timer-m' }];
  assert.deepEqual(['timer-h', 'timer-m', 'timer-s'].map(b => timerPartText(b, '1:05:09', withHours)), ['01', '05', '09']);
  assert.equal(timerPartText('timer-m', '1:05:09', [{ binding: 'timer-m' }]), '65', 'no hours beside it: the minutes count on');
  assert.deepEqual(['timer-m', 'timer-s'].map(b => timerPartText(b, '+0:07', [])), ['00', '07']);
  assert.deepEqual(['timer-m', 'timer-s'].map(b => timerPartText(b, '', [])), ['00', '00']);
});
