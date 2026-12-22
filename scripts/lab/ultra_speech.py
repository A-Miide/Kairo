#!/usr/bin/env python3
"""Parakeet Ultra as a Kairo Lab speech engine (Kairo Lab only, never released).

Speaks the speech helpers' protocol (offline.rs): started as `<program> <model folder> <language|->`; sound in on stdin
(u32 little-endian length + 16 kHz 16-bit PCM; a zero length finishes; lengths 0xFFFFFFFF and 0xFFFFFFFE are the singing
and music flags, one byte each); out on stdout "K1 ready" once loaded, then "K1 " + JSON lines: {"k":"i"} the words still
changing, {"k":"l"} words locked while the sentence runs on, {"k":"f"} the rest of a sentence once a pause has passed.
With KAIRO_SPEECH_ACK=1 it also answers {"k":"a"} after each piece of sound (offline-transcribe uses this).

Ultra is a whole-clip model, so it hears a sentence at a time: every HOP seconds of sound (0.3) it hears everything since the last
settled pause (plus CTX seconds before it). Words two passes in a row agree on, and that are not among the newest four, are
locked; a sentence is settled at a pause (engine-test/live.py measured this: 4.9% of words wrong on four sermons, Nemotron
5.9%). Nothing is heard again while the newest two hops are quiet. Needs the transcribe-cpp Python package (MIT).
"""
import json, os, re, struct, sys, threading, time
import numpy as np
import transcribe_cpp as T

HOP, CTX, MAX, GAP, MIN_WORDS = float(os.environ.get('ULTRA_HOP', 0.3)), 3.0, 15.0, 0.35, 6.0
# Words lock once they agree with a pass at least this much older (live.py measured agreement 0.6 s apart; passes now come twice
# as often, so new words show sooner without locking any sooner).
AGREE_SPAN = 0.6
TAIL = 4                      # the newest words stay changeable, as Nemotron's (offline.rs LIVE_TAIL_WORDS)
MAX_LIVE = TAIL + 4           # offline.rs MAX_LIVE_WORDS
# A number whose sound may still be growing ("thirty" before "-two") is neither locked nor shown while it ends this close to
# the newest sound: Ultra's first hearing of "verse 32" was often "verse 2", and the detector sent verse 2 (sermon 1, 20 Dec).
NUMBER_SETTLE = 0.6
NUMBER = re.compile(r'(?i)^(\d+|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|'
                    r'sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|'
                    r'first|second|third|fourth|fifth)$')
SR = 16000
SINGING, MUSIC = 0xFFFFFFFF, 0xFFFFFFFE
ACK = os.environ.get('KAIRO_SPEECH_ACK') == '1'
TRACE = os.environ.get('ULTRA_TRACE') == '1'
out = sys.stdout


# Ultra writes punctuation; Nemotron never did, and Kairo's verse finder was tuned on its text. Without it, five sermons
# (20 Dec 2026, replay): 204 of 218 verses found and 32 wrong sends, against 202 and 43 with it (Nemotron 203, 47).
PUNCT = re.compile(r'[.,!?;:](?=\s|$)')


def plain(text):
    return re.sub(r'\s+', ' ', PUNCT.sub('', text)).strip()


def say(obj):
    if isinstance(obj, dict) and 't' in obj:
        obj = dict(obj, t=plain(obj['t']))
    out.write('K1 ' + (obj if isinstance(obj, str) else json.dumps(obj)) + '\n')
    out.flush()


def note(text):
    sys.stderr.write(f'[Ultra] {text}\n')
    sys.stderr.flush()


def norm(w):
    return ''.join(c for c in w.lower() if c.isalnum())


def number(w):
    return bool(NUMBER.match(re.sub(r'[^\w]', '', w[2])))


def find_model(folder):
    if folder.endswith('.gguf'):
        return folder
    ggufs = sorted(f for f in os.listdir(folder) if f.endswith('.gguf'))
    if not ggufs:
        raise SystemExit(f'no .gguf model in {folder}')
    return os.path.join(folder, ggufs[0])


