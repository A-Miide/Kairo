'use strict';

// ── Top-bar download menu ──────────────────────────────────────────────────
// One canonical place for all downloadable content: AI-generated sermon
// note/points (PDF, opens print-window flow) and live-session transcript +
// verse list (.txt). Each handler decides whether the requested artifact is
// available right now and falls back to opening Content Studio if not.
(function wireDownloadMenu() {
  const menu = document.getElementById('download-menu');
  if (!exportBtn || !menu) return;

  function openMenu() {
    menu.classList.remove('hidden');
    exportBtn.setAttribute('aria-expanded', 'true');
    // Defer outside-click binding by a tick so this same click doesn't close it.
    setTimeout(() => document.addEventListener('click', outsideClickClose, { once: true }), 0);
  }
  function closeMenu() {
    menu.classList.add('hidden');
    exportBtn.setAttribute('aria-expanded', 'false');
  }
  function outsideClickClose(e) {
    if (e.target.closest('#download-menu') || e.target.closest('#export-btn')) {
      // Click was inside — re-arm the listener for the next outside click.
      setTimeout(() => document.addEventListener('click', outsideClickClose, { once: true }), 0);
      return;
    }
    closeMenu();
  }

  exportBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menu.classList.contains('hidden')) openMenu();
    else closeMenu();
  });

  menu.addEventListener('click', async (e) => {
    const item = e.target.closest('.tb-menu-item');
    if (!item) return;
    closeMenu();
    const kind = item.dataset.download;
    try {
      if (kind === 'notes') openSermonNotesDialog();
      else if (kind === 'verses' || kind === 'transcript') await exportSession(kind);
    } catch (err) {
      toast('Download failed: ' + (err.message || err), 'error');
    }
  });
})();

// Exports are written to Downloads by the server and opened there — the app's
// webview can't save a page-side download (see /api/export).
async function exportSession(kind, name = '') {
  const res = await fetch(`${SERVER}/api/export`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, name, transcript: sessionTranscriptParts, verses: sessionVerses }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.ok) throw new Error(kairoErrorText(out, `the server answered ${res.status}`));
  return out;
}

// Export → Sermon notes: ask for the sermon's name, then build the PDF.
let sermonNotesWritten = false;   // this Mac writes the notes (Apple Intelligence) rather than outlining them
function openSermonNotesDialog() {
  const modal = document.getElementById('sermon-notes-modal');
  const input = document.getElementById('sn-name');
  const status = document.getElementById('sn-status');
  const btn = document.getElementById('sn-download');
  if (!modal) return;
  const outlineHint = 'Each part of the sermon with its scriptures and their words, then the prayer points — saved as a PDF in Downloads.';
  const writtenHint = 'Written on this Mac by Apple Intelligence: a title, a summary, and each part of the sermon in short points with its scriptures and their words — saved as a PDF in Downloads. A long sermon takes a few minutes.';
  sermonNotesWritten = false;
  status.textContent = sessionTranscriptParts.length ? outlineHint : 'Nothing captured yet — start listening first, then come back here.';
  btn.disabled = !sessionTranscriptParts.length;
  if (sessionTranscriptParts.length) {
    // Which kind of notes this machine makes, and why not the written kind when it can't.
    fetch(`${SERVER}/api/notes/capability`).then(r => r.json()).then(c => {
      sermonNotesWritten = !!c.written;
      status.textContent = c.written ? writtenHint : (c.reason ? `${outlineHint} ${c.reason}` : outlineHint);
    }).catch(kairoLogFailure('notes-capability-failed'));
  }
  modal.classList.remove('hidden');
  setTimeout(() => input.focus(), 0);
}
(function wireSermonNotesDialog() {
  const modal = document.getElementById('sermon-notes-modal');
  if (!modal) return;
  const input = document.getElementById('sn-name');
  const status = document.getElementById('sn-status');
  const btn = document.getElementById('sn-download');
  const close = () => { modal.classList.add('hidden'); btn.textContent = 'Download PDF'; };
  document.getElementById('close-sermon-notes')?.addEventListener('click', close);
  document.getElementById('sn-cancel')?.addEventListener('click', close);
  modal.querySelector('.modal-overlay')?.addEventListener('click', close);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') btn.click(); if (e.key === 'Escape') close(); });
  btn.addEventListener('click', async () => {
    btn.disabled = true; btn.textContent = 'Preparing…';
    status.textContent = sermonNotesWritten ? 'Writing the notes on this Mac — a long sermon takes a few minutes. Keep Kairo open…' : 'Building the notes — this takes a few seconds…';
    try {
      const out = await exportSession('notes', input.value.trim());
      status.textContent = `Saved to Downloads: ${out.file}`;
      setTimeout(close, 1400);
    } catch (err) {
      status.textContent = `Couldn't create the notes: ${err.message}`;
      btn.textContent = 'Download PDF';
    } finally {
      btn.disabled = false;
    }
  });
})();

