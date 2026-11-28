'use strict';

// ── Book-name completion for the scripture search bar ──────────────────────
// Typing the start of a book ("jo", "1 co", "song") lists the matching books with their chapter
// counts; Enter, Tab or a click puts the name in the field, ready for a chapter. Only the book is
// completed: once a number follows it, or the text is a phrase, the list stays out of the way.
const BOOK_CHAPTERS = [
  ['Genesis', 50], ['Exodus', 40], ['Leviticus', 27], ['Numbers', 36], ['Deuteronomy', 34], ['Joshua', 24], ['Judges', 21],
  ['Ruth', 4], ['1 Samuel', 31], ['2 Samuel', 24], ['1 Kings', 22], ['2 Kings', 25], ['1 Chronicles', 29], ['2 Chronicles', 36],
  ['Ezra', 10], ['Nehemiah', 13], ['Esther', 10], ['Job', 42], ['Psalms', 150], ['Proverbs', 31], ['Ecclesiastes', 12],
  ['Song of Solomon', 8], ['Isaiah', 66], ['Jeremiah', 52], ['Lamentations', 5], ['Ezekiel', 48], ['Daniel', 12], ['Hosea', 14],
  ['Joel', 3], ['Amos', 9], ['Obadiah', 1], ['Jonah', 4], ['Micah', 7], ['Nahum', 3], ['Habakkuk', 3], ['Zephaniah', 3],
  ['Haggai', 2], ['Zechariah', 14], ['Malachi', 4], ['Matthew', 28], ['Mark', 16], ['Luke', 24], ['John', 21], ['Acts', 28],
  ['Romans', 16], ['1 Corinthians', 16], ['2 Corinthians', 13], ['Galatians', 6], ['Ephesians', 6], ['Philippians', 4],
  ['Colossians', 4], ['1 Thessalonians', 5], ['2 Thessalonians', 3], ['1 Timothy', 6], ['2 Timothy', 4], ['Titus', 3],
  ['Philemon', 1], ['Hebrews', 13], ['James', 5], ['1 Peter', 5], ['2 Peter', 3], ['1 John', 5], ['2 John', 1], ['3 John', 1],
  ['Jude', 1], ['Revelation', 22],
];
// Short forms people type that are not the start of the full name.
const BOOK_SHORT = {
  gn: 'Genesis', ex: 'Exodus', lv: 'Leviticus', nm: 'Numbers', dt: 'Deuteronomy', jos: 'Joshua', jdg: 'Judges', ps: 'Psalms', pr: 'Proverbs',
  prv: 'Proverbs', ecc: 'Ecclesiastes', sos: 'Song of Solomon', sng: 'Song of Solomon', is: 'Isaiah', jer: 'Jeremiah', ez: 'Ezekiel',
  dn: 'Daniel', hos: 'Hosea', jl: 'Joel', am: 'Amos', jon: 'Jonah', mic: 'Micah', hab: 'Habakkuk', zep: 'Zephaniah', zec: 'Zechariah',
  mal: 'Malachi', mt: 'Matthew', mk: 'Mark', lk: 'Luke', jn: 'John', rm: 'Romans', gal: 'Galatians', eph: 'Ephesians', php: 'Philippians',
  col: 'Colossians', phm: 'Philemon', heb: 'Hebrews', jas: 'James', jm: 'James', rev: 'Revelation',
};
const BOOK_NUMBER_WORDS = { first: '1', second: '2', third: '3', i: '1', ii: '2', iii: '3' };
const BOOK_MENU_MAX = 8;

// What was typed, as a book prefix: "1 co" → { number: '1', stem: 'co' }; null if it is not just the start of a book name.
function bookPrefix(value) {
  const m = value.toLowerCase().replace(/\./g, '').match(/^\s*(?:(\d)\s*|(first|second|third|iii|ii|i)\s+)?([a-z][a-z ]*?)\s*$/);
  if (!m) return null;
  const given = m[1] || m[2];
  const number = given ? (BOOK_NUMBER_WORDS[given] || given) : '';
  const stem = m[3].trim();
  return stem ? { number, stem } : null;
}

