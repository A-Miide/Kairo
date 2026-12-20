// KAIRO — sending an alert so that it is never lost (the Alerts box, app_outputs.js).
//
// A send is only finished when the server has answered ok. Until then the text stays in the box; a send that
// fails is tried again a few times without bothering anyone, and once more when the connection comes back.
// No page in here, so it can be tested in Node.

(function (root) {
  'use strict';

  // Tries `post` until it says it got through. `post` answers true (sent), false (try again: no answer, server
  // trouble) or 'refused' (the server said no; trying again can't help). Resolves true or false.
  async function deliver(post, opts = {}) {
    const tries = opts.tries || 3;
    const gap = opts.gap == null ? 2500 : opts.gap;
    const wait = opts.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
    for (let i = 0; i < tries; i++) {
      let got = false;
      try { got = await post(); } catch { got = false; }
      if (got === true) return true;
      if (got === 'refused') return false;
      if (i < tries - 1) await wait(gap);
    }
    return false;
  }

  const api = { deliver };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoAlertSend = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
