// KAIRO — the order of service as a plan: each segment has a length (or an end time) in a set order, the service
// has a start time, and this works out the planned clock times, what has really happened, where the service is
// projected to end, and how far behind (or ahead) of plan it is. No UI and no clock of its own: everything is
// passed in, so it can be tested with fixed times (service_plan.test.js).
//
// A segment, as the server keeps it:
//   { id, name, order, status: 'pending'|'live'|'done', startedAt, endedAt (ms), extendedSec,
//     fixedAt: 'HH:MM'|null,   // starts at this clock time whatever came before
//     trigger: { params: { mode: 'duration'|'endAt', durationSec, endAtTime: 'HH:MM' } } }
'use strict';

(function (root) {
  // 'HH:MM' on the day of `dayMs` -> ms; null for anything else.
  function clockToMs(hhmm, dayMs) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    const d = new Date(dayMs);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    return d.getTime();
  }

  // The same clock time a day on (days: 1) or back (-1), the clocks' own change allowed for.
  const dayAway = (ms, days) => { const d = new Date(ms); d.setDate(d.getDate() + days); return d.getTime(); };
  // An end time: the next 'HH:MM' after `nowMs`. Today's, or tomorrow's when today's has gone by and tomorrow's is close
  // ("12:00 AM" set at 11:50 PM); otherwise today's, which has passed. The server says the same (clock.rs next_at).
  const OVERNIGHT_MS = 6 * 60 * 60 * 1000;
  function nextAt(hhmm, nowMs) {
    const today = clockToMs(hhmm, nowMs);
    if (today == null || today > nowMs) return today;
    const tomorrow = dayAway(today, 1);
    return tomorrow - nowMs <= OVERNIGHT_MS ? tomorrow : today;
  }
  // The time a part is pinned to, in a service (or after a part) that began at `startMs`: that day's, or the next day's when
  // that day's was more than half a day before it (12:00 AM in a service that began at 11 PM).
  const HALF_DAY_MS = 12 * 60 * 60 * 1000;
  function pinnedAt(hhmm, startMs) {
    const same = clockToMs(hhmm, startMs);
    return same != null && startMs - same > HALF_DAY_MS ? dayAway(same, 1) : same;
  }
  // When the service starts or started: its start time today, or, while a part runs, the one that part belongs to (a service
  // that went past midnight started yesterday). With no start time set, when its first part did. Null: nothing says.
  function startOf(segments, serviceStart, nowMs) {
    const list = [...(segments || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
    const live = list.find((s) => s.status === 'live' && s.startedAt);
    const set = clockToMs(serviceStart, live ? live.startedAt : nowMs);
    if (set != null) return live && set - live.startedAt > HALF_DAY_MS ? dayAway(set, -1) : set;
    const first = list.find((s) => s.startedAt);
    return first ? first.startedAt : null;
  }

  // Planned length in seconds, or null when the segment only has an end time (or nothing).
  function lengthSec(seg) {
    const p = (seg && seg.trigger && seg.trigger.params) || {};
    if (p.mode === 'duration' && Number(p.durationSec) > 0) return Number(p.durationSec);
    return null;
  }

  // segments (in any order), serviceStartMs (ms), nowMs (ms) ->
  //   { rows, plannedEndMs, projectedEndMs, driftSec, liveIndex, nextIndex }
  // A row: { seg, lengthSec, plannedStartMs, plannedEndMs, projStartMs, projEndMs, squeezedSec,
  //          status, elapsedSec, overSec, remainingSec, actualSec, unplanned }
  function buildPlan(segments, serviceStartMs, nowMs) {
    // A segment left out of the service (included: false) isn't in the plan, unless it is the one running.
    const list = [...(segments || [])].filter((s) => s.included !== false || s.status === 'live').sort((a, b) => (a.order || 0) - (b.order || 0));
    // Stopped between two parts: the next one starts now at the earliest.
    const paused = list.some((s) => s.status === 'done') && !list.some((s) => s.status === 'live');
    const rows = [];
    let plannedCursor = serviceStartMs;
    let projCursor = serviceStartMs;
    for (const seg of list) {
      const len = lengthSec(seg);
      const fixedMs = pinnedAt(seg.fixedAt, serviceStartMs);
      const plannedStartMs = fixedMs != null ? fixedMs : plannedCursor;
      const endAtMs = len == null && seg.trigger && seg.trigger.params && seg.trigger.params.mode !== 'duration'
        ? nextAt(seg.trigger.params.endAtTime, plannedStartMs) : null;
      const plannedEndMs = len != null ? plannedStartMs + len * 1000 : (endAtMs != null && endAtMs > plannedStartMs ? endAtMs : plannedStartMs);
      plannedCursor = plannedEndMs;

      const planLenMs = plannedEndMs - plannedStartMs;
      const extendedMs = (Number(seg.extendedSec) || 0) * 1000;
      const row = { seg, lengthSec: len, plannedStartMs, plannedEndMs, status: seg.status || 'pending',
        unplanned: planLenMs <= 0, squeezedSec: 0, elapsedSec: 0, overSec: 0, remainingSec: null, actualSec: null };

      if (row.status === 'done' && seg.startedAt) {
        row.projStartMs = seg.startedAt;
        row.projEndMs = seg.endedAt || seg.startedAt;
        row.actualSec = Math.round((row.projEndMs - row.projStartMs) / 1000);
        row.overSec = Math.max(0, row.actualSec - Math.round((planLenMs + extendedMs) / 1000));
        projCursor = row.projEndMs;
      } else if (row.status === 'live' && seg.startedAt) {
        row.projStartMs = seg.startedAt;
        row.elapsedSec = Math.max(0, Math.round((nowMs - seg.startedAt) / 1000));
        // One that ends at a clock time still does when it started late.
        const ownMs = endAtMs != null ? Math.max(0, nextAt(seg.trigger.params.endAtTime, seg.startedAt) - seg.startedAt) : planLenMs;
        const allowedMs = ownMs + extendedMs;
        const leftMs = seg.startedAt + allowedMs - nowMs;
        row.remainingSec = Math.round(leftMs / 1000);
        row.overSec = leftMs < 0 ? Math.round(-leftMs / 1000) : 0;
        // Still going: it ends at its time, or, once over, no earlier than now.
        row.projEndMs = Math.max(nowMs, seg.startedAt + allowedMs);
        projCursor = row.projEndMs;
      } else {
        // Waiting: it follows the one before, unless it is fixed to a clock time.
        let start = paused ? Math.max(projCursor, nowMs) : projCursor;
        if (fixedMs != null) {
          if (projCursor > fixedMs) row.squeezedSec = Math.round((projCursor - fixedMs) / 1000);
          start = fixedMs;
        }
        row.projStartMs = start;
        row.projEndMs = start + planLenMs;
        projCursor = row.projEndMs;
      }
      rows.push(row);
    }
    const last = rows[rows.length - 1];
    const plannedEndMs = last ? last.plannedEndMs : serviceStartMs;
    const projectedEndMs = last ? last.projEndMs : serviceStartMs;
    return {
      rows,
      plannedEndMs,
      projectedEndMs,
      driftSec: Math.round((projectedEndMs - plannedEndMs) / 1000),
      liveIndex: rows.findIndex((r) => r.status === 'live'),
      // The part Next part starts: after the one running. One skipped before it isn't next while it runs.
      nextIndex: rows.findIndex((r, i) => r.status === 'pending' && i > rows.findIndex((x) => x.status === 'live')),
    };
  }

  // The same service before and after time is added to the part running: the first part pinned to a clock time that what comes
  // before it would now run into, or further into. -> { name, at (ms), sec } or null.
  function newClash(was, plan) {
    const hit = plan.rows.find((r, i) => r.squeezedSec >= 60 && r.squeezedSec > (was.rows[i] ? was.rows[i].squeezedSec : 0));
    return hit ? { name: hit.seg.name, at: hit.projStartMs, sec: hit.squeezedSec } : null;
  }

  // What starts by itself now (Auto-Start), in the order to try: a part fixed to a clock time, the first part at the
  // service's start time, and the next part when the one running has had its time (with any minutes added). Only within
  // `graceMs` of its moment, so opening Kairo late sets nothing off. -> [{ id, key }], a key being one moment, to be used once.
  function dueParts(segments, serviceStart, nowMs, graceMs) {
    const list = [...(segments || [])].filter((s) => s.included !== false || s.status === 'live').sort((a, b) => (a.order || 0) - (b.order || 0));
    const due = (at) => at != null && nowMs >= at && nowMs < at + graceMs;
    const out = list.filter((s) => s.status === 'pending' && due(clockToMs(s.fixedAt, nowMs))).map((s) => ({ id: s.id, key: `fixed:${s.id}:${s.fixedAt}` }));
    const at = list.findIndex((s) => s.status === 'live');
    if (at < 0) {
      const first = list.find((s) => s.status === 'pending');
      if (first && !list.some((s) => s.status === 'done') && due(clockToMs(serviceStart, nowMs))) out.push({ id: first.id, key: `start:${serviceStart}` });
      return out;
    }
    const live = list[at], next = list.slice(at + 1).find((s) => s.status === 'pending');
    if (!live.startedAt || !next) return out;
    const len = lengthSec(live), extra = (Number(live.extendedSec) || 0) * 1000;
    const end = len != null ? live.startedAt + len * 1000 : nextAt(live.trigger && live.trigger.params && live.trigger.params.endAtTime, live.startedAt);
    const fixed = pinnedAt(next.fixedAt, live.startedAt);   // a part fixed to a later time waits for it
    if (end != null && due(end + extra) && !(fixed != null && fixed > nowMs)) out.push({ id: next.id, key: `after:${live.id}:${live.startedAt}:${extra}` });
    return out;
  }

  // 125 -> "2:05", 3725 -> "1:02:05"
  function clockText(sec) {
    const s = Math.max(0, Math.round(Math.abs(sec)));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
  }
  function timeOfDay(ms) {
    const d = new Date(ms);
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  const API = { buildPlan, newClash, dueParts, lengthSec, clockToMs, nextAt, startOf, clockText, timeOfDay };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoServicePlan = API;
})(typeof window !== 'undefined' ? window : null);