function bookMatches(value) {
  const p = bookPrefix(value);
  if (!p) return [];
  const flat = p.stem.replace(/\s+/g, '');
  if (!p.number && flat.length < 2) return [];
  const out = [];
  const add = (b) => { if (!out.some((x) => x[0] === b[0])) out.push(b); };
  if (!p.number && BOOK_SHORT[flat]) add(BOOK_CHAPTERS.find((b) => b[0] === BOOK_SHORT[flat]));
  for (const b of BOOK_CHAPTERS) {
    const numbered = /^\d /.test(b[0]);
    if (p.number && (!numbered || b[0][0] !== p.number)) continue;
    const name = (numbered ? b[0].slice(2) : b[0]).toLowerCase().replace(/\s+/g, '');
    if (name.startsWith(flat)) add(b);
  }
  if (!p.number) out.sort((a, b) => /^\d /.test(a[0]) - /^\d /.test(b[0]));
  return out.slice(0, BOOK_MENU_MAX);
}

// Words people say in a quoted search that are also the start of a book ("is" for Isaiah, "am" for Amos): Space after them is
// just a space.
const BOOK_WORD_STOP = new Set(('is am an as at be by do go he if in it me my no of on or so to up us we act ho am hi he la le ma me mi ne no nu ob pe ph ro ru se so ti we ze re').split(' '));

// The one book a typed abbreviation means, or null. Only the start of a book name that fits no other book ("lu" is Luke,
// "1 co" is 1 Corinthians): three letters at most, never a whole name already typed ("mark"), never a word that is just a
// word ("is"), and never when more than one book begins that way ("jo").
function uniqueBook(value) {
  const p = bookPrefix(value);
  if (!p) return null;
  const flat = p.stem.replace(/\s+/g, '');
  // Three letters at most: an abbreviation, not a word that happens to start a book ("lamb", "song").
  if (flat.length > 3 || (!p.number && BOOK_WORD_STOP.has(flat))) return null;
  const list = bookMatches(value);
  if (list.length !== 1) return null;
  const name = list[0][0].toLowerCase().replace(/\s+/g, '');
  const typed = (p.number ? p.number : '') + flat;
  return name === typed || BOOK_CHAPTERS.some((b) => b[0].toLowerCase() === value.trim().toLowerCase()) ? null : list[0];
}

const bookMenu = typeof document !== 'undefined' ? document.getElementById('scripture-books') : null;
let bookItems = [], bookActive = -1;

function hideBookMenu() {
  bookItems = []; bookActive = -1;
  if (bookMenu) { bookMenu.hidden = true; bookMenu.replaceChildren(); }
}

function bookMenuOpen() { return !!bookMenu && !bookMenu.hidden && bookItems.length > 0; }

function highlightBook(i) {
  bookActive = i;
  bookMenu?.querySelectorAll('.cs-suggest-item').forEach((el, k) => el.classList.toggle('active', k === i));
}

function acceptBook(i) {
  const b = bookItems[i];
  if (!b) return false;
  hideBookMenu();
  if (typeof scriptureSearchInput !== 'undefined' && scriptureSearchInput) {
    scriptureSearchInput.value = b[0] + ' ';
    scriptureSearchInput.focus();
    scriptureSearchInput.dispatchEvent(new Event('input'));
  }
  return true;
}

// Shows the books for what is typed; returns whether the menu is up.
function updateBookMenu(value) {
  const list = bookMatches(value);
  // A book already typed in full ("john", "John ") is nothing to complete: the chapter comes next.
  if (BOOK_CHAPTERS.some((b) => b[0].toLowerCase() === value.trim().toLowerCase())) { hideBookMenu(); return false; }
  bookItems = list; bookActive = list.length ? 0 : -1;
  if (!bookMenu) return false;
  bookMenu.replaceChildren(...list.map((b, i) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'cs-suggest-item' + (i === 0 ? ' active' : '');
    item.setAttribute('role', 'option');
    const head = document.createElement('div'); head.className = 'cs-suggest-head';
    const name = document.createElement('span'); name.className = 'cs-suggest-ref'; name.textContent = b[0];
    const n = document.createElement('span'); n.className = 'cs-suggest-why'; n.textContent = b[1] === 1 ? '1 chapter' : `${b[1]} chapters`;
    head.append(name, n); item.append(head);
    // mousedown, not click: it fires before the field's blur hides the list.
    item.addEventListener('mousedown', (e) => { e.preventDefault(); acceptBook(i); });
    return item;
  }));
  bookMenu.hidden = !list.length;
  return list.length > 0;
}

if (typeof module !== 'undefined') module.exports = { bookMatches, bookPrefix, uniqueBook, BOOK_CHAPTERS };
