// Puts each setting's name on the left and its control on the right, with the
// setting's hint directly under the control it explains (see "Settings, row layout" in styles.css). Run once at start and
// again whenever a settings pane draws new groups. Help and Outputs keep their
// own layouts. Rows that hold one short field are also paired two to a line (pair()).
(function () {
  const SKIP = '.setting-checks, .osc-port-row';
  function arrange(root) {
    root.querySelectorAll('.settings-pane:not([data-pane="help"]):not([data-pane="outputs"]) .setting-group').forEach((g) => {
      if (g.dataset.arranged || g.matches(SKIP)) return;
      const label = Array.from(g.children).find(c => c.matches('label.setting-label'));
      if (!label) return;
      const copy = document.createElement('div');
      copy.className = 'setting-copy';
      const control = document.createElement('div');
      control.className = 'setting-control';
      // Hints go after the control, wherever they were written.
      const kids = Array.from(g.children);
      kids.forEach((c) => { if (c === label) copy.appendChild(c); else if (!c.matches('.setting-hint')) control.appendChild(c); });
      kids.forEach((c) => { if (c !== label && c.matches('.setting-hint')) control.appendChild(c); });
      g.append(copy, control);
      g.dataset.arranged = '1';
    });
  }
  // Rows that hold one short field (a dropdown, a number, a name) and nothing else can share a line.
  // Mark each run of them in a section: all but an odd last one get .is-half, and the section gets
  // .has-pairs (see "Settings, shared field widths, pairs" in styles.css). Run again after every redraw.
  const ROW = '.setting-group[data-arranged], .st-row:not(.st-row-toggle)';
  function oneShortField(row) {
    if (row.hidden || row.style.display === 'none') return null;
    const control = row.querySelector(':scope > .setting-control, :scope > .st-control');
    if (!control) return false;
    const parts = Array.from(control.querySelectorAll('select, input, textarea, button, [contenteditable]')).filter((x) => !x.closest('.cs-select-wrapper'));
    const short = (f) => (f.matches('select') || (f.matches('input') && /^(text|number|date|search|url|password|)$/.test(f.type))) && !f.matches('.field-wide, [type="hidden"]');
    // A line of status text with no field (a state, not a setting to change) is as short as a field.
    if (!parts.length) return !!control.querySelector(':scope > .setting-status') && !control.querySelector('details');
    if (parts.length === 1) return short(parts[0]);
    // Two buttons (Copy setup / Copy command) or two small fields (a from and to date) sit as one unit.
    return parts.length === 2 && (parts.every((x) => x.matches('button')) || parts.every(short));
  }
  function pair(root) {
    root.querySelectorAll('.settings-pane:not([data-pane="help"]):not([data-pane="outputs"]) .settings-section, .settings-pane:not([data-pane="help"]):not([data-pane="outputs"]) .st-card-body').forEach((box) => {
      let run = [];
      let any = false;
      const flush = () => {
        if (run.length % 2) run.pop();
        run.forEach((r) => { r.classList.add('is-half'); any = true; });
        run = [];
      };
      Array.from(box.children).forEach((c) => {
        c.classList.remove('is-half');
        if (!c.matches(ROW)) { flush(); return; }
        const ok = oneShortField(c);
        if (ok === null) return;          // hidden: neither joins nor breaks a run
        if (ok) run.push(c); else flush();
      });
      flush();
      box.classList.toggle('has-pairs', any);
    });
  }
  let queued = false;
  function soon() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; arrange(document); pair(document); });
  }
  const start = () => {
    arrange(document);
    pair(document);
    document.addEventListener('click', (e) => { if (e.target.closest('.settings-nav-item, #settings-btn')) setTimeout(() => pair(document), 0); });
    const panes = document.querySelector('.settings-panes') || document.body;
    // A row shown or hidden later (MCP's Status and Set up appear once it is on) changes who shares a line.
    new MutationObserver((list) => {
      if (list.some((m) => m.type === 'childList' || m.target.matches(ROW))) soon();
    }).observe(panes, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

// Numbers each Settings page's sections 1, 2, 3 in the order they show, on any page with more than
// one; a hidden section isn't counted, nor one marked data-unnumbered (a list, not steps, or a side
// panel like Language's "What this gives you"). Done here rather than with CSS counters, which WebKit
// (the app's view) restarted in every section, so every number read 1 (2026-10-29).
(function () {
  function number() {
    document.querySelectorAll('.settings-pane').forEach((pane) => {
      const shown = [...pane.querySelectorAll('.settings-section-label')].filter((l) => {
        const sec = l.closest('.settings-section') || l;
        return sec.style.display !== 'none' && !sec.hidden && !l.closest('[data-unnumbered]');
      });
      shown.forEach((l, i) => {
        const n = shown.length > 1 ? String(i + 1) : '';
        if ((l.dataset.n || '') !== n) { if (n) l.dataset.n = n; else delete l.dataset.n; }
      });
    });
  }
  number();
  document.addEventListener('click', (e) => { if (e.target.closest('.settings-nav-item, #settings-btn')) setTimeout(number, 0); });
  // Sections that appear later (Director mode, Video Sources) or are shown and hidden.
  let t = null;
  new MutationObserver((list) => {
    if (!list.some((m) => m.type === 'childList' || m.target.classList?.contains('settings-section'))) return;
    clearTimeout(t);
    t = setTimeout(number, 50);
  }).observe(document.getElementById('settings-modal') || document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'hidden'] });
})();
