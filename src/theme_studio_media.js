// ── Image layers ──────────────────────────────────────────────────────────
// Images are stored inline as data URLs so a theme stays a single portable
// JSON file (export/import carries the artwork with it). Source files are
// downscaled to at most IMG_MAX_W so a 4000px photo can't blow past the
// settings-storage budget. PNG/WebP keep their alpha; everything else is
// re-encoded as JPEG, which is far smaller for photographs.
const IMG_MAX_W = 1920;

// The native file dialog behind "Add Image" (ts-image-file) is
// accept="image/*", but that's a hint, not an enforced filter — the
// operator can and does pick an actual video file through "All Files".
// Worse than the frozen-background bug this session already fixed
// (display.html rendering a real video src as a static background-image):
// here the file went through loadImageFile below, which decodes via
// `new Image()` — and WebKit (Tauri's renderer on macOS) will silently
// decode SOME video containers (.mov especially) as their first frame
// instead of firing img.onerror like a real image-only engine would. The
// canvas step then re-encodes just that one frame as a JPEG and the layer
// is saved as a genuinely still image — no error anywhere, no video data
// left to ever play. Real incident: a segment's "video" background turned
// out to be exactly this — a JPEG snapshot of frame 1. Checking file.type
// (the OS-reported MIME type, reliable even though accept="image/*" isn't
// enforced) BEFORE ever touching the image-decode path avoids this
// entirely, by routing an actual video file to loadVideoFile instead.
function isVideoFile(file) {
  if (file.type) return file.type.startsWith('video/');
  return /\.(mp4|webm|mov|m4v|ogv)$/i.test(file.name || '');
}

// Stores the file's own bytes untouched (no canvas re-encode — a canvas
// can only ever capture one still frame, which is exactly the bug this
// exists to avoid) as a data: URI, so isVideoLayerSrc (display.html/
// service.js/app.js's canvas) recognizes it and renders a real <video>
// element instead of a background-image div. Dimensions come from loading
// it into an offscreen <video> just long enough to read
// videoWidth/videoHeight — same reason loadImageFile captures w/h, so
// corner-drag resize has a real aspect ratio to lock onto.
// Unlike loadImageFile (downscaled to IMG_MAX_W below), a video can't be
// shrunk client-side without a real re-encode — so this caps raw file size
// instead. Without a cap, the base64 data: URI lands straight in `looks`
// and can push localStorage past quota on the next saveLooks() (see its
// own comment), silently breaking every future theme edit for the session.
const VIDEO_MAX_MB = 20;
function loadVideoFile(file) {
  return new Promise((resolve, reject) => {
    if (file.size > VIDEO_MAX_MB * 1024 * 1024) {
      reject(new Error(`Video too large (max ${VIDEO_MAX_MB}MB) — use a shorter clip or the Media Bin instead`));
      return;
    }
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read failed'));
    fr.onload = () => {
      const src = fr.result;
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.onerror = () => resolve({ src, w: 0, h: 0 }); // still usable without a known aspect ratio
      v.onloadedmetadata = () => resolve({ src, w: v.videoWidth || 0, h: v.videoHeight || 0 });
      v.src = src;
    };
    fr.readAsDataURL(file);
  });
}

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read failed'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('decode failed'));
      img.onload = () => {
        const scale = Math.min(1, IMG_MAX_W / img.naturalWidth);
        const w = Math.max(1, Math.round(img.naturalWidth  * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        const keepAlpha = /png|webp|gif|svg/i.test(file.type);
        resolve({
          src: keepAlpha ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.86),
          w, h,
        });
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

// Same decode/downscale/re-encode as loadImageFile, just sourced from a URL
// (the Media tab's library, e.g. /api/media/bin/file/xxx.jpg) instead of a
// freshly-picked File — used by the media-card "Add to Slide" context menu
// item. Re-encoding to a data URI (rather than storing item.url directly)
// keeps this consistent with every other image source in the app: the
// layer survives the source file later being renamed/moved/deleted from its
// smart folder or the bin, same as a picked file already does.
function loadImageFromUrl(url) {
  return fetch(url).then(r => {
    if (!r.ok) throw new Error('fetch failed');
    return r.blob();
  }).then(blob => new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('decode failed')); };
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const scale = Math.min(1, IMG_MAX_W / img.naturalWidth);
      const w = Math.max(1, Math.round(img.naturalWidth  * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      const keepAlpha = /png|webp|gif|svg/i.test(blob.type);
      resolve({ src: keepAlpha ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.86), w, h });
    };
    img.src = objectUrl;
  }));
}

