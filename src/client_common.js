// KAIRO — helpers shared by every window (main app, display outputs).
// Loaded first by index.html and display.html, so each page gets ONE
// implementation instead of a copy per file (display.html's auth-token loader
// had drifted to a version with no retry, which loses the token permanently if
// the Tauri bridge attaches a tick late on a cold launch).
'use strict';

let AUTH_TOKEN = '';

// A link for OBS (Settings → Outputs → Copy link for OBS): display.html?output=<id>&view=<key>.
// The page has no Kairo window to take the token from, so it sends its output's view key
// instead, which only reads this output (kairo-server output_links.rs).
const KAIRO_VIEW = (() => {
  try {
    const q = new URLSearchParams(location.search);
    return q.get('view') ? { key: q.get('view'), output: q.get('output') || '' } : null;
  } catch { return null; }   // no page address (a test's sandbox)
})();
window.kairoViewLink = KAIRO_VIEW;
function kairoViewQuery() {
  return `output=${encodeURIComponent(KAIRO_VIEW.output)}&view=${encodeURIComponent(KAIRO_VIEW.key)}`;
}

// Retries with backoff rather than a single attempt: the packaged app runs
// with AUTH_REQUIRED on (dev mode never sets KAIRO_AUTH_TOKEN, so this whole
// path went untested all the way through this build), and a cold ad-hoc-signed
// launch is exactly the scenario where the injected `window.__TAURI__` bridge
// might not be fully ready on the very first task-queue turn. A silent,
// permanent failure here means EVERY authenticated request 401s for the rest
// of the session — Start Listening surfaces it, but so would verse search,
// settings, everything else, just without an obvious toast.
// Same-origin pages embedded in the operator window (the monitor's live
// copies of each output, display.html?monitor=1) have no Tauri bridge of
// their own — they borrow the token the operator window already holds.
window.kairoAuthToken = () => AUTH_TOKEN;

// Kairo's own server: this page's origin, or the same port under the other
// loopback name (127.0.0.1 and localhost reach the same server). The token is
// only ever sent there, never to another host or another local port.
function kairoIsOwnServer(input) {
  let u;
  try {
    const raw = typeof input === 'string' ? input : (input && input.url) || String(input ?? '');
    u = new URL(raw, location.href);
  } catch { return false; }
  if (u.origin === location.origin) return true;
  const loopback = (h) => h === '127.0.0.1' || h === 'localhost';
  const page = new URL(location.href);
  return /^(http|ws):$/.test(u.protocol) && loopback(u.hostname) && loopback(page.hostname)
    && u.port !== '' && u.port === page.port;
}
window.kairoIsOwnServer = kairoIsOwnServer;

// Runs `stop` once `ms` have passed without an answer; returns what calls it off. A window that stood still (the computer
// asleep, a long stall) spent that time itself: the wait starts again, and the answer already here is read instead of
// being given up on.
const KAIRO_STALL_MS = 2000;
window.kairoTimeLimit = function (ms, stop) {
  let timer = null;
  const wait = () => {
    const due = Date.now() + ms;
    timer = setTimeout(() => (Date.now() - due > KAIRO_STALL_MS ? wait() : stop()), ms);
  };
  wait();
  return () => clearTimeout(timer);
};

// Every request to Kairo's own server carries the token, in every window, and one made before the token has loaded waits for
// it: an output that asked for the lighter copy of a video without it was refused, and played the 4K file itself all service.
// Any other request goes without it (a Google Fonts sheet, an API the operator configured).
{
  const rawFetch = window.fetch.bind(window);
  // A live copy of an output inside Kairo's window takes the window's token as it is.
  const borrow = () => {
    if (AUTH_TOKEN || window.parent === window) return;
    try { AUTH_TOKEN = window.parent.kairoAuthToken?.() || ''; } catch { /* another site's page around this one: nothing to borrow */ }
  };
  // What goes on the screens goes in the order it was asked for: two sent side by side raced, and a slide with a big picture
  // landed over the smaller one clicked after it (24 of 25 times, 27 Dec 2026). With nothing on its way there is no wait, and
  // one that hangs holds the next up for no longer than TURN_MS.
  const TO_SCREENS = /\/api\/(service\/(send|send-media|send-timer|clear-layer)|verse\/step)$/, TURN_MS = 3000;
  let onItsWay = null;
  const inTurn = (go) => {
    const mine = onItsWay ? Promise.race([onItsWay, new Promise(r => setTimeout(r, TURN_MS))]).then(go) : go();
    const over = mine.then(() => {}, () => {}).then(() => { if (onItsWay === over) onItsWay = null; });
    onItsWay = over;
    return mine;
  };
  window.fetch = (input, init) => {
    const own = kairoIsOwnServer(input), go = () => request(input, init, own);
    return own && TO_SCREENS.test(String(input?.url || input).split('?')[0]) ? inTurn(go) : go();
  };
  const request = async (input, init, own) => {
    if (own && !AUTH_TOKEN && !KAIRO_VIEW) {
      borrow();
      if (!AUTH_TOKEN) await Promise.race([window.kairoAuthReady, new Promise(r => setTimeout(r, 5000))]);
    }
    if (!AUTH_TOKEN) return rawFetch(input, init);
    const bearer = `Bearer ${AUTH_TOKEN}`;
    const given = (init && init.headers) || (typeof Request !== 'undefined' && input instanceof Request ? input.headers : null);
    const headers = new Headers(given || {});
    if (own) {
      if (headers.has('Authorization')) return rawFetch(input, init);
      headers.set('Authorization', bearer);
    } else {
      if (headers.get('Authorization') !== bearer) return rawFetch(input, init);
      headers.delete('Authorization');
    }
    return rawFetch(input, { ...init, headers });
  };
}

