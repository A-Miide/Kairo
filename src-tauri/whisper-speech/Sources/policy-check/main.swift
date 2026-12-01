// The streaming policy's checks. `swift run policy-check` (scripts/build-whisper-speech.sh runs it before building).
import Foundation
import StreamPolicy

var failures = 0
func expect(_ ok: Bool, _ what: String) {
    if !ok { failures += 1; print("FAIL: \(what)") }
}
func seg(_ text: String, _ start: Double, _ end: Double) -> Segment {
    Segment(words: text.split(separator: " ").map(String.init), start: start, end: end)
}

do { // words two passes agree on are confirmed; the tail shows at once
    let p = StreamPolicy()
    let first = p.apply([seg("Turn to the book of", 0, 1.5)], at: 1.5)
    expect(first.interim == "Turn to the book of", "the tail shows at once")
    expect(p.prefix == "", "nothing confirmed after one pass")
    let second = p.apply([seg("Turn to the book of Romans", 0, 3)], at: 3)
    expect(p.prefix == "Turn to the book of", "the first four agreed")
    expect(second.interim == "Turn to the book of Romans", "the tail grows")
}
do { // a number waits for a second pass to agree on it
    let p = StreamPolicy()
    let a0 = p.apply([seg("In Psalm 82.2", 0, 2)], at: 2)
    expect(a0.interim == "In Psalm", "the half-heard number is not shown (got \(a0.interim ?? "nil"))")
    let a = p.apply([seg("In Psalm 82, verse 6", 0, 3.5)], at: 3.5)
    expect(a.interim == "In Psalm 82, verse", "82 has words after it; 6 is the last word and waits (got \(a.interim ?? "nil"))")
    expect(p.prefix == "In Psalm", "only the words before the number are confirmed")
    let b = p.apply([seg("In Psalm 82, verse 6 Heaven", 0, 5)], at: 5)
    expect(b.interim == "In Psalm 82, verse 6 Heaven", "once agreed the number shows (got \(b.interim ?? "nil"))")
}
do { // a number heard well before the end of the audio shows at once, by the word timings; one at the edge still waits
    let p = StreamPolicy()
    let a = p.apply([Segment(words: ["Turn", "to", "Psalm", "82"], start: 0, end: 2.4, ends: [0.4, 0.6, 1.0, 1.4])], at: 2.5)
    expect(a.interim == "Turn to Psalm 82", "82 ended 1.1 s before the audio: shown from the first pass (got \(a.interim ?? "nil"))")
    let q = StreamPolicy()
    let b = q.apply([Segment(words: ["Turn", "to", "Psalm", "82"], start: 0, end: 2.4, ends: [0.4, 0.6, 1.0, 2.3])], at: 2.5)
    expect(b.interim == "Turn to Psalm", "82 ended at the edge: it waits (got \(b.interim ?? "nil"))")
}
do { // a number at the edge of the audio is never confirmed, so it is neither a final nor forced on the next pass
    let p = StreamPolicy()
    _ = p.apply([Segment(words: ["said", "in", "Matthew", "16", "verse", "2."], start: 0, end: 3, ends: [0.3, 0.5, 1.0, 1.6, 2.4, 2.9])], at: 3)
    let b = p.apply([Segment(words: ["said", "in", "Matthew", "16", "verse", "2."], start: 0, end: 3.9, ends: [0.3, 0.5, 1.0, 1.6, 2.4, 3.8])], at: 4)
    expect(b.finals.isEmpty, "\"verse 2.\" at the edge is not a final (got \(b.finals))")
    expect(!p.prefix.contains("2."), "the cut-off number is not in the forced prefix (got \(p.prefix))")
}
do { // a looping pass is cut at its second time round
    let s = StreamPolicy.withoutLoop([seg("Romans 12 verse 15, Romans 12 verse 15, Romans 12 verse 15, Romans 12 verse 16", 0, 9)])
    expect(s.flatMap(\.words).joined(separator: " ") == "Romans 12 verse 15, Romans 12 verse 15,", "the loop is kept twice (got \(s.flatMap(\.words)))")
    let plain = StreamPolicy.withoutLoop([seg("holy holy holy is the Lord", 0, 3)])
    expect(plain.flatMap(\.words).count == 6, "one word said three times is not a loop")
}
do { // a finished sentence is a final and the buffer moves past it (Whisper puts a sentence in a segment of its own)
    let p = StreamPolicy()
    var finals: [String] = []
    finals += p.apply([seg("God is good.", 0, 1.5), seg("He is", 1.5, 3)], at: 3).finals
    finals += p.apply([seg("God is good.", 0, 1.5), seg("He is faithful", 1.5, 4.5)], at: 4.5).finals
    finals += p.apply([seg("God is good.", 0, 1.5), seg("He is faithful and", 1.5, 6)], at: 6).finals
    expect(finals == ["God is good."], "the first sentence is a final (got \(finals))")
    expect(p.bufferStart > 0, "the buffer moved on")
    expect(!p.prefix.hasPrefix("God is good."), "the finished sentence is not the forced prefix (got \(p.prefix))")
}
do { // a long quiet finishes what was heard, and the stream starts afresh on audio that is new
    let p = StreamPolicy()
    var finals: [String] = []
    finals += p.apply([seg("Amen", 0, 1)], at: 1.5).finals
    finals += p.apply([seg("Amen", 0, 1)], at: 3).finals
    for t in stride(from: 4.5, through: 10.5, by: 1.5) { finals += p.apply([], at: t).finals }
    expect(finals == ["Amen"], "a quiet makes it a final, once (got \(finals))")
    expect(p.prefix == "", "started afresh")
}
do { // a pass that comes back shorter than the last one, behind a forced prefix, is spotted; and the prefix can be shortened
    let p = StreamPolicy()
    _ = p.apply([seg("Now his older son was in the field and as he came near the house he heard music", 0, 6)], at: 6)
    _ = p.apply([seg("Now his older son was in the field and as he came near the house he heard music and dancing", 0, 7.5)], at: 7.5)
    expect(!p.shrank(to: 19), "the same length is not a shrink")
    expect(p.shrank(to: 15), "four words fewer is")
    expect(p.prefix(dropping: 3).split(separator: " ").count == p.prefix.split(separator: " ").count - 3, "the prefix can lose its last words")
    expect(StreamPolicy().shrank(to: 0) == false, "nothing before, nothing shrunk")
}
do { // the model stops short while speech goes on: the next buffer starts where the words stopped, so that speech is read again
    let p = StreamPolicy()
    _ = p.apply([seg("There is joy before the angels of God", 0, 3)], at: 3)
    _ = p.apply([seg("There is joy before the angels of God", 0, 3)], at: 4.5)
    for t in stride(from: 6.0, through: 7.5, by: 1.5) { _ = p.apply([seg("There is joy before the angels of God", 0, 3)], at: t) }
    expect(p.bufferStart <= 4.5 + 0.001, "a quiet restart keeps audio since the words stopped changing (got \(p.bufferStart))")
}
do { // a buffer at Whisper's limit is finished and restarted
    let p = StreamPolicy()
    var words = "one"
    var finals: [String] = []
    for t in stride(from: 1.5, through: 28, by: 1.5) {
        words += " w\(Int(t))"
        finals += p.apply([seg(words, 0, t)], at: t).finals
    }
    expect(!finals.isEmpty, "the long buffer was finished")
    expect(p.bufferStart < 28, "and restarted")
}
do { // finish gives what is left
    let p = StreamPolicy()
    _ = p.apply([seg("Let us pray", 0, 2)], at: 2)
    expect(p.finish().finals == ["Let us pray"], "finish gives the rest")
}
do { // a pass that stops while speech goes on is spotted; a pause, a full pass or nothing heard is not
    let speech = [Float](repeating: 0.1, count: 60)
    expect(StreamPolicy.stoppedEarly([seg("Now his older son", 0, 3)], window: 6, frames: speech), "stopped with speech after")
    let paused = [Float](repeating: 0.1, count: 30) + [Float](repeating: 0.001, count: 30)
    expect(!StreamPolicy.stoppedEarly([seg("Now his older son", 0, 3)], window: 6, frames: paused), "a pause")
    expect(!StreamPolicy.stoppedEarly([seg("Now his older son was in the field", 0, 5.5)], window: 6, frames: speech), "words to the end")
    expect(!StreamPolicy.stoppedEarly([], window: 6, frames: speech), "nothing heard")
    let l = StreamPolicy.loudness([Float](repeating: 0.5, count: 16_000))
    expect(l.count == 10 && abs(l[0] - 0.5) < 1e-6, "loudness in tenths of a second")
}
do { // a pass that stops short takes nothing back; a different word still replaces it
    let p = StreamPolicy()
    _ = p.apply([seg("When you understand who you are in Christ the devil", 0, 3)], at: 3)
    let short = p.apply([seg("When you understand who you are in Christ", 0, 3)], at: 4.5)
    expect(short.interim == nil, "the shorter pass changes nothing on screen (got \(short.interim ?? "nil"))")
    let other = p.apply([seg("When you understand who you are in Christ the devils and", 0, 6)], at: 6)
    expect(other.interim == "When you understand who you are in Christ the devils and", "a different word still replaces it")
}
do { // words that stop changing while speech goes on are not a finished sentence; a real pause is
    let p = StreamPolicy()
    p.speaking = true
    var finals: [String] = []
    for t in stride(from: 1.5, through: 9.0, by: 1.5) { finals += p.apply([seg("When you understand who you are", 0, 2)], at: t).finals }
    expect(finals.isEmpty, "no final while the preacher talks (got \(finals))")
    p.speaking = false
    expect(p.apply([seg("When you understand who you are", 0, 2)], at: 10.5).finals == ["When you understand who you are"], "a pause finishes it")
    expect(StreamPolicy.stillSpeaking([Float](repeating: 0.1, count: 40)), "speech to the end")
    expect(!StreamPolicy.stillSpeaking([Float](repeating: 0.1, count: 30) + [Float](repeating: 0.001, count: 10)), "a pause")
    expect(!StreamPolicy.stillSpeaking([Float](repeating: 0.0001, count: 40)), "silence throughout")
}
do { // a citation shows once two passes agree on it, whatever came before it
    let p = StreamPolicy()
    _ = p.apply([seg("never recognized whom God created here. In Psalm 82, verse 6", 0, 5)], at: 5)
    let b = p.apply([seg("never let organized whom God created here. In Psalm 82, verse 6, Heaven", 0, 6.5)], at: 6.5)
    expect((b.interim ?? "").contains("Psalm 82, verse 6"), "the agreed citation shows (got \(b.interim ?? "nil"))")
}
do { // speech in a window is told from silence and noise
    expect(StreamPolicy.isSpeech([Float](repeating: 0.1, count: 15)), "speech")
    expect(!StreamPolicy.isSpeech([Float](repeating: 0.002, count: 15)), "room noise")
    expect(!StreamPolicy.isSpeech([Float](repeating: 0.1, count: 3)), "too short to say")
}
do { // silence is not worth a pass
    let p = StreamPolicy()
    expect(!p.worthPass(audioEnd: 3, peak: 0.001), "silence")
    expect(!p.worthPass(audioEnd: 0.3, peak: 0.5), "too short")
    expect(p.worthPass(audioEnd: 3, peak: 0.2), "speech")
}
if failures == 0 { print("policy-check: all checks pass"); exit(0) } else { print("policy-check: \(failures) failed"); exit(1) }
