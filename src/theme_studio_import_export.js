// ── Theme import / export ─────────────────────────────────────────────────
// .kairotheme is KAIRO's own real, distinct file type — a small envelope
// (format marker + version) wrapping a theme, rather than a bare .json blob
// with a naming convention pretending to be an extension. Bumping
// KAIROTHEME_FORMAT_VERSION only ever matters if the envelope shape itself
// changes; the theme payload inside can evolve without it.
const KAIROTHEME_FORMAT_VERSION = 1;

document.getElementById('export-look-btn')?.addEventListener('click', () => {
  if (!activeLook) return;
  const envelope = {
    kairoTheme: true,
    formatVersion: KAIROTHEME_FORMAT_VERSION,
    app: 'KAIRO',
    exportedAt: new Date().toISOString(),
    theme: activeLook,
  };
  const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (activeLook.name || 'kairo-theme').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() + '.kairotheme';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Theme exported', 'success');
});

// Adds one imported look to the list and selects it — shared by every import
// path below (.kairotheme, plain .json, and each theme pulled out of a
// .protheme bundle) so they all land the same way.
function addImportedLook(look, nameSuffix = ' (imported)') {
  look.id   = 'imported-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  look.name = (look.name || 'Imported theme') + nameSuffix;
  looks.push(look);
  return look;
}

function finishLookImport(look) {
  activeLook  = look;
  activeLayer = null; multiSelectedLayerIds.clear();
  resetThemeHistory(); // a freshly-imported theme has no undo history of its own to inherit
  saveLooks();
  renderLooksList(); renderLayersList(); renderThemeCanvasSizeSelect(); renderPreview(); renderProps();
}

