// KAIRO — Settings' own rules, with no page in them so they can be tested in Node.
//
// Every setting saves the moment it changes and says so beside itself; a setting that could be changed in
// several places has one home, and the other places show its value and a "Change" link to the home.

(function (root) {
  'use strict';

  // How long the green "Saved" stays, and the red "could not save" (which the operator has to read).
  const SAVED_MS = 1500;
  const FAILED_MS = 5000;
  // A change the operator made is the one a save belongs to when it finishes this soon after.
  const FRESH_MS = 4000;

  // Where each shared setting is changed: the Settings page, and the field the link scrolls to and focuses.
  const HOMES = {
    engine: { pane: 'audio', field: 'speech-engine-toggle', name: 'Engine' },
    offlineModel: { pane: 'audio', field: 'offline-models', name: 'Offline model' },
    bibleVersion: { pane: 'language', field: 'lang-bible-version', name: 'Bible version' },
    credits: { pane: 'about', field: 'bible-copyrights', name: 'Bible sources' },
  };
  const homeOf = (kind) => HOMES[kind] || null;

  // "Engine: Offline" — the setting's name and what it is set to now.
  function homeLine(kind, value) {
    const home = HOMES[kind];
    if (!home) return '';
    const v = String(value == null ? '' : value).trim();
    return v ? `${home.name}: ${v}` : home.name;
  }

  // The server's two spellings of the offline engine.
  const engineName = (engine) => (engine === 'browser' || engine === 'offline' ? 'Offline' : 'Deepgram');
  const sameEngine = (a, b) => engineName(a) === engineName(b);

  // What the line beside a setting says once its save finished. `what` names the setting when "Saved" alone
  // would not be clear; never a value (a key is never printed).
  function saveNote(ok, what) {
    if (ok) return { text: 'Saved', kind: 'ok', ms: SAVED_MS };
    return { text: what ? `Couldn’t save ${what}` : 'Couldn’t save', kind: 'bad', ms: FAILED_MS };
  }

  // Whether a save that just finished belongs to the control the operator last changed.
  const fresh = (changedAt, now) => !!changedAt && now >= changedAt && now - changedAt <= FRESH_MS;

  // Where the note goes: right of the control, else left of it, else tucked inside its right edge. A control that is
  // a card (`inside`) always has it inside, at the top, where its title is.
  // `rect` is the control, `bounds` the dialog, `size` the note; all { left, top, width, height } (right/bottom derived).
  function place(rect, bounds, size, inside) {
    const gap = 8;
    const top = Math.round(rect.top + (inside ? gap + 2 : (rect.height - size.height) / 2));
    const right = rect.left + rect.width;
    if (inside) return { left: Math.round(right - gap - size.width), top };
    if (right + gap + size.width <= bounds.left + bounds.width - gap) return { left: Math.round(right + gap), top };
    if (rect.left - gap - size.width >= bounds.left + gap) return { left: Math.round(rect.left - gap - size.width), top };
    return { left: Math.round(right - gap - size.width), top };
  }

  const api = { SAVED_MS, FAILED_MS, FRESH_MS, HOMES, homeOf, homeLine, engineName, sameEngine, saveNote, fresh, place };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoSettingsLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
