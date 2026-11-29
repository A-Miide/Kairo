"""Words a transcription (parity/offline/<name>.json) got right against a sermon's answer key (eval/fixtures/<sermon>.json).

python3 scripts/speech/word_score.py eval/fixtures/enough-is-enough.json parity/offline/enough-is-enough.coreml.json
"""
import json,sys,re,difflib
fix=json.load(open(sys.argv[1])); out=json.load(open(sys.argv[2]))
norm=lambda t: re.findall(r"[a-z']+", t.lower())
ref=[w for seg in fix['transcript'] for w in norm(seg['text'])]
hyp=[w for c in out['cues'] for w in norm(c['text'])]
sm=difflib.SequenceMatcher(None, ref, hyp, autojunk=False)
matched=sum(b.size for b in sm.get_matching_blocks())
gaps=0
for tag,i1,i2,j1,j2 in sm.get_opcodes():
    if tag in ('delete','replace') and (i2-i1)-(j2-j1)>=4: gaps+=1
print(f"words said {len(ref)}, heard right {matched} ({matched/len(ref):.1%}), lost {len(ref)-matched}, extra {len(hyp)-matched}, gaps of 4+ words lost {gaps}")
