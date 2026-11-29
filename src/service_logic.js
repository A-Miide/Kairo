'use strict';

// The plain rules behind saving the playlists and the slide follower, apart so node can test them
// (service.test.js). The page reads them as window.KairoServiceLogic.
(function (root) {
  // The wait between tries to reach the server: 1 s, doubling, at most 10 s. It never gives up.
  const diskRetryDelay = (attempt) => Math.min(10000, 1000 * 2 ** attempt);

  // Saves run one at a time. One asked for while another runs goes once more after it, with the
  // state as it is then, so an older save never lands after a newer one. `run` reports its own failures.
  function serialSaves(run) {
    let running = null, again = false;
    return function save() {
      if (running) { again = true; return running; }
      running = (async () => {
        try { do { again = false; await run(); } while (again); } finally { running = null; }
      })();
      return running;
    };
  }

  // A request sent as the window closes (fetch keepalive) carries at most 64 KB.
  const KEEPALIVE_MAX_BYTES = 64 * 1024;
  const fitsKeepalive = (body) => body.length <= KEEPALIVE_MAX_BYTES && new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES;

  // What a running follower does after the playlists changed: its item is gone, it stops; the item
  // was replaced or its slides changed (reordered, split, edited), it starts again on the new ones.
  function followerChange(started, item, key) {
    if (!item) return 'stop';
    return item !== started.item || key !== started.key ? 'restart' : null;
  }

  // Every playlist and item a set of playlists holds, as keys: 'p:<playlist id>', 'i:<playlist id>/<item id>'.
  function playlistKeys(list) {
    const keys = new Set();
    for (const p of list || []) {
      if (!p || p.id == null) continue;
      keys.add(`p:${p.id}`);
      for (const it of p.items || []) if (it && it.id != null) keys.add(`i:${p.id}/${it.id}`);
    }
    return keys;
  }

  // An assistant added to the saved playlists (mcp.rs): what it added comes into the page's own,
  // changed in place, so the page's order and its unsaved edits stay. Added is what the disk has and
  // the page has never had (`known`: the keys of what the page last saved or read). Something the
  // page had and has since removed stays removed. A new playlist goes at the end, new items at the
  // end of their playlist (an assistant only ever appends). Answers how many were added.
  function mergeAddedPlaylists(local, disk, known) {
    let added = 0;
    for (const dp of disk || []) {
      if (!dp || dp.id == null) continue;
      const lp = local.find(p => p && p.id === dp.id);
      if (!lp) {
        if (!known.has(`p:${dp.id}`)) { local.push(dp); added++; }
        continue;
      }
      if (!Array.isArray(lp.items)) lp.items = [];
      const have = new Set(lp.items.map(it => it && it.id));
      for (const it of dp.items || []) {
        if (!it || it.id == null || have.has(it.id) || known.has(`i:${dp.id}/${it.id}`)) continue;
        lp.items.push(it);
        have.add(it.id);
        added++;
      }
    }
    return added;
  }

  // A song's slides are cut from its verses a few lines at a time, but the lyric follower tracks the line being sung. Which slide
  // of the verse on screen holds that line: the first one at or after the slide up that has it (a line repeated in a verse is the
  // next time, not an earlier one), or -1 when it is the slide already up, or none of this verse's. `lineKey(text)` folds a lyric
  // line the way the follower does; `slides` are the song's slides ({ blockIndex, lines }).
  function slideForLine(slides, current, blockIdx, key, lineKey) {
    const cur = slides[current];
    if (!cur || cur.blockIndex !== blockIdx || !key) return -1;
    for (let i = current; i < slides.length && slides[i].blockIndex === blockIdx; i++) {
      if ((slides[i].lines || []).some((l) => lineKey(l) === key)) return i === current ? -1 : i;
    }
    return -1;
  }

  const API = { slideForLine, diskRetryDelay, serialSaves, fitsKeepalive, followerChange, playlistKeys, mergeAddedPlaylists, KEEPALIVE_MAX_BYTES };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoServiceLogic = API;
})(typeof window !== 'undefined' ? window : null);
