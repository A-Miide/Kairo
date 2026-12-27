// The order of the themes in Theme Studio, changed by dragging: a theme or a whole folder goes before or after another, and a
// theme goes into or out of a folder. A built-in stays in its folder (it is put back there when Kairo starts), and Monitor and
// Director themes keep to theirs, because the folder is what makes them one.
(function (root) {
  'use strict';
  const FIXED = ['grp-monitor', 'grp-screen'];

  // The list as it is shown: each folder once, where its first theme is, and each theme of its own.
  function blocksOf(looks) {
    const out = [], folders = new Map();
    for (const l of looks) {
      if (!l.groupId) { out.push({ folder: null, looks: [l] }); continue; }
      if (!folders.has(l.groupId)) { const b = { folder: l.groupId, name: l.groupName, looks: [] }; folders.set(l.groupId, b); out.push(b); }
      folders.get(l.groupId).looks.push(l);
    }
    return out;
  }
  const canLeave = (look, builtIn) => !look.groupId || (!builtIn(look) && !FIXED.includes(look.groupId));

  // `what` and `onto`: { theme: id } or { folder: id }. `where`: 'before', 'after', or 'into' (a folder, as its first theme).
  // Answers { looks, folder, name }: the new order, and the folder a dragged theme is now in. Null where it can't go.
  function move(looks, what, onto, where, builtIn = () => false) {
    const blocks = blocksOf(looks), holding = (id) => blocks.find(b => b.looks.some(l => l.id === id));
    if (what.folder) {
      const from = blocks.find(b => b.folder === what.folder), to = onto.folder ? blocks.find(b => b.folder === onto.folder) : holding(onto.theme);
      if (!from || !to || from === to || where === 'into') return null;
      blocks.splice(blocks.indexOf(from), 1);
      blocks.splice(blocks.indexOf(to) + (where === 'after' ? 1 : 0), 0, from);
      return { looks: blocks.flatMap(b => b.looks) };
    }
    const from = holding(what.theme), look = from && from.looks.find(l => l.id === what.theme);
    const to = onto.folder ? blocks.find(b => b.folder === onto.folder) : holding(onto.theme);
    if (!look || !to || what.theme === onto.theme) return null;
    const inside = !!to.folder && (!onto.folder || where === 'into'), folder = inside ? to.folder : null;
    if (folder !== from.folder && (!canLeave(look, builtIn) || FIXED.includes(folder))) return null;
    from.looks.splice(from.looks.indexOf(look), 1);
    if (inside) to.looks.splice(onto.folder ? 0 : to.looks.findIndex(l => l.id === onto.theme) + (where === 'after' ? 1 : 0), 0, look);
    else blocks.splice(blocks.indexOf(to) + (where === 'after' ? 1 : 0), 0, { folder: null, looks: [look] });
    return { looks: blocks.flatMap(b => b.looks), folder, name: inside ? to.name : null };
  }

  // ── In the list ──
  const MARKS = { before: 'ts-layer-drop-before', after: 'ts-layer-drop-after', into: 'ts-theme-drop-into' };
  let dragged = null;
  // A folder's row takes a theme in at its middle; one standing open, at its lower edge too, since its themes start there.
  function whereOn(row, onto, e, folded) {
    const r = row.getBoundingClientRect(), at = (e.clientY - r.top) / r.height;
    if (!onto.folder || dragged.folder) return at > 0.5 ? 'after' : 'before';
    return at < 0.3 ? 'before' : at > 0.7 && folded ? 'after' : 'into';
  }
  // Makes a row of the list one that can be dragged and dropped on. `opts`: { looks(), builtIn, folded, done(result, themeId) }.
  function wire(row, self, opts) {
    const unmark = () => row.classList.remove(...Object.values(MARKS));
    const plan = (e) => {
      if (!dragged) return null;
      const where = whereOn(row, self, e, opts.folded), result = move(opts.looks(), dragged, self, where, opts.builtIn);
      return result && { where, result };
    };
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      if (e.target.closest?.('input')) { e.preventDefault(); return; }
      dragged = self;
      row.classList.add('ts-layer-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', self.theme || self.folder);
    });
    row.addEventListener('dragend', () => { dragged = null; row.classList.remove('ts-layer-dragging'); });
    row.addEventListener('dragover', (e) => {
      const p = plan(e);
      unmark();
      if (!p) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      row.classList.add(MARKS[p.where]);
    });
    row.addEventListener('dragleave', unmark);
    row.addEventListener('drop', (e) => {
      const p = plan(e), what = dragged;
      unmark();
      if (!p) return;
      e.preventDefault();
      dragged = null;
      opts.done(p.result, what.theme);
    });
  }
  const api = { move, wire };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoThemeOrder = api;
})(typeof window !== 'undefined' ? window : globalThis);
