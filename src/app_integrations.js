// KAIRO — Settings → Integrations: the cloud folder's setup (inbox.rs; what arrived is in Received,
// received.js), the AI assistant (mcp.rs) and
// remote control over OSC (osc.rs). Nothing here pops up: a failure is logged and shown as a short
// line beside the control (problems.js reports a refused action request by itself).
'use strict';

// ── Remote control (OSC) ──────────────────────────────────────────────────
async function renderOscSettings() {
  const enabled = document.getElementById('osc-enabled');
  const port = document.getElementById('osc-port');
  const status = document.getElementById('osc-status');
  const list = document.getElementById('osc-addresses');
  if (!enabled || !port) return;
  enabled.checked = !!settings.oscEnabled;
  port.value = settings.oscPort || 8765;
  port.disabled = !enabled.checked;
  const allow = document.getElementById('osc-allow');
  if (allow && document.activeElement !== allow) {
    allow.value = Array.isArray(settings.oscAllowFrom) ? settings.oscAllowFrom.join(', ') : (settings.oscAllowFrom || '');
  }
  // Cues are listed under their names too, so a name changed in the Screens tab shows here the next time this is drawn.
  const cues = window.KairoShow?.cueActions?.() || [];
  const sig = cues.map(a => a.id).join(',');
  if (list && list.dataset.cues !== sig) { list.replaceChildren(); list.dataset.cues = sig; }
  if (list && !list.childElementCount) {
    REMOTE_ACTIONS.concat(cues).forEach(a => {
      const row = document.createElement('div');
      row.className = 'dl-row';
      row.innerHTML = `<code class="osc-address">/kairo/${escapeHtml(a.id)}</code><span class="dl-name">${escapeHtml(a.label)}</span>`;
      list.appendChild(row);
    });
  }
  if (!status) return;
  if (!enabled.checked) { status.textContent = 'Off'; status.classList.remove('osc-error'); return; }
  try {
    const s = await (await fetch(`${SERVER}/api/osc/status`)).json();
    status.textContent = s.error || (s.listening ? `Listening on UDP ${s.port}${s.last ? ` · last: ${s.last}` : ''}` : 'Starting…');
    status.classList.toggle('osc-error', !!s.error);
  } catch (err) { status.textContent = ''; kairoLogFailure('osc-status-failed')(err); }
}

document.getElementById('osc-enabled')?.addEventListener('change', async (e) => {
  settings.oscEnabled = e.target.checked;
  await saveSettingsPatch({ oscEnabled: e.target.checked });
  renderOscSettings();
  setTimeout(renderOscSettings, 2500); // the server picks it up within 2 s
});
document.getElementById('osc-port')?.addEventListener('change', async (e) => {
  const p = Math.round(Number(e.target.value));
  if (!(p >= 1024 && p <= 65535)) { e.target.value = settings.oscPort || 8765; return; }
  settings.oscPort = p;
  await saveSettingsPatch({ oscPort: p });
  setTimeout(renderOscSettings, 2500);
});
document.getElementById('osc-allow')?.addEventListener('change', async (e) => {
  const ips = e.target.value.split(/[\s,]+/).filter(Boolean);
  const bad = ips.filter(ip => !/^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+$/i.test(ip));
  if (bad.length) { e.target.setCustomValidity(`Not an IP address: ${bad.join(', ')}`); e.target.reportValidity(); return; }
  e.target.setCustomValidity('');
  settings.oscAllowFrom = ips;
  await saveSettingsPatch({ oscAllowFrom: ips });
  e.target.value = ips.join(', ');
  setTimeout(renderOscSettings, 2500);
});
renderOscSettings();

