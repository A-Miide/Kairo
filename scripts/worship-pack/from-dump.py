"""Worship songs from the full LRCLIB database dump (https://lrclib.net/db-dumps), in collect.py's format, for build-pack.js.

  from-dump.py scan <lrclib.sqlite3> <candidates.jsonl>    one pass over the database: every song with a few worship words
  from-dump.py pick <candidates.jsonl> <out.jsonl>         the songs that read as worship, by the song and by its artist
  from-dump.py artists <lrclib.sqlite3> <candidates.jsonl> <more.jsonl>   every song of the worship artists (their
                                                            quieter ones, "Our God" among them, have few worship words)

A song is kept when its own words are clearly worship (STRONG different worship words) and its artist sings some worship
(OWN_WORDS_ARTIST_SHARE) or has few songs to judge by, or when it has a few (collect.py's three) and most of its artist's songs
do too: a gospel artist's quieter song stays, a pop song that names God once does not. Songs with profanity, songs and artists
of the dark kind (metal bands sing "God" and "Christ" as often as hymns do), and the Hallelujah Challenge are left out. Keep the dump and both files outside the repo: they hold lyrics."""
import json, os, re, sqlite3, sys, time, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from collect import WORSHIP, AFRICA, BLOCKED, words_of, worship_count

FEW = 3          # worship words for a song of a worship artist (collect.py's artist-search rule)
STRONG = 6       # worship words for a song kept on its own words alone
ARTIST_SHARE = 0.5   # of an artist's songs with FEW or more, for the artist to count as worship
ARTIST_MIN = 3       # songs an artist needs with FEW or more for that share to count
DARK = set('satan satanic lucifer demon demons devil hell infernal antichrist blasphemy blasphemous unholy damnation damned '
    'baphomet occult pentagram necro bloodlust slaughter slaughtered corpse corpses gore'.split())
DARK_WORDS = 2              # different dark words that make a song dark
DARK_ARTIST_SHARE = 0.1     # of an artist's candidate songs, past which the artist is left out
OWN_WORDS_ARTIST_SHARE = 0.3
SMALL_ARTIST = 5            # songs; fewer, and the artist can't be judged
PROFANE = set('fuck fucking fucked fucker motherfucker shit bitch bitches nigga niggas pussy hoe hoes'.split())
VOCAB = WORSHIP | AFRICA

def artist_key(a):
    """The leading artist: "X feat. Y", "X & Y", "X, Y" and "X x Y" count for X."""
    a = (a or '').lower()
    a = re.split(r'\s+(?:feat\.?|ft\.?|featuring|with|x)\s+|\s*[&,/;]\s*', a)[0]
    return re.sub(r'[^\w ]+', '', a).strip()

def scan(db, out_path):
    con = sqlite3.connect(f'file:{db}?mode=ro&immutable=1', uri=True)
    rows = con.execute('SELECT t.id, t.name, t.artist_name, t.album_name, l.plain_lyrics FROM tracks t JOIN lyrics l ON l.id = t.last_lyrics_id '
                       'WHERE l.has_plain_lyrics AND NOT l.instrumental')
    artists = collections.defaultdict(lambda: [0, 0])   # artist -> [songs, songs with FEW or more worship words]
    out = open(out_path, 'w', encoding='utf-8')
    seen = kept = 0; t0 = time.time()
    for tid, name, artist, album, lyrics in rows:
        seen += 1
        if seen % 500000 == 0: print(f'{seen} songs read, {kept} kept, {time.time() - t0:.0f} s', flush=True)
        if not name or not lyrics: continue
        ws = set(words_of(lyrics))
        a = artists[artist_key(artist)]; a[0] += 1
        n = worship_count(ws, VOCAB)
        if n < FEW: continue
        a[1] += 1
        if ws & PROFANE or any(BLOCKED.search(x or '') for x in (name, artist, album)): continue
        out.write(json.dumps({'id': f'lrclib:{tid}', 'title': name.strip(), 'author': (artist or '').strip(), 'lyrics': lyrics, 'n': n}, ensure_ascii=False) + '\n')
        kept += 1
    json.dump({k: v for k, v in artists.items() if v[1]}, open(out_path + '.artists.json', 'w', encoding='utf-8'))
    print(f'done: {seen} songs read, {kept} with {FEW}+ worship words, {time.time() - t0:.0f} s', flush=True)

