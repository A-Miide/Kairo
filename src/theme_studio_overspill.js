// KAIRO — a slide with more words than its box holds. In the slide editor a bar says so, and one press moves the words that
// don't fit to a new slide straight after, in the same design (more than one when there is that much).
'use strict';

// The box that holds the slide's own words, or null: the theme's, or an imported slide's main one. A sermon slide lays its
// words out itself.
function overspillBox() {
  if (tsMode !== 'item' || !tsItemCtx || tsDrag) return null;
  const { item, slideIndex } = tsItemCtx;
  if (!['slides', 'song'].includes(item.type) || (item.type === 'slides' && (!item.blocks[slideIndex] || item.blocks[slideIndex].gen || item.blocks[slideIndex].image))) return null;
  const layers = (activeLook?.layers || []).filter(l => l.visible !== false);
  const layer = layers.find(l => l.type === 'text' && l.binding === 'verse') || window.KairoPPBoxes?.mainBox(layers);
  if (!layer?.pos || layer.scroll?.enabled) return null;
  const stage = tsStageEl(), el = stage?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  return el && stage.clientHeight > 20 && stage.clientWidth > 40 ? { item, slideIndex, layer, stage, el } : null;
}
// Answers whether some words fit the box at the size that was set, from a copy of it that is never seen.
function overspillGauge({ item, layer, stage, el }, measure) {
  const room = stage.clientHeight * (layer.pos.h > 0 ? layer.pos.h : TS_DESIGN_H - layer.pos.y) / TS_DESIGN_H;
  const probe = el.cloneNode(false), song = item.type === 'song';
  probe.removeAttribute('contenteditable');
  Object.assign(probe.style, { height: 'auto', maxHeight: 'none', minHeight: '0', visibility: 'hidden', transform: 'none', animation: 'none', whiteSpace: 'pre-line' });
  stage.appendChild(probe);
  try {
    return measure((words) => {
      probe.style.fontSize = `${parseFloat(el.dataset.baseSize) || parseFloat(el.style.fontSize)}px`;
      probe.textContent = words;
      if (song) { probe.dataset.songLines = '1'; fitSongLines(probe, stage.clientHeight / TS_DESIGN_H); }
      return probe.scrollHeight <= room * 1.02 + 1;
    });
  } finally { probe.remove(); }
}
const overspillPieces = (box, words) => KairoNumbered.split(activeLook, words, {}, box.item.type === 'song') || overspillGauge(box, (fits) => (fits(words) ? [words] : window.KairoSlideFit.splitToFit(words, fits, box.item.type === 'song')));

// Called after the canvas is drawn, and as its words are typed.
function checkOverspill() {
  const host = document.querySelector('.ts-tool-float')?.parentElement, box = overspillBox();
  const words = box && (box.el.isContentEditable && !KairoNumbered.used(activeLook) ? box.el.innerText : window.KairoService.slidesFor(box.item)[box.slideIndex]?.text || '').trim();
  const over = !!words && overspillPieces(box, words).length > 1;
  let bar = host?.querySelector('.ts-overspill');
  if (!over) { bar?.remove(); return; }
  if (bar) return;
  bar = document.createElement('div');
  bar.className = 'ts-apply-all ts-overspill';
  bar.setAttribute('role', 'status');
  const go = Object.assign(document.createElement('button'), { type: 'button', className: 'modal-btn primary', textContent: 'Move the rest to a new slide' });
  go.addEventListener('click', splitOverspill);
  bar.append(Object.assign(document.createElement('span'), { textContent: 'Too many words for this slide.' }), go);
  host.appendChild(bar);
}
function splitOverspill() {
  tsCommitActiveEdit(null);
  const box = overspillBox();
  const slide = box && window.KairoService.slidesFor(box.item)[box.slideIndex];
  const pieces = slide ? overspillPieces(box, (slide.text || '').trim()) : [];
  if (pieces.length < 2) return;
  settleItemEdits();
  recordItemChange();
  window.KairoService.splitSlideInto(box.item, box.slideIndex, slide, pieces);
}
