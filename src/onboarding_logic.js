// KAIRO — the first-run tour's choices, with no page in it so they can be tested in Node.
//
// Three steps: the language and Bible, the microphone and speech model, the projector. What the operator typed is
// kept however the tour ends (Next, Skip, Escape), and showing the tour again never rewrites what is saved.
// Songs and Production used to be steps; each is now a one-time tip on its own tab (TIPS).

(function (root) {
  'use strict';

  const STEPS = [
    { id: 'language', name: 'Language and Bible' },
    { id: 'listening', name: 'Microphone' },
    { id: 'screen', name: 'Projector' },
  ];

  const LISTENING = STEPS.findIndex((s) => s.id === 'listening');

  // One-time tips, one per tab. A tip is pending until it is dismissed. Settings saved before tips existed have finished the
  // old tour, which said the same things: for them every tip counts as seen. Only a first run writes tipsSeen (as {}).
  const TIPS = ['songs', 'production'];
  function tipPending(settings, id) {
    if (!TIPS.includes(id) || !settings) return false;
    if (!settings.tipsSeen || typeof settings.tipsSeen !== 'object') return false;
    return !settings.tipsSeen[id];
  }
  function tipsAfter(settings, id) {
    const seen = settings && settings.tipsSeen && typeof settings.tipsSeen === 'object' ? settings.tipsSeen : {};
    return { ...seen, [id]: true };
  }

  const api = { STEPS, LISTENING, TIPS, tipPending, tipsAfter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoOnboarding = api;
})(typeof window !== 'undefined' ? window : globalThis);