// ── Cloud folder and AI assistant ─────────────────────────────────────────
(function () {
  const $ = (id) => document.getElementById(id);
  const pane = () => document.querySelector('.settings-pane[data-pane="integrations"]');
  const paneOpen = () => !!pane()?.classList.contains('active') && !$('settings-modal')?.classList.contains('hidden');

  let listing = null;

  async function call(path, body) {
    const r = await fetch(`${SERVER}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(kairoErrorText(d, 'That didn’t work.'));
    return d;
  }

  function ago(ms) {
    if (!ms) return '';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    const d = Math.round(s / 86400);
    return `${d} day${d === 1 ? '' : 's'} ago`;
  }

  // ── Cloud folder: setup only; what arrived is in Received (received.js) ──
  async function loadInbox() {
    listing = (await window.KairoReceived?.summary?.()) || listing;
    renderInbox();
  }

  function renderInbox() {
    const l = listing || {};
    const on = $('inbox-enabled');
    if (on) on.checked = !!l.enabled;
    // The folder's own name stands out; where it is sits beside it, dimmed, with the full path on hover.
    const folder = $('inbox-folder');
    if (folder) {
      const parts = String(l.folder || '').split(/[\\/]/).filter(Boolean);
      $('inbox-folder-name').textContent = parts.length ? parts[parts.length - 1] : 'None chosen';
      $('inbox-folder-parent').textContent = parts.length > 1 ? `in ${parts[parts.length - 2]}` : '';
      folder.title = l.folder || '';
      folder.classList.toggle('is-empty', !l.folder);
    }
    const msg = $('inbox-message');
    if (msg) {
      const out = l.enabled && l.folder && l.reachable === false;
      msg.hidden = !out;
      msg.textContent = out ? 'Not reachable. Kairo keeps checking.' : '';
      msg.title = out ? (l.message || '') : '';
    }
    $('inbox-received')?.toggleAttribute('hidden', !l.enabled || !l.folder);
    // Add the folder first; once there is one, the same button changes it and Open folder shows it.
    const choose = $('inbox-choose');
    if (choose) choose.textContent = l.folder ? 'Change folder' : 'Choose folder';
    $('inbox-reveal')?.toggleAttribute('hidden', !l.folder);
    const summary = $('inbox-summary');
    if (summary) {
      // The same count as the badge on the Settings button.
      const n = window.KairoReceived?.newCount?.() ?? (l.newCount || 0);
      const parts = [];
      if (n) {
        const pill = document.createElement('span');
        pill.className = 'int-count';
        pill.textContent = n > 99 ? '99+' : String(n);
        parts.push(pill, ' new');
      } else parts.push('Nothing new');
      if (l.arriving > 0) parts.push(` · ${l.arriving} arriving…`);
      summary.replaceChildren(...parts);
      summary.classList.toggle('is-empty', !n);
    }
  }

  $('inbox-open')?.addEventListener('click', () => window.KairoReceived?.open?.());

  // Shows the chosen folder in Finder / Explorer; a folder that's gone says so under it.
  $('inbox-reveal')?.addEventListener('click', async () => {
    const msg = $('inbox-message');
    try { await call('/api/inbox/reveal', {}); } catch (err) {
      kairoLogFailure('inbox-reveal-failed')(err);
      if (msg) { msg.hidden = false; msg.textContent = err.message; msg.title = ''; }
    }
  });

  $('inbox-enabled')?.addEventListener('change', async (e) => {
    try { listing = await call('/api/inbox/enable', { on: e.target.checked }); window.KairoReceived?.summary?.(); } catch (err) { kairoLogFailure('inbox-enable-failed')(err); }
    renderInbox();
  });

  // The same folder picker as linking a media folder (pickMediaFolder).
  $('inbox-choose')?.addEventListener('click', async () => {
    const dlg = window.__TAURI__?.dialog;
    if (!dlg?.open) { kairoLog('inbox-folder-picker-unavailable', {}); return; }
    let dir;
    try {
      dir = await dlg.open({ directory: true, multiple: false, title: 'Choose the shared folder', canCreateDirectories: true });
    } catch (err) { kairoLogFailure('inbox-folder-dialog-failed')(err); return; }
    if (!dir) return;
    const msg = $('inbox-message');
    try {
      listing = await call('/api/inbox/folder', { path: Array.isArray(dir) ? dir[0] : dir });
      window.KairoReceived?.summary?.();
      renderInbox();
    } catch (err) {
      kairoLogFailure('inbox-folder-failed')(err);
      if (msg) { msg.hidden = false; msg.textContent = err.message; msg.title = ''; }
    }
  });

  // ── AI assistant ──
  // What each access lets it do (mcp_live.rs Access). Every live change it makes is a quiet row in the status dot's list.
  const MCP_ACCESS = {
    prepare: 'Songs, scripture, playlists and slide decks. Nothing on screen.',
    suggest: 'Also sees what’s live and what was just said, and offers verses in Possible Matches.',
    control: 'Also puts scripture and playlist items up, presses controls, calls lights and cues, sets the mood and messages the stage. It never listens, streams, records or changes settings.',
  };
  let mcp = null;
  async function loadMcp() {
    try {
      const r = await fetch(`${SERVER}/api/mcp`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      mcp = await r.json();
      renderMcp();
    } catch (err) { kairoLogFailure('mcp-status-failed')(err); }
  }

  function renderMcp() {
    const m = mcp || {};
    const on = !!m.enabled;
    if ($('mcp-enabled')) $('mcp-enabled').checked = on;
    // What it may do, set up and the key only while it is on.
    ['mcp-access-row', 'mcp-setup-row', 'mcp-advanced-row'].forEach(id => $(id)?.toggleAttribute('hidden', !on));
    const access = MCP_ACCESS[m.access] ? m.access : 'prepare';
    if ($('mcp-access')) $('mcp-access').value = access;
    if ($('mcp-access-hint')) $('mcp-access-hint').textContent = MCP_ACCESS[access];
    // The status sits in the section's header: a dot and one short line, only while it is on.
    const status = $('mcp-status');
    if (!status) return;
    const seen = (m.clients || []).length;
    status.hidden = !on;
    status.classList.toggle('is-on', on && !!m.lastRequestAt);
    status.textContent = !on ? ''
      : !m.lastRequestAt ? 'Waiting for an assistant'
      : `${seen > 1 ? `${seen} assistants connected` : 'Connected'} · used ${ago(m.lastRequestAt)}`;
  }

  $('mcp-enabled')?.addEventListener('change', async (e) => {
    try { mcp = await call('/api/mcp', { enabled: e.target.checked }); } catch (err) { kairoLogFailure('mcp-enable-failed')(err); }
    renderMcp();
  });

  $('mcp-access')?.addEventListener('change', async (e) => {
    try { mcp = await call('/api/mcp', { access: e.target.value }); } catch (err) { kairoLogFailure('mcp-access-failed')(err); }
    renderMcp();
  });

  async function copySetup(command) {
    const note = $('mcp-copy-note');
    try {
      const r = await fetch(`${SERVER}/api/mcp/client-config`);
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(kairoErrorText(d, 'The setup couldn’t be read.'));
      await kairoCopyText(command ? d.claudeCodeCommand : JSON.stringify(d.claudeDesktop, null, 2));
      if (note) note.textContent = command ? 'Copied. Run it in a terminal.' : 'Copied. Paste it into the assistant’s settings, then restart it.';
    } catch (err) {
      kairoLogFailure('mcp-copy-failed')(err);
      if (note) note.textContent = 'Couldn’t copy. Try again.';
    }
  }
  $('mcp-copy')?.addEventListener('click', () => copySetup(false));
  $('mcp-copy-command')?.addEventListener('click', () => copySetup(true));

  $('mcp-new-key')?.addEventListener('click', async () => {
    const ok = await confirmDialog('The old key stops working at once. An assistant set up from here picks up the new one by itself.', { title: 'Reset access', confirmLabel: 'Reset access' });
    if (!ok) return;
    const note = $('mcp-copy-note');
    try {
      mcp = await call('/api/mcp/key');
      if (note) note.textContent = 'Access reset.';
    } catch (err) { kairoLogFailure('mcp-key-failed')(err); }
    renderMcp();
  });

  // ── While the page is open ──
  let timer = null;
  function refresh() {
    loadInbox();
    loadMcp();
    renderOscSettings();
    clearInterval(timer);
    // What is arriving and when an assistant was last heard from change without a message.
    timer = setInterval(() => { if (paneOpen()) { loadInbox(); loadMcp(); } else clearInterval(timer); }, 10000);
  }
  document.querySelector('.settings-nav-item[data-pane="integrations"]')?.addEventListener('click', refresh);

  function onInboxChanged(msg) {
    window.KairoReceived?.onInboxChanged?.(msg);
    if (paneOpen()) loadInbox();
  }

  window.KairoIntegrations = { onInboxChanged, refresh };
})();
