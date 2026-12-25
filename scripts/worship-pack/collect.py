"""A wider collection of worship songs from LRCLIB: each worship artist searched with a spread of worship words (a search returns 20),
one polite request at a time, resumable. Keeps tracks whose lyrics read as worship; one entry per song (same title and mostly the same words).

  collect.py <artists.txt> <out.jsonl>            songs of each artist
  collect.py <titles.txt> <out.jsonl> --titles    one recording of each listed song: for hymns, which many artists record

An artist line is "Name" or "Name|es" (a key of WORDS_BY: its search words), or "Name|af|all" to keep every song credited to that name. A title line is "Title" or "Title = Other title or first line"; "#" starts a comment.
Where other songs share the title, "Title ~ words from the hymn" keeps only recordings whose lyrics hold those words."""
import json, os, re, sys, time, urllib.parse, urllib.request, urllib.error
import unicodedata
WORSHIP = set(('god lord jesus christ holy spirit praise worship glory grace mercy savior saviour king hallelujah amen hosanna heaven cross faith blessed lamb father almighty redeemer messiah emmanuel salvation jehovah yahweh hallelu halleluyah righteous sanctuary throne '
    'dios senor cristo santo espiritu gloria aleluya alabanza adoracion adorar rey salvador gracia misericordia cordero padre poderoso redentor mesias bendito cielo cruz sangre '
    'deus senhor espirito aleluia louvor adoracao graca cordeiro pai ceu sangue '
    'dieu seigneur saint esprit gloire alleluia louange adoration adorer roi sauveur misericorde agneau pere redempteur messie beni ciel croix sang '
    'nkosi nkulunkulu thixo somandla msindisi ingcwele oyingcwele dumisa haleluya modimo morena jeso onyame nyame awurade yehowa ayeyi aseda neema mwokozi msalaba mtakatifu mbinguni '
    'oluwa olorun jesu mimo emi ogo iyin halleluyah baba oba olugbala anu kabiyesi chineke jehova otito ekele halleluya ubangiji yesu mungu bwana roho utukufu sifa').split())
# Older hymn English. Counted only for a listed title, where the title already says which song is wanted; in an artist search these
# words would let ordinary songs through.
HYMN = set(('soul sin sins redeemed redeem redemption calvary zion pray prayer bless blessing eternal everlasting angels gospel saved save '
    'shepherd crown guide trust rejoice rejoicing thee thou thy thine shall sinner sinners saint saints pardon mercies precious master '
    'crucified calvary tomb risen christian').split())
# Words of African gospel: names of God and praise in Nigerian, Ghanaian, East and Southern African and Congolese languages, and the
# English its songs lean on. Counted only for an artist listed under one of those keys, so other artist searches are unchanged.
AFRICA = set(('reign reigns reigning worthy mighty miracle miracles testimony wonder wonders adore exalt exalted magnify covenant anointing thank thanks '
    'adonai elohim shaddai kadosh ancient zion '
    'chukwu chukwuoma ekele imela nara ebube eze otuto idinma olisa osanobua oghene abasi '
    'olodumare eledumare eleda adupe ope mimo kabiyesi '
    'onyankopon awurade agya yesu nhyira ayeyi nyongmo '
    'asante hosana yahwe mfalme baraka utukufu '
    'siyabonga bonga uyingcwele inkosi umoya '
    'nzambe nkolo mokonzi yawe lokumu matondi').split())
