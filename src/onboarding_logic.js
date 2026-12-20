// KAIRO — the first-run tour's choices, with no page in it so they can be tested in Node.
//
// Three steps: the language and Bible, the microphone and speech engine, the projector. What the operator typed is
// kept however the tour ends (Next, Skip, Escape), and showing the tour again never rewrites what is saved.
// Songs and Production used to be steps; each is now a one-time tip on its own tab (TIPS).

(function (root) {
  'use strict';

  const STEPS = [
    { id: 'language', name: 'Language and Bible' },
    { id: 'listening', name: 'Microphone and engine' },
    { id: 'screen', name: 'Projector' },
  ];
  const LISTENING = STEPS.findIndex((s) => s.id === 'listening');

  // The server's two spellings of the offline engine.
  const isOffline = (engine) => engine === 'browser' || engine === 'offline';
  const keySaved = (saved) => !!(saved && typeof saved.deepgramApiKey === 'string' && saved.deepgramApiKey.trim());

  // The engine the tour opens on: Offline unless a cloud key is already saved (an install with no key has nothing else to run on).
  function startingEngine(saved) {
    if (saved && isOffline(saved.speechEngine)) return 'browser';
    return keySaved(saved) ? 'deepgram' : 'browser';
  }

  // What to save from what the tour holds: { engine, key, apiBibleKey, reached } with the saved settings as the baseline.
  // The engine is saved only once the operator has seen that step and only if it differs from what is saved, so a first step
  // skipped at once chooses nothing and replaying the tour changes nothing. Keys are kept when typed, trimmed, never when empty.
  function patchFrom(held, saved) {
    const patch = {};
    const base = saved || {};
    const key = String(held.key || '').trim();
    if (key) patch.deepgramApiKey = key;
    if (held.reached >= LISTENING) {
      const want = held.engine === 'deepgram' || key ? 'deepgram' : 'browser';
      if (want !== (isOffline(base.speechEngine) ? 'browser' : 'deepgram')) patch.speechEngine = want;
    }
    return { patch, apiBibleKey: String(held.apiBibleKey || '').trim() };
  }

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

  const api = { STEPS, LISTENING, startingEngine, patchFrom, TIPS, tipPending, tipsAfter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoOnboarding = api;
})(typeof window !== 'undefined' ? window : globalThis);
