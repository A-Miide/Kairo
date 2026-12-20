// KAIRO — a screen's extra text areas (Screens → Style this screen, and moods): the countdown, the time or a line of text
// of its own, each in its own box beside the verse or song. The areas come from screens_logic.js cleanAreas; the reference's
// area only moves the theme's own reference (styleLook), so it is not drawn here. Outputs (display.html) and the mood
// editor's picture draw them with this.
(function (root) {
  'use strict';
  const LINE = 1.15;
  let pen = null;
  function widest(lines, font) {
    pen = pen || document.createElement('canvas').getContext('2d');
    pen.font = font;
    return Math.max(...lines.map(l => pen.measureText(l).width), 1);
  }
  // Draws `areas` in `host` (which fills the screen). `say`: { timer, clock, tone } as shown now; a timer that is not
  // running shows nothing. Only what changed is touched: an output behind NDI is captured again at every change.
  function render(host, areas, say) {
    const list = (areas || []).filter(a => a.shows !== 'reference');
    while (host.children.length > list.length) host.lastChild.remove();
    while (host.children.length < list.length) { const n = document.createElement('div'); n.style.cssText = 'position:absolute;display:flex;align-items:center;overflow:hidden;white-space:pre;font-variant-numeric:tabular-nums;text-shadow:0 2px 12px rgba(0,0,0,0.5)'; host.appendChild(n); }
    const W = host.clientWidth, H = host.clientHeight;
    list.forEach((a, i) => {
      const n = host.children[i], text = a.shows === 'text' ? a.text || '' : (say && say[a.shows]) || '';
      const font = `"${a.font || 'Manrope'}"`, lines = text.split('\n');
      // As big as the box allows. Digits count as the widest, so a countdown keeps its size as it runs.
      const at100 = widest(lines.map(l => l.replace(/\d/g, '0')), `700 100px ${font}, sans-serif`);
      const size = Math.max(1, Math.floor(Math.min(a.box.h * H / (lines.length * LINE), a.box.w * W * 98 / at100)));
      const tone = a.shows === 'timer' && say ? { over: '#ed1c24', warning: '#ff9130' }[say.tone] : '';
      const css = {
        left: `${a.box.x * 100}%`, top: `${a.box.y * 100}%`, width: `${a.box.w * 100}%`, height: `${a.box.h * 100}%`,
        justifyContent: { left: 'flex-start', right: 'flex-end' }[a.align] || 'center', textAlign: a.align || 'center',
        color: tone || a.color || '#ffffff', font: `700 ${size}px / ${LINE} ${font}, sans-serif`,
      };
      const key = JSON.stringify(css);
      if (n.dataset.key !== key) { Object.assign(n.style, css); n.dataset.key = key; }
      if (n.textContent !== text) n.textContent = text;
    });
  }
  const clock = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  root.KairoScreenAreas = { render, clock };
})(window);
