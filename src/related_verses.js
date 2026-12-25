// KAIRO — the line at the top of Possible Matches with verses on the same subject as the one on screen (server related.rs).
// Closed until the operator opens it, and never sent by itself: a click on a verse sends it.
(function (root) {
  'use strict';

  // Which verse the line is about. load(ref) answers with its related verses; draw({ ref, verses, open }) shows them, or nothing for
  // no verses. A new verse on screen closes the list. While `busy()` (the pointer or the keyboard is on the list), it stays as it
  // is, so a click never lands on a verse that has just taken another's place; `settle` catches up after.
  function follow({ load, draw, busy }) {
    let on = '', shown = { ref: '', verses: [], open: false };
    const put = (next) => { shown = next; draw(shown); };
    async function settle() {
      const ref = on;
      if (ref === shown.ref || (shown.open && busy())) return;
      const verses = ref ? await load(ref) : [];
      if (ref !== on || (shown.open && busy())) return;
      put({ ref, verses, open: false });
    }
    // Read again: the church may have changed its Bible since.
    async function reword() {
      const { ref } = shown;
      if (!ref) return;
      const verses = await load(ref);
      if (ref === shown.ref) put({ ...shown, verses });
    }
    return {
      settle, reword,
      screen(ref) { on = ref; return settle(); },
      toggle() { put({ ...shown, open: !shown.open }); return shown.open ? reword() : settle(); },
    };
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { follow }; return; }

  const box = document.getElementById('related-verses');
  const line = box.querySelector('.rel-toggle'), list = box.querySelector('.rel-list');
  const related = follow({
    async load(ref) {
      const [, book, chapter, verse] = ref.match(/^(.+) (\d+):(\d+)/) || [];
      if (!book) return [];
      try { return (await fetch(`${SERVER}/api/related?${new URLSearchParams({ book, chapter, verse })}`).then(kairoReply)).verses; }
      catch (err) { kairoLogFailure('related-verses')(err); return []; }
    },
    draw({ ref, verses, open }) {
      box.hidden = !verses.length;
      line.textContent = `Related to ${ref}`;
      line.setAttribute('aria-expanded', String(open));
      list.hidden = !open;
      list.replaceChildren(...verses.map((v) => {
        const row = document.createElement('button'), name = document.createElement('span'), words = document.createElement('span');
        const text = cleanVerseText(v.text || '');
        row.type = 'button'; row.className = 'lvc-child'; row.title = `Send ${v.reference}\n${text}`;
        name.className = 'rel-ref'; name.textContent = v.reference;
        words.className = 'lvc-child-text'; words.textContent = text;
        row.append(name, words);
        // As a card's Send does: in Director mode a click puts it on Preview, and a double-click straight on the screen.
        row.addEventListener('click', (e) => {
          const twice = e.detail > 1;
          if (twice && !window.KairoVideoDirector?.isShown?.()) return;
          showInViewer([v], 'direct', 1.0);
          sendVerseToServer(v, null, { direct: twice });
        });
        return row;
      }));
    },
    busy: () => box.matches(':hover') || !!box.querySelector(':focus-visible'),
  });
  line.addEventListener('click', related.toggle);
  box.addEventListener('pointerleave', related.settle);
  box.addEventListener('focusout', () => setTimeout(related.settle));
  // The Bible or its language was changed (Settings, or the toolbar's version).
  window.addEventListener('kairo:settings-result', ({ detail: { keys } }) => { if (keys.includes('translation') || keys.includes('bibleLanguage')) related.reword(); });
  root.KairoRelated = related;
})(typeof window !== 'undefined' ? window : globalThis);
