// Words highlighted on a slide stay highlighted while the panel beside it is used. Using the panel saves the words (the box is
// drawn again with each change), so where the highlight was is kept: it is painted while a list or a number field is open, and
// the typing goes on from it afterwards.
const tsHeldWords = (() => {
  const PANEL = '#ts-props-col, .ts-font-picker-panel, .ts-shape-picker-panel, .kcp';
  let held = null;       // { layerId, start, end }: the highlight, in letters of the box
  let pressed = false;   // the mouse is in the panel: a box losing the caret now loses it to the panel
  const inPanel = (node) => node instanceof Element && !!node.closest(PANEL);
  const popupOpen = () => !!document.querySelector('.ts-font-picker-panel, .ts-shape-picker-panel, .kcp');
  const boxOf = (id) => tsStageEl()?.querySelector(`[data-layer-id="${CSS.escape(id)}"]`);

  // A place in a box as a count of its letters (a line break is one), and back.
  function steps(div) {
    const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT), out = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeType === Node.TEXT_NODE || n.tagName === 'BR') out.push(n);
    return out;
  }
  const sizeOf = (n) => (n.nodeType === Node.TEXT_NODE ? n.length : 1);
  function count(div, node, offset) {
    const upTo = document.createRange();
    upTo.setStart(div, 0); upTo.setEnd(node, offset);
    return steps(upTo.cloneContents()).reduce((sum, n) => sum + sizeOf(n), 0);
  }
  function rangeIn(div, { start, end }) {
    const all = steps(div), range = document.createRange();
    if (!all.length) return null;
    const place = (at) => {
      for (const n of all) {
        if (n.nodeType === Node.TEXT_NODE && at <= n.length) return [n, at];
        at -= sizeOf(n);
      }
      const last = all[all.length - 1];
      return last.nodeType === Node.TEXT_NODE ? [last, last.length] : [div, div.childNodes.length];
    };
    range.setStart(...place(start)); range.setEnd(...place(end));
    return range;
  }

  function paint() {
    if (!window.CSS?.highlights) return;
    ['kairo-held', 'kairo-held-dark'].forEach(name => CSS.highlights.delete(name));
    const div = held && boxOf(held.layerId), range = div && rangeIn(div, held);
    if (!range || range.collapsed) return;
    // Filled light for light words and dark for dark ones, as a highlight is (app_shell.js).
    const [r, g, b] = getComputedStyle(div).color.match(/[\d.]+/g).map(Number);
    CSS.highlights.set(0.299 * r + 0.587 * g + 0.114 * b > 140 ? 'kairo-held' : 'kairo-held-dark', new Highlight(range));
  }
  function drop() { if (held) { held = null; paint(); } }

  // The box is about to be saved: whether the panel is what took the caret, and then where the highlight was.
  function keep(div, layer) {
    if (!pressed) return false;
    const at = spot(div);
    if (at) held = { layerId: layer.id, ...at };
    return true;
  }
  // Where the caret or highlight is in a box, in its letters.
  function spot(div) {
    const sel = window.getSelection(), r = sel.rangeCount ? sel.getRangeAt(0) : null;
    return r && div.contains(r.startContainer) && div.contains(r.endContainer) ? { start: count(div, r.startContainer, r.startOffset), end: count(div, r.endContainer, r.endOffset) } : null;
  }
  // Back to typing, once nothing in the panel is still in use.
  function resume(done) {
    if (!held || tsActiveEdit || !activeLook) return;
    const at = document.activeElement;
    if (popupOpen() || (!done && inPanel(at) && at.matches('select, textarea, input:not([type="checkbox"])'))) return;
    const { layerId } = held, layer = activeLook.layers.find(l => l.id === layerId), div = layer && boxOf(layerId);
    const typed = layer && layer.type === 'text' && (layer.binding === 'custom' || (layer.binding === 'verse' && tsMode === 'item') || tsPartTyped(layer));
    const range = div && typed && activeLayer === layer ? rangeIn(div, held) : null;
    drop();
    if (range) beginInlineTextEdit(div, layer, { range });
  }

  document.addEventListener('mousedown', (e) => { pressed = inPanel(e.target); if (!pressed) drop(); }, true);
  // A list or a tick can change without taking the caret first (Safari's engine): the words are saved before the change is made.
  ['click', 'input', 'change'].forEach(type => document.addEventListener(type, (e) => {
    if (!inPanel(e.target)) return;
    if (tsActiveEdit) { pressed = true; tsActiveEdit.commit(); }
    const done = type === 'change' && e.target.matches('select');
    if (type !== 'input') setTimeout(() => resume(done), 0);
  }, true));
  document.addEventListener('focusout', (e) => { if (held && inPanel(e.target)) setTimeout(() => { if (document.activeElement === document.body) resume(); }, 0); });
  return { keep, paint, spot, rangeIn };
})();
