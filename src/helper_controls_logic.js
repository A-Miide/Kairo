// KAIRO — the helper: which of the app's own controls a request is about, and what to do to it. Pure; helper_controls.js reads the
// controls off the page and works them. A control: { name, group, page, kind, options }, kind 'switch' 'list' 'number' 'text' 'button'.
(function (root) {
  'use strict';
  const FILLER = new Set('a an the my our your this that please can could you i we want need to for of in on at it its is be with from and me make set change switch turn put use enable disable activate deactivate stop start show hide open press click run do go let just setting settings option button control app kairo kairos'.split(' '));
  const plain = (s) => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}.\s]/gu, ' ').replace(/\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();
  const stem = (w) => (/\d/.test(w) ? w : w.replace(/(?<=\w{3})(ing|ed|es|s)$/, '').replace(/(?<=\w{3})e$/, ''));
  const every = (s) => plain(s).split(' ').filter(Boolean);
  const words = (s) => every(s).filter((w) => !FILLER.has(w)).map(stem);
  // Words people use for the same thing.
  const SAME = ['mic microphone input', 'screen display output projector', 'version translation', 'auto automatic', 'colour color', 'song lyric', 'slide deck', 'loud volume', 'fps rate', 'stream streaming', 'scripture verse bible', 'video media'].map((g) => g.split(' ').map(stem));
  const like = (w, list) => list.some((v) => v === w || (w.length > 4 && v.startsWith(w)) || (v.length > 4 && w.startsWith(v)));
  const akin = (w, list) => like(w, list) || SAME.some((g) => g.includes(w) && g.some((x) => like(x, list)));

  // "turn on auto-send", "set the frame rate to 60", "frame rate 60", "press play test sound".
  function wants(text) {
    return { ...asks(text), said: String(text || '') };
  }
  function asks(text) {
    const t = String(text || '').trim().replace(/[.!]+$/, '');
    let m = /^(?:please |can you |could you )*(?:turn|switch)\s+(on|off)\s+(.+)$/i.exec(t) || null;
    if (m) return { does: m[1].toLowerCase(), about: m[2] };
    m = /^(?:please |can you |could you )*(?:turn|switch|put|set)\s+(.+?)\s+(?:to )?(on|off)$/i.exec(t);
    if (m) return { does: m[2].toLowerCase(), about: m[1] };
    m = /^(?:please |can you |could you )*(enable|activate|allow|disable|deactivate)\s+(.+)$/i.exec(t);
    if (m) return { does: /^(dis|de)/i.test(m[1]) ? 'off' : 'on', about: m[2] };
    m = /^(?:please |can you |could you )*(?:hide|stop showing|don['’]?t show|do not show)\s+(?:the )?(.+)$/i.exec(t);
    if (m) return { does: 'off', about: `show ${m[1]}` };
    m = /^(?:please |can you |could you )*(?:set|change|switch|make|put|turn)\s+(.+?)\s+(?:to|at|=)\s+(.+)$/i.exec(t) || /^(.+?)\s*=\s*(.+)$/.exec(t);
    if (m) return { does: 'set', about: m[1], value: m[2] };
    m = /^(?:please |can you |could you )*(?:press|click|run|open|do)\s+(.+)$/i.exec(t);
    if (m) return { does: 'press', about: m[1] };
    return { does: 'any', about: t.replace(/^(?:please |can you |could you )+/i, '') };
  }

  const FITS = { on: ['switch'], off: ['switch'], set: ['list', 'number', 'text'], press: ['button'], any: ['switch', 'list', 'number', 'text', 'button'] };
  // The choice in a list that a value names; the shortest that holds every word of it.
  function optionFor(options, value) {
    const v = every(value).map(stem);
    if (!v.length) return null;
    const hits = (options || []).filter((o) => { const own = every(o.text).map(stem); return v.every((w) => own.some((x) => x === w || (w.length > 1 && x.startsWith(w)))); });
    const exact = hits.find((o) => plain(o.text) === plain(value));
    return exact || hits.sort((a, b) => a.text.length - b.text.length)[0] || null;
  }
  // A button that takes something off the screens, or stops it, is only for a request that says so: "show the slide layer" is not
  // "Clear slide". One that starts something is not for a request to stop it.
  const AWAY = /^(?:clear|take|stop|end|close|hide|remove|delete|mute|blank)\b/, SAYS_AWAY = /\b(?:clear|take|remove|delete|stop|end|hide|blank|black|close|mute|off|down|wipe|empty|rid|kill|cut)\b/;
  const STARTS = /^(?:start|begin|go live|record)\b/, SAYS_STOP = /\b(?:stop|end|pause|finish)\b/;
  const saysAway = (text) => SAYS_AWAY.test(plain(text));
  const against = (c, said) => c.kind === 'button' && said != null && ((AWAY.test(plain(c.name)) && !saysAway(said)) || (STARTS.test(plain(c.name)) && SAYS_STOP.test(plain(said))));
  // How well a control answers: every word that counts has to be in its name, its group or its page, one at least in its name.
  function rate(c, asked) {
    const q = words(asked.about), name = words(c.name), around = words(`${c.group || ''} ${c.page || ''}`);
    if (!q.length || !FITS[asked.does].includes(c.kind) || against(c, asked.said)) return { score: 0, all: false };
    let score = 0, hit = 0, named = 0;
    for (const w of q) {
      const got = like(w, name) ? 3 : akin(w, name) ? 2 : like(w, around) ? 1.2 : akin(w, around) ? 0.8 : 0;
      score += got; if (got) hit++; if (got >= 2) named++;
    }
    if (!named) return { score: 0, all: false };
    if (asked.does === 'set' && c.kind === 'list' && !optionFor(c.options, asked.value)) score -= 2;
    if (asked.does === 'set' && c.kind === 'number' && !/\d/.test(asked.value)) return { score: 0, all: false };
    return { score: score - Math.max(0, name.length - named) * 0.4 + (c.near ? 0.3 : 0) + (plain(c.name) === plain(asked.about) ? 1 : 0), all: hit === q.length };
  }
  // { control, sure, others }: sure when one control answers every word and no other comes close.
  function find(controls, asked, limit = 6) {
    const list = controls.map((control) => ({ control, ...rate(control, asked) })).filter((x) => x.score > 0 && (x.all || x.score >= 3 * words(asked.about).length * 0.75)).sort((a, b) => b.score - a.score || Number(b.all) - Number(a.all));
    if (!list.length) return null;
    const [first, second] = list;
    return { control: first.control, all: first.all, sure: first.all && (!second || !second.all || first.score - second.score >= 0.4), others: list.slice(0, limit).filter((x) => x.score >= first.score * 0.6).map((x) => x.control) };
  }
  // Asked about before they are pressed: they take something away, or go out to other people.
  const RISKY = /\b(download|install|delete|remove|reset|forget|disconnect|replace|erase|restore|clear all|clear transcript|clear history|sign out|unlink|uninstall|update restart|restart|go live|start stream(?:ing)?|record|start service|end service|send report)\b/i;
  const risky = (c) => c.kind === 'button' && RISKY.test(plain(c.name));
  // Typed by the person alone, never through the helper.
  const secret = (c) => c.secret || (c.kind === 'text' && /\b(password|passcode|stream key|api key|token|secret|pairing code)\b/i.test(c.name));

  const api = { saysAway, wants, find, rate, optionFor, risky, secret, plain };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoHelperControlsLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
