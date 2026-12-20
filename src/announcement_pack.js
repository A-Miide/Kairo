// KAIRO — the Timer tab's built-in Preservice countdown (the "Welcome and
// invite" timer template). Deep blue: the time left is the headline, huge and
// centred, with a raised hand in front of it, and each slide's welcome or
// invitation set along the bottom. Every element is an ordinary layer, so all
// of it is editable in Theme Studio: the copy (double-click it on the canvas),
// the colours, the photo and the hand, and how things arrive.
//
// The countdown paces the slides (KairoMotion.sceneAt): the shorter it is, the
// faster they change, and the last one holds the final minute. The server ships
// these scenes as data: after changing them run
//   node scripts/export-announcement-pack.js
(function (root) {
  'use strict';

  const PAL = { night: '#04122b', sky: '#a9d8ff', white: '#ffffff', gold: '#ffd27a', red: '#ed1c24' };
  const NO_SHADOW = { enabled: false, color: '#000000', opacity: 70, blur: 4, x: 0, y: 1 };
  const SHADOW = { enabled: true, color: '#000000', opacity: 50, blur: 28, x: 0, y: 8 };
  const box = (x, y, w, h) => ({ x, y, w, h });
  const FULL = box(0, 0, 1920, 1080);

  function text(id, name, copy, pos, font, extra = {}) {
    return {
      id, type: 'text', name, visible: true, binding: 'custom', customText: copy, pos,
      font: { family: 'Manrope', size: 40, weight: 400, italic: false, lineHeight: 1, letterSpacing: 0, transform: 'none', ...font },
      color: PAL.white, accentColor: PAL.sky, opacity: 100, align: 'left',
      shadow: { ...NO_SHADOW }, outline: { enabled: false, color: '#000000', width: 2 },
      ...extra,
    };
  }
  const image = (id, name, src, pos, extra = {}) => ({ id, type: 'image', name, visible: true, src, fit: 'fill', opacity: 100, pos, ...extra });

  // The photo, the label and the countdown are the same on every slide and have
  // no build-in, so they hold still while the words change. Grain sits on the
  // photo only. The hand is cut from the same photo and sits exactly over it:
  // moving either one on its own would show a double edge.
  function layers({ label, title, line }) {
    return [
      { id: 'bg', type: 'background', name: 'Photo', visible: true, fill: 'image', src: 'backgrounds/reach-photo.jpg',
        color: PAL.night, color2: PAL.night, opacity: 100, angle: 0 },
      image('grain', 'Grain', 'backgrounds/grain.svg', FULL, { fit: 'cover', blendMode: 'Overlay' }),
      text('label', 'Small heading', label, box(0, 96, 1920, 50),
        { size: 32, weight: 800, letterSpacing: 12, transform: 'uppercase', lineHeight: 1.2 },
        { color: PAL.sky, align: 'center' }),
      // 620 px: the widest that still fits a countdown over an hour (1:00:00).
      text('countdown', 'Countdown', '', box(0, 30, 1740, 960), { family: 'Anton', size: 620 },
        { binding: 'timer', align: 'center', shadow: { ...SHADOW }, warnColor: PAL.gold, overtimeColor: PAL.red }),
      image('subject', 'Hand (in front of the time)', 'backgrounds/reach-hand.webp', box(1290, 141, 506, 939)),
      image('vignette', 'Vignette', 'backgrounds/vignette.svg', FULL),
      text('title', 'Title', title, box(130, 820, 1100, 130), { family: 'Yellowtail', size: 110 },
        { color: PAL.sky, shadow: { ...SHADOW }, build: { type: 'left', delay: 0.3, duration: 0.8 } }),
      text('line', 'Line under it', line, box(136, 950, 1150, 60), { size: 38, weight: 600, lineHeight: 1.2 },
        { build: { type: 'rise', delay: 0.6, duration: 0.8 } }),
    ];
  }

  const COUNTING = 'Service begins in';
  const SLIDES = [
    { id: 'welcome', name: 'Welcome to Church', label: COUNTING, title: 'Welcome', line: 'We’re so glad you’re here' },
    { id: 'worship', name: 'Worship With Us', label: COUNTING, title: 'Worship with us', line: 'Wherever you are, lift your heart to God' },
    { id: 'first-time', name: 'First Time With Us?', label: COUNTING, title: 'First time here?', line: 'We’re happy to have you with us' },
    { id: 'verse', name: 'Verse of the Week', label: COUNTING, title: 'Sing unto Him', line: 'O come, let us sing unto the Lord · Psalm 95:1' },
    { id: 'prayer', name: 'Need Prayer?', label: COUNTING, title: 'Need prayer?', line: 'Our prayer team would love to pray with you' },
    { id: 'begins', name: 'Service Begins', finale: true, label: 'We are about to begin', title: 'Take your seat', line: 'Quiet your heart and get ready to worship' },
  ];

  // The slides as a timer's scenes, the finale last.
  function preserviceScenes() {
    return SLIDES.map((s, i) => ({ id: `scene-${s.id}-${i}`, name: s.name, durationSec: 30, layers: layers(s), ...(s.finale ? { finale: true } : {}) }));
  }

  // The countdown sets the pace, no slide stays up longer than 30 s, the finale
  // holds the final minute, and each change is a soft blur crossfade.
  const PACE = { mode: 'countdown', maxSec: 30, finaleSec: 60, transition: 'blur' };

  const api = { preserviceScenes, PACE };
  root.KairoAnnouncements = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
