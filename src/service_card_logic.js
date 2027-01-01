// KAIRO — what the order-of-service card in the left column says, with no page in it so it can be tested in Node.
//
// Four states: nothing planned (no parts), before the service (parts, none run yet), running (a part is on), and finished
// (every part done). A service stopped by hand between parts reads as "before" with the next part named.
// The arithmetic is service_plan.js.
(function (root) {
  'use strict';
  const SP = typeof module !== 'undefined' && module.exports ? require('./service_plan.js') : root.KairoServicePlan;

  // segments: the order of service as the server keeps it; serviceStart: 'HH:MM' or ''; nowMs;
  // opts.liveRemainingSec: the server's own countdown for the running part, when it is fresh (it wins over the clock here);
  // opts.moodColor(seg): the colour of the part's mood, or null; opts.clock(ms): a time of day as the computer writes it.
  function cardState(segments, serviceStart, nowMs, opts = {}) {
    const parts = (segments || []).filter((s) => s.included !== false || s.status === 'live');
    if (!parts.length) return { kind: 'none', text: 'Order of service', link: 'Plan it' };
    const clock = opts.clock || SP.timeOfDay;
    const set = SP.clockToMs(serviceStart, nowMs);
    const plan = SP.buildPlan(parts, SP.startOf(parts, serviceStart, nowMs) ?? nowMs, nowMs);
    const row = plan.rows[plan.liveIndex];
    const next = plan.rows[plan.nextIndex];
    // When the whole service ends, running late or early counted in: only when it has begun or has a start time, and every
    // part still to come has a length.
    const begun = plan.rows.some((r) => r.status !== 'pending');
    const ends = () => ((begun || set != null) && plan.rows.every((r) => r.status === 'done' || !r.unplanned) ? `Service ends ${clock(plan.projectedEndMs)}` : '');

    if (row) {
      if (typeof opts.liveRemainingSec === 'number') {
        row.remainingSec = opts.liveRemainingSec;
        row.overSec = opts.liveRemainingSec < 0 ? -opts.liveRemainingSec : 0;
      }
      const timed = row.remainingSec != null && !row.unplanned;
      const over = timed && row.overSec > 0;
      const total = (row.plannedEndMs - row.plannedStartMs) / 1000 + (Number(row.seg.extendedSec) || 0);
      const color = opts.moodColor ? opts.moodColor(row.seg) || null : null;
      return {
        kind: 'running', name: row.seg.name, over,
        count: !timed ? '' : over ? `${SP.clockText(row.overSec)} over` : `${SP.clockText(row.remainingSec)} left`,
        next: next ? `Next: ${next.seg.name}` : 'Last part',
        button: next ? 'Next part' : 'Finish',
        ends: ends(), color,
        pct: over ? 100 : timed && total > 0 ? Math.min(100, Math.max(0, 100 * (total - row.remainingSec) / total)) : 0,
      };
    }
    if (!next) return { kind: 'done', text: 'Service finished', button: 'Run again' };
    const anyDone = plan.rows.some((r) => r.status === 'done');
    if (anyDone) return { kind: 'before', title: 'Service paused', sub: `Next: ${next.seg.name}`, button: 'Next part', ends: ends() };
    return { kind: 'before', title: set != null ? `Starts ${clock(set)}` : 'Order of service', sub: `${next.seg.name} first`, button: 'Start service',
      ends: ends() && `${clock(set)} to ${clock(plan.projectedEndMs)}` };
  }

  // On a linked PC the card shows what the director has live (link/live.rs director_live), to look at: a worker starts nothing.
  function linkedState(view) {
    const live = view.live, down = (name, next) => ({ head: `Linked to ${view.director}`, name, next, dim: true });
    if (view.paused) return down('Linking paused', 'Resume it in Settings, Linked PCs');
    if (!view.connected) return view.clockOff ? down('Clocks differ', 'Set both PCs to the right time') : down('Not connected', `${view.director} isn’t answering`);
    const head = `Live on ${view.director}`;
    if (!live || typeof live !== 'object') return { head, name: 'Not shared yet', next: 'Allow it there, in Linked PCs', dim: true };
    const up = [live.screen, live.words].filter(Boolean).join(' · ');
    return { head, name: live.segment || 'No part running', next: up || 'Nothing on screen', dim: !live.segment };
  }

  const API = { cardState, linkedState };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoServiceCard = API;
})(typeof window !== 'undefined' ? window : null);