// In-app replacement for window.confirm() — Tauri's webview doesn't
// reliably show native JS dialogs (confirm/alert just resolve instantly
// with no UI), which silently broke every delete confirmation that used to
// call confirm() directly. Same overlay-click-to-cancel convention as
// #add-confirm-modal / confirmProthemeSizeConversion below.
// The question on screen, put aside (answered No) when another is asked: one press never answers two.
let putAsideQuestion = null;
function confirmDialog(message, { title = 'Confirm', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
  putAsideQuestion?.();
  return new Promise(resolve => {
    const modal = document.getElementById('generic-confirm-modal');
    const confirmBtn = document.getElementById('gc-confirm');
    document.getElementById('gc-title').textContent = title;
    document.getElementById('gc-message').textContent = message;
    confirmBtn.textContent = confirmLabel;
    document.getElementById('gc-cancel').textContent = cancelLabel;
    confirmBtn.style.cssText = danger ? 'background:var(--red);' : '';
    modal.classList.remove('hidden');
    const close = (result) => { modal.classList.add('hidden'); cleanup(); resolve(result); };
    const onConfirm = () => close(true);
    const onCancel  = () => close(false);
    putAsideQuestion = onCancel;
    function cleanup() {
      putAsideQuestion = null;
      confirmBtn.removeEventListener('click', onConfirm);
      document.getElementById('gc-cancel').removeEventListener('click', onCancel);
      modal.querySelector('.modal-overlay').removeEventListener('click', onCancel);
    }
    confirmBtn.addEventListener('click', onConfirm);
    document.getElementById('gc-cancel').addEventListener('click', onCancel);
    modal.querySelector('.modal-overlay').addEventListener('click', onCancel);
  });
}

// In-app replacement for the native confirm() previously used to ask whether
// a .protheme bundle's non-default slide size should convert to 1920x1080 or
// stay as-is — same overlay-click-to-cancel convention as #add-confirm-modal.
function confirmProthemeSizeConversion(bundleName, sizes) {
  putAsideQuestion?.();
  return new Promise(resolve => {
    const modal = document.getElementById('protheme-size-modal');
    document.getElementById('pts-message').textContent =
      `"${bundleName}" includes slide size(s) other than the default 1920×1080 (${sizes}). Convert those to 1920×1080, or keep their original size?`;
    modal.classList.remove('hidden');
    const close = (result) => { modal.classList.add('hidden'); cleanup(); resolve(result); };
    const onConvert = () => close(true);
    const onKeep = () => close(false);
    putAsideQuestion = onKeep;
    const onOverlay = () => close(false);
    function cleanup() {
      putAsideQuestion = null;
      document.getElementById('pts-convert').removeEventListener('click', onConvert);
      document.getElementById('pts-keep-original').removeEventListener('click', onKeep);
      modal.querySelector('.modal-overlay').removeEventListener('click', onOverlay);
    }
    document.getElementById('pts-convert').addEventListener('click', onConvert);
    document.getElementById('pts-keep-original').addEventListener('click', onKeep);
    modal.querySelector('.modal-overlay').addEventListener('click', onOverlay);
  });
}

const importLookFile = document.getElementById('import-look-file');
document.getElementById('import-look-btn')?.addEventListener('click', () => importLookFile?.click());
// New stays in the header; Import and Export are used rarely, so they wait in this menu.
document.getElementById('theme-more-btn')?.addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  window.KairoService?.openContextMenu(r.right, r.bottom + 2, [[
    { label: 'Import theme', onClick: () => document.getElementById('import-look-btn')?.click() },
    { label: 'Export this theme', onClick: () => document.getElementById('export-look-btn')?.click() },
  ]]);
});
importLookFile?.addEventListener('change', async () => {
  const file = importLookFile.files?.[0];
  importLookFile.value = '';
  if (!file) return;
  const ext = file.name.toLowerCase().split('.').pop();

  // .protheme is a binary (zip + protobuf) ProPresenter theme bundle — needs
  // the server's zip/protobuf reader, so it's parsed there rather than here.
  // Base64-encoded over the same JSON transport /api/service/import already
  // uses for binary presentation files, rather than a one-off raw-body route.
  if (ext === 'protheme') {
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      const dataBase64 = btoa(bin);
      const res = await fetch(`${SERVER}/api/theme/import-protheme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataBase64 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(kairoErrorText(data, 'import failed'));
      if (!Array.isArray(data.themes) || !data.themes.length) throw new Error('no theme slides found');
      const bundleName = file.name.replace(/\.protheme$/i, '');

      // Layer positions are always rescaled into KAIRO's fixed 1920x1080
      // design space regardless of canvasSize (see boundsFromFields in
      // theme_import.js) — that part isn't optional, it's how every layer
      // renders correctly at all. canvasSize itself, though, is just the
      // Size-picker/preview-shape hint (see themeCanvasSize), and a slide
      // that wasn't authored at 1920x1080 gets a real, meaningful choice
      // there: preview it as its own original shape (useful if there's an
      // actual matching-shaped screen), or fold it into the plain 16:9
      // default like every built-in theme.
      const nonDefaultSizes = data.themes.some(t => t.canvasSize && (t.canvasSize.w !== 1920 || t.canvasSize.h !== 1080));
      if (nonDefaultSizes) {
        const sizes = [...new Set(data.themes
          .filter(t => t.canvasSize && (t.canvasSize.w !== 1920 || t.canvasSize.h !== 1080))
          .map(t => `${t.canvasSize.w}×${t.canvasSize.h}`))].join(', ');
        const convert = await confirmProthemeSizeConversion(bundleName, sizes);
        if (convert) data.themes.forEach(t => { t.canvasSize = { w: 1920, h: 1080 }; });
      }

      // Every slide from this one bundle shares a group so Theme Studio's
      // list browses them together (see collapsedThemeGroups) instead of as
      // unrelated flat entries — matches how the bundle itself is one named
      // theme containing several slides, not several independent themes.
      const groupId = 'ptheme-' + Date.now();
      let last = null;
      data.themes.forEach(look => {
        look.groupId = groupId;
        look.groupName = bundleName;
        last = addImportedLook(look, '');
      });
      finishLookImport(last);
      toast(`Imported ${data.themes.length} theme${data.themes.length > 1 ? 's' : ''} from "${bundleName}"` +
        (data.warnings?.length ? ' — some details are best-effort, see console' : ''), 'success');
      if (data.warnings?.length) console.warn('[Theme import]', data.warnings);
    } catch (err) {
      toast(`Could not import that ProPresenter theme: ${err.message}`, 'error');
    }
    return;
  }

  try {
    const parsed = JSON.parse(await file.text());
    // .kairotheme wraps the theme in an envelope; a bare .json (the old
    // export shape, still readable) IS the theme.
    const look = (parsed && parsed.kairoTheme && parsed.theme) ? parsed.theme : parsed;
    if (!look || !Array.isArray(look.layers)) throw new Error('not a theme file');
    finishLookImport(addImportedLook(look));
    toast('Theme imported', 'success');
  } catch {
    toast('Not a valid theme file', 'error');
  }
});


// New theme — lands straight into rename mode on its own row, since that's
// the only place a theme gets named now.
newLookBtn?.addEventListener('click', (e) => {
  // A new theme can also be a Monitor layout, and in Director mode a screen theme (a video
  // zone with the verse beside it): each a copy of its first starter to make your own from.
  if (window.KairoService?.openContextMenu) {
    const r = newLookBtn.getBoundingClientRect();
    window.KairoService.openContextMenu(r.left, r.bottom + 4, [[
      { label: 'New theme', onClick: () => createNewLook(false) },
      { label: 'New monitor theme', onClick: () => createNewLook('monitor') },
      ...(isDirectorOn() ? [{ label: 'New Director theme', onClick: () => createNewLook(true) }] : []),
    ]]);
    return;
  }
  createNewLook(false);
});
function createNewLook(screen) {
  const monitor = screen === 'monitor';
  const starter = monitor ? 'monitor-classic' : screen ? 'screen-split-left' : null;
  const base = deepClone((starter && DEFAULT_LOOKS.find(d => d.id === starter)) || DEFAULT_LOOKS[0]);
  base.id   = 'look-' + Date.now();
  base.name = monitor ? 'New Monitor Theme' : screen ? 'New Screen' : 'New Theme';
  if (!starter) { delete base.groupId; delete base.groupName; }   // a theme of its own, in none of Kairo's folders
  // A new theme's canvas starts transparent, with nothing behind the
  // content; Background picks a picture, a colour or a gradient for it.
  const canvasFill = screen ? null : base.layers.find(l => l.type === 'background' && !l.pos);
  if (canvasFill) {
    canvasFill.fillBefore = 'solid';
    Object.assign(canvasFill, { fill: 'transparent', color: '#000000', color2: '#1c1c30', angle: 160 });
    delete canvasFill.src; delete canvasFill.gradientStops; delete canvasFill.gradientGlows;
  }
  looks.push(base);
  activeLook  = base;
  activeLayer = null; multiSelectedLayerIds.clear();
  resetThemeHistory();
  saveLooks();
  // Its folder opens, so the new theme is there to be seen and named.
  collapsedThemeGroups.delete(base.groupId);
  renderLooksList();
  renderLayersList();
  renderThemeCanvasSizeSelect();
  renderPreview();
  renderProps();
  document.querySelector('.ts-theme-item.active')?.scrollIntoView({ block: 'nearest' });
  startRenamingLook(document.querySelector('.ts-theme-item.active .ts-theme-name'), base);
}
