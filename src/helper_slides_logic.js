// KAIRO — the helper: a job on the slides of a deck or song, or on where it is kept, said in plain words. "Put 2 lines on each
// slide", "duplicate slide 2", "copy Way Maker to the Midweek playlist". Pure; helper_slides.js does what this answers.
(function (root) {
  'use strict';
  const logic = () => root.KairoHelperLogic || (typeof require === 'function' ? require('./helper_logic.js') : null);
  const plain = (s) => logic().plainText(s);
  const LEAD = /^(?:(?:please|now|can you|could you|will you|i want to|i want you to|let['’]?s|kairo)[\s,]+)+/i;
  const WORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: -1 };
  const num = (s) => (/^\d+$/.test(s) ? Number(s) : WORD[String(s).toLowerCase()] || null);
  const N = `(\\d{1,3}|${Object.keys(WORD).join('|')})`;
  const bare = (s) => String(s || '').trim().replace(/^(?:the|my)\s+/i, '').replace(/^(?:song|deck|slides)\s+(?=\S)/i, '').replace(/^["“'‘]|["”'’]$/g, '').trim();
  const SELF = /^(?:it|this|that|them|these|this (?:song|deck|one)|(?:the|my)?\s*(?:slides?|song|deck|lyrics|words))$/i;
  const name = (s) => { const t = String(s || '').trim(); return !t || SELF.test(t) ? '' : bare(t).replace(/\s+(?:song|deck|slides)$/i, ''); };
  const re = (s) => new RegExp(s, 'i');

  const LINES = [re(`^(?:put|show|set|use|have|make)?\\s*(?:it\\s+)?(?:to\\s+)?${N}\\s+lines?\\s+(?:on|per|for|in|a|to)\\s*(?:each|every|a|the)?\\s*slides?(?:\\s+(?:for|in|of|on)\\s+(.+))?$`), re(`^(?:split|break|cut)\\s+(.+?)\\s+(?:into|by|every|at)\\s+${N}\\s+lines?(?:\\s+(?:each|a slide|per slide|slides))?$`)];
  const EVERY = re(`^(?:move|change|advance|turn|switch|go through|play|run|auto[- ]?advance|loop)\\s+(.+?)\\s+(?:on\\s+|over\\s+|forward\\s+|by (?:itself|themselves)\\s+)?(?:every|each)\\s+${N}\\s*(s|secs?|seconds?|mins?|minutes?)$`);
  const HOLD = /^(?:stop|don['’]?t let|keep)\s+(?:the\s+)?(.+?)\s+(?:from\s+)?(?:moving|changing|advancing|move|change)\s+(?:on\s+)?by (?:itself|themselves)$/i;
  const ONE = re(`^(duplicate|copy|delete|remove|edit|open|design)\\s+(?:the\\s+)?(?:words?\\s+(?:on|of|in)\\s+)?(?:the\\s+)?(?:slide\\s+(?:number\\s+)?${N}|(first|second|third|fourth|fifth|last)\\s+slide)(?:\\s+(?:of|in|on|from)\\s+(.+))?$`);
  const PUT = re(`^(?:add|put|insert|draw)\\s+(?:an?\\s+|the\\s+|some\\s+)?(text|words|picture|photo|image|shape|rectangle|box|circle|ellipse|triangle|diamond|pill|qr(?:\\s*code)?)(?:\\s+(?:saying|that says|with the words)\\s+(.+?))?(?:\\s+(?:to|on|in)\\s+(?:the\\s+)?(?:slide(?:\\s+(?:number\\s+)?${N})?|(first|second|third|fourth|fifth|last)\\s+slide|(?:this|current)\\s+slide)(?:\\s+(?:of|in)\\s+(.+))?)?$`);

  // `playlists` are names. Answers { slides, ... } or null: 'lines' { n, name }, 'every' { sec, name } (0 stops it), 'duplicate' 'delete'
  // 'edit' 'design' { slide, name } (-1 the last), 'put' { what, says, slide, name }, 'undelete', 'to' { name, playlist, move }, 'place' { name, at,
  // by }, 'export' { name } or { playlist }, 'find' { text }, 'thumbs' { by }, 'layers'.
  function read(text, playlists = []) {
    const t = String(text || '').trim().replace(LEAD, '').replace(/[\s,]+(?:please|now|thanks|thank you)$/i, '').replace(/[.!]+$/, '').trim();
    if (!t || t.length > 160 || /\n|\?$/.test(t) || logic().asksWhere(t)) return null;
    let m = LINES[0].exec(t);
    if (m && num(m[1]) > 0) return { slides: 'lines', n: num(m[1]), name: name(m[2]) };
    m = LINES[1].exec(t);
    if (m && num(m[2]) > 0) return { slides: 'lines', n: num(m[2]), name: name(m[1]) };
    m = EVERY.exec(t);
    if (m && num(m[2]) > 0) return { slides: 'every', sec: num(m[2]) * (/^m/i.test(m[3]) ? 60 : 1), name: name(m[1]) };
    m = HOLD.exec(t);
    if (m) return { slides: 'every', sec: 0, name: name(m[1]) };
    if (/^(?:bring|get|put)\s+back\s+(?:the\s+|my\s+|that\s+)?(?:deleted\s+|removed\s+|last\s+)*(?:slides?|song|deck)$/i.test(t) || /^(?:undo|restore)\s+(?:the\s+|my\s+)?(?:deleted?|removed)\s*(?:slides?|song|deck)?$/i.test(t)) return { slides: 'undelete' };
    m = ONE.exec(t);
    if (m) { const does = { copy: 'duplicate', remove: 'delete', open: 'edit' }[m[1].toLowerCase()] || m[1].toLowerCase(); return { slides: does, slide: num(m[2] || m[3]), name: name(m[4]) }; }
    m = /^(?:change|edit|fix|correct)\s+(?:the\s+)?(?:words|lyrics|text)\s+(?:of|in|on|for)\s+(.+)$/i.exec(t);
    if (m && !/\b(?:slides?|bible|verses?|screens?|timer|theme|outputs?)\b/i.test(m[1]) || m && SELF.test(m[1])) return { slides: 'edit', slide: 1, name: name(m[1]) };
    m = PUT.exec(t);
    if (m && (m[3] || m[4] || /\bslide\b/i.test(t) || /^qr/i.test(m[1]))) {
      const w = m[1].toLowerCase(), what = /^qr/.test(w) ? 'qr' : { words: 'text', photo: 'picture', image: 'picture', rectangle: 'rect', box: 'rect', shape: 'rect', circle: 'ellipse' }[w] || w;
      return { slides: 'put', what, says: (m[2] || '').replace(/^["“]|["”]$/g, ''), slide: num(m[3] || m[4]), name: name(m[5]) };
    }
    if (/^(?:hide|show|reorder|move|delete|lock)\s+(?:a|the|some|one)\s+layers?\s+(?:on|of|in)\s+(?:the|this|a)\s+slide$/i.test(t)) return { slides: 'layers' };
    m = /^(copy|duplicate|add|put|move)\s+(.+?)\s+(?:to|in|into)\s+(?:the\s+|my\s+)?(.+?)(?:\s+playlist)?$/i.exec(t);
    if (m) {
      const to = playlists.find((p) => plain(p) === plain(m[3]));
      if (to && !/^(?:a|an|some)\b/i.test(m[2])) return { slides: 'to', name: name(m[2]), playlist: to, move: /^move$/i.test(m[1]) };
    }
    m = /^(?:move|put|bring|send)\s+(.+?)\s+(?:up\s+|down\s+)?to\s+(?:the\s+)?(?:very\s+)?(top|start|beginning|bottom|end)(?:\s+of\s+(?:the\s+)?(?:playlist|list|service))?$/i.exec(t);
    if (m) return { slides: 'place', name: name(m[1]), at: /top|start|begin/i.test(m[2]) ? 'top' : 'bottom', by: '' };
    m = /^(?:move|put)\s+(.+?)\s+(above|before|below|after|under)\s+(.+)$/i.exec(t);
    if (m) return { slides: 'place', name: name(m[1]), at: /above|before/i.test(m[2]) ? 'above' : 'below', by: name(m[3]) };
    m = /^export\s+(?:the\s+|this\s+|my\s+)?(?:whole\s+|entire\s+)?(?:playlist(?:\s+(.+))?|(.+?)\s+playlist)$/i.exec(t);
    if (m) return { slides: 'export', playlist: (m[1] || m[2] || '').trim() };
    m = /^export\s+(.+?)(?:\s+(?:as|to)\s+(?:an?\s+)?(?:power ?point|pptx?|propresenter|file))?$/i.exec(t);
    if (m && !/\b(?:themes?|transcript|settings|look|notes|songs|log|canvas|mood)\b/i.test(m[1])) return { slides: 'export', name: name(m[1]) };
    m = /^(?:find|search(?:\s+for)?|look for|look up)\s+(?:me\s+)?(?:the\s+|a\s+)?(?:slides?|words?)\s+(?:that\s+(?:says?|has|have)|with|saying|about)\s+(.+)$/i.exec(t);
    if (m) return { slides: 'find', text: bare(m[1]) };
    if (/^(?:make|show)\s+(?:the\s+)?(?:slide\s+)?thumbnails\s+(?:bigger|larger|smaller)$/i.test(t)) return { slides: 'thumbs', by: /smaller/i.test(t) ? -1 : 1 };
    return null;
  }

  const api = { read };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoHelperSlidesLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