AFRICAN = {'af', 'yo', 'ig', 'gh', 'sw', 'za', 'cd'}
def strip_accents(t): return ''.join(c for c in unicodedata.normalize('NFD', t) if unicodedata.category(c) != 'Mn')
WORDS_BY = {
    'en': ['', 'holy', 'jesus', 'lord', 'god', 'praise', 'glory', 'king', 'grace', 'name', 'worship', 'hallelujah', 'spirit', 'love', 'faithful', 'blessed', 'heaven'],
    # African artists: a search returns 20, so more of the words their titles are made of
    'af': ['', 'jesus', 'god', 'lord', 'holy', 'praise', 'worship', 'glory', 'king', 'great', 'you', 'my', 'the', 'na', 'baba', 'yahweh', 'live', 'ft'],
    'gh': ['', 'jesus', 'god', 'lord', 'praise', 'worship', 'glory', 'you', 'my', 'the', 'live', 'ft', 'nyame', 'awurade', 'yesu', 'aseda', 'me', 'wo'],
    'ig': ['', 'chukwu', 'chineke', 'jesus', 'god', 'praise', 'worship', 'you', 'my', 'nara', 'ekele', 'eze', 'onye', 'imela', 'live', 'ft'],
    'sw': ['', 'mungu', 'yesu', 'bwana', 'baba', 'roho', 'sifa', 'neema', 'wewe', 'ni', 'wa', 'jesus', 'god', 'live', 'ft'],
    'za': ['', 'jesu', 'nkosi', 'baba', 'thixo', 'modimo', 'jesus', 'god', 'lord', 'holy', 'worship', 'you', 'my', 'the', 'ngi', 'live'],
    'cd': ['', 'yesu', 'nzambe', 'yahweh', 'jesus', 'dieu', 'seigneur', 'gloire', 'tu', 'mon', 'na', 'saint', 'live', 'ft'],
    'es': ['', 'dios', 'jesus', 'senor', 'santo', 'gloria', 'aleluya', 'amor', 'rey', 'alabanza', 'espiritu', 'fuego'],
    'pt': ['', 'deus', 'jesus', 'senhor', 'santo', 'gloria', 'aleluia', 'amor', 'rei', 'louvor', 'espirito', 'fogo'],
    'fr': ['', 'dieu', 'jesus', 'seigneur', 'saint', 'gloire', 'alleluia', 'amour', 'roi', 'louange', 'esprit'],
    'yo': ['', 'oluwa', 'jesu', 'ogo', 'baba', 'olorun', 'mimo', 'iyin', 'halleluyah', 'chineke', 'jehovah', 'oba', 'emi'],
}
words_of = lambda s: re.findall(r"[a-z']+", strip_accents(s.lower()).replace('\u2019', "'"))
def norm_title(t, artist=''):
    t = t.lower()
    t = re.sub(r'\(.*?\)|\[.*?\]|#\S+', ' ', t)
    t = t.split(' | ')[0]
    a = re.sub(r'[^a-z0-9 ]+', '', artist.lower()).split()
    m = re.search(r'\s[-–]\s(.+)$', t)
    if m and (any(w in m.group(1) for w in a) or re.search(r'live|lyrics?|remix|official|audio|video|trax|acoustic', m.group(1))): t = t[:m.start()]
    t = re.sub(r'^[^:]{2,40}:\s+', '', t)
    return re.sub(r'[^a-z0-9]+', ' ', t).strip()
def worship_count(words, vocabulary=WORSHIP):
    """How many different worship words a lyric uses ("God's" counts as "god")."""
    return len({w[:-2] if w.endswith("'s") else w for w in words} & vocabulary)
def jacc(a, b): return len(a & b) / max(1, len(a | b))
UA = {'User-Agent': 'Kairo-pilot/0.1 (research on identifying sung worship songs)'}
def search(**params):
    """One search, politely: a few tries, honouring Retry-After. None when it could not be asked, so the query is tried again next run."""
    req = urllib.request.Request('https://lrclib.net/api/search?' + urllib.parse.urlencode(params, quote_via=urllib.parse.quote), headers=UA)
    data = None
    for attempt in range(4):
        try: data = json.load(urllib.request.urlopen(req, timeout=30)); break
        except urllib.error.HTTPError as e:
            ra = e.headers.get('Retry-After', '5')
            time.sleep(int(ra) if e.code in (429, 503) and ra.isdigit() else 5)
        except Exception: time.sleep(3)
    time.sleep(0.6)
    return data if data is None or isinstance(data, list) else []
# Left out altogether, however it is written ("Hallelujah Challenge", "#hallelujahchallenge"): the same rule as song_identify.js.
BLOCKED = re.compile(r'hall?el+u+[jy]ah?[\W_]*challenge', re.I)
def usable(r):
    if any(BLOCKED.search(r.get(k) or '') for k in ('trackName', 'artistName', 'albumName')): return False
    return bool(r.get('plainLyrics') and r.get('trackName') and not r.get('instrumental'))
def record(r, **extra):
    return {'id': 'lrclib:%s' % r['id'], 'title': r['trackName'].strip(), 'author': (r.get('artistName') or '').strip(), 'lyrics': r['plainLyrics'], **extra}
