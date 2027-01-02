// KAIRO — more or less time for the part that is running, in the Order of service window: a line under the part with −5, +5 and the
// minutes to type, or the part's own Length box, which says the same thing the other way round. The new times show beside the rest
// before anything happens, then Apply. It is for this service only: the part keeps its usual length.
(function () {
  'use strict';
  const STEP = 5 * 60, MOST = 5 * 60 * 60, ONCE = 60 * 60;   // the server takes up to an hour at a time
  const mins = (sec) => `${Math.round(Math.abs(sec) / 60)} min`;

  // `w`, from the window: live() the running part or null, left() its seconds to go (null: unknown), row(id) its row or null, bar (where
  // it goes when the part has no row), preview(), apply(seconds, id) -> true when the server has it, done() after Apply.
  function mount(w) {
    const { el } = window.KairoUI;
    let extra = 0, part = null, busy = false, len = null;   // len: the running part's Length box; what it held is in its data-usual
    const soFar = () => Number(part?.extendedSec) || 0;
    // Never more off than it has left.
    const least = () => { const left = w.left(); return left > 0 ? -Math.floor(left / 60) * 60 : 0; };
    const set = (sec) => { extra = Math.max(least(), Math.min(MOST, Math.round(sec / 60) * 60)) || 0; };
    const button = (cls, text, label, fn) => { const b = el('button', cls, text); b.type = 'button'; if (label) b.setAttribute('aria-label', label); b.addEventListener('click', fn); return b; };
    const step = (by) => () => { set(extra + by); field.value = String(extra / 60); w.preview(); };   // also while the box is the one in use
    const less = button('oos-step', '−5', 'Five minutes less', step(-STEP)), more = button('oos-step', '+5', 'Five minutes more', step(STEP));
    const field = el('input', 'oos-add-min'), says = el('span', 'oos-add-says'), clash = el('span', 'oos-add-clash');
    field.type = 'number'; field.step = '1'; field.title = 'Minutes to add. Start with a minus to take time off';
    field.setAttribute('aria-label', 'Minutes to add today, or with a minus to take off');
    const go = button('modal-btn primary set-btn', 'Apply', '', async () => { if (await apply()) w.done(); });
    const box = el('div', 'oos-add');
    says.setAttribute('role', 'status'); clash.setAttribute('role', 'alert');
    const pick = el('div', 'oos-add-pick'), typedIn = el('label', 'oos-add-typed');
    typedIn.append(field, el('span', '', 'min'));
    pick.append(less, typedIn, more);
    box.append(el('span', 'oos-add-name', 'Add or remove time'), pick, says, go, clash);

    // Typing: the window draws the new times itself. What is in the box is left alone until it is left, then it says what it counts as.
    const typed = (input, toExtra) => {
      input.addEventListener('input', () => { if (input === field || input === len) set(input.value.trim() === '' ? 0 : toExtra(Number(input.value) * 60)); });
      input.addEventListener('blur', () => { if (input === field || input === len) w.preview(); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && extra && (input === field || input === len)) { e.preventDefault(); go.click(); } });
    };
    typed(field, (sec) => sec);
    const usual = () => (len ? Number(len.dataset.usual) * 60 : 0);
    // The Length box is the usual length again, for the part that had it.
    function letGo() {
      if (!len) return;
      len.value = len.dataset.usual;
      delete len.dataset.usual; len.removeAttribute('title');
      len = null;
    }
    function takeLength() {
      const box = w.row(part.id)?.querySelector('.svp-len');
      if (box === len || !box || !(Number(box.value) > 0)) return;
      len = box;
      len.dataset.usual = len.value;
      len.title = 'How long it runs today. Its usual length is kept';
      if (!len.dataset.today) { len.dataset.today = '1'; typed(len, (sec) => sec - usual() - soFar()); }
    }

    async function apply() {
      if (!extra) return true;
      if (busy) return false;
      busy = true;
      try {
        while (extra) {
          const some = Math.max(-ONCE, Math.min(ONCE, extra));
          const id = part.id;
          if (!(await w.apply(some, id)) || part?.id !== id) return false;   // the next part started meanwhile: what is left was not for it
          extra -= some;
        }
        return true;
      } finally { busy = false; if (box.isConnected) w.preview(); }
    }
    return {
      extra: () => extra,
      // All the time it has today over its usual length, in seconds, when its length is known.
      added: () => (len ? soFar() + extra : 0),
      apply,
      // What closing the window would lose, in words.
      pending: () => (!extra ? '' : extra > 0 ? `Add ${mins(extra)} to ${part.name}?` : `Take ${mins(extra)} off ${part.name}?`),
      // Put under the part that is running. True when that is another part than before: what was picked was for the old one.
      place() {
        const was = part?.id;
        part = w.live();
        const moved = part?.id !== was;
        if (moved) { extra = 0; letGo(); }
        if (len && !len.isConnected) len = null;   // another order of service was opened
        const host = part && (w.row(part.id) || w.bar());
        if (!host) { extra = 0; box.remove(); } else if (box.parentNode !== host) host.append(box);
        if (part) takeLength();
        const picked = extra;
        if (extra < 0 && !busy) set(extra);   // less is left than when it was picked
        if (extra !== picked) w.preview();
        return moved;
      },
      draw(hit) {
        if (!part) return;
        const now = w.live();
        if (now?.id === part.id) part = now;   // as the server has it now; another part is place()'s to take
        less.disabled = extra <= least();
        more.disabled = extra >= MOST;
        go.classList.toggle('off', !extra);   // nothing to apply: not there, its place kept
        const put = (input, sec) => { const v = String(Math.round(sec / 60)); if (input !== document.activeElement && input.value !== v) input.value = v; };
        put(field, extra);
        if (len) put(len, usual() + soFar() + extra);
        const all = soFar() + extra;
        const text = !all && !extra ? '' : len ? `${mins(usual() + all)} today, usually ${mins(usual())}` : extra ? `${extra > 0 ? 'Adds' : 'Takes off'} ${mins(extra)}` : `${mins(all)} ${all > 0 ? 'added' : 'taken off'} so far`;
        if (says.textContent !== text) says.textContent = text;
        if (clash.textContent !== hit) clash.textContent = hit;
      },
      show() { box.scrollIntoView({ block: 'center' }); field.focus(); field.select(); },
    };
  }
  window.KairoAddTime = { mount };
})();
