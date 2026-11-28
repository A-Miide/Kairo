'use strict';
// cssUrl is shared by every page (client_common.js); it is read out of that file and run on its own.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const common = fs.readFileSync(path.join(__dirname, 'client_common.js'), 'utf8');
const src = common.match(/^function cssUrl\(src\) \{[\s\S]*?\n\}$/m);
const sandbox = {};
vm.runInNewContext(`${src[0]}\nthis.cssUrl = cssUrl;`, sandbox);
const { cssUrl } = sandbox;

test('a file name with an apostrophe or a quote stays inside the CSS url()', () => {
  assert.equal(cssUrl("/media/Pastor's%20Day.jpg"), `url("/media/Pastor's%20Day.jpg")`);
  assert.equal(cssUrl('/media/a"b.png'), 'url("/media/a%22b.png")');
  assert.equal(cssUrl('/media/a\\b\n.png'), 'url("/media/a%5Cb%0A.png")');
  assert.equal(cssUrl(null), 'url("")');
});

test('no page builds a background url() by hand', () => {
  const scripts = fs.readdirSync(__dirname).filter((f) => /^(service_|theme_studio_|app|settings_panes)\w*\.js$/.test(f));
  for (const f of ['display.html', ...scripts]) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, f), 'utf8'), /url\('\$\{/, f);
  }
});
