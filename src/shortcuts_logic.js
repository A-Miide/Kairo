// KAIRO — keyboard shortcuts, with no page in them so they can be tested in Node.
//
// A combo is stored as "ctrl+alt+shift+cmd+<key>", always in that order. "cmd" is the main key of the computer: ⌘ on a Mac,
// Ctrl on Windows and Linux, so one default ("cmd+k") is right on both and a saved one follows the player to either.
(function (root) {
  'use strict';

  const MODS = ['ctrl', 'alt', 'shift', 'cmd', 'win'];
  const inOrder = (parts) => MODS.filter(m => parts.includes(m));

  // The combo a key press makes. On Windows and Linux Ctrl is the main key; the Windows key is its own.
  function comboFromEvent(e, mac) {
    // With ⌘, Ctrl or Alt held the digit is the key that was pressed, not the character Shift or Alt turns it into (⇧1 types "!").
    const digit = (e.ctrlKey || e.metaKey || e.altKey) && /^Digit(\d)$/.exec(e.code || '');
    const key = digit ? digit[1] : String(e.key || '').toLowerCase();
    if (['control', 'alt', 'shift', 'meta'].includes(key)) return inOrder([...(e.altKey ? ['alt'] : []), ...(e.shiftKey ? ['shift'] : [])]).join('+');
    const mods = [];
    if (mac) { if (e.ctrlKey) mods.push('ctrl'); if (e.metaKey) mods.push('cmd'); }
    else { if (e.ctrlKey) mods.push('cmd'); if (e.metaKey) mods.push('win'); }
    if (e.altKey) mods.push('alt');
    if (e.shiftKey) mods.push('shift');
    return [...inOrder(mods), key].join('+');
  }

  // A saved combo as it is compared. Windows and Linux have no separate Ctrl: one saved there as "ctrl+…" means the main key.
  function canonical(combo, mac) {
    const parts = String(combo || '').split('+');
    const key = parts.pop();
    if (!key && !parts.length) return '';
    const mods = mac ? parts : parts.map(p => (p === 'ctrl' ? 'cmd' : p));
    return [...inOrder(mods), key].join('+');
  }

  const MAC_MODS = { cmd: '⌘', shift: '⇧', alt: '⌥', ctrl: '⌃', win: '⌘' };
  const PC_MODS = { cmd: 'Ctrl', shift: 'Shift', alt: 'Alt', ctrl: 'Ctrl', win: 'Win' };
  const KEYS = { arrowright: '→', arrowleft: '←', arrowup: '↑', arrowdown: '↓', ' ': 'Space', enter: '↵', escape: 'Esc', backspace: '⌫', delete: 'Del' };
  // The keycaps for a combo, one label each: ⌘ → on a Mac, Ctrl → on Windows.
  function keycaps(combo, mac) {
    const parts = canonical(combo, mac).split('+');
    const key = parts.pop();
    const names = mac ? MAC_MODS : PC_MODS;
    // Mac reads ⌃⌥⇧⌘; Windows reads Ctrl+Alt+Shift.
    const shown = mac ? parts : ['cmd', 'alt', 'shift', 'win'].filter(m => parts.includes(m));
    const caps = shown.map(p => names[p] || p);
    if (key) caps.push(KEYS[key] || (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1)));
    return caps;
  }

  // The fixed shortcuts: keys the app handles itself and the menus carry, which cannot be changed. The ones that can be changed
  // (the clears, the screens, the tabs, New slides, Import) are the hotkey list in app_startup.js. `keys` are ways of doing the same thing; "1–4" is a range written as one key.
  const FIXED = [
    { group: 'live', label: 'Next verse or slide', keys: ['arrowright'] },
    { group: 'live', label: 'Previous verse or slide', keys: ['arrowleft'] },
    { group: 'live', label: 'Slides view: next slide', keys: [' ', 'arrowdown'] },
    { group: 'live', label: 'Slides view: previous slide', keys: ['arrowup'] },
    { group: 'live', label: 'Video Director mode: send to the screen', keys: [' ', 'cmd+enter'] },
    { group: 'live', label: 'Video Director mode: fade to black', keys: ['cmd+shift+b'] },
    { group: 'live', label: 'Video Director mode: input to the screen', keys: ['cmd+alt+1–4'] },
    { group: 'live', label: 'Video Director mode: on or off', keys: ['cmd+shift+d'] },
    { group: 'around', label: 'Search', keys: ['cmd+f'] },
    { group: 'around', label: 'Settings', keys: ['cmd+,'] },
    { group: 'around', label: 'Close the box in front', keys: ['escape'] },
    { group: 'editing', label: 'Undo', keys: ['cmd+z'] },
    { group: 'editing', label: 'Redo', keys: ['cmd+shift+z', 'cmd+y'] },
    { group: 'editing', label: 'Select all slides, items or layers', keys: ['cmd+a'] },
    { group: 'editing', label: 'Copy', keys: ['cmd+c'] },
    { group: 'editing', label: 'Paste', keys: ['cmd+v'] },
    { group: 'editing', label: 'Duplicate a layer', keys: ['cmd+d', 'cmd+j'] },
    { group: 'editing', label: 'Lock or unlock a layer', keys: ['cmd+shift+l'] },
    { group: 'editing', label: 'Delete what is selected', keys: ['delete'] },
    { group: 'editing', label: 'Split a slide at the cursor', keys: ['shift+enter', 'cmd+enter'] },
    { group: 'editing', label: 'Theme Studio: rulers', keys: ['cmd+r'] },
    { group: 'editing', label: 'Theme Studio: guides', keys: ['cmd+;'] },
    { group: 'editing', label: 'Recap (PDF)', keys: ['cmd+e'] },
  ];
  const GROUPS = [['live', 'Live'], ['around', 'Moving around'], ['editing', 'Editing']];

  // Whether this is a Mac: the page's platform class (set before first paint), else the browser's own word for it.
  function isMac() {
    const c = typeof document !== 'undefined' ? document.documentElement.classList : null;
    return !!c && (c.contains('platform-darwin') || (!c.contains('platform-win32') && !c.contains('platform-linux') && /Mac/.test(navigator.platform || '')));
  }

  // Help and tooltip text is written with the Mac's glyphs (⌘⇧⌥⌃). On Windows and Linux the same words read Ctrl+Shift+Alt: "⇧⌘L"
  // becomes "Ctrl+Shift+L", and "⌘← (Ctrl+← on Windows)" keeps only the part that applies, "Ctrl+←".
  const GLYPH_KEY = /[⌃⌥⇧⌘]+(?:Return|Enter|[A-Za-z0-9←→↑↓;\[\]]+(?:–[0-9]+)?)?/g;
  function pcText(text) {
    const PC = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
    return String(text)
      .replace(/ ?On Windows, ⌘ is Ctrl\./g, '')
      .replace(/[⌃⌥⇧⌘]+\S* \((?:or )?([^()]*?) on Windows\)/g, '$1')
      .replace(GLYPH_KEY, (tok) => {
        const mods = new Set();
        let i = 0;
        while (i < tok.length && PC[tok[i]]) mods.add(PC[tok[i++]]);
        const key = tok.slice(i).replace('Return', 'Enter');
        return ['Ctrl', 'Alt', 'Shift'].filter(m => mods.has(m)).concat(key || []).join('+');
      })
      .replace(/(Ctrl\S*) or \1/g, '$1')
      .replace(/Ctrl \(Ctrl\)/g, 'Ctrl');
  }
  const platformText = (text, mac) => (mac ? String(text) : pcText(text));

  // A key that cannot type text: held with ⌘, Ctrl or Alt, or F1–F12. Those always run (the operator may need F1 or ⌘K in an
  // emergency); a bare key waits while a text box has focus or a window is open.
  function isBare(e) {
    return !(e.metaKey || e.ctrlKey || e.altKey || /^F([1-9]|1[0-2])$/.test(String(e.key || '')));
  }

  // A text box the caret lives in: a text-like input, a textarea or an editable element (a slider, checkbox or colour input is not one).
  const TEXT_TYPES = ['', 'text', 'search', 'url', 'tel', 'email', 'password', 'number'];
  function isTextField(el) {
    if (!el) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') return TEXT_TYPES.includes(String(el.type || '').toLowerCase());
    return !!el.isContentEditable;
  }

  // Keys with ⌘, Ctrl or Alt run even while typing, except the ones that edit or move the caret there: ⌘← and ⌘→ jump to the
  // line's ends, ⌘⌫ deletes a line, and on Windows Alt+digit types a character from the numpad. In a text box those are the
  // box's, so a hotkey on them (Next and Previous verse) must not also fire. F-keys and every other combo still run.
  const CARET_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete'];
  function blockedWhileTyping(e, el, mac) {
    if (!isTextField(el)) return false;
    if (CARET_KEYS.includes(e.key)) return true;
    return !mac && !!e.altKey && !e.ctrlKey && !e.metaKey && (/^\d$/.test(String(e.key || '')) || /^(Digit|Numpad)\d$/.test(e.code || ''));
  }

  const api = { isMac, comboFromEvent, canonical, keycaps, pcText, platformText, isBare, isTextField, blockedWhileTyping, FIXED, GROUPS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoShortcuts = api;
})(typeof window !== 'undefined' ? window : globalThis);
