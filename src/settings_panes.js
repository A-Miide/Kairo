// ── Settings split view ───────────────────────────────────────────────────
// Left nav selects which category pane is shown on the right. Always opens
// on the FIRST nav item — previously remembered whichever pane was last
// viewed (persisted to localStorage), which meant Settings could open
// showing something like Content Studio at the far bottom of the list
// with no visible indication of where you actually were, instead of a
// predictable, consistent landing spot.
// Open Settings on a page, from anywhere (Find, Help, a problem's button). It presses the same buttons a person would, so every
// page fills itself in as it does when clicked; only marking the page active left MIDI's and others' lists empty.
function showSettingsPane(key) {
  const item = document.querySelector(`#settings-nav .settings-nav-item[data-pane="${key}"]`);
  if (!item) return;
  if (document.getElementById('settings-modal')?.classList.contains('hidden')) document.getElementById('settings-btn')?.click();
  item.click();
}
function activatePane(key) {
  const nav = document.getElementById('settings-nav');
  const panes = document.getElementById('settings-panes');
  if (!nav || !panes) return;
  let matched = false;
  nav.querySelectorAll('.settings-nav-item').forEach(b => {
    const on = b.dataset.pane === key;
    b.classList.toggle('active', on);
    if (on) matched = true;
  });
  if (!matched) return;
  panes.querySelectorAll('.settings-pane').forEach(p =>
    p.classList.toggle('active', p.dataset.pane === key));
  panes.scrollTop = 0;
}

function showFirstSettingsPane() {
  const firstKey = document.querySelector('#settings-nav .settings-nav-item')?.dataset.pane;
  if (firstKey) activatePane(firstKey);
}

(function initSettingsNav() {
  const nav = document.getElementById('settings-nav');
  if (!nav) return;
  nav.addEventListener('click', (e) => {
    const btn = e.target.closest('.settings-nav-item');
    if (btn) activatePane(btn.dataset.pane);
  });
  showFirstSettingsPane();
  window.KairoGlide?.attach(nav, { tabs: '.settings-nav-item', early: '.settings-nav-item', lit: () => nav.querySelector('.settings-nav-item.active') });
})();

// ── Resizable vertical splitters (drag a divider to trade height between two
// stacked panes, size persisted per-splitter) ─────────────────────────────
// Shared by the Playlist/Transcript split (left sidebar) and the Theme
// Studio Themes/Layers split — same drag-resize behavior, only the target
// element, size bounds, and storage key differ.
function initVerticalSplitter({ splitterId, paneSelector, minTop, minBottom, storageKey }) {
  const splitter = document.getElementById(splitterId);
  const pane      = typeof paneSelector === 'string' && paneSelector.startsWith('#')
    ? document.getElementById(paneSelector.slice(1))
    : document.querySelector(paneSelector);
  if (!splitter || !pane) return;

  const saved = parseInt(localStorage.getItem(storageKey) || '', 10);
  if (saved > 0) pane.style.height = saved + 'px';

  let startY = 0, startH = 0, col = null;

  const onMove = (e) => {
    const maxH = col.clientHeight - splitter.offsetHeight - minBottom;
    const h = Math.max(minTop, Math.min(maxH, startH + (e.clientY - startY)));
    pane.style.height = h + 'px';
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    splitter.classList.remove('dragging');
    document.body.style.userSelect = '';
    localStorage.setItem(storageKey, String(pane.offsetHeight));
  };

  splitter.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    col = splitter.parentElement;
    startY = e.clientY;
    startH = pane.offsetHeight;
    splitter.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

// Same trade-off as the Theme Studio panes: a long running order and a long
// transcript want opposite amounts of room, so let the operator decide.
// Each left-column box keeps its own height: Playlists, then the open playlist's files; the transcript takes the rest.
initVerticalSplitter({
  splitterId: 'ls-playlists-splitter', paneSelector: '.ls-playlists-section',
  minTop: 168, minBottom: 260, storageKey: 'kairo-ls-playlists-h3',   // 168: the header and four playlists
});
initVerticalSplitter({
  splitterId: 'ls-splitter', paneSelector: '.ls-playlist-section',
  minTop: 110, minBottom: 140, storageKey: 'kairo-ls-playlist-h4',
});

// Until the operator drags a divider: the open playlist's files get room for five items, and the
// playlists list and the transcript share the rest equally.
(function defaultLeftColumn() {
  const col = document.querySelector('aside.left-sidebar');
  const lists = document.querySelector('.ls-playlists-section');
  const files = document.querySelector('.ls-playlist-section');
  if (!col || !lists || !files) return;
  const own = (k) => parseInt(localStorage.getItem(k) || '', 10) > 0;
  if (own('kairo-ls-playlists-h3') || own('kairo-ls-playlist-h4')) return;
  const fit = () => {
    if (own('kairo-ls-playlists-h3') || own('kairo-ls-playlist-h4')) return;
    const top = files.getBoundingClientRect().top - lists.getBoundingClientRect().top + files.offsetHeight;
    const rest = col.querySelector('.ls-transcript-section')?.offsetHeight || 0;
    const gap = files.getBoundingClientRect().top - lists.getBoundingClientRect().bottom;
    const total = top + rest - gap;
    const body = files.querySelector('.ls-playlist-body');
    const row = files.querySelector('.svc-item')?.offsetHeight || 51;
    const chrome = files.offsetHeight - (body?.clientHeight || 0);
    const pad = body ? parseFloat(getComputedStyle(body).paddingTop) + parseFloat(getComputedStyle(body).paddingBottom) : 12;
    // Playlists keep room for four rows; the open playlist's files take the rest, the transcript staying small.
    const l = Math.max(168, Math.round((total - Math.round(chrome + pad + row * 5)) / 2));
    const f = Math.min(Math.round(chrome + pad + row * 5), total - l - 120);
    if (f < 110) return;
    lists.style.height = l + 'px';
    files.style.height = f + 'px';
  };
  new ResizeObserver(fit).observe(col);
  fit();
})();

// Drag the divider to trade height between the two left-column panes. The
// chosen size persists so the operator's working layout survives a restart.
initVerticalSplitter({
  splitterId: 'ts-splitter', paneSelector: '#ts-pane-themes',
  minTop: 90, minBottom: 120, storageKey: 'kairo-ts-themes-h',
});

// Transition (Fade/Slide/Cut + speed) moved from a per-theme setting here
// to a display-level one — see the Monitoring panel's own quick picker
// (service.js) and display.html's outputAnimation. activeLook.animation/
// animationSpeed are no longer read anywhere; left as harmless unused
// fields on already-saved themes rather than migrating every stored look
// just to strip them.

// Text and shapes are drawn with the Type and Shape tools (see "Tools"):
// addTextBox / addShape.
