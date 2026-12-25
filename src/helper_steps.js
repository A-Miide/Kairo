// KAIRO — the helper carries out a "how to" (guide_index.js) by pressing its buttons in order, where a person would. It stops with the
// control lit at a step only a person can finish: something to type or choose, or anything that would delete.
(function () {
  'use strict';
  const STOPS = /\b(delete|remove|reset|forget|erase|go live|start stream(?:ing)?|record)\b/i;
  // "Take the verse off the screen" is pressed only for someone who asked to take something off.
  const wanted = (title, text) => !/^How to (?:clear|take|stop|remove|delete)\b/i.test(title) || window.KairoHelperControlsLogic.saysAway(text);
  const DECK = '#svc-items-list > *';
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function find(step) { for (let i = 0; i < 14; i++) { const e = step.sel(); if (e) return e; await wait(80); } return null; }
  const pressable = (e) => e.matches('button, [role="menuitem"], [role="tab"], .svc-popover-item') && !e.disabled && !e.closest('.cs-select-wrapper');

  // Which deck or song: the one open, the only one, or the one picked here.
  function whichDeck(ui, go) {
    const rows = [...document.querySelectorAll(DECK)].filter((r) => r.dataset.id), open = rows.find((r) => r.dataset.id === String(activeItemId));
    if (open || rows.length === 1) { go(open || rows[0]); return; }
    if (!rows.length) { ui.say('This playlist is empty. Add something first.'); return; }
    ui.say('Which one?');
    ui.card(ui.row(...rows.slice(0, 12).map((r) => { const id = r.dataset.id; return ui.button(r.querySelector('.svc-item-title').textContent.trim(), () => go(document.querySelector(`#svc-items-list > [data-id="${CSS.escape(id)}"]`))); })));
  }
  async function run(ui, title, steps, deck) {
    const G = window.KairoGuide, walk = (from) => window.KairoTours.walk(G.tour(title, steps.slice(from)));
    ui.leave();
    for (let i = 0; i < steps.length; i++) {
      const step = G.tour(title, [steps[i]]).steps[0], menu = /^(Open a deck, )?(then )?right-click/i.test(steps[i][2]);
      if (steps[i][0]) await window.KairoTours.open(step);
      const e = i === 0 && deck && deck.isConnected ? deck : await find(step);
      if (!e || (menu && i > 0) || (!menu && !pressable(e)) || (i === steps.length - 1 && STOPS.test(e.textContent))) { walk(i); return; }
      if (menu) { const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })); } else e.click();
      await wait(150);
    }
  }
  // The first thing it does is one it can press, so there is something to do for someone.
  const can = (steps) => { const [, sel, text] = steps[0]; return sel === DECK || (typeof sel === 'string' && (/^(Press|Choose)\b/.test(text) || pressable(document.querySelector(sel) || document.body))) || (Array.isArray(sel) && /^(Press|Choose)\b/.test(text)); };
  function start(ui, title, steps) { if (steps[0][1] === DECK) whichDeck(ui, (row) => run(ui, title, steps, row)); else run(ui, title, steps); }
  window.KairoHelperSteps = { can, start, wanted };
})();
