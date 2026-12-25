// KAIRO — two timer templates that tell the way into a service in the same eleven slides: welcome, settle, what is on this
// week, prayer, worship, nearly time, the last minute. In "Shapes" the time sits in the picture: in a doorway, in a ring,
// behind the horizon, one digit to an arch. In "Lines" it sits in a lit panel, and the light opens until it fills the room.
// A slide has the same name and layer names in both, so words the church typed move with it from one to the other.
// Every element is an ordinary layer, so all of it is edited in Theme Studio.
//
// Reading order on every slide: the message, then its detail, then the time, which leads only on the last two. One font,
// heavy for the word that matters and light for the words around it. The pictures are grey and wear three colours
// (slide_colors.js). The events are examples for the church to change.
// Shipped as data: after a change here run  node scripts/export-announcement-pack.js
(function (root) {
  'use strict';
  const { FIRST, colourOf } = (typeof module !== 'undefined' && module.exports) ? require('./slide_colors.js') : root.KairoSlideColors;

  const TINT = FIRST, WHITE = '#ffffff';
  const LEFT = 126;       // the one left edge
  // A box is a little taller than its line, so no letter is outside it. From its top to the line's baseline, as shares of the size.
  const TALL = 1.26, RISE = 0.8585 + (TALL - 1) / 2;
  const NO_SHADOW = { enabled: false, color: '#000000', opacity: 70, blur: 4, x: 0, y: 1 };
  const box = (x, y, w, h) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });

  function picture(id, name, src, pos = box(0, 0, 1920, 1080)) {
    return { id, type: 'image', name, visible: true, src: `backgrounds/pre-${src}`, fit: 'fill', opacity: 100, pos, tint: [...TINT] };
  }
  // One line of text on a baseline. `x` is its left edge, its middle or its right edge, by `align`.
  function line(id, name, copy, x, baseline, size, { weight = 800, width = 1500, align = 'left', takes, track = 0, opacity = 100, ...more } = {}) {
    const left = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
    return {
      id, type: 'text', name, visible: true, binding: 'custom', customText: copy, pos: box(left, baseline - RISE * size, width, TALL * size),
      font: { family: 'Montserrat', size, weight, italic: false, lineHeight: 1, letterSpacing: track, transform: 'none' },
      color: takes ? colourOf(takes, TINT) : WHITE, opacity, align, ...(takes ? { takes, tint: [...TINT] } : {}),
      shadow: { ...NO_SHADOW }, outline: { enabled: false, color: '#000000', width: 2 }, shrink: false, ...more,
    };
  }
  // Big words are set a little tighter, and pulled left so their letters, not their boxes, meet the edge.
  const big = (id, name, copy, baseline, size, o = {}) => line(id, name, copy, (o.x ?? LEFT) - (o.align ? 0 : 0.06 * size), baseline, size, { track: Math.round(-0.045 * size), ...o });
  // A second line `step` lower, in the same box.
  const twoLines = (l, step) => ({ ...l, font: { ...l.font, lineHeight: +(step / l.font.size).toFixed(3) }, pos: { ...l.pos, h: l.pos.h + step } });
  // One centred line in two weights: light words ending at the gap, heavy ones starting after it. New words keep the gap.
  const twoWeights = (light, heavy, baseline, size, at, o = {}) => [
    big('lead', 'Lead-in', light, baseline, size, { x: at - 0.22 * size, align: 'right', weight: 300, width: 900, ...o }),
    big('title', 'Title', heavy, baseline, size, { x: at + 0.06 * size, width: 900, ...o }),
  ];
  const detail = (baseline, copy, o = {}) => line('detail', 'Detail', copy, o.x ?? LEFT, baseline, 54, { weight: 500, ...o });
  const verse = (baseline, copy, x = LEFT) => line('reference', 'Reference', copy, x, baseline, 40, { weight: 700, takes: 'glow' });
  // The time, or its minutes or seconds. Digits all as wide as each other, so nothing moves as it ticks.
  function time(x, baseline, size, o = {}) {
    const { part, ...more } = o, name = { 'timer-m': 'Countdown minutes', 'timer-s': 'Countdown seconds' }[part] || 'Countdown';
    const l = line(part || 'countdown', name, '', x, baseline, size, { align: 'center', ...more });
    return { ...l, binding: part || 'timer', font: { ...l.font, evenDigits: true }, warnColor: l.color, overtimeColor: '#ed1c24' };
  }
  // The time running up the screen, centred on x.
  const turned = (x, size, o) => ({ ...time(x, 540 + 0.35 * size, size, { width: 1060, ...o }), rotation: -90 });

  // Minutes over seconds, centred on x.
  const stacked = (x, baseline, size, step = size) => [
    time(x, baseline, size, { part: 'timer-m', takes: 'ink', width: 300 }), time(x, baseline + step, size, { part: 'timer-s', takes: 'ink', width: 300 }),
  ];

  const event = (n, baseline, day, what, hour, x = LEFT, right = 1440) => [
    line(`day-${n}`, `Day ${n}`, day, x, baseline, 44, { weight: 600, takes: 'glow' }),
    big(`event-${n}`, `Event ${n}`, what, baseline + 108, 106, { x, width: right - x - 234 }),
    ...(hour ? [big(`hour-${n}`, `Time ${n}`, hour, baseline + 108, 106, { x: right, align: 'right', weight: 300, width: 300 })] : []),
  ];

  const SHAPES = [
    ['welcome', 'Welcome', [
      picture('bg', 'Doorway', 'door.jpg'),
      big('title', 'Title', 'Welcome', 575, 228, { width: 1200 }), detail(690, 'We’re so glad you came.', { width: 1100 }),
      ...stacked(1436, 330, 152, 150),
    ]],
    ['settle', 'Settle', [
      picture('bg', 'Ribbon', 'ribbon.jpg'), time(1810, 985, 330, { align: 'right', width: 1400, takes: 'glow', opacity: 42 }),
      big('lead', 'Lead-in', 'Leave it', 300, 150, { weight: 300 }), big('title', 'Title', 'with Him.', 480, 200),
      detail(610, 'He careth for you.'), verse(690, '1 Peter 5:7'),
    ]],
    ['first-time', 'First time here?', [
      picture('bg', 'Curtain', 'curtain.jpg'), turned(1652, 310, { opacity: 60 }),
      big('lead', 'Lead-in', 'First time here?', 285, 118, { weight: 300 }), twoLines(big('title', 'Title', 'Welcome\nhome.', 510, 240, { width: 1300 }), 215), detail(860, 'Come and say hello after the service.', { width: 1300 }),
    ]],
    ['this-week', 'This week', [
      picture('bg', 'Silk', 'silk.jpg'), turned(1690, 310, { takes: 'glow', opacity: 28 }),
      big('lead', 'Lead-in', 'This week', 170, 84, { weight: 300 }),
      ...event(1, 335, 'Every day', 'Daily prayer', '6 AM'), ...event(2, 570, 'Wednesday', 'Midweek service', '6 PM'), ...event(3, 805, 'Saturday', 'Fellowship', ''),
    ]],
    ['daily-prayer', 'Daily prayer', [
      picture('bg', 'Horizon', 'horizon.jpg'), time(960, 745, 430, { width: 1800, takes: 'glow', opacity: 30 }),
      picture('ground', 'Ground (in front of the time)', 'horizon-front.webp', box(0, 680, 1920, 400)),
      big('title', 'Title', 'Daily prayer', 905, 168, { x: 960, align: 'center' }), detail(995, 'Every day, 6 AM', { x: 960, align: 'center', weight: 700 }),
    ]],
    ['midweek', 'Midweek service', [
      picture('bg', 'Ring', 'ring.jpg'), time(1384, 580, 172, { weight: 500, width: 640, takes: 'glow' }),
      big('title', 'Title', 'Midweek', 470, 186, { width: 960 }), big('title-2', 'Title, second line', 'service', 640, 186, { weight: 300, width: 900 }),
      detail(770, 'Wednesday, 6 PM', { weight: 700, width: 900 }),
    ]],
    // One digit to an arch, the colon in the middle one.
    ['fellowship', 'Fellowship', [
      picture('bg', 'Arches', 'arches.jpg'),
      ...[['timer-m', 570.5], ['timer-s', 1347.5]].map(([part, x]) => time(x + 66, 915, 190, { part, weight: 500, width: 700, takes: 'glow', track: 131 })),
      line('colon', 'Colon', ':', 960, 900, 190, { weight: 500, align: 'center', width: 160, takes: 'glow' }),
      big('title', 'Title', 'Fellowship', 240, 214, { width: 1700 }), detail(350, 'Saturday. Life is better together.'),
    ]],
    ['prayer', 'Prayer', [
      picture('bg', 'Fold', 'fold.jpg'), time(1810, 985, 360, { align: 'right', width: 1500, takes: 'light', opacity: 45 }),
      big('lead', 'Lead-in', 'Can we', 240, 118, { weight: 300 }), big('title', 'Title', 'pray with you?', 390, 146),
      detail(515, 'Speak to anyone on our team.', { width: 1100 }),
    ]],
    // The hand is cut from the same photo and sits exactly over it: moving one on its own would show a double edge.
    ['worship', 'Worship', [
      picture('bg', 'Photo', 'reach.jpg'),
      big('lead', 'Lead-in', 'O come, let us', 330, 130, { weight: 300 }), big('title', 'Title', 'worship', 620, 312, { width: 1400 }),
      picture('subject', 'Hand (in front of the words)', 'reach-hand.webp', box(1290, 141, 506, 939)),
      verse(775, 'Psalm 95:6'), time(118, 985, 150, { align: 'left', weight: 300, width: 900, takes: 'glow' }),
    ]],
    ['nearly-time', 'Nearly time', [
      picture('bg', 'Stage', 'hall.jpg'), time(952, 295, 275, { width: 1200 }),
      ...twoWeights('It’s nearly', 'time.', 885, 140, 1093), detail(985, 'Phones on silent. Hearts open.', { x: 960, align: 'center' }),
    ]],
    ['countdown', 'Countdown to start', [
      picture('bg', 'Burst', 'burst.jpg'), time(960, 700, 580, { width: 1860 }),
      ...twoWeights('This is', 'the day.', 925, 110, 901),
    ]],
  ];

  const LINES = [
    ['welcome', 'Welcome', [
      picture('bg', 'Doorway', 'lines-door.jpg'),
      big('title', 'Title', 'Welcome', 575, 228, { width: 1200 }), detail(690, 'We’re so glad you came.', { width: 1100 }),
      ...stacked(1437, 330, 144),
    ]],
    ['settle', 'Settle', [
      picture('bg', 'Still light', 'lines-rest.jpg'), time(1812, 966, 226, { align: 'right', width: 800, takes: 'ink' }),
      big('lead', 'Lead-in', 'Leave it', 285, 150, { weight: 300 }), big('title', 'Title', 'with Him.', 465, 200),
      detail(590, 'He careth for you.', { width: 560 }), verse(590, '1 Peter 5:7', 700),
    ]],
    ['first-time', 'First time here?', [
      picture('bg', 'Panel', 'lines-visit.jpg'), turned(1590, 310, { takes: 'ink' }),
      big('lead', 'Lead-in', 'First time here?', 285, 118, { weight: 300, width: 1300 }), twoLines(big('title', 'Title', 'Welcome\nhome.', 510, 240, { width: 1300 }), 215), detail(860, 'Come and say hello after the service.', { width: 1280 }),
    ]],
    ['this-week', 'This week', [
      picture('bg', 'Panel', 'lines-week.jpg'), turned(294, 310, { takes: 'ink' }),
      big('lead', 'Lead-in', 'This week', 170, 84, { x: 560, weight: 300, width: 1240 }),
      ...event(1, 335, 'Every day', 'Daily prayer', '6 AM', 560, 1800), ...event(2, 570, 'Wednesday', 'Midweek service', '6 PM', 560, 1800), ...event(3, 805, 'Saturday', 'Fellowship', '', 560, 1800),
    ]],
    ['daily-prayer', 'Daily prayer', [
      picture('bg', 'Morning rays', 'lines-rays.jpg'), ...stacked(1440, 300, 176),
      twoLines(big('title', 'Title', 'Daily\nprayer', 330, 214, { width: 960 }), 200), detail(650, 'Every day, 6 AM', { weight: 700, width: 900 }),
    ]],
    ['midweek', 'Midweek service', [
      picture('bg', 'Middle panel', 'lines-middle.jpg'), ...stacked(1384, 520, 172),
      big('title', 'Title', 'Midweek', 470, 186, { width: 1000 }), big('title-2', 'Title, second line', 'service', 640, 186, { weight: 300, width: 900 }),
      detail(770, 'Wednesday, 6 PM', { weight: 700, width: 900 }),
    ]],
    // One digit to a panel, the colon in the dark between them.
    ['fellowship', 'Fellowship', [
      picture('bg', 'Four panels', 'lines-together.jpg'),
      ...[['timer-m', 535], ['timer-s', 1385]].map(([part, x]) => time(x + 54, 850, 300, { part, width: 800, takes: 'ink', track: 108 })),
      line('colon', 'Colon', ':', 960, 826, 300, { align: 'center', width: 200, takes: 'glow' }),
      big('title', 'Title', 'Fellowship', 240, 214, { width: 1700 }), detail(350, 'Saturday. Life is better together.'),
    ]],
    ['prayer', 'Prayer', [
      picture('bg', 'Leaning light', 'lines-lean.jpg'), { ...turned(1530, 234, { takes: 'ink', width: 860 }), rotation: -56.3 },
      big('lead', 'Lead-in', 'Can we', 330, 118, { weight: 300, width: 1000 }), twoLines(big('title', 'Title', 'pray\nwith you?', 490, 170, { width: 1000 }), 165),
      detail(780, 'Speak to anyone on our team.', { width: 900 }),
    ]],
    ['worship', 'Worship', [
      picture('bg', 'Panels', 'lines-raise.jpg'),
      big('lead', 'Lead-in', 'O come, let us', 330, 130, { weight: 300 }), big('title', 'Title', 'worship', 620, 312, { width: 1400 }),
      picture('subject', 'Hand (in front of the words)', 'reach-hand.webp', box(1290, 141, 506, 939)),
      verse(775, 'Psalm 95:6'), time(118, 985, 150, { align: 'left', weight: 300, width: 900, takes: 'glow' }),
    ]],
    ['nearly-time', 'Nearly time', [
      picture('bg', 'Lit room', 'lines-stage.jpg'), time(960, 460, 236, { width: 760, takes: 'ink' }),
      ...twoWeights('It’s nearly', 'time.', 885, 140, 1093), detail(985, 'Phones on silent. Hearts open.', { x: 960, align: 'center' }),
    ]],
    ['countdown', 'Countdown to start', [
      picture('bg', 'Open light', 'lines-open.jpg'), time(960, 670, 500, { width: 1640, takes: 'ink' }),
      ...twoWeights('This is', 'the day.', 925, 110, 901, { takes: 'ink' }),
    ]],
  ];

  // The slides as a timer's scenes. The last one holds the final minute.
  const scenes = (look, slides) => slides.map(([id, name, layers], i) => ({
    id: `${look}-${id}`, name, durationSec: 30, layers: JSON.parse(JSON.stringify(layers)), ...(i === slides.length - 1 ? { finale: true } : {}),
  }));
  const shapesScenes = () => scenes('shapes', SHAPES), linesScenes = () => scenes('lines', LINES);

  const api = { shapesScenes, linesScenes };
  root.KairoPreserviceLooks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
