// Linked PCs: what the PC that runs the lights says is up, in words (link/live.rs `report`). Used by Lights and Settings → Linked PCs.
(function () {
  'use strict';
  function nowText(st) {
    if (!st) return '';
    if (st.blackout) return ' Now: blackout.';
    const parts = [st.chase ? `${st.chase.name} (chase)` : st.look, st.master < 100 ? `brightness ${st.master}%` : '', st.colors ? 'mood colours' : ''].filter(Boolean);
    return parts.length ? ` Now: ${parts.join(', ')}.` : '';
  }
  // What the person at the main PC should know, or '' when all is well. `r` is the lighting status's `remote`.
  function problemText(r) {
    if (!r || !('state' in r)) return '';
    const missed = r.missed || [];
    if (!r.connected) return `${r.runsOn} isn\u2019t answering. The lights hold their look. Take over in Room \u2192 Lights.`;
    return missed.map(m => `${m.what} didn\u2019t reach the lights: ${m.why}.`).join(' ');
  }
  // What didn't go along with the lights, or ''. `r` is the lighting status's `remote`, or a live area with `name` for `runsOn`.
  function leftText(r) {
    const name = r.runsOn || r.name;
    if (r.old) return `${name} has an older Kairo, so your looks don\u2019t go there by themselves. Update it.`;
    const refused = (r.state && r.state.refused) || [];
    if (!refused.length) return '';
    const few = refused.slice(0, 3).map(x => x.name).join(', ') + (refused.length > 3 ? ` and ${refused.length - 3} more` : '');
    return `Not copied to ${name}: ${few}. ${refused[0].why}`;
  }
  // Where the service is, for the person at the lights PC: the part on now and the next one, each with its look.
  function planText(plan) {
    const parts = plan || [], part = (p) => p.name + (p.look ? ` (${p.look})` : '');
    const at = parts.findIndex(p => p.status === 'live');
    const next = parts.slice(at + 1).find(p => p.status !== 'done');
    return [at >= 0 ? `On now: ${part(parts[at])}.` : '', next ? `Next: ${part(next)}.` : ''].filter(Boolean).join(' ');
  }
  const api = { nowText, problemText, leftText, planText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.KairoLightsLink = api;
})();
