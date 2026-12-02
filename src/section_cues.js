// KAIRO — Section cues: a call that names only a section ("Chorus", "Verse 2", or "next"), from the
// guide track (kairo-server guide.rs) and later MIDI markers, put up in the current song.
//
// The song is the one open for the operator, else the one whose slide is live. The call puts up the
// first slide of the section it names: same name and number first; then the same name ("Verse 2"
// when the song only says Verse; "Chorus" when it has Chorus 1 and Chorus 2: the next one after the
// slide on screen); then names a church may use for the same part (Refrain for Chorus). An unnamed
// call is the next section.
//
// Ported logic (Sources/CueScreens/Sync/GuideCalls.swift and SectionCues.swift), Apache License 2.0:
// the credit, licence and NOTICE are in docs/THIRD_PARTY.md and licenses/ported-apache-2.0. Changed
// for Kairo: a song's sections are its blocks, and a call reports what it did.
'use strict';

(function (root) {
  const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

  const tokens = (s) => String(s || '').toLowerCase().replace(/-/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

  // A section name as words to compare: ("verse", 1) for "Verse One", "prechorus" for "Pre-Chorus",
  // "chorus" for "Chorus x2".
  function key(name) {
    const t = tokens(name).filter(x => !/^x\d+$/.test(x));
    let n = null;
    if (t.length > 1) {
      const last = t[t.length - 1];
      const v = /^\d+$/.test(last) ? Number(last) : NUMBER_WORDS[last];
      if (v != null) { n = v; t.pop(); }
    }
    let base = t.join('');
    if (base === 'turn') base = 'turnaround';
    if (base === 'pre') base = 'prechorus';
    if (base === 'end') base = 'ending';
    return { base, n };
  }

  // Tried only when the called name has no section at all.
  const ALTERNATIVES = {
    refrain: ['chorus', 'tag'], chorus: ['refrain'], prechorus: ['channel', 'lift', 'climb'],
    turnaround: ['interlude', 'instrumental'], instrumental: ['interlude', 'turnaround'],
    interlude: ['instrumental', 'turnaround'], outro: ['ending', 'tag'], ending: ['outro', 'end'],
    tag: ['ending', 'outro'], postchorus: ['tag', 'refrain'], solo: ['instrumental', 'interlude'], vamp: ['tag'],
  };

  // The section a call means among `labels` (each section's name, in play order): its index, or -1.
  // `after`: the section on screen, so a repeated name means the next one.
  function sectionFor(call, labels, after = -1) {
    const want = key(call);
    const keyed = labels.map((l, i) => ({ i, k: key(l) }));
    const pick = (hits) => hits.length ? (hits.find(h => h.i > after) || hits[0]).i : -1;
    for (const base of [want.base, ...(ALTERNATIVES[want.base] || [])]) {
      const same = keyed.filter(h => h.k.base === base);
      if (!same.length) continue;
      if (want.n != null) {
        const exact = pick(same.filter(h => h.k.n === want.n));
        if (exact >= 0) return exact;
      }
      return pick(same);
    }
    return -1;
  }

  // Where a call goes in a song: `slides` are the song's slides in order ({ blockIndex }), `labels`
  // its sections' names by block, `live` the slide on screen (-1 when none of this song's is).
  // { index } of the slide to put up, or { why } when there is none.
  function target(call, slides, labels, live) {
    // Each section's first slide, in play order.
    const starts = [];
    slides.forEach((s, i) => { if (i === 0 || slides[i - 1].blockIndex !== s.blockIndex) starts.push({ i, block: s.blockIndex }); });
    const at = starts.reduce((a, s, k) => (s.i <= live ? k : a), -1);
    if (call) {
      const k = sectionFor(call, starts.map(s => labels[s.block] || ''), at);
      return k < 0 ? { why: `no ${call}` } : { index: starts[k].i, section: labels[starts[k].block] || call };
    }
    if (at + 1 >= starts.length) return { why: 'no next section' };
    return { index: starts[at + 1].i, section: labels[starts[at + 1].block] || '' };
  }

  const api = { key, sectionFor, target };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoSectionCues = api;
})(typeof window !== 'undefined' ? window : globalThis);