// Pushes a new image layer sourced from a media-library URL onto whatever
// activeLook currently is — identical to the Add Image button above (theme
// mode: the open theme; item mode: the current slide), just sourced from
// the media library instead of a file picker. No tsMode branching needed:
// up() already dispatches the right autosave for whichever mode is active,
// same as every other layer mutation in this file.
async function addMediaToCurrentSlide(url, nameHint) {
  if (!activeLook) return false;
  try {
    const { src, w, h } = await loadImageFromUrl(url);
    // True original pixel size whenever it actually fits the canvas — only
    // scale down if it wouldn't (a photo bigger than the whole 1920x1080
    // design canvas), never just because it's bigger than some arbitrary
    // "half the canvas" box. The ,1 cap still means never scaling UP past
    // 100% for a small image.
    const fit = Math.min(TS_DESIGN_W / w, TS_DESIGN_H / h, 1);
    const pw = Math.round(w * fit), ph = Math.round(h * fit);
    const layer = {
      id: 'image-' + Date.now(), type: 'image', name: (nameHint || 'Image').replace(/\.[^.]+$/, '').slice(0, 24),
      visible: true, src, fit: 'contain', opacity: 100, radius: 0,
      // The image's real aspect ratio (w/h already downscaled together by
      // loadImageFromUrl if huge, so the RATIO is still the true one even
      // though absolute pixels may be capped) — nothing on the layer used
      // to remember this after the initial box size, so a corner-drag
      // resize had nothing to lock onto and let the box's aspect drift
      // away from the image's own, which is what made a contain-fit image
      // look like it was zooming while being resized (see tsDragMove).
      naturalW: w, naturalH: h,
      pos: { x: Math.round((TS_DESIGN_W - pw) / 2), y: Math.round((TS_DESIGN_H - ph) / 2), w: pw, h: ph },
    };
    activeLook.layers.push(layer);
    activeLayer = layer;
    up();
    renderProps();
    return true;
  } catch {
    toast('Could not load that image', 'error');
    return false;
  }
}

// "Library" button — a lightweight thumbnail picker over the Media tab's
// bin + smart folders, so an operator can add one of their own church media
// files as a layer without leaving Theme Studio / Full-scale edit (the
// Media tab is a separate top-level view — switching to it would close this
// editor first, per showCenterView's "close it out rather than leaving it
// showing underneath" — so browsing has to happen from in here instead).
async function fetchAllMediaItems() {
  // A listing that fails is retried and reported by problems.js (load-media); the picker shows what did load.
  const items = [];
  try {
    const bin = await fetch('/api/media/bin').then(r => r.json());
    (bin.items || []).forEach(it => items.push(it));
  } catch {}
  try {
    const foldersRes = await fetch('/api/media/folders').then(r => r.json());
    for (const folder of (foldersRes.folders || [])) {
      try {
        const res = await fetch(`/api/media/folders/${folder.id}/items`).then(r => r.json());
        (res.items || []).forEach(it => items.push(it));
      } catch {}
    }
  } catch {}
  return items;
}

let mediaLibPickerEl = null;
function closeMediaLibraryPicker() { mediaLibPickerEl?.remove(); mediaLibPickerEl = null; }

