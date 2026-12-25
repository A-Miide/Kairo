'use strict';
// A page's scripts share one global scope, so splitting a file can't be checked by reading one
// file. Each script is loaded, in the page's order, into one node vm context with stand-in browser
// objects, and the names each declares at its top level are read back from V8 itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function scriptsOf(page) {
  const html = fs.readFileSync(path.join(__dirname, page), 'utf8'), scripts = [];
  for (const m of html.matchAll(/<script(?:\s+src="([^"]+)")?[^>]*>([\s\S]*?)<\/script>/g)) {
    if (m[1]) scripts.push({ name: m[1], code: fs.readFileSync(path.join(__dirname, m[1]), 'utf8') });
    else if (m[2].trim()) scripts.push({ name: `inline script ${scripts.length + 1}`, code: m[2] });
  }
  return scripts;
}
const scripts = scriptsOf('index.html');

// The playlist code (service.js and the files split from it), apart from the two that only read it.
const isServiceFile = (name) => /^service(_\w+)?\.js$/.test(name) && !['service_plan.js', 'service_strip.js'].includes(name);

const IDENT = /[A-Za-z_$][\w$]*/g;

// A stand-in for any browser object: every property, call and `new` gives another stand-in.
function stub(own = {}) {
  const p = new Proxy(function () {}, {
    get(t, k) {
      if (k in own) return own[k];
      if (k === Symbol.toPrimitive) return () => '';
      if (k === Symbol.iterator) return function* () {};
      if (k === 'then') return () => p;   // a promise that never settles
      if (k === 'length') return 0;
      if (k === 'prototype') return t.prototype;
      return p;
    },
    apply: () => p,
    construct: () => p,
    set: () => true,
  });
  return p;
}

function storage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: () => null, length: 0 };
}

// A context where every other name the scripts use is a stand-in, and the names some script gives the page (`given`) are
// missing until that script runs, as in the page. `seen` is told what is read from or put on `window` by name.
function browserContext(scripts, given, seen) {
  const sandbox = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    document: stub({ readyState: 'loading' }),
    location: stub({ protocol: 'http:', host: 'localhost', hostname: 'localhost', search: '', hash: '', href: 'http://localhost/' }),
    localStorage: storage(), sessionStorage: storage(),
    fetch: () => new Promise(() => {}),
    setTimeout: () => 0, setInterval: () => 0, clearTimeout() {}, clearInterval() {},
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, queueMicrotask() {},
  };
  const ctx = vm.createContext(sandbox);
  const global = vm.runInContext('this', ctx);
  const builtins = new Set(Object.getOwnPropertyNames(global));
  for (const s of scripts) {
    for (const id of s.code.match(IDENT)) {
      if (!(id in sandbox) && !builtins.has(id) && !given.has(id)) sandbox[id] = stub();
    }
  }
  sandbox.window = sandbox.self = new Proxy(global, {
    get(t, k) { if (typeof k === 'string') seen.read(k, k in t); return Reflect.get(t, k); },
    set(t, k, v) { seen.put(k); return Reflect.set(t, k, v); },
  });
  return ctx;
}

// Runs a page's scripts in order. `at(i)` is told which one is next, `failed(i, err)` what one threw.
function runPage(scripts, given, { read = () => {}, put = () => {}, at = () => {}, failed = () => {} }) {
  const ctx = browserContext(scripts, given, { read, put });
  scripts.forEach((s, i) => {
    at(i);
    try { vm.runInContext(s.code, ctx, { filename: s.name, timeout: 2000 }); } catch (err) { failed(i, err); }
  });
}

// What each script needs, as it loads, from one that loads after it: a bare name (the page stops there) or a name read from
// `window` (it goes on with undefined, and what it built stays wrong). What waits for a call, an event or a timer is not
// run here, and not needed yet.
function neededTooEarly(scripts) {
  const givenAt = new Map();
  let now = 0;
  const give = (name, i) => { if (!givenAt.has(name)) givenAt.set(name, i); };
  scripts.forEach((s, i) => declaredNames(s.code).forEach(n => give(n, i)));
  const declaredHere = new Set(givenAt.keys());
  runPage(scripts, declaredHere, { at: (i) => { now = i; }, put: (name) => { if (typeof name === 'string') give(name, now); } });
  const late = new Set(), stopped = [];
  const need = (name) => { if (givenAt.get(name) > now) late.add(`${scripts[now].name} needs ${name} from ${scripts[givenAt.get(name)].name}`); };
  runPage(scripts, new Set(givenAt.keys()), {
    at: (i) => { now = i; },
    read: (name, there) => { if (!there) need(name); },
    failed: (i, err) => {
      const m = err && err.name === 'ReferenceError' && /^(\S+) is not defined|^Cannot access '(\S+)' before/.exec(err.message);
      if (m) need(m[1] || m[2]);
      stopped.push(`${scripts[i].name}: ${err && err.message}`);
    },
  });
  return { late: [...late], stopped };
}

