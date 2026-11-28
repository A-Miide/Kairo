'use strict';
// A QR code's saved design can come from a shared theme file: its colours are read out of
// theme_studio_qr.js and checked here, and the dialog never writes them into its HTML.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, 'theme_studio_qr.js'), 'utf8');
const looksData = fs.readFileSync(path.join(__dirname, 'theme_studio_looks_data.js'), 'utf8');
const defaults = src.match(/^const QR_DEFAULTS = \{[\s\S]*?^\};$/m)[0];
const hex = src.match(/^const QR_HEX = .*$/m)[0];
const fn = src.match(/^function qrDesignFrom\(saved\) \{[\s\S]*?^\}$/m)[0];
const sandbox = {};
vm.runInNewContext(`${defaults}\n${hex}\n${fn}\nthis.qrDesignFrom = qrDesignFrom;`, sandbox);
const { qrDesignFrom } = sandbox;

test('a colour that is not #rrggbb falls back to the default', () => {
  const d = qrDesignFrom({ dark: '"><img src=x onerror=alert(1)>', light: 'red', frameColor: '#12345g', label: 'Give' });
  assert.equal(d.dark, '#000000');
  assert.equal(d.light, '#ffffff');
  assert.equal(d.frameColor, '#000000');
  assert.equal(d.label, 'Give');
});

test('good colours are kept, and a missing design gives the defaults', () => {
  const d = qrDesignFrom({ dark: '#1A2b3C', light: '#ffffff', frameColor: '#000000' });
  assert.equal(d.dark, '#1A2b3C');
  assert.equal(qrDesignFrom(null).dark, '#000000');
  assert.equal(qrDesignFrom('nonsense').light, '#ffffff');
});

test('the QR dialog does not put design values into its HTML', () => {
  const dialog = src.match(/^function openQrDialog\([\s\S]*?^\}$/m)[0];
  assert.doesNotMatch(dialog, /value="\$\{design\.(dark|light|frameColor)\}"/);
  assert.match(dialog, /const design = qrDesignFrom\(layer\?\.qr\);/);
});

test('an unreadable saved looks list does not stop the theme studio', () => {
  assert.doesNotMatch(looksData, /^\s*const legacy = JSON\.parse\(localStorage/m);
  assert.match(looksData, /try \{ legacy = JSON\.parse\(localStorage\.getItem\('kairo-looks-v2'\)/);
});
