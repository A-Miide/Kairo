// Import hub (#import-options-modal): lists every format Kairo reads and
// routes a picked or dropped file by its extension. With a cloud folder set up, a Cloud folder row
// opens Received (received.js). Content goes through
// KairoService.quickImportFile (playlist or Song Library), themes through
// Theme Studio's own importer (#import-look-file).
(function () {
  const modal = document.getElementById('import-options-modal');
  if (!modal) return;

  const KINDS = {
    kairo: ['kairo'],
    propresenter: ['pro', 'pro6', 'pro7', 'probundle', 'proplaylist'],
    // A schedule on its own, or a song library's two files picked together (easyworship.rs).
    easyworship: ['ewsx', 'ews', 'db', 'mb'],
    pptx: ['pptx'],
    docx: ['docx', 'doc'],
    pdf: ['pdf'],
    text: ['txt', 'md', 'rtf'],
    theme: ['protheme', 'kairotheme', 'json'],
  };
  const CONTENT_EXTS = [...KINDS.kairo, ...KINDS.propresenter, ...KINDS.easyworship, ...KINDS.pptx, ...KINDS.docx, ...KINDS.pdf, ...KINDS.text];
  const THEME_EXTS = ['protheme', 'kairotheme'];
  const extOf = (name) => (name.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';

  let destination = 'playlist';
  const status = document.getElementById('imp-status');
  const setStatus = (t) => {
    if (!status) return;
    status.textContent = t || '';
    if (t) status.parentElement.scrollTop = 0;   // it sits at the top, and the list below is longer than the window
  };

  const picker = document.createElement('input');
  picker.type = 'file';
  picker.style.display = 'none';
  document.body.appendChild(picker);
  let pickerKind = null;

  function open(opts = {}) {
    if (opts.destination) setDestination(opts.destination);
    setStatus(opts.status);
    window.KairoReceived?.summary?.();   // the Cloud folder row and its count
    modal.classList.remove('hidden');
  }
  function close() { modal.classList.add('hidden'); }

  // Where content goes is set by where the window was opened: the Songs tab's Add song (the Song Library) or a
  // playlist's Add content. The add step then asks which playlist, once.
  function setDestination(d) { destination = d === 'library' ? 'library' : 'playlist'; }

  function importTheme(file) {
    if (typeof looksModal !== 'undefined' && looksModal?.classList.contains('hidden') && typeof openThemeStudio === 'function') openThemeStudio();
    const input = document.getElementById('import-look-file');
    if (!input) return;
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  }

  // Several files picked or dropped at once: an EasyWorship library's two go in together
  // (Songs.db / Songs.DB first, the other as its companion); anything else, the first.
  // `to`: { destination, playlistId } for a file dropped on a playlist; otherwise this window's own.
  function routeAll(files, kind, to = {}) {
    const list = [...(files || [])];
    if (!list.length) return;
    const ew = list.filter(f => KINDS.easyworship.includes(extOf(f.name)));
    if (ew.length > 1 && ew.length === list.length) {
      const main = ew.find(f => /^songs\.db$/i.test(f.name)) || ew[0];
      close();
      window.KairoService?.quickImportFile?.(main, to.destination || destination, ew.filter(f => f !== main), to);
      return;
    }
    // Kairo decks go straight in. Every other file has questions to answer, so they come one at a time.
    const decks = list.filter(f => extOf(f.name) === 'kairo');
    if (decks.length > 1 && decks.length === list.length) { decks.reduce((before, f) => before.then(() => route(f, kind, to)), Promise.resolve()); return; }
    route(list[0], kind, to);
    if (list.length > 1) window.kairoProblem?.(`Only “${list[0].name}” is being imported. Import the other ${list.length === 2 ? 'file' : `${list.length - 1} files`} after it.`, 'import-one');
  }

  // `kind` is the row the operator picked; a .json is only a theme when it
  // came from the Theme row (plain-text .json content imports as slides).
  function route(file, kind, to = {}) {
    const ext = extOf(file.name);
    const isTheme = THEME_EXTS.includes(ext) || (ext === 'json' && kind === 'theme');
    if (isTheme) { close(); importTheme(file); return; }
    if (ext === 'kairo') { close(); return window.KairoService?.importKairoDeck?.(file, playlists.find(p => p.id === to.playlistId) || service); }
    if (CONTENT_EXTS.includes(ext) || ext === 'json') {
      close();
      window.KairoService?.quickImportFile?.(file, to.destination || destination, [], to);
      return;
    }
    setStatus(`Kairo can’t import .${ext || '?'} files. Pick one of the formats listed above.`);
  }

  function choose(kind) {
    pickerKind = kind;
    const exts = kind ? KINDS[kind] : [...CONTENT_EXTS, ...THEME_EXTS];
    picker.accept = exts.map(e => '.' + e).join(',');
    picker.multiple = kind === 'easyworship' || !kind;
    picker.value = '';
    picker.click();
  }
  picker.addEventListener('change', () => {
    const files = [...(picker.files || [])];
    picker.value = '';
    routeAll(files, pickerKind);
  });

  modal.querySelectorAll('.imp-row').forEach(row => row.addEventListener('click', () => {
    const kind = row.dataset.kind;
    if (kind === 'clipboard') { close(); window.KairoService?.quickImportClipboard?.(destination); return; }
    if (kind === 'received') { close(); window.KairoReceived?.open?.(); return; }
    choose(kind);
  }));

  const drop = document.getElementById('imp-drop');
  drop?.addEventListener('click', (e) => { e.preventDefault(); choose(null); });
  drop?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(null); } });
  const content = modal.querySelector('.modal-content');
  content?.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    drop?.classList.add('over');
  });
  content?.addEventListener('dragleave', (e) => { if (!content.contains(e.relatedTarget)) drop?.classList.remove('over'); });
  content?.addEventListener('drop', (e) => {
    e.preventDefault();
    drop?.classList.remove('over');
    routeAll(e.dataTransfer?.files, null);
  });

  document.getElementById('close-import-options')?.addEventListener('click', close);
  modal.querySelector('.modal-overlay')?.addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.classList.contains('hidden')) close(); });

  // Files dropped on a playlist: content and Kairo decks go into it, themes to Theme Studio. Answers whether any
  // could be imported, so other drop targets can take the rest (pictures, videos).
  function importFiles(files, to = {}) {
    const known = [...(files || [])].filter(f => [...CONTENT_EXTS, ...THEME_EXTS].includes(extOf(f.name)));
    if (!known.length) return false;
    routeAll(known, null, { destination: 'playlist', ...to });
    return true;
  }

  window.KairoImport = { open, close, importTheme, importFiles };
})();