async function openMediaLibraryPicker() {
  closeMediaLibraryPicker();
  const overlay = document.createElement('div');
  overlay.className = 'ts-media-picker-overlay';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeMediaLibraryPicker(); });

  const panel = document.createElement('div');
  panel.className = 'ts-media-picker-panel';
  const header = document.createElement('div');
  header.className = 'ts-media-picker-header';
  header.innerHTML = '<span>Add from Media Library</span>';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'modal-close-btn';
  closeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><span>Close</span>';
  closeBtn.addEventListener('click', closeMediaLibraryPicker);
  header.appendChild(closeBtn);
  panel.appendChild(header);

  const grid = document.createElement('div');
  grid.className = 'ts-media-picker-grid';
  grid.innerHTML = '<div class="svc-empty">Loading…</div>';
  panel.appendChild(grid);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  mediaLibPickerEl = overlay;

  const items = (await fetchAllMediaItems()).filter(it => it.kind === 'image');
  grid.innerHTML = '';
  if (!items.length) {
    grid.innerHTML = '<div class="svc-empty">No images in your Media Library yet.</div>';
    return;
  }
  items.forEach(item => {
    const card = document.createElement('button');
    card.className = 'media-card';
    const img = document.createElement('img');
    img.src = item.url + (item.url.includes('?') ? '&' : '?') + 'w=640';   // a card shows the server's small copy, not the original
    card.appendChild(img);
    const label = document.createElement('div');
    label.className = 'media-card-label';
    label.textContent = item.name;
    card.appendChild(label);
    card.addEventListener('click', async () => {
      card.disabled = true;
      const ok = await addMediaToCurrentSlide(item.url, item.name);
      if (ok) closeMediaLibraryPicker(); else card.disabled = false;
    });
    grid.appendChild(card);
  });
}

document.getElementById('ts-add-media-lib-btn')?.addEventListener('click', () => {
  if (!activeLook) return;
  openMediaLibraryPicker();
});

const tsImageFile = document.getElementById('ts-image-file');
// Image ▾ — a picture from the computer or the Media Library. (A slideshow is
// slides — a countdown's "+ Add Slide" — each fully editable.)
document.getElementById('ts-add-videozone-btn')?.addEventListener('click', () => addVideoZone());
document.getElementById('ts-add-contentzone-btn')?.addEventListener('click', () => addContentZone());
document.getElementById('ts-add-slidezone-btn')?.addEventListener('click', () => addZone('slidezone'));
document.getElementById('ts-add-mediazone-btn')?.addEventListener('click', () => addZone('mediazone'));
document.getElementById('ts-add-timerzone-btn')?.addEventListener('click', () => addZone('timerzone'));
document.getElementById('ts-add-qr-btn')?.addEventListener('click', () => openQrDialog());
document.getElementById('ts-add-image-btn')?.addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  window.KairoService.openContextMenu(r.left, r.bottom + 4, [[
    { label: 'From your computer…', onClick: () => tsImageFile?.click() },
    { label: 'From your Media Library…', onClick: () => document.getElementById('ts-add-media-lib-btn')?.click() },
  ]]);
});
tsImageFile?.addEventListener('change', async () => {
  const file = tsImageFile.files?.[0];
  tsImageFile.value = '';
  if (!file || !activeLook) return;
  const isVideo = isVideoFile(file);
  try {
    const { src, w, h } = isVideo ? await loadVideoFile(file) : await loadImageFile(file);
    // True original pixel size whenever it fits the canvas at all — same
    // reasoning as addMediaToCurrentSlide. A video with unknown dimensions
    // (loadVideoFile's onerror fallback) still gets a sensible default box
    // instead of a divide-by-zero.
    const fit = (w && h) ? Math.min(TS_DESIGN_W / w, TS_DESIGN_H / h, 1) : 1;
    const pw = (w && h) ? Math.round(w * fit) : Math.round(TS_DESIGN_W * 0.5);
    const ph = (w && h) ? Math.round(h * fit) : Math.round(TS_DESIGN_H * 0.5);
    const layer = {
      id: 'image-' + Date.now(), type: 'image', name: file.name.replace(/\.[^.]+$/, '').slice(0, 24) || (isVideo ? 'Video' : 'Image'),
      visible: true, src, fit: 'contain', opacity: 100, radius: 0,
      // See the matching comment in addMediaToCurrentSlide — same reason.
      naturalW: w, naturalH: h,
      pos: { x: Math.round((TS_DESIGN_W - pw) / 2), y: Math.round((TS_DESIGN_H - ph) / 2), w: pw, h: ph },
    };
    activeLook.layers.push(layer);
    activeLayer = layer;
    // up() (not a bare render) — see the Add Text handler above for why.
    up();
    renderProps();
  } catch {
    toast(isVideo ? 'Could not load that video' : 'Could not load that image', 'error');
  }
});
