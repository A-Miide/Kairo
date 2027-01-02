// The words of an older Word file, and of an RTF. The .doc is a real one, packed small.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('./doc_read.js');

const SHEET = 'H4sIAAAAAAAC/+1cX2xTVRj/btvtdoOtXdFRB4yCC2okZrgtUWLMGnDKDKw4EhLjS7cxu6Rdl/0B0Zc9SPTBoEaNmhANKC+akBAI4cVQfNAXJjORJeIL48Fk6kMlMQSjrb/v3HPpWbe5lqjb8Ps1v3' +
  'vOd/5859xzv5N+56ZfJy/XXTt+umGaivAkeSmXr6JKo8wCN7lCkOh+XZbL5/NcFAHzghWFX05e1A80G7rgPOU6PFSLH/y4TVRLfQAtgHplB90vOczQ3yOfDyyad5FU1xNaOkGLg9vcQ6XjHLga/LKo' +
  '303wJ1o6TGNLRTwF+Tp4LwmWO6a0PQkEKwddNEx9dADXCKWpH9duJR2kAepFLkJrIlw2RoNoF6fDVEP7UZ5EbZpSqsUochFaH0mj1TBtQPteSqg8p1uJ5Th0z6DvPujlXjbtQr8DyNvQl4AGG5/HaT' +
  's142NjXkOoHUTrQXoRGoagjUfnudkUQ35Ejcvz7kSaQDtXwzalIaZ6DKAdz3ELeEi1H0HbAeizb7dvU+2d+06hDWu61JikafSJ4q5nqAf5wzTRSF7uw/q3U4vqtQMrkYZOZ5427caYw2hrqxkkoTOu' +
  'Z9CjrqydV8xZhZqlNwB8z7eCQ+DL4KvgUfAD8Bw4CV4F/2BHEP5ANRgGW8F2MAa+YDu+ws3szPUfvpv46sL50599cuy9o6+NL3/7X93V6aW94I7O8N0vBQpSM7X5LQrN9/zfKLKBb4rsIAf+bi7ib6' +
  'aQNYWfTeFHU/jCFM6bwhlTOGUKR0xhlnG9YgoHF3rYPnisTVa0ad7cQyqztsnyT3Xg8EPtq8brM5vGca9+y5rFUsuW13gVcHM/zZKbi6ramlzRvn60aG8/b+zvKXMtvzWFS6bwtSl8ZAofmsK7pvCm' +
  'KfSbQnyxHVy4r7v9Cf4L41W75zzB/xJWiAIwAgv+SIA8MCr+tMK0fs17OIV57FFeUwobkc/kHnVa5i8T/iqJ6a+T1DNVvrnKn6Bo+438caT8pmAn/J1+aBmDnlH4QDHlKcXhNfF1CF5ZhDqUfzQ6R1' +
  'NGvyfg90zqqq3Wpz2YnJYrHJHcejZsT3CWEqeeOz5d+ZZVyhq5LusIJrgH6SGkzynnN47JErVBj6cEPd1wC1NwA9NqIVtKHD2K5RnQi99S9oz5pZyPmv2vhyk7iUkmVP+rzya3MN2XeuYrPkutjjdo' +
  'zSl1SyJeygZl69whTlZm7LN0Fu5LqPmf1852uLmwFfGc/LLkAoFAIBAIBAKBwEEOJ2pf9dxTJZdcO/LxjVtdieDnb/vp4QfOfM/nlbCuYwb1gWPmT1lHgUAgEAgEAoFAIBAIVur533Nl4sqxR9YF33' +
  'kf5/+tt07J+V8gEAgEAoFAIBAIBIKVCUuf4b3k/Cje/QW9Tc7/OlQRB4kQrSInupkjFmvBgK6vQxoC15ATRc+R6vXgWl1/H9IGcB24HtwANoIbdT1zs5HPyV8y/KfgQIa0isd4SkVecOxqOainCsvV' +
  'xTZUWeWEQmSc6o75+jRRIXpvG+2jOPWoSNk7QS2s17yfUvqon8TrCIb9Krqlj3Yi7aUxFTYxXwTKQmggD8dRUTnjkzF+hYqtTqlgEl77XRi9/3bEDccJp1WQyUJ4EON79N4tdfzgrPGL77y8+TyG8c' +
  'td/7AxvkAgEAiWBn8BThxvxABMAAA=';
const bytes = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);

test('a .doc: its paragraphs, a table with an empty cell, accents and quotes', () => {
  const doc = bytes(require('node:zlib').gunzipSync(Buffer.from(SHEET, 'base64')));
  assert.deepEqual(D.read(doc).lines, [['Order of Service – Sunday'], ['Welcome to “our” church, café'], ['Time', 'Item', 'Who'], ['9:00', 'Opening prayer', 'Pastor John'],
    ['9:10', 'Praise & worship', ''], ['9:50', 'Sermon', 'Ọlá Adébáyọ̀'], ['10:30', 'Closing', 'Mary'], ['Please be on time']]);
  assert.throws(() => D.read(doc.slice(0, 3000)), Error);
});

test('an RTF: words only, with its table', () => {
  const rtf = String.raw`{\rtf1\ansi{\fonttbl\f0 Arial;}{\*\generator x;}\f0 Caf\'e9 \u7885?l\'e1\par 9:00\cell Prayer\cell\row 9:10\cell Worship\cell\row {\b Be on} time\par}`;
  assert.deepEqual(D.read(bytes(Buffer.from(rtf, 'latin1'))).lines, [['Café ọlá'], ['9:00', 'Prayer'], ['9:10', 'Worship'], ['Be on time']]);
});

test('an empty paragraph stays as an empty line in the text, and is no line of its own', () => {
  const d = D.read(bytes(Buffer.from(String.raw`{\rtf1\ansi \par One\par Two\par\par\par\par Three\par\par}`, 'latin1')));
  assert.equal(d.text, 'One\nTwo\n\nThree');
  assert.deepEqual(d.lines, [['One'], ['Two'], ['Three']]);
});

test('what is no Word file is refused', () => assert.throws(() => D.read(bytes(Buffer.from('hello there'))), /isn’t a Word document/));