// Kairo's server sends its videos on to addresses of their own (media_lanes.rs), so they can't hold up Kairo's requests. A
// player is marked here, wherever it is made, to let the page go on reading what it plays: a mood's colours, an LED wall's
// pieces. A video from anywhere else is left alone, since most other sites don't allow it.
if (typeof HTMLMediaElement !== 'undefined') {
  const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
  Object.defineProperty(HTMLMediaElement.prototype, 'src', {
    ...src,
    set(address) {
      if (/^(blob|data):/.test(address) || !kairoIsOwnServer(String(address))) { if (this.crossOrigin === 'anonymous') this.removeAttribute('crossorigin'); }
      else this.crossOrigin = 'anonymous';
      src.set.call(this, address);
    },
  });
}

// Every window's lines for the debug log (databases/debug.log, prefixed client: by the server):
// one way to write them. They carry the token themselves, so they aren't refused (401) in the
// packaged app, and a line written before the token has loaded waits for it instead of being
// lost. Lines logged before this script ran (window.__kairoEarlyLog) are sent too.
const _kairoLogQueue = [];
let _kairoLogReady = false;
// One after another, so the log keeps the order things happened in.
let _kairoLogChain = Promise.resolve();
const KAIRO_SLOW_MS = 4000;
function _kairoPostLog(event, data) {
  if (KAIRO_VIEW) return;   // a link for OBS can't write to Kairo's log
  const body = JSON.stringify({ event, data });
  _kairoLogChain = _kairoLogChain.then(() => {
    const headers = { 'Content-Type': 'application/json' };
    if (AUTH_TOKEN) headers.Authorization = `Bearer ${AUTH_TOKEN}`;
    const asked = Date.now();
    return (window.__kairoRawFetch || fetch)(`${location.origin}/api/debug-log`, { method: 'POST', headers, body }).then(() => {
      // The page was awake and its requests stood in line: what a stall looks like from here.
      if (Date.now() - asked > KAIRO_SLOW_MS) kairoLog('requests-waited', { ms: Date.now() - asked, behind: event });
    });
  }).catch(() => {});   // a log line that can't reach the server has nowhere else to go
}
function kairoLog(event, data) {
  if (_kairoLogReady) { _kairoPostLog(event, data); return; }
  _kairoLogQueue.push([event, data]);
  if (_kairoLogQueue.length > 200) _kairoLogQueue.shift();
}
function _kairoLogFlush() {
  if (_kairoLogReady) return;
  _kairoLogReady = true;
  _kairoLogQueue.splice(0).forEach(([e, d]) => _kairoPostLog(e, d));
}
window.kairoLog = kairoLog;
// The words to show for a refusal from Kairo's server. Every error answer is
// { "error": "<snake_case_code>", "message": "<plain sentence>" }: the sentence, never the code.
// An answer from a part of the server that still puts its sentence in `error` keeps working;
// a bare code (no spaces) is not shown.
function kairoErrorText(body, fallback = '') {
  if (!body || typeof body !== 'object') return fallback;
  const say = (v) => (typeof v === 'string' ? v.trim() : '');
  return say(body.message) || (/\s/.test(say(body.error)) ? say(body.error) : '') || fallback;
}
window.kairoErrorText = kairoErrorText;
// What a reply from Kairo's server holds, for `fetch(…).then(kairoReply)`: a refusal is thrown, with its own words, so it is
// never taken for data. (An error body read as a list gave an empty order of service, song list or music list.)
async function kairoReply(res) {
  const body = await res.json().catch(() => null);
  if (!res.ok || body === null) throw new Error(kairoErrorText(body, `Kairo’s server answered ${res.status}`));
  return body;
}
window.kairoReply = kairoReply;
// Each line of a reply that arrives as one JSON object per line (a download's progress). A line that isn't JSON is left out.
async function kairoReadLines(res, onLine) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  const give = (line) => {
    if (!line.trim()) return;
    let data;
    try { data = JSON.parse(line); } catch { return; }   // cut short
    onLine(data);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += decoder.decode(value, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop();
    lines.forEach(give);
  }
  give(rest);
}
window.kairoReadLines = kairoReadLines;
// Copies text: through the app's clipboard where it has one (the web view's own needs a permission
// it may not have), else the browser's, else the page's own copy command.
async function kairoCopyText(text) {
  const cm = window.__TAURI__?.clipboardManager;
  if (cm?.writeText) {
    try { return await cm.writeText(text); } catch (err) { kairoLogFailure('clipboard-write-failed')(err); }
  }
  try { return await navigator.clipboard.writeText(text); } catch (err) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) throw err;
  }
}
window.kairoCopyText = kairoCopyText;
// A catch handler that puts a failure in the debug log under `event`, for failures the operator
// needn't hear about but someone reading the log should: `.catch(kairoLogFailure('learned-load'))`.
function kairoLogFailure(event, extra) {
  return (err) => kairoLog(event, { ...extra, msg: String((err && err.message) || err || '').slice(0, 200) });
}
window.kairoLogFailure = kairoLogFailure;
// A smaller copy of a picture imported from a ProPresenter file, for the operator's own tiles and
// previews: a 4K slide image costs ~33 MB of memory once the web view decodes it, however small it
// is drawn. The output screens keep the full picture. Anything else comes back as it was.
window.kairoSmall = function (url, width) {
  const u = String(url || '');
  return u.includes('/api/pp-assets/') && !u.includes('?') ? `${u}?w=${width}` : u;
};
(window.__kairoEarlyLog || []).splice(0).forEach(([e, d]) => kairoLog(e, d));
// A page that never loads the token (or a token that never comes) still gets its lines out.
setTimeout(_kairoLogFlush, 8000);

