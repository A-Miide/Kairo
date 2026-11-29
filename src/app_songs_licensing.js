// KAIRO — Settings → Integrations → Songs and licensing: the church's licence number, the usage log of songs shown
// (song_usage.js) with its report, and the lyric sources a song is looked up in. Nothing here pops up: a failure is
// shown as a short line beside the control.
'use strict';

const SONG_USAGE_SAVE_MS = 2000;
let songUsageSaveTimer = null;

// ── Usage log: a song going on screen is logged once a day ─────────────────────────────────────────────────────────
window.KairoSongUsage = {
  record(item) {
    const L = window.KairoSongUsageLog;
    if (!L || !item || item.type !== 'song') return;
    const entry = L.entryFor(settings.songUsage, item, Date.now());
    if (!entry) return;
    settings.songUsage = L.add(settings.songUsage, entry);
    clearTimeout(songUsageSaveTimer);
    songUsageSaveTimer = setTimeout(() => saveSettingsPatch({ songUsage: settings.songUsage }), SONG_USAGE_SAVE_MS);
    renderSongsLicensing();
  },
};

// ── Lyric sources: sites the church adds, tried in the order listed ────────────────────────────────────────────────
function lyricSources() { return Array.isArray(settings.lyricSources) ? settings.lyricSources : []; }
function lyricSourceLink(src, query) { return String(src.url || '').replace('{query}', encodeURIComponent(String(query || '').trim())); }
// A source URL is a web address with {query} where the words go.
function lyricSourceError(name, url) {
  if (!String(name || '').trim()) return 'Give the site a name.';
  if (!/^https?:\/\/[^\s{}]+\.[^\s{}]+/i.test(url)) return 'The address must start with https:// and name a site.';
  if (!url.includes('{query}')) return 'Put {query} where the song words go, for example https://example.com/search?q={query}';
  return '';
}
window.KairoLyricSources = {
  // The enabled sources as { name, url } for a search of `query`, in order.
  links(query) { return lyricSources().filter((s) => s.enabled !== false).map((s) => ({ name: s.name, url: lyricSourceLink(s, query) })); },
};

async function saveLyricSources(list) {
  settings.lyricSources = list;
  await saveSettingsPatch({ lyricSources: list });
  renderSongsLicensing();
}

// Sites many churches already use, added in one tap. (Their pages open in the computer's browser.)
const LYRIC_SOURCE_PRESETS = [
  { name: 'Genius', url: 'https://genius.com/search?q={query}' },
  { name: 'AZLyrics', url: 'https://search.azlyrics.com/search.php?q={query}' },
];

function renderLyricSourcePresets() {
  const host = document.getElementById('lyric-source-presets');
  if (!host) return;
  host.replaceChildren();
  const have = new Set(lyricSources().map((s) => s.url));
  const missing = LYRIC_SOURCE_PRESETS.filter((p) => !have.has(p.url));
  host.hidden = !missing.length;
  if (missing.length) { const lead = document.createElement('span'); lead.className = 'setting-hint'; lead.textContent = 'Suggested:'; host.appendChild(lead); }
  missing.forEach((p) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'modal-btn secondary set-btn';
    b.textContent = p.name;
    b.title = `Fill in ${p.name}`;
    b.addEventListener('click', () => {
      document.getElementById('lyric-source-name').value = p.name;
      document.getElementById('lyric-source-url').value = p.url;
    });
    host.appendChild(b);
  });
}

function renderLyricSourceRows() {
  renderLyricSourcePresets();
  const host = document.getElementById('lyric-sources-list');
  if (!host) return;
  host.replaceChildren();
  const list = lyricSources();
  list.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'dl-row ls-source-row';
    const name = document.createElement('span');
    name.className = 'dl-name';
    name.textContent = s.name;
    name.title = s.url;
    const test = document.createElement('a');
    test.className = 'modal-btn secondary set-btn';
    test.textContent = 'Test';
    test.target = '_blank'; test.rel = 'noopener';
    test.href = lyricSourceLink(s, 'Amazing Grace');
    test.title = 'Opens the site on a search for "Amazing Grace"';
    const mk = (label, title, fn, disabled) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'modal-btn secondary set-btn'; b.textContent = label; b.title = title; b.disabled = !!disabled;
      b.addEventListener('click', fn);
      return b;
    };
    const toggle = document.createElement('label');
    toggle.className = 'output-toggle';
    toggle.innerHTML = '<input type="checkbox"><span class="output-toggle-track"></span>';
    const box = toggle.querySelector('input');
    box.checked = s.enabled !== false;
    box.setAttribute('aria-label', `Use ${s.name}`);
    box.addEventListener('change', () => saveLyricSources(list.map((x, k) => (k === i ? { ...x, enabled: box.checked } : x))));
    const move = (d) => () => { const a = list.slice(); const [x] = a.splice(i, 1); a.splice(i + d, 0, x); saveLyricSources(a); };
    row.append(name, test, mk('Up', 'Search this site earlier', move(-1), i === 0), mk('Down', 'Search this site later', move(1), i === list.length - 1),
      mk('Remove', 'Remove this site', () => saveLyricSources(list.filter((_, k) => k !== i))), toggle);
    host.appendChild(row);
  });
}

