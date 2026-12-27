// KAIRO — a video is played at about the size it is shown, and a preview nobody can see does not play.
//
// Every <video> decodes its file by itself, so a 4K background on three screens, with a preview of each in the app, was
// six 4K decodes. The server (video.rs) makes lighter copies: a small silent one for previews ('preview'), and one the size
// of the screen for an output (its longest side in pixels). The first time one is asked for it is still being made:
// `find` answers when it is ready.
(function (root) {
  'use strict';

  // Where a loop has got to after `gone` seconds away, so a preview that was paused comes back where the screen is.
  function caughtUp(from, gone, rate, duration, loops) {
    const at = from + gone * (rate || 1);
    if (!(duration > 0)) return from;
    return loops ? at % duration : Math.min(at, duration);
  }

  // Kairo's own motion backgrounds are downloaded the first time one is wanted (kairo-server backgrounds.rs). Until one is on this
  // computer its still picture stands in (the poster), and the video takes over when it arrives.
  const BUILT_IN = '/api/media/folders/kairo/file/';
  const here = new Set();   // the names of those known to be on this computer
  // No longer in the list; the server plays the second for the first (RETIRED in backgrounds.rs).
  const RETIRED = { 'Rings.mp4': 'Arches.mp4', 'Sweep.mp4': 'Swell.mp4' };
  function builtInName(src) {
    if (typeof src !== 'string' || !src.startsWith(BUILT_IN)) return null;
    try { const name = decodeURIComponent(src.slice(BUILT_IN.length).split(/[?#]/)[0]); return /\.mp4$/i.test(name) ? RETIRED[name] || name : null; } catch { return null; }
  }
  // True for one of them that may not be here yet: it is not played by its own address until the server says so.
  const mayWait = (src) => { const n = builtInName(src); return !!n && !here.has(n); };
  function setBackgrounds(items) {
    here.clear();
    (items || []).forEach(i => { if (i && i.here === true) here.add(i.name); });
  }
  const api = { caughtUp, builtInName, mayWait, setBackgrounds };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.KairoVideoCopies = api;

  const asked = new Map();   // "size|address" -> a promise of the address to play
  const ready = new Map();   // the same, once known
  const key = (src, size) => `${size}|${src}`;
  const wait = (ms) => new Promise(ok => setTimeout(ok, ms));
  const isOurs = (src) => /^\/api\/(media|pp-assets)\//.test(src || '');

  // The address to play now without waiting, or null while a copy is being looked for.
  api.known = (src, size) => (isOurs(src) ? ready.get(key(src, size)) || null : src);
  // The address to play: the lighter copy, or the video itself when it is small enough or no copy can be made.
  api.find = (src, size) => {
    if (!isOurs(src)) return Promise.resolve(src);
    const k = key(src, size);
    if (!asked.has(k)) asked.set(k, look(src, size).then(({ url, keep }) => { if (keep) ready.set(k, url); else asked.delete(k); return url; }));
    return asked.get(k);
  };
  // The copy would not play (damaged, or cleared away to save space): the server is asked for one again, and after a second
  // failure the video itself plays.
  const failures = new Map();
  api.failed = (src, size) => {
    const k = key(src, size), copy = ready.get(k);
    if (!copy || copy === src) return;
    failures.set(k, (failures.get(k) || 0) + 1);
    if (failures.get(k) > 1) ready.set(k, src); else ready.delete(k);
    asked.delete(k);
  };
  async function look(src, size) {
    for (let pause = 700, slow = false; ; pause = Math.min(slow ? 10000 : 5000, pause * 1.4)) {
      let r;
      try {
        const res = await fetch('/api/media/prepare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: src, for: size }) });
        if (!res.ok) return { url: src, keep: res.status < 500 };
        r = await res.json();
      } catch (err) { console.warn('[Video] No lighter copy:', err && err.message); return { url: src, keep: false }; }
      // Being downloaded: asked again until it is here (the server starts the download, and starts it again after a failure).
      if (r.state === 'downloading') { slow = true; await wait(pause); continue; }
      const name = builtInName(src);
      if (name) here.add(name);
      if (r.state === 'ready') return { url: r.url, keep: true };
      if (r.state !== 'converting') return { url: src, keep: true };
      await wait(pause);
    }
  }

  // What is on this computer, from the server.
  fetch('/api/backgrounds').then(r => r.json()).then(d => { if (d && d.ok) setBackgrounds(d.items); }).catch(() => {});

  const address = (src) => (root.authedMediaUrl ? root.authedMediaUrl(src) : src);
  // The longest side of this window in real pixels: what an output asks for.
  api.screenSide = () => Math.round(Math.max(root.innerWidth, root.innerHeight) * (root.devicePixelRatio || 1));

  // Has the copies made before they are needed: the small one, and one for each size of screen.
  api.warm = (src, sides) => ['preview', ...new Set(sides)].forEach(size => { api.find(src, size); });

  const still = (src, width = 640) => address(src + (src.includes('?') ? '&' : '?') + 'poster=' + width);
  // One frame of a video as a picture, for a thumbnail: opening the file itself for it costs a decoder at the video's own
  // size. Null when the server can't cut one (a video that isn't in the library).
  api.still = (src, width) => (isOurs(src) ? still(src, width) : null);
  // A preview in the app: its still first, then the small copy, playing only while it can be seen.
  api.preview = (v, src) => {
    const now = api.known(src, 'preview');
    if (now) v.src = address(now);
    else {
      v.poster = still(src);
      let gone = false;
      v.addEventListener('emptied', () => { gone = true; }, { once: true });
      api.find(src, 'preview').then(url => { if (!gone && v.isConnected) v.src = address(url); });
    }
    onlySeen(v);
  };

  // A video that began before its lighter copy was made goes over to the copy when it is ready, from where it has got to.
  // One with sound is left as it is until it is next sent: the change would be heard.
  api.lighten = async (v, src, coming) => {
    const url = await coming, from = v.src;
    if (!url || url === src) return;
    if (v.readyState < 2) await new Promise(ok => v.addEventListener('loadeddata', ok, { once: true }));
    if (!v.paused) await wait(1000);   // long enough for any sound to have been decoded
    if (!v.isConnected || v.src !== from || v.webkitAudioDecodedByteCount !== 0) return;
    const at = v.currentTime, since = performance.now(), stopped = v.paused;
    v.src = address(url);
    v.addEventListener('loadedmetadata', () => {
      v.currentTime = stopped ? at : caughtUp(at, (performance.now() - since) / 1000, v.playbackRate, v.duration, v.loop);
      if (stopped) v.pause();
    }, { once: true });
  };

  // ── Only what can be seen plays ──
  const away = new WeakMap();   // a video paused here -> when
  const inView = new WeakMap();
  const watched = new Set();
  function settle(v) {
    const seen = inView.get(v) && !document.hidden;
    if (!seen && !away.has(v)) {
      if (v.paused && v.readyState > 1) return;   // paused by someone else: theirs to start
      away.set(v, performance.now()); v.pause();
    } else if (seen && away.has(v)) {
      const at = caughtUp(v.currentTime, (performance.now() - away.get(v)) / 1000, v.playbackRate, v.duration, v.loop);
      away.delete(v);
      if (Math.abs(at - v.currentTime) > 0.2) v.currentTime = at;
      v.play().catch(() => {});
    }
  }
  let watcher = null;
  function onlySeen(v) {
    if (typeof IntersectionObserver !== 'function') return;
    if (!watcher) {
      watcher = new IntersectionObserver(list => list.forEach(e => {
        if (!e.target.isConnected) { watcher.unobserve(e.target); watched.delete(e.target); return; }
        inView.set(e.target, e.isIntersecting);
        settle(e.target);
      }));
      document.addEventListener('visibilitychange', () => watched.forEach(v2 => { if (v2.isConnected) settle(v2); else { watcher.unobserve(v2); watched.delete(v2); } }));
    }
    // One taken off the page while out of sight is never told so: it goes here, or every video ever previewed is kept.
    watched.forEach(v2 => { if (inView.has(v2) && !v2.isConnected) { watcher.unobserve(v2); watched.delete(v2); } });
    watched.add(v);
    watcher.observe(v);
    v.addEventListener('playing', () => { if (away.has(v)) v.pause(); });   // its source arrived while out of sight
  }
  api.onlySeen = onlySeen;
})(typeof window !== 'undefined' ? window : globalThis);
