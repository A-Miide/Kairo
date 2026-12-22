#!/usr/bin/env python3
"""Fails when a Rust package in Cargo.lock has a known security hole (RustSec, read through osv.dev) that is not
listed in advisories-allowed.json with the reason it can't be fixed yet. Packages that are only marked
unmaintained or unsound are listed but don't fail. Run from the repository root."""
import json, re, sys, urllib.request
from pathlib import Path

root = Path(__file__).resolve().parents[2]
lock = (root / 'src-tauri/Cargo.lock').read_text()
allowed = json.loads((root / 'scripts/guards/advisories-allowed.json').read_text())
pkgs = sorted({(m[1], m[2]) for m in re.finditer(r'name = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry', lock)})

def get(url, body=None):
    req = urllib.request.Request(url, json.dumps(body).encode() if body else None, {'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(req, timeout=60))

batch = get('https://api.osv.dev/v1/querybatch', {'queries': [{'package': {'ecosystem': 'crates.io', 'name': n}, 'version': v} for n, v in pkgs]})
holes, notes = [], []
for (name, version), result in zip(pkgs, batch['results']):
    for vid in sorted({v['id'] for v in result.get('vulns', []) if v['id'].startswith('RUSTSEC')}):
        d = get(f'https://api.osv.dev/v1/vulns/{vid}')
        kind = next((a.get('database_specific', {}).get('informational') for a in d.get('affected', [])), None)
        line = f'{name} {version} {vid}: {d.get("summary", "")[:100]}'
        (notes if kind else holes).append((vid, f'{line} ({kind})' if kind else line))

for _, line in notes:
    print('note  ', line)
unexplained = [line for vid, line in holes if vid not in allowed]
for vid, line in holes:
    if vid in allowed:
        print('known ', line, '->', allowed[vid])
for line in unexplained:
    print('HOLE  ', line)
stale = sorted(set(allowed) - {vid for vid, _ in holes})
if stale:
    print('No longer needed in advisories-allowed.json:', ', '.join(stale))
sys.exit(1 if unexplained or stale else 0)