def read_list(path):
    for l in open(path, encoding='utf-8').read().splitlines():
        l = l.strip()
        if l and not l.startswith('#'): yield l

def credited(line, name):
    """Whether the artist is one of those on the credit line ("Limoblaze, Joe L Barnes")."""
    key = lambda t: re.sub(r'[^a-z0-9]+', '', strip_accents(t.lower()))
    return key(name) in [key(p) for p in re.split(r'(?i)[,&/;+()]|\b(?:feat|ft|featuring|with|and|x)\b\.?', line or '')]

def collect_artists(path, OUT, done, dn):
    artists = []   # (name, language, whether every song of theirs is kept)
    for l in read_list(path):
        name, lang, every = (l.split('|') + ['', ''])[:3]
        if (name, lang or 'en', every == 'all') not in artists: artists.append((name, lang or 'en', every == 'all'))
    songs = {}   # norm title -> wordsets of the songs kept under it
    if os.path.exists(OUT):
        for l in open(OUT, encoding='utf-8'):
            r = json.loads(l); songs.setdefault(norm_title(r['title'], r['author']), []).append(set(words_of(r['lyrics'])))
    out = open(OUT, 'a', encoding='utf-8')
    total_q = sum(len(WORDS_BY[lang]) for _, lang, _ in artists); q_i = 0; kept = sum(len(v) for v in songs.values()); failed = 0
    for a, lang, every in artists:
        # An artist kept whole is also searched by album, as each is found: a search returns 20, and no word is in every title.
        searches = list(WORDS_BY[lang])
        for w in searches:
            key = f'{a}|{w}'; q_i += 1
            if key in done and not every: continue
            data = search(q=f'{a} {w}'.strip())
            if data is None: failed += 1; continue
            for r in data:
                if not usable(r): continue
                if every and credited(r.get('artistName'), a):
                    album = norm_title(r.get('albumName') or '')
                    if album and album != norm_title(r['trackName']) and album not in searches: searches.append(album)
                ws = set(words_of(r['plainLyrics']))
                if not (every and credited(r.get('artistName'), a)) and worship_count(ws, WORSHIP | AFRICA if lang in AFRICAN else WORSHIP) < 3: continue
                nt = norm_title(r['trackName'], r.get('artistName') or '')
                if not nt: continue
                if any(jacc(ws, other) > 0.5 for other in songs.get(nt, [])): continue
                songs.setdefault(nt, []).append(ws); out.write(json.dumps(record(r), ensure_ascii=False) + '\n'); kept += 1
            out.flush(); dn.write(key + '\n'); dn.flush()
            if q_i % 50 == 0: print(f'{q_i}/{total_q} queries, {kept} songs', flush=True)
    print(f'done: {kept} songs' + (f'; {failed} queries failed, run again to ask them' if failed else ''), flush=True)

def plain_title(t):
    """A title for comparing: no accents, apostrophes, bracketed notes or hymn-book numbers."""
    t = strip_accents(t.lower()).replace("'", '').replace('’', '').replace('saviour', 'savior')
    t = re.sub(r'\(.*?\)|\[.*?\]', ' ', t)
    t = re.sub(r'^\s*(?:(?:hymn|mhb|sdah?|cac)\s*)?#?\s*\d+\s*[-.:)]?\s+(?=[^\W\d])', '', t)
    return re.sub(r'[^a-z0-9]+', ' ', t).strip()
def title_fit(track, artist, name):
    """2: the listed title; 1: the same with a few words more or fewer; 0: another song."""
    w = plain_title(name)
    best = 0
    for t in (plain_title(track), plain_title(norm_title(track, artist)) if strip_accents(track) == track else ''):
        if not t: continue
        if t == w: return 2
        if (t.startswith(w + ' ') and len(t.split()) - len(w.split()) <= 4) or (w.startswith(t + ' ') and len(t.split()) >= 3): best = 1
    return best
def holds(lyrics, phrase):
    """Whether the lyrics have these words in this order (punctuation, accents and the spelling of "saviour" aside)."""
    return not phrase or f' {plain_title(phrase)} ' in f' {plain_title(re.sub(r"[()\[\]]", " ", lyrics))} '
