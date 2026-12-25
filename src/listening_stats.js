'use strict';

// ── How listening is running, over the status pill ──
// The card the pill opens (problems.js) starts with these lines: how long it has been listening, to what, and whether this computer
// keeps up. The numbers are the server's (live_stats.rs); a line it has no number for is left out.
(function () {
  const ENGINES = { 'ultra-coreml': 'Parakeet Ultra', 'lab-own-engine': 'Parakeet Ultra (Metal)', 'nemotron-coreml': 'Nemotron', 'nemotron-onnx': 'Nemotron' };
  const secs = (s) => `${s < 10 ? Number(s).toFixed(s < 1 ? 2 : 1) : Math.round(s)} s`;
  function since(total) {
    const m = Math.floor(total / 60), h = Math.floor(m / 60);
    return h ? `${h} h ${m % 60} min` : m ? `${m} min` : 'Just started';
  }
  // The lines as [name, value, slow]: `slow` is a number an operator should notice.
  function rows(s, input) {
    if (!s || s.listeningSecs == null) return [['Listening', 'Off']];
    const out = [['Listening for', since(s.listeningSecs)]];
    if (input) out.push(['Input', input]);
    if (ENGINES[s.engine]) out.push(['Speech model', ENGINES[s.engine]]);
    if (s.speechSecs != null) out.push(['Speech, each pass', `${secs(s.speechSecs)}, slowest ${secs(s.speechSlowestSecs)}`, s.speechSlowestSecs >= 2]);
    if (s.meaningLate) out.push(['Matching by meaning', `Too slow ${s.meaningLate}× in 5 min`, true]);
    else if (s.meaningMs != null) out.push(['Matching by meaning', `${secs(s.meaningMs / 1000)}, slowest ${secs(s.meaningSlowestMs / 1000)}`, s.meaningSlowestMs >= 4000]);
    if (s.memoryMB) out.push(['Memory', s.memoryMB >= 1000 ? `${(s.memoryMB / 1024).toFixed(1)} GB` : `${s.memoryMB} MB`]);
    return out;
  }
  const api = { rows };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.KairoListeningStats = Object.assign(api, {
    read: async () => rows(await fetchWithTimeout(`${SERVER}/api/live-stats`).then(kairoReply), captureLabel()),
  });
})();