// ── Elapsed timer ──────────────────────────────────────────────────────────
function updateElapsed() {
  if (!startTime) return;
  const s   = Math.floor((Date.now() - startTime) / 1000);
  const min = Math.floor(s / 60);
  const sec = s % 60;
  const str = `${min}:${sec.toString().padStart(2, '0')}`;
  if (elapsedTimeEl)   elapsedTimeEl.textContent   = str;
  if (elapsedMetricEl) elapsedMetricEl.textContent = str;
}

// ── Platform class ─────────────────────────────────────────────────────────
// Platform class is set on <html> by an inline script in index.html (before
// first paint). Mirror it onto <body> so existing `.platform-darwin .x` rules
// that were written against body keep matching.
if (document.documentElement.classList.contains('platform-darwin')) {
  document.body.classList.add('platform-darwin');
}

// ── Frameless-window dragging (JS-driven, not CSS app-region) ────────────
// See styles.css's comment on .top-bar-center for the history here: CSS
// `-webkit-app-region: drag` repeatedly caused the whole top bar to stop
// painting (a real WebKit/Chromium compositing bug), even after narrowing
// the region to a permanently-empty element. Driving the drag from Tauri's
// own startDragging() sidesteps the app-region/compositing path entirely —
// there's nothing left for that bug class to trigger on.
(function wireWindowDrag() {
  // The whole top bar moves the window except its controls. The empty part of
  // the centre column alone was too small once the tab pill filled it: at most
  // widths there was almost nothing to grab.
  const bar = document.querySelector('.top-bar');
  if (!bar) return;
  // Controls only. The mic label and the gaps inside the tab pill are not controls (the label has no click
  // of its own), so they drag too (owner, 2026-10-19: dragging on "No mic selected" did nothing).
  const INTERACTIVE = 'button, a, input, select, textarea, label, [role="button"], [contenteditable], .window-controls';
  bar.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return; // left-click only — matches native drag-region behavior
    if (e.target.closest(INTERACTIVE)) return;
    const win = window.__TAURI__?.window?.getCurrentWindow?.();
    win?.startDragging?.().catch(kairoLogFailure('window-drag-failed'));
  });
})();

// Windows / Linux window controls (macOS uses the system's traffic lights).
(function wireWindowControls() {
  const win = () => window.__TAURI__?.window?.getCurrentWindow?.();
  document.getElementById('minimize-btn')?.addEventListener('click', () => win()?.minimize?.().catch(kairoLogFailure('window-minimize-failed')));
  document.getElementById('maximize-btn')?.addEventListener('click', () => win()?.toggleMaximize?.().catch(kairoLogFailure('window-maximize-failed')));
  document.getElementById('close-btn')?.addEventListener('click', () => win()?.close?.().catch(kairoLogFailure('window-close-failed')));
  // Double-clicking the empty part of the bar maximises, as on every desktop.
  document.querySelector('.top-bar')?.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, a, input, select, textarea, label, [role="button"], .window-controls')) return;
    win()?.toggleMaximize?.().catch(kairoLogFailure('window-maximize-failed'));
  });
})();

// ── Boot ───────────────────────────────────────────────────────────────────
populateAudioDevices();