def best_recording(found):
    """Of the recordings of one title, the words most of them agree on (another song sharing the title is outvoted), and of those
    the one with the most of the verses. found: [(fit, wordset, result)]."""
    # counted by artist, so one song uploaded many times is one voice
    agree = [len({(r.get('artistName') or '').lower() for _, o, r in found if jacc(ws, o) > 0.5}) for _, ws, _ in found]
    top = max(range(len(found)), key=lambda i: (agree[i], found[i][0]))
    cluster = [f for f in found if jacc(f[1], found[top][1]) > 0.5]
    sizes = sorted(len(ws) for _, ws, _ in cluster); mid = sizes[len(sizes) // 2]
    # at least the usual length, not far beyond it (a medley that opens with this hymn)
    full = [f for f in cluster if mid <= len(f[1]) <= mid * 1.5] or cluster
    return max(full, key=lambda f: (f[0], sum(jacc(f[1], o) for _, o, _ in cluster)))[2]

def collect_titles(path, OUT, done, dn):
    wanted = []   # (names, words the lyrics must hold)
    for l in read_list(path):
        names, _, phrase = l.partition('|')[0].partition(' ~ ')
        wanted.append(([n.strip() for n in names.split(' = ') if n.strip()], phrase.strip()))
    taken = {}   # lrclib id or wordset -> the title already holding it, so one hymn listed under two names is one song
    if os.path.exists(OUT):
        for l in open(OUT, encoding='utf-8'):
            r = json.loads(l); taken[r['id']] = (r['title'], set(words_of(r['lyrics'])))
    out = open(OUT, 'a', encoding='utf-8'); miss = open(OUT + '.missed', 'a', encoding='utf-8'); kept = len(taken); failed = 0
    for i, (names, phrase) in enumerate(wanted, 1):
        key = 'title|' + names[0]
        if key in done: continue
        found, seen, results, filtered, asked = [], set(), 0, 0, True
        def take(data):
            nonlocal results, filtered
            for r in data:
                if r.get('id') in seen or not usable(r): continue
                seen.add(r['id'])
                fit = max(title_fit(r['trackName'], r.get('artistName') or '', n) for n in names)
                if not fit or not holds(r['plainLyrics'], phrase): continue
                results += 1
                if len({l.strip().lower() for l in r['plainLyrics'].splitlines() if l.strip()}) > 150: continue
                ws = set(words_of(r['plainLyrics']))
                if worship_count(ws, WORSHIP | HYMN) < 3: filtered += 1; continue
                found.append((fit, ws, r))
        for params in [{'track_name': n} for n in names] + [{'q': names[0] + ' hymn'}]:
            if 'q' in params and len(found) >= 3: break
            data = search(**params)
            if data is None: asked = False; break
            take(data)
        if not asked: failed += 1; continue
        if not found:
            miss.write(f'{names[0]}\t{"rejected by the worship words" if filtered else "no recording with this title and words"}\t{filtered}\n'); miss.flush()
        else:
            r = best_recording(found); ws = set(words_of(r['plainLyrics'])); rid = 'lrclib:%s' % r['id']
            same = next((t for k, (t, o) in taken.items() if k == rid or jacc(ws, o) > 0.8), None)
            if same:
                miss.write(f'{names[0]}\tsame words as "{same}"\t0\n'); miss.flush()
            else:
                rec = record(r, hymn=True, names=names); rec['title'] = names[0]
                taken[rid] = (names[0], ws); out.write(json.dumps(rec, ensure_ascii=False) + '\n'); out.flush(); kept += 1
        dn.write(key + '\n'); dn.flush()
        if i % 25 == 0: print(f'{i}/{len(wanted)} titles, {kept} songs', flush=True)
    print(f'done: {kept} of {len(wanted)} titles' + (f'; {failed} failed, run again to ask them' if failed else ''), flush=True)

if __name__ == '__main__':
    argv = [a for a in sys.argv[1:] if a != '--titles']
    LIST = argv[0] if argv else 'artists.txt'
    OUT = argv[1] if len(argv) > 1 else 'worship_big.jsonl'
    DONE = OUT + '.done'
    done = set(l.rstrip('\n') for l in open(DONE, encoding='utf-8')) if os.path.exists(DONE) else set()
    (collect_titles if '--titles' in sys.argv else collect_artists)(LIST, OUT, done, open(DONE, 'a', encoding='utf-8'))