class Listener:
    def __init__(self, path, language):
        try:
            T.set_log_callback(lambda *a: None)
        except Exception as e:  # older bindings have no log hook: their notes go to stderr, which Kairo logs
            note(f'log hook unavailable: {e}')
        t0 = time.time()
        model = T.Model(path, backend='metal')
        self.session = model.session()
        self.session.run(np.zeros(SR * 3, np.float32))
        # The service's language ("en-US", "de" …) as the model names it; English when none is given.
        want = (language or 'en').lower().split('-')[0]
        self.lang = next((x for x in model.capabilities.languages if x.lower().startswith(want)), None)
        note(f'loaded {os.path.basename(path)} in {time.time() - t0:.1f} s')
        self.audio = np.zeros(0, np.float32)
        self.base = 0.0           # seconds of sound dropped from the front of self.audio
        self.end = 0.0            # seconds of sound received
        self.next_pass = HOP
        self.cut = 0.0            # start of the sentence still being heard
        self.heard = []           # the newest pass: (start, end, word)
        self.passes_kept = []     # (time, words) of recent passes, to agree with
        self.locked = 0           # words of the current sentence already sent locked
        self.live = ''
        self.passes = 0
        self.busy = 0.0
        self.last_note = time.time()

    def add(self, pcm):
        x = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768
        self.audio = np.concatenate([self.audio, x])
        self.end += len(x) / SR

    def due(self):
        # The next pass, on the newest sound: a slow pass skips the hops it missed instead of queueing them.
        if self.end < self.next_pass:
            return False
        self.step(self.end, last=False)
        self.next_pass = self.end + HOP
        self.trim()
        return True

    def trim(self):
        # Keep only what the next pass can need.
        keep_from = max(0.0, self.cut - CTX - 1)
        if keep_from - self.base > 30:
            drop = int((keep_from - self.base) * SR)
            self.audio = self.audio[drop:]
            self.base += drop / SR

    def span(self, a, b):
        return self.audio[max(0, int((a - self.base) * SR)):max(0, int((b - self.base) * SR))]

    def quiet(self, now):
        x = self.span(max(0, now - 10), now)
        x = x[:len(x) // 320 * 320].reshape(-1, 320)
        if now <= 3 or not len(x):
            return False
        db = 10 * np.log10((x ** 2).mean(1) + 1e-9)
        return (db[-60:] > max(np.percentile(db, 90) - 12, -55)).mean() < .04

    def run(self, b, now):
        t = time.time()
        kw = dict(language=self.lang) if self.lang else {}
        res = self.session.run(self.span(b, now), timestamps='word', **kw)
        self.busy += time.time() - t
        self.passes += 1
        return [(b + w.t0_ms / 1000, b + w.t1_ms / 1000, w.text.strip()) for w in res.words if w.text.strip()]

    def step(self, now, last):
        t = time.time()
        b = max(0.0, self.cut - (CTX if now - self.cut < 5 else 0))
        if last or not self.quiet(now):
            self.heard = self.run(b, now)
        if TRACE:
            note(f'pass at {now:.1f} s, from {b:.1f}, {len(self.heard)} words, cut {self.cut:.1f}, took {time.time() - t:.2f}, heard up to {self.end:.1f}')
        W = [w for w in self.heard if (w[0] + w[1]) / 2 >= self.cut]
        if last:
            self.final(W[self.locked:])
            return
        older = [ws for at, ws in self.passes_kept if now - at >= AGREE_SPAN - .05]
        prev = [w for w in older[-1] if (w[0] + w[1]) / 2 >= self.cut] if older else []
        k = 0
        while k < min(len(W), len(prev)) and norm(W[k][2]) == norm(prev[k][2]):
            k += 1
        up_to = min(k, len(W) - TAIL)
        while up_to > self.locked and len(W) - up_to < MAX_LIVE and number(W[up_to - 1]):
            up_to -= 1
        if up_to >= self.locked + 3:
            say({'k': 'l', 't': ' '.join(w[2] for w in W[self.locked:up_to])})
            self.locked = up_to
        # Settle at the latest pause that has passed, else at the widest one once the stretch is too long.
        gaps = [(W[j + 1][0] - W[j][1], j) for j in range(len(W) - 1) if now - W[j + 1][0] >= .8]
        if W and now - W[-1][1] >= max(GAP, .5) + .3:
            gaps.append((now - W[-1][1], len(W) - 1))
        ok = [g for g in gaps if g[0] >= GAP or (W[g[1]][2][-1] in '.?!' and W[g[1]][1] - self.cut > 3)]
        ok = [g for g in ok if W[g[1]][1] - self.cut >= MIN_WORDS or g[0] > 1.5]
        pick = ok[-1] if ok else max(gaps) if gaps and now - self.cut > MAX else None
        if pick:
            j = pick[1]
            self.final(W[self.locked:j + 1])
            self.locked = max(0, self.locked - (j + 1))
            nx = W[j + 1][0] if j + 1 < len(W) else now - .2
            self.cut = (W[j][1] + nx) / 2
            W = W[j + 1:]
        elif not W and now - self.cut > 3:
            self.cut = now - 1
        self.passes_kept = [x for x in self.passes_kept if now - x[0] < 2 * AGREE_SPAN] + [(now, self.heard)]
        shown = W[self.locked:]
        while shown and number(shown[-1]) and now - shown[-1][1] < NUMBER_SETTLE:
            shown = shown[:-1]
        live = ' '.join(w[2] for w in shown)
        if live and live != self.live:
            say({'k': 'i', 't': live})
        self.live = live
        if time.time() - self.last_note > 60:
            note(f'{self.passes} passes, {self.busy / max(self.passes, 1):.2f} s each')
            self.last_note = time.time()

    def final(self, words):
        if words:
            say({'k': 'f', 't': ' '.join(w[2] for w in words)})
        self.live = ''

    def finish(self):
        if self.end > self.cut:
            self.step(self.end, last=True)


def main():
    if len(sys.argv) < 2:
        raise SystemExit('usage: ultra_speech.py <model folder or .gguf> [language|-]')
    lang = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != '-' else None
    listener = Listener(find_model(sys.argv[1]), lang)
    say('ready')
    inp = sys.stdin.buffer
    # Live, sound is read on its own thread so it never waits behind a pass; passes hear whatever has come in. A file fed with
    # ACK=1 waits for each answer, so there it is heard in step, as before.
    lock, more, done, waiting = threading.Lock(), threading.Event(), threading.Event(), []

    def hear():
        while True:
            more.wait()
            more.clear()
            with lock:
                got = waiting[:]
                waiting.clear()
            for pcm in got:
                listener.add(pcm)
            if done.is_set():
                listener.finish()
                return
            if listener.due():
                more.set()

    worker = None if ACK else threading.Thread(target=hear)
    if worker:
        worker.start()
    while True:
        head = inp.read(4)
        if len(head) < 4:
            break
        n = struct.unpack('<I', head)[0]
        if n in (SINGING, MUSIC):
            inp.read(1)
            continue
        if n == 0:
            break
        pcm = inp.read(n)
        if len(pcm) < n:
            break
        if worker:
            with lock:
                waiting.append(pcm)
            more.set()
        else:
            listener.add(pcm)
            listener.due()
            say({'k': 'a'})
    if worker:
        done.set()
        more.set()
        worker.join()
    else:
        listener.finish()
        say({'k': 'a'})


if __name__ == '__main__':
    main()