// Settles once loadAuthToken has its answer (a token, or none after its retries):
// a request made before then waits for it (window.fetch above) instead of going out
// without the token and being refused. The Media Bin's first load at startup was
// refused this way (HTTP 401, owner's screenshot 2026-10-17).
let _kairoAuthDone;
window.kairoAuthReady = new Promise(r => { _kairoAuthDone = r; });
async function loadAuthToken(attempts = 5, delayMs = 200) {
  if (KAIRO_VIEW) { _kairoAuthDone(); return; }   // it has its view key, and no token to wait for
  try { await _loadAuthToken(attempts, delayMs); } finally { window.kairoAuthSettled = true; _kairoLogFlush(); _kairoAuthDone(); }
}
async function _loadAuthToken(attempts, delayMs) {
  if (window.parent !== window) {
    for (let i = 0; i < attempts; i++) {
      try {
        const t = window.parent.kairoAuthToken?.();
        if (typeof t === 'string' && t) { AUTH_TOKEN = t; return; }
        if (window.parent.kairoAuthSettled) return;   // the window has finished asking and has none (a plain browser): nothing to wait for
      } catch { break; }   // not same-origin — fall through to the bridge
      await new Promise(r => setTimeout(r, delayMs * (i + 1)));
    }
  }
  for (let i = 0; i < attempts; i++) {
    // `window.__TAURI__` missing here does NOT mean "plain-browser dev, give
    // up forever" — on a fresh navigation the IPC bridge can attach a tick or
    // two after our script starts running, which is exactly the race this
    // retry loop exists to survive. Returning here (as this used to do) exited
    // the whole function on the very first check, before the backoff below
    // ever got a chance — AUTH_TOKEN stayed '' permanently and every request
    // for the rest of the session silently dropped its Authorization header
    // and 401'd. Skip this attempt instead and let the loop keep retrying;
    // only a plain browser with no Tauri bridge at all pays the full ~3s of
    // backoff before giving up.
    const inv = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
    if (inv) {
      try {
        AUTH_TOKEN = await inv('get_server_token');
        // The bridge answered. An empty token means the server runs without
        // auth (dev) — retrying just delayed every window's connect by ~3s.
        return;
      } catch (err) {
        if (i === attempts - 1) {
          console.error('[KAIRO] Could not load auth token from Tauri after retries:', err?.message || err);
        }
      }
    }
    await new Promise(r => setTimeout(r, delayMs * (i + 1)));
  }
  console.error('[KAIRO] No auth token after ' + attempts + ' attempts — every API/WS request will 401 for this session.');
}