const sourceForm = () => document.getElementById('lyric-source-form');
function showSourceForm(on) {
  const f = sourceForm();
  if (!f) return;
  f.hidden = !on;
  if (on) document.getElementById('lyric-source-name')?.focus();
  else { document.getElementById('lyric-source-message').hidden = true; }
}
document.getElementById('lyric-source-open')?.addEventListener('click', () => showSourceForm(sourceForm()?.hidden));
document.getElementById('lyric-source-cancel')?.addEventListener('click', () => showSourceForm(false));
document.getElementById('lyric-source-add')?.addEventListener('click', async () => {
  const nameEl = document.getElementById('lyric-source-name');
  const urlEl = document.getElementById('lyric-source-url');
  const msg = document.getElementById('lyric-source-message');
  const name = nameEl.value.trim(), url = urlEl.value.trim();
  const err = lyricSourceError(name, url);
  msg.hidden = !err;
  msg.textContent = err;
  if (err) return;
  await saveLyricSources(lyricSources().concat([{ id: `src-${Date.now().toString(36)}`, name, url, enabled: true }]));
  nameEl.value = ''; urlEl.value = '';
  showSourceForm(false);
});

// ── The licence number and the report ──────────────────────────────────────────────────────────────────────────────
function reportRange() {
  return [document.getElementById('songs-report-from')?.value || '', document.getElementById('songs-report-to')?.value || ''];
}

function renderSongsLicensing() {
  const lookupSwitch = document.getElementById('songlookup-enabled');
  if (lookupSwitch) lookupSwitch.checked = settings.songLookupOnline !== false;
  const licence = document.getElementById('ccli-licence');
  if (licence && document.activeElement !== licence) licence.value = settings.ccliLicence || '';
  const L = window.KairoSongUsageLog;
  const log = Array.isArray(settings.songUsage) ? settings.songUsage : [];
  const [from, to] = reportRange();
  const inRange = L ? L.between(log, from, to) : [];
  const status = document.getElementById('songs-usage-status');
  if (status) {
    status.textContent = log.length
      ? `${inRange.length} of ${log.length} songs logged${from || to ? ' in this range' : ''}. A song counts once a day.`
      : 'Nothing logged yet. A song is logged the first time it goes on screen each day.';
  }
  const exportBtn = document.getElementById('songs-report-export');
  if (exportBtn) exportBtn.disabled = !inRange.length;
  renderLyricSourceRows();
}

document.getElementById('songlookup-enabled')?.addEventListener('change', async (e) => {
  settings.songLookupOnline = e.target.checked;
  await saveSettingsPatch({ songLookupOnline: e.target.checked });
});
document.getElementById('ccli-licence')?.addEventListener('change', async (e) => {
  settings.ccliLicence = e.target.value.trim();
  await saveSettingsPatch({ ccliLicence: settings.ccliLicence });
});
['songs-report-from', 'songs-report-to'].forEach((id) => document.getElementById(id)?.addEventListener('change', renderSongsLicensing));
document.getElementById('songs-report-export')?.addEventListener('click', () => {
  const L = window.KairoSongUsageLog;
  const [from, to] = reportRange();
  const rows = L.between(settings.songUsage, from, to);
  if (!rows.length) return;
  const blob = new Blob([L.toCsv(rows, settings.ccliLicence)], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `kairo-song-report-${from || rows[0].day}-to-${to || rows[rows.length - 1].day}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

document.querySelector('.settings-nav-item[data-pane="integrations"]')?.addEventListener('click', renderSongsLicensing);
renderSongsLicensing();
