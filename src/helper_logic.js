// KAIRO — the helper: what a request typed in plain words is asking for. No model: a fixed list of jobs, each with the words
// people use for it. Anything else goes to the how-to list (guide_index.js), which walks to the control. helper.js does the jobs.
(function (root) {
  'use strict';

  const plain = (s) => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}\s:–-]/gu, ' ').replace(/\s+/g, ' ').trim();

  // The families of colour Kairo's own backgrounds come in, by hue in degrees.
  const COLOURS = [
    { id: 'blue', name: 'Blue', words: 'blue navy royal sky', from: 195, to: 250 },
    { id: 'green', name: 'Green', words: 'green teal emerald turquoise', from: 90, to: 195 },
    { id: 'purple', name: 'Purple', words: 'purple violet lilac lavender', from: 250, to: 300 },
    { id: 'pink', name: 'Pink', words: 'pink rose magenta', from: 300, to: 345 },
    { id: 'red', name: 'Red', words: 'red crimson burgundy maroon', from: 345, to: 375 },
    { id: 'orange', name: 'Orange', words: 'orange gold golden warm amber yellow fire', from: 15, to: 90 },
  ];
  const wordIn = (text, words) => words.split(' ').some((w) => new RegExp(`(^|\\s)${w}(\\s|$)`).test(text));
  const colourIn = (text) => COLOURS.find((c) => wordIn(plain(text), c.words)) || null;

  function hueOf(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (!d) return null;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  }
  function familyOf(hex) {
    const h = hueOf(hex);
    return h == null ? null : COLOURS.find((c) => (h >= c.from && h < c.to) || (h + 360 >= c.from && h + 360 < c.to)) || null;
  }

  // The screens a request names. `screens`: [{ id, name, type }], type as Outputs has it ('display', 'ndi', 'syphon', 'decklink').
  const TYPE_WORDS = { display: 'projector projectors tv tvs display hdmi', ndi: 'ndi stream streaming livestream online', syphon: 'syphon spout', decklink: 'decklink sdi' };
  const EVERY = /(^| )(all|every|everywhere|both)( |$)/;
  function screensIn(text, screens) {
    const t = plain(text);
    if (EVERY.test(t)) return screens.map((s) => s.id);
    const named = screens.filter((s) => plain(s.name) && ` ${t} `.includes(` ${plain(s.name)} `));
    const typed = screens.filter((s) => !named.includes(s) && TYPE_WORDS[s.type] && wordIn(t, TYPE_WORDS[s.type]));
    return [...named, ...typed].map((s) => s.id);
  }

  // The name in "a mood called Youth night", or ''.
  function nameIn(text) {
    const m = /\b(?:called|named|name it|call it)\s+["“']?([^"”',.]{1,40})/i.exec(String(text || ''));
    return m ? m[1].replace(/\s+(?:for|on|with|in)\s.*$/i, '').trim() : '';
  }

  // What a request to add something names, without the asking: "add way maker to the playlist" is "way maker".
  function thingIn(text) {
    return String(text || '').trim().replace(/[?.!]+$/, '')
      .replace(/^(?:please\s+|can you\s+|could you\s+)*(?:add|put|insert|include|bring in|find|i want|i need)\s+/i, '')
      .replace(/\s+(?:to|in|into|on|for)\s+(?:the |my |this |our )?(?:playlist|service|sunday|set ?list|list|order)\b.*$/i, '')
      .replace(/^(?:the |a )?(?:song|hymn|verse|scripture|bible verse|passage)\s+(?:called |named )?/i, '')
      .replace(/^["“']|["”']$/g, '').trim();
  }

  const VERSE = /(^|\s)(?:[1-3]\s?)?\p{L}{2,}\.?\s+\d{1,3}(?:\s*(?::|\s|verse|vs)\s*\d{1,3})?(?:\s*[-–]\s*\d{1,3})?\s*$/iu;
  const ASKS_WHERE = /^\s*(?:where|how|what|which|why|when|show me how|teach|explain)\b/i;
  const NOTES_FROM = 220;   // pasted text this long, or on several lines, is sermon notes, not a request

  // { job, ... }: 'mood' { screens, colour, name, dim }, 'slides' { notes }, 'display', 'add' { query, verse }, 'guide' (walk there).
  function understand(text, screens = []) {
    const raw = String(text || '').trim(), t = plain(raw);
    if (!t) return { job: 'none' };
    if (raw.length >= NOTES_FROM || /\n\s*\S.*\n/.test(raw)) return { job: 'slides', notes: raw, colour: null };
    if (ASKS_WHERE.test(raw)) return { job: 'guide' };
    const mood = /\bmoods?\b/.test(t), makes = /\b(make|create|new|set|start|give|do|need|want|turn)\b/.test(t);
    const colour = colourIn(t), asked = { screens: screensIn(t, screens), colour: colour && colour.id, name: nameIn(raw), dim: /\b(dim|dimmed|low|darker|down)\b/.test(t) && /\blights?\b/.test(t) };
    if (mood && !/\b(delete|remove|copy|duplicate|rename)\b/.test(t)) return { job: 'mood', ...asked };
    if (/\b(sermon|message|notes|document|doc|word file|pdf|outline)\b/.test(t) && (/\bslides?|deck|presentation\b/.test(t) || makes)) return { job: 'slides', notes: '', colour: asked.colour };
    if (/\b(make|create|build|turn)\b.*\bslides?\b/.test(t) && !/\bbackground|picture|colou?r|font\b/.test(t)) return { job: 'slides', notes: '', colour: asked.colour };
    if (/\b(connect|plug|set ?up|use|turn on|switch on|send to|add)\b/.test(t) && /\b(projector|tv|second screen|external (screen|display)|hdmi)\b/.test(t)) return { job: 'display' };
    if (colour && makes && /\b(background|screens?|lights?|room|look)\b/.test(t) && !/\b(slide|theme|text|words|font|verse|bible)\b/.test(t)) return { job: 'mood', ...asked };
    const thing = thingIn(raw);
    if (VERSE.test(thing) && !/\b(slide|slides|version|minutes?)\b/i.test(thing)) return { job: 'add', query: thing, verse: true };
    if (/\b(song|hymn)\b/.test(t) && /\b(add|put|insert|include|find)\b/.test(t) && thing && !/^(?:song|hymn)s?$/i.test(thing) && !/\blibrary|import|slide\b/.test(t)) return { job: 'add', query: thing, verse: false };
    if (/^(?:please\s+)?(?:add|put)\b/i.test(raw) && /\b(playlist|service|sunday|set ?list)\b/.test(t) && thing) return { job: 'add', query: thing, verse: false };
    return { job: 'guide' };
  }

  const api = { COLOURS, understand, familyOf, colourIn, screensIn, thingIn, nameIn };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoHelperLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
