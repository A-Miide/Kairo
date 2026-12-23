// KAIRO — Kairo's motion backgrounds are optional downloads (kairo-server backgrounds.rs): the app carries a still picture of
// each, and a video comes down the first time it is picked. This keeps what is on this computer, marks the tiles of the ones
// that are not (a small download mark, the percent while one comes), and offers "Download all". The screens never wait for it:
// video_copies.js shows the still until the video is here.
(function (root) {
  'use strict';

  const sizeText = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
  // How many are not here yet, their size, and how many of those are coming down or waiting now.
  function remaining(items) {
    const gone = (items || []).filter(i => i && i.here === false);
    return { count: gone.length, bytes: gone.reduce((n, i) => n + (Number(i.bytes) || 0), 0), busy: gone.filter(i => i.downloading).length };
  }
  const labelOf = (name) => String(name || '').replace(/\.[^.]+$/, '');
  // Why one didn't come. An answer from the download page ("HTTP 404"), or a wrong file from it, is not the connection's fault.
  function failure(label, error) {
    if (/space/.test(error)) return error;
    return /HTTP \d|checksum/.test(error) ? `${label} isn’t available to download right now. Pick another, or try again later.` : `${label} didn’t download. Check the internet connection and pick it again.`;
  }
  const api = { sizeText, remaining, labelOf, failure };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.KairoBackgroundDownloads = api;

  const state = new Map();   // name -> the server's line for it
  const asked = new Set();   // the ones the operator asked for: a failed one is said, the rest stay quiet
  const nameOf = (url) => root.KairoVideoCopies.builtInName(url);
  const DOWNLOAD = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>';

  function paint(card, item) {
    let mark = card.querySelector(':scope > .bg-dl');
    if (!item || item.here !== false) { if (mark) mark.remove(); card.classList.remove('bg-busy'); card.style.removeProperty('--bg-pct'); return; }
    if (!mark) { mark = document.createElement('span'); mark.className = 'bg-dl'; mark.setAttribute('role', 'img'); card.appendChild(mark); }
    const text = item.downloading ? (item.pct != null ? `Downloading, ${item.pct}%` : 'Waiting to download') : `Not on this computer yet. Picking it downloads it (${sizeText(item.bytes)}).`;
    mark.setAttribute('aria-label', text);
    mark.title = text;
    mark.innerHTML = item.downloading ? `<span>${item.pct != null ? item.pct + '%' : '…'}</span>` : DOWNLOAD;
    card.classList.toggle('bg-busy', !!item.downloading);
    card.style.setProperty('--bg-pct', `${item.pct || 0}%`);
  }
  const cardsOf = (name) => [...document.querySelectorAll('.media-card[data-url]')].filter(c => nameOf(c.dataset.url) === name);
  function paintAll() {
    document.querySelectorAll('.media-card[data-url]').forEach(c => { const n = nameOf(c.dataset.url); if (n && state.has(n)) paint(c, state.get(n)); });
    document.querySelectorAll('.bg-all').forEach(labelAll);
  }

  // Said once, and only for one the operator asked for.
  function sayFailures() {
    state.forEach((item, name) => {
      if (!asked.has(name) || item.here || item.downloading) return;
      asked.delete(name);
      if (item.error && typeof toast === 'function') toast(api.failure(labelOf(name), item.error), 'error');
    });
  }

  function take(items) {
    (items || []).forEach(i => { if (i && typeof i.here === 'boolean') state.set(i.name, i); });
    root.KairoVideoCopies.setBackgrounds([...state.values()]);
    sayFailures();
    paintAll();
  }
  let refreshing = null;
  function refresh() {
    if (!refreshing) refreshing = fetchWithTimeout(`${SERVER}/api/backgrounds`).then(r => r.json()).then(d => { if (d && d.ok) take(d.items); }).catch(kairoLogFailure('backgrounds-load')).finally(() => { refreshing = null; });
    return refreshing;
  }
  // From the server: a percent for the one coming down, or (none) that one started, arrived or failed.
  function onMessage(msg) {
    const item = msg && state.get(msg.name);
    if (item && Number.isFinite(msg.pct)) { item.downloading = true; item.pct = msg.pct; cardsOf(msg.name).forEach(c => paint(c, item)); document.querySelectorAll('.bg-all').forEach(labelAll); return; }
    refresh();
  }

  const missing = (url) => { const n = nameOf(url); return !!n && state.has(n) && !state.get(n).here; };
  function post(path) {
    return fetchWithTimeout(`${SERVER}${path}`, { method: 'POST' }).then(r => r.json()).catch(() => null).then(refresh);
  }
  // Picking one that is not here: it is used at once (its still shows), and it comes down.
  function want(url) {
    const n = nameOf(url);
    if (!n || !missing(url) || state.get(n).downloading) return;
    asked.add(n);
    post(`/api/backgrounds/${encodeURIComponent(n)}/download`);
  }
  function downloadAll() {
    state.forEach((item, name) => { if (!item.here) asked.add(name); });
    post('/api/backgrounds/download-all');
  }

  function labelAll(b) {
    const r = remaining([...state.values()]);
    if (!r.count) { b.remove(); return; }
    const all = r.busy === r.count;   // one picked by itself leaves the rest to ask for
    b.textContent = all ? `Downloading… ${r.count} left` : `Download all · ${sizeText(r.bytes)}`;
    b.disabled = all;
  }
  // The Download all button in `host` (first), while `show` is true and some are missing; gone when none are.
  function showAllIn(host, show, before) {
    if (!host) return;
    host.querySelectorAll(':scope > .bg-all').forEach(b => b.remove());
    if (!show || !remaining([...state.values()]).count) return;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'modal-btn secondary svc-edit-btn bg-all';
    b.title = 'Download every Kairo background that is not on this computer yet';
    b.addEventListener('click', (e) => { e.stopPropagation(); downloadAll(); });
    labelAll(b);
    host.insertBefore(b, before && before.parentNode === host ? before : host.firstChild);
  }

  Object.assign(api, { take, refresh, onMessage, missing, want, decorate: (card, item) => { const n = nameOf(card.dataset.url || item.url); paint(card, n && state.get(n) || item); }, showAllIn });
  // Once the page's other scripts are in (fetchWithTimeout, SERVER).
  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', refresh);
})(typeof window !== 'undefined' ? window : globalThis);
