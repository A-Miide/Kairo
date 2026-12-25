#!/usr/bin/env node
// Fails when a function in the page code (src/*.js) or the Rust crates is longer than LIMIT lines, unless it is in
// function-sizes.json, the list of functions that were already longer when this check began. Those may shrink but
// not grow: split one and lower (or remove) its entry. `--update` rewrites the list from the code as it is now.
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const LIMIT = 150;
const root = new URL('../../', import.meta.url).pathname;
const listFile = join(root, 'scripts/guards/function-sizes.json');

function files(dir, ext, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (!/^(target|tests|node_modules|vendor)/.test(name)) files(p, ext, out); }
    else if (p.endsWith(ext) && !p.endsWith('.test.js') && !p.includes('.min.')) out.push(p);
  }
  return out;
}

// Code with strings, comments and regex bodies blanked out, so only real braces are counted.
function blank(src, rust) {
  let out = '', i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') { while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++; } out += '  '; i += 2; continue; }
    if (rust && c === 'r' && /^r#*"/.test(src.slice(i, i + 8)) && !/\w/.test(src[i - 1] || '')) {
      const hashes = src.slice(i + 1).match(/^#*/)[0]; const end = '"' + hashes;
      let j = src.indexOf(end, i + 2 + hashes.length); if (j < 0) j = n;
      for (; i < j + end.length && i < n; i++) out += src[i] === '\n' ? '\n' : ' ';
      continue;
    }
    if (rust && c === "'" && (/^'\\?.'/.test(src.slice(i, i + 3)) || /^'\\u\{[0-9a-fA-F]+\}'/.test(src.slice(i)) || /^'\\.'/.test(src.slice(i, i + 4)))) {
      const m = src.slice(i).match(/^'(\\u\{[0-9a-fA-F]+\}|\\.|.)'/); out += ' '.repeat(m[0].length); i += m[0].length; continue;
    }
    if (c === '"' || (!rust && (c === "'" || c === '`'))) {
      out += ' '; i++;
      while (i < n && src[i] !== c) { if (src[i] === '\\') { out += ' '; i++; } out += src[i] === '\n' ? '\n' : ' '; i++; }
      out += ' '; i++; continue;
    }
    out += c; i++;
  }
  return out;
}

const START_JS = /(?:\bfunction\s*\*?\s*(\w+)\s*\(|\b(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|\w+\s*=>)|^\s*(?:async\s+)?(\w+)\s*\([^)]*\)\s*\{\s*$)/;
const START_RS = /\bfn\s+(\w+)/;

function measure(path, rust) {
  const lines = blank(readFileSync(path, 'utf8'), rust).split('\n');
  const found = [];
  lines.forEach((line, i) => {
    const m = line.match(rust ? START_RS : START_JS);
    if (!m) return;
    const name = m[1] || m[2] || m[3];
    if (!rust && /^(if|for|while|switch|catch|return)$/.test(name)) return;
    let depth = 0, opened = false;
    for (let j = i; j < lines.length; j++) {
      const text = j === i ? line.slice(m.index) : lines[j];
      for (const ch of text) {
        if (ch === '{') { depth++; opened = true; }
        else if (ch === '}') depth--;
        else if (ch === ';' && !opened && rust) return; // a declaration without a body
      }
      if (opened && depth <= 0) { found.push({ name, start: i + 1, length: j - i + 1 }); return; }
    }
  });
  return found;
}

const sizes = {};
const seen = {};
for (const [dir, ext, rust] of [['src', '.js', false], ['src-tauri', '.rs', true]]) {
  for (const p of files(join(root, dir), ext)) {
    for (const f of measure(p, rust)) {
      if (f.length <= LIMIT) continue;
      let key = `${relative(root, p)}:${f.name}`;
      seen[key] = (seen[key] || 0) + 1;
      if (seen[key] > 1) key += `#${seen[key]}`;
      sizes[key] = { length: f.length, line: f.start };
    }
  }
}

if (process.argv.includes('--update')) {
  writeFileSync(listFile, JSON.stringify(Object.fromEntries(Object.entries(sizes).sort().map(([k, v]) => [k, v.length])), null, 1) + '\n');
  console.log(`${Object.keys(sizes).length} functions over ${LIMIT} lines written to ${relative(root, listFile)}.`);
  process.exit(0);
}
const known = JSON.parse(readFileSync(listFile, 'utf8'));
const problems = [];
for (const [key, { length, line }] of Object.entries(sizes)) {
  if (!(key in known)) problems.push(`${key.split(':')[0]}:${line} ${key.split(':')[1]} is ${length} lines (limit ${LIMIT}): split it.`);
  else if (length > known[key]) problems.push(`${key.split(':')[0]}:${line} ${key.split(':')[1]} grew from ${known[key]} to ${length} lines: split it rather than grow it.`);
}
const shrunk = Object.keys(known).filter((k) => !(k in sizes) || sizes[k].length < known[k]);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`No function over ${LIMIT} lines beyond the ${Object.keys(known).length} already listed.${shrunk.length ? ` ${shrunk.length} listed ones shrank: run with --update to lock that in.` : ''}`);
