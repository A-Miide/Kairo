'use strict';

// What Kairo does by itself with something it heard: puts it up, offers it, waits, or lets it go. Every way a slide or a song can
// reach the screen with no click hands its evidence here, and this is the only place that decides (service_follower.js `autoShow`
// asks and carries it out). The verses are weighed by the detection engine, which holds what they need (kairo-detect decide.rs).
//
// The evidence: what was heard, of what, and how strongly.
//   kind      'follow'  the live deck or song has moved on to another of its slides
//             'cue'     the band's guide track or a track app named the section
//             'slide'   a slide found from its words        'opening'  a deck found from its opening
//             'sung'    a song named from the lines sung     'title'    a song's title was said
//   itemId, index       the slide
//   armed               its Auto-Deploy switch is on
//   strength            0 to 1
//   ambiguous           another slide fits as well
// The screen: { listening, master, live: 'item:index' or null, following: the item followed or null, singing: the song on screen is
//   being sung, movedAt, byHand: that move was the operator's, now }
(function (root) {
  const FOUND = 0.7;           // a slide found goes up from this…
  const LEAVE_FOR = 0.85;      // …and from this when it means leaving a deck that is being followed
  const STICKY_MS = 20000;     // a deck being followed isn't left this soon after it moved (owner, 26 Nov 2026)
  const BY_HAND_MS = 10000;    // nor is anything the operator has just put up

  const answer = (act, why) => ({ act, why });

  function decide(e, screen) {
    if (screen.live === `${e.itemId}:${e.index}`) return answer('ignore', 'it is up already');
    const liveItem = screen.live ? screen.live.slice(0, screen.live.lastIndexOf(':')) : null;
    const moving = e.kind === 'follow' || e.kind === 'cue';
    if (!screen.master) return answer(moving ? 'ignore' : 'offer', 'Auto-Deploy is off');
    if (e.kind === 'cue') return answer('show', 'the section was called');
    if (!screen.listening) return answer('ignore', 'not listening');
    if (!e.armed) return answer(moving ? 'ignore' : 'offer', 'its switch is off');
    if (e.kind === 'follow') return answer('show', 'it moved on');
    if (e.kind === 'title') return answer('offer', 'a title is said in talk too');
    if (e.ambiguous) return answer('offer', 'another slide fits as well');
    const leaving = !!screen.following && screen.following !== e.itemId, since = screen.now - screen.movedAt;
    if (e.kind === 'sung') {
      if (leaving && screen.singing) return answer('offer', 'the song on screen is still being sung');
    } else if ((e.strength || 0) < (leaving ? LEAVE_FOR : FOUND)) return answer('offer', 'not sure enough');
    if (liveItem && liveItem !== e.itemId && screen.byHand && since < BY_HAND_MS) return answer('offer', 'the operator has just put something up');
    if (leaving && e.kind !== 'sung' && since < STICKY_MS) return answer('offer', 'the deck on screen has just moved');
    return answer('show', 'heard');
  }

  const API = { decide, FOUND, LEAVE_FOR, STICKY_MS, BY_HAND_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.KairoAutoShow = API;
})(typeof window !== 'undefined' ? window : globalThis);
