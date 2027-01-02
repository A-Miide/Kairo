// ── How closely the canvas is looked at ───────────────────────────────────
// As in image editors: ⌘+ and ⌘− step in and out, ⌘0 fits the canvas again, Alt with the wheel (or a pinch) zooms on the
// pointer, the wheel moves about once zoomed, and Space held turns the pointer into a hand. Only the view changes, never the
// design. The corner of the canvas area says how close it is; a click there fits it again.
const TS_ZOOMS = [0.05, 0.0667, 0.0833, 0.125, 0.1667, 0.25, 0.3333, 0.5, 0.6667, 1, 2, 3, 4];
const tsView = { zoom: 0, x: 0, y: 0 };   // zoom: screen pixels to one of the canvas's; 0 fits it. x, y: how far it has been moved
let tsSpaceHeld = false;

// Called by fitPreviewStage with the size that fits: the size to draw at.
function tsViewSize(fitW, fitH, w) {
  if (!tsView.zoom) { tsView.x = tsView.y = 0; return [fitW, fitH]; }
  return [w * tsView.zoom, w * tsView.zoom * fitH / fitW];
}
function tsPlaceView(stage) {
  // Some of the canvas always stays in sight.
  const wrap = stage.parentElement, far = (size, room) => Math.max(0, (size + room) / 2 - 60);
  const maxX = far(stage.offsetWidth, wrap.clientWidth), maxY = far(stage.offsetHeight, wrap.clientHeight);
  tsView.x = Math.max(-maxX, Math.min(maxX, tsView.x));
  tsView.y = Math.max(-maxY, Math.min(maxY, tsView.y));
  stage.style.left = Math.round(tsView.x) + 'px';
  stage.style.top = Math.round(tsView.y) + 'px';
  const shown = document.getElementById('ts-zoom');
  if (shown) shown.textContent = Math.round(stage.offsetWidth / themeCanvasSize(activeLook).w * 100) + '%';
}
function tsZoomNow() { return tsStageEl().offsetWidth / themeCanvasSize(activeLook).w; }
// Zooms with the point under (cx, cy) staying there; without one, about the middle of the area.
function tsZoomTo(zoom, cx, cy) {
  const stage = tsStageEl(), typing = tsPauseTyping();
  const area = stage.parentElement.getBoundingClientRect(), was = stage.getBoundingClientRect();
  const x = cx ?? area.left + area.width / 2, y = cy ?? area.top + area.height / 2;
  const fx = (x - was.left) / was.width, fy = (y - was.top) / was.height;
  tsView.zoom = zoom && Math.max(TS_ZOOMS[0], Math.min(TS_ZOOMS[TS_ZOOMS.length - 1], zoom));
  renderPreview();
  if (zoom) {
    const now = tsStageEl().getBoundingClientRect();
    tsView.x += x - (now.left + fx * now.width);
    tsView.y += y - (now.top + fy * now.height);
    tsPlaceView(tsStageEl());
    tsPaintBleed(); tsPaintRulers();
  }
  typing();
}
function tsZoomStep(dir) {
  const now = tsZoomNow(), next = dir > 0 ? TS_ZOOMS.find(z => z > now * 1.01) : [...TS_ZOOMS].reverse().find(z => z < now * 0.99);
  if (next) tsZoomTo(next);
}
function tsPanBy(dx, dy) {
  tsView.x += dx; tsView.y += dy;
  tsPlaceView(tsStageEl());
  tsPaintBleed(); tsPaintRulers();
}
// A new slide or theme opens fitted.
function tsResetView() { tsView.zoom = 0; }

{
  const wrap = document.querySelector('.ts-preview-wrap');
  const open = () => !!activeLook && !looksModal?.classList.contains('hidden');
  const inField = (t) => !!t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
  document.getElementById('ts-zoom')?.addEventListener('click', () => tsZoomTo(0));

  document.addEventListener('keydown', (e) => {
    if (!open()) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && ['=', '+', '-', '_', '0'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === '0') tsZoomTo(0); else tsZoomStep(e.key === '=' || e.key === '+' ? 1 : -1);
      return;
    }
    // ⌘S: what the Save button does, in the middle of typing too.
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault(); e.stopPropagation();
      tsFinishEdits();
      window.KairoLiveEdit.commit(tsMode === 'item' ? 'slide' : 'theme');
      return;
    }
    if (e.code !== 'Space' || mod || inField(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    tsSpaceHeld = true;
    wrap.classList.add('ts-hand');
  }, true);
  const letGo = () => { tsSpaceHeld = false; wrap?.classList.remove('ts-hand'); };
  document.addEventListener('keyup', (e) => { if (e.code === 'Space' && tsSpaceHeld) { e.preventDefault(); letGo(); } }, true);
  window.addEventListener('blur', letGo);

  // The hand: ahead of every other press on the canvas. The middle button is always the hand.
  wrap?.addEventListener('mousedown', (e) => {
    if (!activeLook || !((tsSpaceHeld && e.button === 0) || e.button === 1)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (!tsView.zoom) { tsView.zoom = tsZoomNow(); tsView.x = tsView.y = 0; }
    let at = [e.clientX, e.clientY];
    wrap.classList.add('ts-hand-down');
    const move = (ev) => { tsPanBy(ev.clientX - at[0], ev.clientY - at[1]); at = [ev.clientX, ev.clientY]; };
    const up = () => { wrap.classList.remove('ts-hand-down'); document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }, true);

  // Drawn once a frame, however fast the wheel turns.
  let turn = null;
  wrap?.addEventListener('wheel', (e) => {
    if (!activeLook || tsDrag) return;
    const zooms = e.altKey || e.ctrlKey;   // a pinch arrives as a wheel with Ctrl
    if (!zooms && !tsView.zoom) return;
    e.preventDefault();
    if (!turn) {
      turn = { by: 0, dx: 0, dy: 0 };
      requestAnimationFrame(() => {
        const t = turn; turn = null;
        if (t.by) tsZoomTo(tsZoomNow() * Math.exp(-t.by * 0.005), t.x, t.y);
        if (t.dx || t.dy) tsPanBy(-t.dx, -t.dy);
      });
    }
    if (zooms) { turn.by += Math.max(-80, Math.min(80, e.deltaY || e.deltaX)); turn.x = e.clientX; turn.y = e.clientY; }
    else { turn.dx += e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX; turn.dy += e.shiftKey && !e.deltaX ? 0 : e.deltaY; }
  }, { passive: false });
}
