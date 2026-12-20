// KAIRO — what this window keeps in its own storage, kept on disk too.
//
// Themes, the chosen microphone and its level, and how each panel was left all live in localStorage, which belongs to the
// page's address: on another port (7777 taken) the page starts with nothing, and custom themes looked gone. Everything
// listed in `keeps` is also saved to kept.json (kairo-server kept.rs) as it changes, and put back when this page's copy is
// missing or older. The rest of the app goes on using localStorage; nothing has to call this file to be kept.
//
// Loaded right after client_common.js, before anything reads its settings. app_startup.js calls sync() once the server
// can be asked; until that has worked nothing is sent, so a page that started empty can't write over the real settings.
'use strict';

window.KairoKept = (() => {
  const REV_KEY = 'kairo-kept-rev';        // which save of kept.json this page's copy matches
  const THEMES_KEY = 'kairo-looks-v3';
  const SAVE_AFTER_MS = 400;
  const KEYS = new Set([THEMES_KEY, 'kairo-theme-versions-v1',
    'kairo-audio-input-device', 'kairo-audio-input-label', 'kairo-input-gain', 'kairo-media-output-device', 'kairo-media-volume',
    'kairo-alert-to', 'kairo-overlay-set', 'kairo-received-choices', 'kairo-recent-colours', 'kairo-colour-swatches',
    'kairo-global-search-recent', 'kairo-shows-where-view', 'kairo-oc-output-order', 'kairo-out-open', 'kairo-quick-edit-mode',
    'kairo-sermon-slides', 'kairo-next-part-hint', 'kairo-screens-switched-off', 'kairo.export']);
  const FAMILIES = ['kairo-migrated-', 'kairo-audio-lane-', 'kairo-media-bin-', 'kairo-svc-', 'kairo-ts-', 'kairo-ls-', 'kairo-recent-', 'kairo-vd-'];
  const keeps = (key) => KEYS.has(key) || FAMILIES.some((f) => String(key).startsWith(f));

  const store = window.localStorage;
  const startedWith = new Set();
  for (let i = 0; i < store.length; i++) startedWith.add(store.key(i));
  const usedBefore = startedWith.has(THEMES_KEY);

  let synced = false, restoring = false, timer = null, sending = null, failed = false;
  const waiting = new Set();

  function changed(key) {
    if (restoring || !keeps(key)) return;
    waiting.add(key);
    if (synced) schedule();
  }
  function schedule(ms = SAVE_AFTER_MS) { clearTimeout(timer); timer = setTimeout(send, ms); }

  const proto = Object.getPrototypeOf(store);
  const { setItem, removeItem } = proto;
  proto.setItem = function (key, value) {
    const same = this === store && this.getItem(key) === String(value);
    setItem.call(this, key, value);
    if (this === store && !same) changed(String(key));
  };
  proto.removeItem = function (key) { removeItem.call(this, key); if (this === store) changed(String(key)); };

  async function send(opts = {}) {
    if (!waiting.size || sending) return;
    const keys = [...waiting];
    waiting.clear();
    const values = Object.fromEntries(keys.map((k) => [k, store.getItem(k)]));
    sending = fetch(`${location.origin}/api/kept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: !!opts.leaving,
      body: JSON.stringify({ values, fresh: !!opts.fresh }),
    });
    try {
      const r = await sending;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const { rev } = await r.json();
      // Another window saved in between: this copy stays marked older, and takes the file's at the next start.
      if (rev === Number(store.getItem(REV_KEY) || 0) + 1) setItem.call(store, REV_KEY, String(rev));
      failed = false;
      window.kairoProblemCleared?.('kept-save');
    } catch (err) {
      failed = true;
      keys.forEach((k) => waiting.add(k));
      console.warn('[KAIRO] themes and view settings not saved to disk:', err.message);
      window.kairoProblem?.('Theme and view changes aren’t being saved to this computer. Kairo keeps trying.', 'kept-save');
    } finally { sending = null; }
    if (waiting.size) schedule(failed ? 5000 : SAVE_AFTER_MS);
  }

  // Themes made here that the file doesn't have, added after its own.
  function withOwnThemes(fileText, ownText) {
    try {
      const file = JSON.parse(fileText), own = JSON.parse(ownText);
      const have = new Set(file.map((l) => l.id));
      return JSON.stringify([...file, ...own.filter((l) => l && l.id && !have.has(l.id))]);
    } catch { return fileText; }
  }

  function restore(file) {
    restoring = true;
    try {
      const firstMeeting = usedBefore && !startedWith.has(REV_KEY);
      for (const key of [...Array(store.length).keys()].map((i) => store.key(i))) if (keeps(key) && !(key in file.values)) removeItem.call(store, key);
      for (const [key, value] of Object.entries(file.values)) {
        if (!keeps(key)) continue;
        const own = store.getItem(key);
        setItem.call(store, key, key === THEMES_KEY && firstMeeting && own ? withOwnThemes(value, own) : value);
      }
      setItem.call(store, REV_KEY, String(file.rev));
      waiting.clear();
      return true;
    } catch (err) {
      console.warn('[KAIRO] saved themes and view settings not put back:', err.message);
      return false;
    } finally { restoring = false; }
  }

  // Once, at start. 'reload' when this page's copy was replaced by the newer one in the file.
  async function sync() {
    let file = null;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    try {
      const r = await fetch(`${location.origin}/api/kept`, { signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      file = await r.json();
    } catch (err) {
      console.warn('[KAIRO] saved themes and view settings not read:', err.message);
      setTimeout(() => sync().then((did) => { if (did === 'reload') location.reload(); }), 5000);
      return 'later';
    } finally { clearTimeout(t); }

    const own = Number(store.getItem(REV_KEY) || 0);
    const behind = file.rev > own && !(file.fresh && usedBefore && !own);
    if (behind && restore(file)) return 'reload';
    synced = true;
    if (!behind && own !== file.rev) setItem.call(store, REV_KEY, String(file.rev));
    // What changed while the window was closing, or before the file existed.
    for (let i = 0; i < store.length; i++) { const k = store.key(i); if (keeps(k) && file.values[k] !== store.getItem(k)) waiting.add(k); }
    for (const k of Object.keys(file.values)) if (store.getItem(k) === null) waiting.add(k);
    if (waiting.size) await send({ fresh: !usedBefore && file.rev === 0 });
    return 'ok';
  }

  window.addEventListener('pagehide', () => { if (synced) send({ leaving: true }); });
  return { sync, keeps };
})();
