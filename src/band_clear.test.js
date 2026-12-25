// The band's own Clear takes a song down for a while: its next cue brings the song back. Anyone else's Clear does not.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const cut = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to));
const SONG = { id: 's1', type: 'song', title: 'Amazing Grace', blocks: [{ label: 'Verse 1' }, { label: 'Chorus' }, { label: 'Verse 2' }] };
const DECK = { id: 'd1', type: 'slides', title: 'Sermon' };

function booth() {
  const ctx = vm.createContext({
    window: { KairoSectionCues: require('./section_cues.js'), KairoAutoShow: { BY_HAND_MS: 1 }, dispatchEvent() {} },
    CustomEvent: class {}, Event: class {}, debugLog() {}, Date,
    allItems: () => [SONG, DECK], itemAnywhere: (id) => [SONG, DECK].find((i) => i.id === id) || null,
    slidesFor: (i) => (i === SONG ? [0, 1, 2].map((blockIndex) => ({ blockIndex })) : [{}, {}]),
    autoDeployMasterOn: () => true, follower: null, followItemId: null, activeItemId: null, liveSlideKey: null, songToShow: null,
    renderFollowHud() {}, moveLiveMarks() {}, renderSidebar() {}, stopFollower() {}, lastSlideMoveAt: 0, lastMoveByHand: false,
    sendSlide: (item, i) => { ctx.liveSlideKey = `${item.id}:${i}`; }, autoShow: (item, e) => ctx.sendSlide(item, e.index),
    advanceLiveSlide: (d) => { const [id, i] = ctx.liveSlideKey.split(':'); ctx.liveSlideKey = `${id}:${Number(i) + d}`; },
  });
  const f = read('service_follower.js'), l = read('service_live.js');
  vm.runInContext([f.match(/const liveItemAnywhere = .*/)[0], cut(f, "// The song a band's own Clear", '// ── Slide follow and the Bible layer'), cut(l, 'function clearLive(', 'async function awaitTranslatedText')].join('\n'), ctx);
  return Object.assign(ctx, { cue: (name) => ctx.onSectionCall({ name, source: 'band' }), clearByBand: () => { ctx.onBandClear(); ctx.clearLive(); } });
}

test("after the band's Clear its next cue brings the song back", () => {
  const b = booth();
  b.liveSlideKey = 's1:0';
  b.clearByBand();
  assert.equal(b.liveSlideKey, null);
  b.cue('Chorus');
  assert.equal(b.liveSlideKey, 's1:1');
  b.clearByBand();
  b.clearLive();   // the same clear heard twice changes nothing
  b.bandStep(1);
  assert.equal(b.liveSlideKey, 's1:2', 'Next: the slide after the one that was up');
  b.clearByBand();
  b.bandStep(1);
  assert.equal(b.liveSlideKey, 's1:2', 'the last slide stays the last');
  b.clearByBand();
  b.bandStep(-1);
  assert.equal(b.liveSlideKey, 's1:2', 'Previous: the slide that was up');
});

test("after anyone else's Clear, or something else on screen, a cue starts nothing", () => {
  const b = booth();
  b.liveSlideKey = 's1:0';
  b.clearLive();
  b.cue('Chorus'); b.bandStep(1);
  assert.equal(b.liveSlideKey, null);
  b.liveSlideKey = 's1:0';
  b.clearByBand();
  b.liveSlideKey = 'd1:0';
  b.cue('Chorus');
  assert.equal(b.liveSlideKey, 'd1:0', 'the sermon is left alone');
  b.clearLive();
  b.cue('Chorus');
  assert.equal(b.liveSlideKey, null);
  b.liveSlideKey = 'd1:0';
  b.clearByBand();
  b.cue('Chorus');
  assert.equal(b.liveSlideKey, null, 'only a song comes back');
});
