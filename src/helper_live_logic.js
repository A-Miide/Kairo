// KAIRO — the helper: what a request typed in plain words does to what is running now. "Show John 3:16", "next slide", "stop
// listening", "turn off the mood". Pure: helper_live.js gives it the names there are and does what it answers.
(function (root) {
  'use strict';
  const logic = () => root.KairoHelperLogic || (typeof require === 'function' ? require('./helper_logic.js') : null);
  const edits = () => root.KairoHelperEditLogic || (typeof require === 'function' ? require('./helper_edit_logic.js') : null);
  const plain = (s) => logic().plainText(s);
  const LEAD = /^(?:(?:please|now|can you|could you|will you|i want to|i want you to|let['’]?s|kairo)[\s,]+)+/i;
  const ON_SCREEN = /\s+(?:(?:up|back|out)\s+)?(?:on|to|onto|up on)\s+(?:the\s+|all\s+|every\s+)*(?:main\s+)?(?:screens?|projectors?|displays?|tvs?|everyone|audience|church)\s*$/i;
  // The one a name means: its whole name first, else the only one that holds it.
  function byName(name, list) {
    const q = plain(name), same = list.filter((x) => plain(x.name) === q);
    const hits = same.length ? same : q.length > 2 ? list.filter((x) => ` ${plain(x.name)} `.includes(` ${q} `)) : [];
    return hits.length === 1 || same.length ? hits[0] : null;
  }

  // The mood a request is about: { live: 'mood', does: 'on' | 'off' | 'delete', id, name }. `id` null: no mood has that name; no
  // `name`: the moods as a whole. Null when it asks for a new one.
  function moodIn(t, moods) {
    if (!/\bmoods?\b/i.test(t) || /\b(?:new|make|create|build|called|copy|duplicate|rename|change|edit|every|each)\b/i.test(t)) return null;
    const m = /^(?:turn|switch|put|take)\s+(on|off|up|down)\s+(?:the\s+|my\s+|our\s+)?(.*?)\s*\bmoods?$/i.exec(t) || /^(?:turn|switch|put|take)\s+(?:the\s+|my\s+|our\s+)?(.*?)\s*\bmoods?\s+(on|off|up|down)$/i.exec(t);
    const on = /^(?:start|use|show|run|go to|switch to|turn to)\s+(?:the\s+|my\s+|our\s+)?(.*?)\s*\bmoods?$/i.exec(t), off = /^(?:stop|end|clear|remove|hide)\s+(?:the\s+|my\s+|our\s+)?(.*?)\s*\bmoods?$/i.exec(t), drop = /^delete\s+(?:the\s+|my\s+)?(.+?)\s+mood$/i.exec(t);
    const side = m && (/^(?:on|off|up|down)$/i.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]]);
    const [does, name] = side ? [/^(?:on|up)$/i.test(side[0]) ? 'on' : 'off', side[1]] : drop ? ['delete', drop[1]] : on ? ['on', on[1]] : off ? ['off', off[1]] : [];
    if (!does || /^(?:a|an|some)\b/i.test(name)) return null;
    const hit = name && byName(name, moods);
    // "Turn on blue mood", with none called that: it is still to be made.
    if (name && !hit && does === 'on' && !/\b(?:the|my|our)\b/i.test(t)) return null;
    return { live: 'mood', does, id: hit ? hit.id : null, name: hit ? hit.name : name };
  }

  // What a screen shows: { live: 'layers', screens, on, off, only }, the layers by their keys. "Hide lyrics on lower thirds",
  // "set lower thirds to show only verses", "turn off slides on the main screen".
  const LAYERS = [['bible', /\b(?:bible|verses?|scriptures?)\b/i], ['slide', /\b(?:slides?|lyrics?|songs?)\b/i], ['media', /\b(?:media|videos?|pictures?|backgrounds?)\b/i], ['timer', /\b(?:timers?|countdowns?|clock)\b/i]];
  function layersIn(t, screens) {
    const m = /^(?:turn|switch)\s+(on|off)\s+(.+?)\s+(?:on|for|from)\s+(?:the\s+)?(.+)$/i.exec(t) || /^(show|hide|show only|only show|remove|stop showing|don['’]?t show)\s+(.+?)\s+(?:on|for|from)\s+(?:the\s+)?(.+)$/i.exec(t);
    const n = !m && /^(?:set|make|let|have)\s+(?:the\s+)?(.+?)\s+(?:to\s+)?(show only|only show|just show|show just|show|hide)\s+(.+)$/i.exec(t);
    const [does, what, where] = m ? [m[1], m[2], m[3]] : n ? [n[2], n[3], n[1]] : [];
    if (!does) return null;
    const words = what.replace(/^only\s+/i, ''), keys = LAYERS.filter(([, re]) => re.test(words)).map(([k]) => k);
    // Every word has to be a layer's: "show John 3:16 on the projector" is a verse.
    const rest = LAYERS.reduce((s, [, re]) => s.replace(new RegExp(re.source, 'gi'), ' '), words).replace(/\b(?:the|and|only|just|layers?|text)\b|,/gi, ' ').trim();
    if (!keys.length || rest) return null;
    const place = where.replace(/\s+(?:screen|output|display)$/i, ''), hit = byName(where, screens) || byName(place, screens), main = /^main$/i.test(place) && screens.filter((s) => s.type === 'display');
    const on = main ? main.slice(0, 1).map((s) => s.id) : hit ? [hit.id] : logic().screensIn(where, screens);
    // "Show the timer on the screens" puts it on the ones that don't have it; which screen is asked when none was named.
    return { live: 'layers', screens: on, keys, does: /only|just/i.test(does) || /^only\s/i.test(what) ? 'only' : /^(?:on|show)$/i.test(does) ? 'on' : 'off' };
  }

  // `here`: { items, moods, playlists, macros, screens, views } as [{ id, name }], and `versions` as names. Returns { live, ... } or null:
  // 'clear' { layer }, 'back', 'layers' as above, 'transition' { of, to }, 'preview' { id, name }, 'mic' { to }, 'undo' { of }, 'mute' 'blackout' { run }, 'language' { of, to },
  // 'find' { query, of }, 'look' { query }, 'listen' 'stream' 'record' 'screens' { run }, 'step' { dir }, 'slide' { n }, 'verse' { query }, 'item' { id, name }, 'mood' as above,
  // 'countdown' (stop it), 'playlist' { id, name }, 'macro' { id, name }, 'music' { does }, 'level' { to }, 'lights' { colour, name }, 'version' { name }.
  function read(text, here = {}) {
    const { items = [], moods = [], playlists = [], macros = [], versions = [], screens = [], views = [] } = here;
    const t = String(text || '').trim().replace(LEAD, '').replace(/[\s,]+(?:please|now|again|thanks|thank you)$/i, '').replace(/[.!]+$/, '').trim();
    if (!t || t.length > 120 || /\n|\?$/.test(t) || logic().asksWhere(t)) return null;
    let m = /^(start|begin|resume|turn on|switch on|stop|end|pause|turn off|switch off)\s+(?:the\s+)?(listening|transcribing|transcription|stream(?:ing)?|live ?stream(?:ing)?|record(?:ing)?)(?:\s+(?:the|this)\s+(?:service|sermon))?$/i.exec(t);
    if (m) return { live: /rec/i.test(m[2]) ? 'record' : /stream/i.test(m[2]) ? 'stream' : 'listen', run: !/^(?:stop|end|pause|(?:turn|switch) off)$/i.test(m[1]) };
    if (/^go live$/i.test(t)) return { live: 'stream', run: true };
    if (/^record(?:\s+(?:the|this)\s+(?:service|sermon))?$/i.test(t)) return { live: 'record', run: true };

    m = /^(?:(?:go|move|skip|show|step)\s+(?:to\s+)?(?:on\s+to\s+)?)?(?:the\s+)?(next|previous|prev)(?:\s+(?:one|verse|slide|line|lyrics?))?$/i.exec(t) || /^(?:go\s+|move\s+|step\s+)?(back|forward)(?:\s+(?:one|a|1))?(?:\s+(?:verse|slide|line))?$/i.exec(t);
    if (m) return { live: 'step', dir: /^(?:next|forward)$/i.test(m[1]) ? 1 : -1 };
    m = /^(?:go to|jump to|show|send|put up|display)\s+(?:the\s+)?slide\s+(?:number\s+)?(\d{1,3})$/i.exec(t.replace(ON_SCREEN, ''));
    if (m) return { live: 'slide', n: +m[1] };

    m = /^(?:clear|blank|black\s?out|blackout|empty|wipe)\s+(?:out\s+|off\s+)?(?:all\s+)?(?:of\s+)?(?:the\s+|every\s+|my\s+)*(?:screens?|projectors?|displays?|outputs?|everything|all)(?:\s+(?:off|on|from)\s+(?:the\s+)?screens?)?$/i.exec(t) || /^(?:take|get)\s+everything\s+(?:off|down)(?:\s+(?:of\s+)?(?:the\s+)?screens?)?$/i.exec(t);
    if (m) return { live: 'clear', layer: 'all' };
    m = /^(?:take|clear|remove|hide|stop|get)\s+(?:off\s+|down\s+)?(?:the\s+|this\s+|that\s+)?(bible|verse|scripture|slide|lyrics|words|song|video|picture|image|media|background|timer|countdown)(?:\s+layer)?\s+(?:(?:down|off|out|away)|(?:(?:off|from|on)\s+)(?:of\s+)?(?:the\s+|my\s+)?(?:screens?|projectors?|displays?))$/i.exec(t);
    if (m) { const w = m[1].toLowerCase(); return { live: 'clear', layer: /bible|verse|script/.test(w) ? 'bible' : /slide|lyric|word|song/.test(w) ? 'slide' : /timer|count/.test(w) ? 'timer' : 'media' }; }
    if (/^(?:put|bring|get)\s+(?:it|that|everything|the (?:last|previous) (?:verse|slide|one))\s+back(?:\s+(?:up|on))?(?:\s+(?:on\s+)?(?:the\s+)?screens?)?$/i.test(t)) return { live: 'back' };
    const layer = layersIn(t, screens);
    if (layer) return layer;
    m = /^(?:change|set|make|switch)\s+(?:the\s+)?(?:(screen|slide|words?|verse|lyrics?|media|video|picture|background)\s+)?transitions?\s+(?:to\s+)?(?:an?\s+)?(fade|slide|cut)$/i.exec(t);
    if (m) return { live: 'transition', of: /media|video|picture|background/i.test(m[1] || '') ? 'media' : 'words', to: m[2].toLowerCase() };
    m = /^(?:show|watch|see|put)\s+(?:me\s+)?(?:the\s+)?(.+?)\s+(?:in|on)\s+(?:the\s+)?preview$/i.exec(t);
    if (m) { const x = /^main(?: screen)?$/i.test(m[1]) ? { id: 'main', name: 'Main' } : byName(m[1].replace(/\s+(?:screen|output)$/i, ''), views); return { live: 'preview', id: x ? x.id : null, name: x ? x.name : m[1] }; }
    m = /^(?:change|set|switch)\s+(?:the\s+|my\s+)?(?:mic|microphone|sound input|audio input)\s+to\s+(?:the\s+)?(.+)$/i.exec(t) || /^(?:use|pick|choose|listen (?:to|through|with))\s+(?:the\s+|my\s+)?(.+?)\s+(?:mic|microphone)$/i.exec(t) || /^(?:use|pick|choose)\s+(?:the\s+)?(.+?)\s+(?:as|for)\s+(?:the\s+)?(?:mic|microphone|sound input|audio input)$/i.exec(t);
    if (m) return { live: 'mic', to: m[1].replace(/\s+(?:mic|microphone)$/i, '') };
    m = /^undo\s+(?:the\s+|my\s+)?(?:last\s+)?(?:changes?\s+(?:to|in|on)\s+)?(?:the\s+)?(lights?|screens?|room|moods?)(?:\s+changes?)?$/i.exec(t);
    if (m) return { live: 'undo', of: /^light/i.test(m[1]) ? 'lights' : 'screens' };
    m = /^(mute|unmute)\s+(?:the\s+)?(?:videos?|media|sound|audio)$/i.exec(t);
    if (m) return { live: 'mute', run: /^mute/i.test(m[1]) };
    m = /^(?:turn\s+)?(?:the\s+)?(?:lights?\s+)?blackout(?:\s+(?:the\s+)?lights?)?(?:\s+(on|off))?$/i.exec(t) || /^turn\s+(on|off)\s+(?:the\s+)?(?:lights?\s+)?blackout$/i.exec(t) || /^black\s?out\s+(?:the\s+)?lights?$/i.exec(t);
    if (m) return { live: 'blackout', run: !/^off$/i.test(m[1] || '') };
    m = /^(?:the\s+)?(?:preacher|pastor|speaker|sermon)\s+(?:speaks|is speaking|preaches|is preaching|is|will speak)\s+(?:in\s+)?(\p{L}+)$/iu.exec(t);
    if (m) return { live: 'language', of: 'preacher', to: m[1] };
    m = /^(?:show|put|add|use|set)\s+(?:the\s+)?(\p{L}+)\s+(?:translation\s+)?(?:under|below|beside|with|as)\s+(?:the\s+|a\s+)?(?:verses?|bible|scriptures?|english|second language|slides?)(?:\s+(?:verses?|text))?$/iu.exec(t) || /^show\s+(?:the\s+)?(\p{L}+)\s+translation$/iu.exec(t);
    if (m && /^\p{Lu}/u.test(m[1]) || m && /^(?:yoruba|igbo|hausa|french|spanish|portuguese|german|swahili|korean|chinese|arabic|tagalog|italian|russian|hindi|dutch)$/i.test(m[1])) return { live: 'language', of: 'second', to: m[1] };
    m = /^(?:find|search(?:\s+for)?|look for|look up)\s+(?:me\s+)?(?:the\s+|a\s+)?(?:(songs?|hymns?|verses?|scriptures?|passages?)\s+(?:called\s+|named\s+|about\s+|with\s+)?)?(?!(?:slides?|settings?|help)\b)(.+)$/i.exec(t);
    if (m) return logic().isVerse(m[2]) ? { live: 'look', query: m[2] } : { live: 'find', query: m[2], of: /^[vsp](?:erse|cripture|assage)/i.test(m[1] || '') ? 'bible' : 'songs' };

    const mood = moodIn(t, moods);
    if (mood) return mood;
    if (/^(?:stop|end|cancel|finish)\s+(?:the\s+|this\s+)?(?:countdown|timer|clock)$/i.test(t)) return { live: 'countdown' };
    m = /^(?:(?:switch|go|change|move)\s+(?:back\s+)?to|open|use|load)\s+(?:the\s+|my\s+)?(?:playlist\s+(?:called\s+)?(.+)|(.+?)\s+playlist)$/i.exec(t);
    if (m) { const p = byName(m[1] || m[2], playlists); return { live: 'playlist', id: p ? p.id : null, name: p ? p.name : m[1] || m[2] }; }
    m = /^(?:run|start|do|play|trigger)\s+(?:the\s+|my\s+)?(.+?)(\s+macro)?$/i.exec(t);
    if (m) { const x = byName(m[1], m[2] ? macros : macros.filter((k) => plain(k.name) === plain(m[1]))); if (x || m[2]) return { live: 'macro', id: x ? x.id : null, name: x ? x.name : m[1] }; }

    m = /^(play|start|resume|turn on|pause|stop|turn off|fade(?:\s+out)?)\s+(?:the\s+|some\s+|my\s+)?(?:background\s+|walk[ -]?in\s+|pre-?service\s+)?(?:music|audio track)(?:\s+out)?$/i.exec(t) || /^(next|previous)\s+(?:song|track)\s+(?:of|in)\s+the\s+music$/i.exec(t);
    if (m) return { live: 'music', does: { play: 'play', start: 'play', resume: 'play', 'turn on': 'play', pause: 'pause', next: 'next', previous: 'prev' }[m[1].toLowerCase()] || 'fadeOut' };
    m = /^(?:turn|switch)\s+(on|off)\s+(?:all\s+)?(?:the\s+)?(audience|stage)\s+(?:screens?|monitors?)$/i.exec(t) || /^(?:turn|switch)\s+(?:all\s+)?(?:the\s+)?(audience|stage)\s+(?:screens?|monitors?)\s+(on|off)$/i.exec(t);
    if (m) { const on = /^(?:on|off)$/i.test(m[1]) ? m[1] : m[2], who = on === m[1] ? m[2] : m[1]; return { live: 'screens', group: who.toLowerCase(), run: /^on$/i.test(on) }; }
    m = /^(?:dim|set|turn|bring|put|raise|lower|fade)\s+(?:down\s+|up\s+)?(?:all\s+)?(?:the\s+)?(?:lights?(?:\s+(?:level|brightness))?|master level|lighting)\s+(?:down\s+|up\s+)?(?:to|at)\s+(\d{1,3})\s*(?:%|percent)?$/i.exec(t);
    if (m && +m[1] <= 100) return { live: 'level', to: +m[1] };

    m = /^(?:make|turn|set|change|put)\s+(?:all\s+)?(?:the\s+)?lights?\s+(?:to\s+|on\s+)?((?:(?:dark|deep|light|pale)\s+)?[a-z]+|#[0-9a-f]{6})$/i.exec(t);
    const paint = m && edits().colours(m[1])[0];
    if (paint) return { live: 'lights', colour: paint, name: m[1].toLowerCase() };
    m = /^(?:switch|change|go)\s+(?:it\s+)?(?:back\s+)?to\s+(?:the\s+)?(.+?)(?:\s+(?:bible|version|translation))*$/i.exec(t) || /^(?:show|read|put|give)\s+(?:it|this|that|the verse)\s+in\s+(?:the\s+)?(.+?)(?:\s+(?:bible|version|translation))*$/i.exec(t) || /^use\s+(?:the\s+)?(.+?)(?:\s+(?:bible|version|translation))*$/i.exec(t.replace(ON_SCREEN, ''));
    const version = m && versions.find((v) => plain(v) === plain(m[1]) || plain(v).split(' ')[0] === plain(m[1]));
    if (version) return { live: 'version', name: version };

    // One that isn't here: said, not guessed at.
    const bible = /^(?:switch|change|set)\s+(?:the\s+)?(?:bible|version|translation)(?:\s+(?:version|translation))?\s+to\s+(?:the\s+)?(.+?)(?:\s+(?:bible|version|translation))*$/i.exec(t);
    if (bible) { const v = versions.find((x) => plain(x) === plain(bible[1]) || plain(x).split(' ')[0] === plain(bible[1])); return v ? { live: 'version', name: v } : { live: 'version', name: null, asked: bible[1] }; }

    // "Put" alone is as likely the playlist's: it has to say the screen.
    const put = /^(?:put|get|throw)\s+(?:up\s+)?/i.test(t);
    m = (!put || ON_SCREEN.test(t) || /^put\s+up\s/i.test(t) || /\s+up$/i.test(t)) && /^(?:show|display|put(?:\s+up)?|send|bring\s+up|project|get|throw|go\s+to|open|turn\s+to)\s+(?:me\s+)?(?:up\s+)?(.+)$/i.exec(t);
    if (!m) return null;
    const what = m[1].replace(ON_SCREEN, '').replace(/\s+up$/i, '').trim(), bare = what.replace(/^(?:the\s+)?(?:verse|scripture|passage|song|hymn|lyrics (?:of|for)|deck|slides)\s+/i, '');
    if (logic().isVerse(bare)) return { live: 'verse', query: bare };
    const item = byName(bare, items);
    return item ? { live: 'item', id: item.id, name: item.name } : null;
  }

  const api = { read };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoHelperLiveLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