// The names a script declares at its top level. It is run up to its first statement only (a throw put
// right after its 'use strict', if any), so its functions and vars exist as globals and its let/const/
// class names exist uninitialised, which declaring them again reveals.
function declaredNames(code) {
  const ctx = vm.createContext({});
  const before = new Set(Object.getOwnPropertyNames(vm.runInContext('this', ctx)));
  const prologue = code.match(/^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:(['"])use strict\1;?)?/)[0];
  try { vm.runInContext(prologue + 'throw 0;' + code.slice(prologue.length), ctx); } catch (err) { if (err !== 0) throw err; }
  const names = Object.getOwnPropertyNames(vm.runInContext('this', ctx)).filter((n) => !before.has(n));
  for (const id of new Set(code.match(IDENT))) {
    if (before.has(id) || names.includes(id)) continue;
    try { vm.runInContext(`let ${id};`, ctx); } catch (err) {
      if (err && /has already been declared/.test(err.message)) names.push(id);
    }
  }
  return names;
}

const declared = scripts.map((s) => ({ name: s.name, names: declaredNames(s.code) }));
const firstDeclaredAt = new Map();
declared.forEach((d, i) => d.names.forEach((n) => { if (!firstDeclaredAt.has(n)) firstDeclaredAt.set(n, i); }));

test('index.html loads scripts that all compile', () => {
  assert.ok(scripts.length > 50, `found ${scripts.length} scripts`);
  assert.ok(declared.find((d) => d.name === 'app.js').names.includes('PRIMARY_DISPLAY'));
});

test('no top-level name is declared by two scripts', () => {
  const seen = new Map();
  const twice = [];
  for (const d of declared) {
    for (const n of d.names) {
      if (seen.has(n)) twice.push(`${n}: ${seen.get(n)} and ${d.name}`);
      else seen.set(n, d.name);
    }
  }
  assert.deepEqual(twice, []);
});

test('no script outside the playlist code assigns the playlist code\'s top-level names', () => {
  const owned = new Set(declared.filter((d) => isServiceFile(d.name)).flatMap((d) => d.names));
  const hits = [];
  for (const s of scripts) {
    if (isServiceFile(s.name)) continue;
    const code = s.code.replace(/\/\/[^\n]*/g, '');
    for (const n of owned) {
      const e = n.replace(/\$/g, '\\$');
      const own = new RegExp(`\\b(?:let|const|var|function)\\s+${e}\\b|[(,]\\s*${e}\\s*[,)=]`);
      if (own.test(code)) continue;   // it has its own variable by that name
      const write = new RegExp(`(?:^|[^.\\w$])${e}\\s*(?:[-+*/%&|^]|\\*\\*|<<|>>>?|\\?\\?|&&|\\|\\|)?=(?![=>])|(?:\\+\\+|--)\\s*${e}\\b|(?:^|[^.\\w$])${e}\\s*(?:\\+\\+|--)`);
      if (write.test(code)) hits.push(`${s.name} assigns ${n}`);
    }
  }
  assert.deepEqual(hits, []);
});

// Read before they are there on purpose: each does without, and is called or looks again once they are.
const LOOKS_AGAIN = {
  'index.html': [
    'streaming_panel.js needs KairoStreaming from streaming_ui.js',        // asks every half second until it is there
    'app_models.js needs refreshDownloads from settings_language.js',      // which draws the list itself as it loads
  ],
  'display.html': [],
};
// A stand-in page has no elements in its lists, and this one shows the first of its chapters.
const NEEDS_A_REAL_PAGE = { 'index.html': ['onboarding_reel.js'], 'display.html': [] };

for (const page of ['index.html', 'display.html']) {
  test(`${page}: nothing a script needs as it loads comes from a script after it`, () => {
    const { late, stopped } = neededTooEarly(scriptsOf(page));
    assert.deepEqual(late.sort(), [...LOOKS_AGAIN[page]].sort());
    // A script that stopped part way was only checked that far.
    assert.deepEqual(stopped.filter((s) => !NEEDS_A_REAL_PAGE[page].includes(s.split(':')[0])), []);
  });
}

test('the order check sees each way a script can need a later one, and not what waits', () => {
  const order = (...codes) => neededTooEarly(codes.map((code, i) => ({ name: `${i + 1}.js`, code }))).late;
  const gives = "'use strict'; const table = [1]; (function (root) { root.Kit = { go() {} }; })(window);";
  assert.deepEqual(order("'use strict'; table.map(String);", gives), ['1.js needs table from 2.js']);
  assert.deepEqual(order("'use strict'; Kit.go();", gives), ['1.js needs Kit from 2.js']);
  assert.deepEqual(order('const go = window.Kit && window.Kit.go;', gives), ['1.js needs Kit from 2.js']);
  assert.deepEqual(order(gives, 'table.map(String); window.Kit.go();'), []);
  assert.deepEqual(order("function later() { return Kit.go(table); } document.addEventListener('click', later); setTimeout(later, 0);", gives), []);
});
