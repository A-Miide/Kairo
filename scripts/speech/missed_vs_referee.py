"""Stretches of 3+ words a referee transcription heard and another did not (both parity/offline/<name>.json), e.g. the
ONNX engine against the Mac engine. Repeated single words (stutters) are listed too; judge them by eye.

python3 scripts/speech/missed_vs_referee.py parity/offline/<name>.onnx.json parity/offline/<name>.json
"""
import json,sys,re,difflib
norm=lambda t: re.findall(r"[a-z0-9']+", t.lower())
def words(p):
    d=json.load(open(p)); ws=[];ts=[]
    for c in d['cues']:
        for w in norm(c['text']): ws.append(w); ts.append(c['audioMs'])
    return ws,ts
ref,rt=words(sys.argv[1]); hyp,ht=words(sys.argv[2])
sm=difflib.SequenceMatcher(None, ref, hyp, autojunk=False)
n=0
for tag,i1,i2,j1,j2 in sm.get_opcodes():
    lost=(i2-i1)-(j2-j1)
    if tag in ('delete','replace') and lost>=3:
        n+=1
        m,s=divmod(rt[i1]//1000,60)
        print(f"{m:3d}:{s:02d}  ONNX heard: {' '.join(ref[max(0,i1-3):i1])} [[{' '.join(ref[i1:i2])}]] {' '.join(ref[i2:i2+3])}   Mac heard: [[{' '.join(hyp[j1:j2])}]]")
print(f"{n} stretches of 3+ words the Mac engine missed")