def dark(lyrics):
    return len(set(words_of(lyrics)) & DARK) >= DARK_WORDS

def judge(cand_path):
    """The artists' numbers: [songs, with a few worship words] from the scan, and how many candidates are dark."""
    artists = json.load(open(cand_path + '.artists.json', encoding='utf-8'))
    darks = collections.Counter()
    for l in open(cand_path, encoding='utf-8'):
        r = json.loads(l)
        if dark(r['lyrics']): darks[artist_key(r['author'])] += 1
    def kind(k):
        v = artists.get(k)
        if not v: return 'unknown'
        if darks[k] > DARK_ARTIST_SHARE * v[1]: return 'dark'
        if v[1] >= ARTIST_MIN and v[1] / v[0] >= ARTIST_SHARE: return 'worship'
        if v[0] < SMALL_ARTIST or v[1] / v[0] >= OWN_WORDS_ARTIST_SHARE: return 'some'
        return 'other'
    return artists, kind

def pick(cand_path, out_path):
    _, kind = judge(cand_path)
    out = open(out_path, 'w', encoding='utf-8')
    by_song = by_artist = left = 0
    for l in open(cand_path, encoding='utf-8'):
        r = json.loads(l)
        k = kind(artist_key(r['author']))
        if k == 'dark' or dark(r['lyrics']): left += 1; continue
        if k == 'worship': by_artist += 1
        elif r['n'] >= STRONG and k in ('some', 'unknown'): by_song += 1
        else: continue
        r.pop('n'); out.write(json.dumps(r, ensure_ascii=False) + '\n')
    print(f'{by_song + by_artist} songs: {by_song} on their own words, {by_artist} by a worship artist; {left} dark ones left out', flush=True)

def more_by_worship_artists(db, cand_path, out_path):
    """Every song of the worship artists with at least one worship word: the scan kept only those with three."""
    artists, kind = judge(cand_path)
    keys = sorted(k for k in artists if k and kind(k) == 'worship')
    seen = {json.loads(l)['id'] for l in open(cand_path, encoding='utf-8')}
    con = sqlite3.connect(f'file:{db}?mode=ro&immutable=1', uri=True)
    out = open(out_path, 'w', encoding='utf-8')
    kept = 0
    for i, k in enumerate(keys):
        # The leading artist: "k", "k feat. …", "k & …" (a prefix range, so the artist index is used).
        rows = con.execute('SELECT t.id, t.name, t.artist_name, t.album_name, l.plain_lyrics FROM tracks t JOIN lyrics l ON l.id = t.last_lyrics_id '
                           'WHERE t.artist_name_lower >= ? AND t.artist_name_lower < ? AND l.has_plain_lyrics AND NOT l.instrumental', (k, k + '\uffff'))
        for tid, name, artist, album, lyrics in rows:
            if f'lrclib:{tid}' in seen or not name or not lyrics or artist_key(artist) != k: continue
            ws = set(words_of(lyrics))
            if not worship_count(ws, VOCAB) or ws & PROFANE or dark(lyrics) or any(BLOCKED.search(x or '') for x in (name, artist, album)): continue
            out.write(json.dumps({'id': f'lrclib:{tid}', 'title': name.strip(), 'author': (artist or '').strip(), 'lyrics': lyrics}, ensure_ascii=False) + '\n')
            kept += 1
        if i % 500 == 0: print(f'{i}/{len(keys)} artists, {kept} more songs', flush=True)
    print(f'done: {kept} more songs by {len(keys)} worship artists', flush=True)

if __name__ == '__main__':
    if sys.argv[1:2] == ['artists'] and len(sys.argv) == 5: more_by_worship_artists(*sys.argv[2:])
    elif len(sys.argv) == 4 and sys.argv[1] in ('scan', 'pick'): (scan if sys.argv[1] == 'scan' else pick)(sys.argv[2], sys.argv[3])
    else: sys.exit(__doc__)
