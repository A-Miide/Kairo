"""A wider collection of worship songs from LRCLIB: each worship artist searched with a spread of worship words (a search returns 20),
one polite request at a time, resumable. Keeps tracks whose lyrics read as worship; one entry per song (same title and mostly the same words)."""
import json, os, re, sys, time, urllib.parse, urllib.request, urllib.error
import unicodedata
WORSHIP = set(('god lord jesus christ holy spirit praise worship glory grace mercy savior saviour king hallelujah amen hosanna heaven cross faith blessed lamb father almighty redeemer messiah emmanuel salvation jehovah yahweh hallelu halleluyah righteous sanctuary throne '
    'dios senor cristo santo espiritu gloria aleluya alabanza adoracion adorar rey salvador gracia misericordia cordero padre poderoso redentor mesias bendito cielo cruz sangre '
    'deus senhor espirito aleluia louvor adoracao graca cordeiro pai ceu sangue '
    'dieu seigneur saint esprit gloire alleluia louange adoration adorer roi sauveur misericorde agneau pere redempteur messie beni ciel croix sang '
    'oluwa olorun jesu mimo emi ogo iyin halleluyah baba oba olugbala anu kabiyesi chineke jehova otito ekele halleluya ubangiji yesu mungu bwana roho utukufu sifa').split())
def strip_accents(t): return ''.join(c for c in unicodedata.normalize('NFD', t) if unicodedata.category(c) != 'Mn')
WORDS_BY = {
    'en': ['', 'holy', 'jesus', 'lord', 'god', 'praise', 'glory', 'king', 'grace', 'name', 'worship', 'hallelujah', 'spirit', 'love', 'faithful', 'blessed', 'heaven'],
    'es': ['', 'dios', 'jesus', 'senor', 'santo', 'gloria', 'aleluya', 'amor', 'rey', 'alabanza', 'espiritu', 'fuego'],
    'pt': ['', 'deus', 'jesus', 'senhor', 'santo', 'gloria', 'aleluia', 'amor', 'rei', 'louvor', 'espirito', 'fogo'],
    'fr': ['', 'dieu', 'jesus', 'seigneur', 'saint', 'gloire', 'alleluia', 'amour', 'roi', 'louange', 'esprit'],
    'yo': ['', 'oluwa', 'jesu', 'ogo', 'baba', 'olorun', 'mimo', 'iyin', 'halleluyah', 'chineke', 'jehovah', 'oba', 'emi'],
}
words_of = lambda s: re.findall(r"[a-z']+", strip_accents(s.lower()))
def norm_title(t, artist=''):
    t = t.lower()
    t = re.sub(r'\(.*?\)|\[.*?\]|#\S+', ' ', t)
    t = t.split(' | ')[0]
    a = re.sub(r'[^a-z0-9 ]+', '', artist.lower()).split()
    m = re.search(r'\s[-–]\s(.+)$', t)
    if m and (any(w in m.group(1) for w in a) or re.search(r'live|lyrics?|remix|official|audio|video|trax|acoustic', m.group(1))): t = t[:m.start()]
    t = re.sub(r'^[^:]{2,40}:\s+', '', t)
    return re.sub(r'[^a-z0-9]+', ' ', t).strip()
def jacc(a, b): return len(a & b) / max(1, len(a | b))
ARTISTS = sys.argv[1] if len(sys.argv) > 1 else 'artists.txt'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'worship_big.jsonl'
DONE = OUT + '.done'
artists = []   # (name, language); a line is "Name" or "Name|es"
for l in open(ARTISTS, encoding='utf-8').read().splitlines():
    l = l.strip()
    if not l: continue
    name, _, lang = l.partition('|')
    if (name, lang or 'en') not in artists: artists.append((name, lang or 'en'))
done = set(l.strip() for l in open(DONE)) if os.path.exists(DONE) else set()
songs = {}   # norm title -> list of (wordset, record)
if os.path.exists(OUT):
    for l in open(OUT, encoding='utf-8'):
        r = json.loads(l); songs.setdefault(norm_title(r['title'], r['author']), []).append((set(words_of(r['lyrics'])), r))
out = open(OUT, 'a', encoding='utf-8'); dn = open(DONE, 'a')
total_q = sum(len(WORDS_BY[lang]) for _, lang in artists); q_i = 0; kept = sum(len(v) for v in songs.values())
for a, lang in artists:
    for w in WORDS_BY[lang]:
        key = f'{a}|{w}'; q_i += 1
        if key in done: continue
        q = f'{a} {w}'.strip()
        req = urllib.request.Request('https://lrclib.net/api/search?q=' + urllib.parse.quote(q), headers={'User-Agent': 'Kairo-pilot/0.1 (research on identifying sung worship songs)'})
        data = []
        for attempt in range(4):
            try: data = json.load(urllib.request.urlopen(req, timeout=30)); break
            except urllib.error.HTTPError as e:
                time.sleep(int(e.headers.get('Retry-After', '5')) if e.code in (429, 503) else 5)
            except Exception: time.sleep(3)
        for r in data if isinstance(data, list) else []:
            ly = r.get('plainLyrics') or ''
            if r.get('instrumental') or not ly or not r.get('trackName'): continue
            ws = set(words_of(ly))
            if len(ws & WORSHIP) < 3: continue
            nt = norm_title(r['trackName'], r.get('artistName') or '')
            if not nt: continue
            if any(jacc(ws, other) > 0.5 for other, _ in songs.get(nt, [])): continue
            rec = {'id': 'lrclib:%s' % r['id'], 'title': r['trackName'].strip(), 'author': (r.get('artistName') or '').strip(), 'lyrics': ly}
            songs.setdefault(nt, []).append((ws, rec)); out.write(json.dumps(rec, ensure_ascii=False) + '\n'); kept += 1
        out.flush(); dn.write(key + '\n'); dn.flush()
        if q_i % 50 == 0: print(f'{q_i}/{total_q} queries, {kept} songs', flush=True)
        time.sleep(0.6)
print(f'done: {kept} songs', flush=True)
