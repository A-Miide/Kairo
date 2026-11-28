'use strict';
// index.html's scripts share one global scope, so splitting a file can't be checked by reading one
// file. Each script is loaded, in the page's order, into one node vm context with stand-in browser
// objects, and the names each declares at its top level are read back from V8 itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const scripts = [];
for (const m of html.matchAll(/<script(?:\s+src="([^"]+)")?[^>]*>([\s\S]*?)<\/script>/g)) {
  if (m[1]) scripts.push({ name: m[1], code: fs.readFileSync(path.join(__dirname, m[1]), 'utf8') });
  else if (m[2].trim()) scripts.push({ name: `inline script ${scripts.length + 1}`, code: m[2] });
}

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

// A context where every other name the scripts use is a stand-in, and the names some script declares
// are missing until that script runs, as in the page.
function browserContext(declared) {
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
      if (!(id in sandbox) && !builtins.has(id) && !declared.has(id)) sandbox[id] = stub();
    }
  }
  sandbox.window = sandbox.self = global;
  return ctx;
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

test('nothing a script runs as it loads needs a script that loads after it', () => {
  const ctx = browserContext(new Set(firstDeclaredAt.keys()));
  const late = [];
  scripts.forEach((s, i) => {
    try {
      vm.runInContext(s.code, ctx, { filename: s.name, timeout: 2000 });
    } catch (err) {
      if (err && err.name === 'SyntaxError') late.push(`${s.name}: ${err.message}`);
      const m = err && err.name === 'ReferenceError' && /^(\S+) is not defined/.exec(err.message);
      if (m && firstDeclaredAt.get(m[1]) > i) late.push(`${s.name} uses ${m[1]} from ${scripts[firstDeclaredAt.get(m[1])].name}`);
    }
  });
  assert.deepEqual(late, []);
});