// Append ?token=… to a WS URL so the server can authenticate the upgrade.
function authedWsUrl(base) {
  if (KAIRO_VIEW && kairoIsOwnServer(base)) return base + (base.includes('?') ? '&' : '?') + kairoViewQuery();
  if (!AUTH_TOKEN || !kairoIsOwnServer(base)) return base;
  return base + (base.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(AUTH_TOKEN);
}

// A media file's address with the token on it. <video> and <audio> can't send
// an Authorization header, and the server only lets image files through
// without one, so a video from the app's own server needs ?token=… or it
// gets a 401 and stays black. Anything else (data:, blob:, other hosts) is
// left alone.
function authedMediaUrl(u) {
  if (!(AUTH_TOKEN || KAIRO_VIEW) || typeof u !== 'string' || !u) return u;
  if (!/^(\/(?!\/)|https?:)/.test(u) || !kairoIsOwnServer(u)) return u;
  if (KAIRO_VIEW) return /[?&]view=/.test(u) ? u : u + (u.includes('?') ? '&' : '?') + kairoViewQuery();
  if (/[?&]token=/.test(u)) return u;
  return u + (u.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(AUTH_TOKEN);
}

// HTML escape for safe interpolation into innerHTML or attributes. Same map
// in either context, so we don't keep two lookalike helpers.
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// How long ago, in words: "just now", "5 min ago", "2 days ago".
function kairoAgo(ms) {
  if (!ms) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

// A date and time to the minute, in this computer's own style: "Wed 23 Dec 2026, 5:40 am".
function kairoDateTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// CSS url() for a file path: double-quoted, with the characters that would end the string
// escaped, so an apostrophe in a file name can't blank the picture.
function cssUrl(src) {
  return `url("${String(src ?? '').replace(/["\\\n\r]/g, c => encodeURIComponent(c))}")`;
}

const SECTION_TYPE_RE = /^(verse|chorus|refrain|solo|pre-?chorus|bridge|tag|intro|outro|ending)/i;
// A group's shade from its number, as ProPresenter shades Verse 1/2/3 and Chorus 1/2/3: 1, 2 or 3 (a 4th starts over). "Chorus x2"
// is the Chorus sung twice, not Chorus 2.
function sectionShade(label) {
  const n = parseInt((/(\d+)\s*$/.exec(String(label || '').replace(/\sx\d+\s*$/i, '').trim()) || [])[1] || '1', 10);
  return ((Math.max(1, n) - 1) % 3) + 1;
}

function sectionTypeClass(label) {
  const m = SECTION_TYPE_RE.exec(String(label || '').trim());
  if (!m) return null;
  const t = m[1].toLowerCase().replace(/-/g, '');
  if (t === 'prechorus') return 'sec-prechorus';
  if (t === 'ending') return 'sec-outro';
  return `sec-${t}`;
}

// Faces kept in the app (fonts/fonts.css, loaded by each page): asked for by name, never fetched from the internet.
const BUNDLED_FONTS = new Set(['Inter', 'Montserrat', 'Manrope', 'Raleway', 'Space Grotesk', 'Playfair Display', 'EB Garamond', 'Cormorant Garamond',
  'Fraunces', 'Anton', 'Bebas Neue', 'Archivo Black', 'DM Serif Display', 'Yellowtail', 'Poppins',
  'Source Serif 4', 'Bricolage Grotesque', 'Barlow Semi Condensed', 'Plus Jakarta Sans', 'Lexend', 'Big Shoulders', 'Archivo Extra Condensed', 'Fraunces Chunky']);
const loadedFonts = new Set(['Manrope', 'system-ui']);
// Google refuses the whole request when a weight is asked for that the family doesn't have, so a
// family with fewer than nine weights names its own (checked 2026-11-06); others ask for all nine.
const GOOGLE_FONT_WEIGHTS = {
  'Archivo Black': '', 'Anton': '', 'Bebas Neue': '',
  'Cinzel': '400;500;600;700;800;900', 'Playfair Display': '400;500;600;700;800;900',
  'Cormorant Garamond': '300;400;500;600;700', 'EB Garamond': '400;500;600;700;800',
  'Manrope': '200;300;400;500;600;700;800', 'Open Sans': '300;400;500;600;700;800',
  'DM Serif Display': '', 'Yellowtail': '', 'Space Grotesk': '300;400;500;600;700', 'Fraunces': '400;500;600;700;800;900',
};
const fontSheets = new Map();   // family -> a promise kept once its stylesheet has arrived (or failed)
function loadGoogleFont(family) {
  if (!family || loadedFonts.has(family)) return fontSheets.get(family) || Promise.resolve();
  loadedFonts.add(family);
  if (BUNDLED_FONTS.has(family)) {
    const ready = document.fonts ? document.fonts.load(`400 16px "${family}"`).then(() => {}, () => {}) : Promise.resolve();
    fontSheets.set(family, ready);
    return ready;
  }
  const weights = family in GOOGLE_FONT_WEIGHTS ? GOOGLE_FONT_WEIGHTS[family] : '100;200;300;400;500;600;700;800;900';
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}${weights ? `:wght@${weights}` : ''}&display=swap`;
  const ready = new Promise((resolve) => { link.onload = resolve; link.onerror = resolve; });
  fontSheets.set(family, ready);
  document.head.appendChild(link);
  return ready;
}



// The data URL a picture is kept as. A see-through one (a logo) stays PNG. An opaque PNG becomes JPEG when that is
// under half the size (a photo saved as PNG is about ten times bigger, and every save carries it); flat artwork and
// screenshots, which PNG already holds well, stay as sharp as they were.
function encodePicture(canvas, type) {
  if (!/png|webp|gif|svg/i.test(type || '')) return canvas.toDataURL('image/jpeg', 0.86);
  const png = canvas.toDataURL('image/png');
  const px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 255) return png;
  const jpg = canvas.toDataURL('image/jpeg', 0.92);
  return jpg.length < png.length / 2 ? jpg : png;
}

// A layer as one slide shows it: a slide's own change to a layer (its fill, its eye) counts over the design's. A timer
// keeps "canvas off" this way, so reading the design alone missed it (owner, 29 Nov 2026).
function layerAsShown(layer, styleByLayerId) {
  const ov = (styleByLayerId || {})[layer.id] || {};
  const out = { ...layer, visible: layer.visible !== false && ov.visible !== false };
  if (ov.fill !== undefined) out.fill = ov.fill;
  if (ov.opacity !== undefined) out.opacity = ov.opacity;
  return out;
}

// The canvas layer's eye is the transparency switch, as in design tools: eye off = transparent, so no full-screen
// background paints and a video mixer can key the output out.
function lookCanvasClear(look, styleByLayerId) {
  return ((look && look.layers) || []).some(l => l.type === 'background' && !l.pos && layerAsShown(l, styleByLayerId).fill === 'transparent');
}

// A design with no visible full-screen background is see-through, as in other design tools: hide or delete the Background
// layer, or turn the canvas's eye off, and the canvas is clear (a video mixer can key it out). Only a design that has a
// canvas layer counts. The one rule for the output (display.html), the editor and every thumbnail (paintLookLayers).
function lookHasNoBackdrop(look, styleByLayerId, W = window.KAIRO_DESIGN_W || 1920, H = window.KAIRO_DESIGN_H || 1080) {
  const layers = ((look && look.layers) || []).map(l => layerAsShown(l, styleByLayerId));
  if (!layers.some(l => l.type === 'background' && !l.pos)) return false;
  // A clear canvas paints no full-screen Background shape either (display.html buildLayerDOM).
  const clear = lookCanvasClear(look, styleByLayerId);
  return !layers.some(l => l.visible && isFullScreenFill(l, W, H) && (l.opacity == null || l.opacity > 0) && !(clear && l.pos));
}
// A design whose own background hides what is under it: full screen and solid to the eye.
function lookCoversScreen(look, styleByLayerId, W = window.KAIRO_DESIGN_W || 1920, H = window.KAIRO_DESIGN_H || 1080) {
  const clear = lookCanvasClear(look, styleByLayerId);
  return ((look && look.layers) || []).map(l => layerAsShown(l, styleByLayerId))
    .some(l => l.visible && isFullScreenFill(l, W, H) && (l.opacity == null || l.opacity >= 95) && !(clear && l.pos));
}
function isFullScreenFill(layer, W = window.KAIRO_DESIGN_W || 1920, H = window.KAIRO_DESIGN_H || 1080) {
  return layer.type === 'background' && !!layer.fill && layer.fill !== 'none' && layer.fill !== 'transparent'
    && (!layer.pos || (layer.pos.w >= W * 0.95 && layer.pos.h >= H * 0.95));
}
