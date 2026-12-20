// Every stylesheet reads to its end: one unclosed bracket makes the browser drop every rule after it, without a word
// (18 Dec 2026: half a selector near the end of styles.css took a few hundred rules with it).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CLOSES = { ')': '(', ']': '[', '}': '{' };
function firstProblem(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|url\([^)]*\)/g, (m) => m.replace(/[^\n]/g, ' '));
  const open = [];
  let line = 1;
  for (const c of text) {
    if (c === '\n') line += 1;
    else if ('([{'.includes(c)) open.push({ c, line });
    else if (CLOSES[c] && (open.pop() || {}).c !== CLOSES[c]) return `line ${line}: “${c}” closes nothing`;
    if (c === '{' && open.some((o) => o.c === '(')) return `line ${open.find((o) => o.c === '(').line}: “(” is never closed`;
  }
  return open.length ? `line ${open[0].line}: “${open[0].c}” is never closed` : '';
}

for (const file of fs.readdirSync(__dirname).filter((f) => f.endsWith('.css'))) {
  test(`${file} has every bracket closed`, () => {
    assert.equal(firstProblem(fs.readFileSync(path.join(__dirname, file), 'utf8')), '');
  });
}

test('half a selector is caught', () => {
  assert.match(firstProblem('.a { color: red; }\n:is(.b, :is(.b,\n.c { color: red; }'), /^line 2/);
});
