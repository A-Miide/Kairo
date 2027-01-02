'use strict';

// ── One rule for every editor: what is on a screen right now does not change until Save ──
// An editor tells this file when it changed something (`edited`) and whether that thing is on a screen now. If it is not,
// the change goes out at once, as it always did. If it is, the push is held, and the latest push for that thing replaces an
// older one, until the operator presses Save (`commit`). Leaving an editor with changes held asks once (`askToSave`): Save
// sends them; Not now drops the held push only (`onDone(false)` lets an editor undo the edit too, when nothing would send it
// later). Otherwise the edit was already saved to the slide, theme, screen or mood, so the screens show it the next time that
// thing goes up.
// Keys are 'scope:thing' (for example 'theme:abc'); a scope is one editor's, so each Save button asks about its own.
function createLiveEdit() {
  const held = new Map();
  const listeners = new Set();
  let depth = 0;
  const inScope = (key, scope) => scope == null || key === scope || key.startsWith(`${scope}:`);
  const changed = () => listeners.forEach(fn => fn());
  const take = (scope) => {
    const keys = [...held.keys()].filter(k => inScope(k, scope));
    const pushes = keys.map(k => held.get(k));
    keys.forEach(k => held.delete(k));
    return pushes;
  };
  return {
    // `onScreen`: the thing is showing on a screen now. Returns true when the push was held.
    edited(key, onScreen, push) {
      if (onScreen) { held.set(key, push); changed(); return true; }
      const was = held.delete(key);
      push();
      if (was) changed();
      return false;
    },
    has: (scope) => [...held.keys()].some(k => inScope(k, scope)),
    keys: (scope) => [...held.keys()].filter(k => inScope(k, scope)),
    // Sends what is held (all of it, or one scope's) to the screens. Returns how many pushes ran.
    commit(scope) {
      const pushes = take(scope);
      // One push failing must not leave the others unsent, or the Save button showing changes that are already gone.
      try {
        pushes.forEach(push => { try { push(); } catch (err) { console.warn('[KAIRO] A held change could not be sent:', err); } });
      } finally {
        if (pushes.length) changed();
      }
      return pushes.length;
    },
    discard(scope) {
      if (take(scope).length) changed();
    },
    // Moves a hold to a new key when the thing is renumbered (a slide moved in its deck): the change stays held and still lands
    // on the same slide. A push that names its old key needs `push` made for the new one. A hold already at `to` is replaced;
    // none at `from` does nothing.
    rekey(scope, from, to, push) {
      const f = `${scope}:${from}`, t = `${scope}:${to}`;
      if (f === t || !held.has(f)) return false;
      held.set(t, push || held.get(f));
      held.delete(f);
      changed();
      return true;
    },
    // Forgets the held pushes in a scope whose thing is no longer on a screen (`stillUp(key)` false): it shows its new version
    // the next time it is sent, so there is nothing left to save.
    drop(scope, stillUp) {
      const gone = [...held.keys()].filter(k => inScope(k, scope) && !stillUp(k));
      gone.forEach(k => held.delete(k));
      if (gone.length) changed();
    },
    // While `fn` runs, `holding()` is true: the senders that an edit calls on its way (the screens' own push functions) check
    // it and do nothing, so the edit is saved and drawn in the editor but not sent.
    run(fn) {
      depth++;
      try { return fn(); } finally { depth--; }
    },
    holding: () => depth > 0,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

if (typeof module !== 'undefined') module.exports = { createLiveEdit };

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const LE = createLiveEdit();
  window.KairoLiveEdit = LE;
  const asking = new Set();

  // The Save button an editor puts in its header row. Edits are saved as they are made, so it is there only while one is held
  // back from the screens.
  LE.saveButton = function (scope, cls) {
    const btn = KairoUI.el('button', `modal-btn primary set-btn live-save ${cls || ''}`.trim(), 'Save');
    btn.type = 'button';
    btn.title = 'Show the changes on the screens';
    // A window redraws its buttons: one that has left the page stops listening.
    let drawn = false;
    const sync = () => { if (drawn && !btn.isConnected) { off(); return; } btn.hidden = !LE.has(scope); };
    const off = LE.onChange(sync);
    sync();
    drawn = true;
    // What is still being typed or has just been moved goes up too.
    btn.addEventListener('click', () => { window.kairoFinishEdits?.(); LE.commit(scope); });
    return btn;
  };

  // Asked when an editor is left with changes held. Returns false (nothing asked) when nothing is held. `dismiss`: what
  // closing the question without an answer means: 'notnow' (leaving anyway) or 'stay' (the editor is still open).
  LE.askToSave = function (anchor, scope, { onDone, dismiss = 'notnow' } = {}) {
    if (!LE.has(scope) || !anchor || !window.KairoUI?.popover) return false;
    if (asking.has(scope)) return true;
    asking.add(scope);
    let answered = false;
    const answer = (save) => { answered = true; if (save) LE.commit(scope); else LE.discard(scope); if (onDone) onDone(save); };
    const box = KairoUI.el('div', 'ts-update-prompt');
    const save = KairoUI.el('button', 'modal-btn primary set-btn', 'Save');
    save.type = 'button';
    const later = KairoUI.el('button', 'modal-btn secondary set-btn', 'Not now');
    later.type = 'button';
    const actions = KairoUI.el('div', 'ts-update-actions');
    actions.append(later, save);
    box.append(KairoUI.el('div', 'ts-update-title', 'Save changes to the screens?'), actions);
    const pop = KairoUI.popover(anchor, box, {
      label: 'Save changes to the screens', width: 280,
      onClose: () => { asking.delete(scope); if (!answered && dismiss === 'notnow') answer(false); },
    });
    save.addEventListener('click', () => { answer(true); pop.close(); });
    later.addEventListener('click', () => { answer(false); pop.close(); });
    save.focus();
    return true;
  };
}
