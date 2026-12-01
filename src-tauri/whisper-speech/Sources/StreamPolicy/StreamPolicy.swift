// How Whisper, which hears a whole stretch of audio at a time, is turned into the live text the detector reads.
//
// Every `hop` seconds the audio since the buffer's start is transcribed whole. Words two passes in a row agree on are
// confirmed; what comes after is a tentative tail, shown at once so detection does not wait for it to settle. Confirmed
// words are fed back as the decoder's forced prefix, so the next pass cannot rewrite them (this is what removed the
// rewriting that sent wrong verses). A chapter or verse number is held back from the tail until two passes agree on it:
// Whisper's first read of a number is often cut off mid-word and corrected a pass later ("Psalm 82.2" then "82, verse 6").
// The buffer is cut after a finished sentence, or once it has run `cutAfter` seconds (both follow the model's window).
//
// Tuned and measured with the replay tool and the acceptance check (docs/ENGINE_ACCEPTANCE.md); the constants are from
// those runs, not guesses.

import Foundation

public struct Segment {
    public var words: [String]
    public var start: Double
    public var end: Double
    /// When each word ends, in seconds from the window's start (Whisper's word timings), when they are known.
    public var ends: [Double]?
    public init(words: [String], start: Double, end: Double, ends: [Double]? = nil) {
        self.words = words; self.start = start; self.end = end
        self.ends = ends.flatMap { $0.count == words.count ? $0 : nil }
    }
}

public struct Output: Equatable {
    /// Sentences that ended, in order.
    public var finals: [String] = []
    /// The running text (confirmed words and the tail) when it changed.
    public var interim: String?
    /// Words of this pass that the buffer moved past (they are no longer in the forced prefix).
    public var cutWords = 0
    public init(finals: [String] = [], interim: String? = nil) { self.finals = finals; self.interim = interim }
}

public final class StreamPolicy {
    /// Seconds of audio between passes: 1.5 for the 30 s model (a pass took 0.83 s), 1.0 for the 15 s one (0.36 s). Measured
    /// 30 Nov 2026 on Adeboye: 15 s at 1.0 found 11 of 11, none wrong, 1.5 s after the citation began (Nemotron 3.2 s); 0.5
    /// found fewer. KAIRO_WHISPER_HOP overrides it for measuring.
    public let hop: Double
    /// A number that ended this long before the audio did was heard whole: it shows from the pass that first heard it. One
    /// nearer the end may be cut off mid-word ("Psalm 82.2" for "82, verse 6") and waits for a second pass to agree.
    /// KAIRO_WHISPER_NUMBER_MARGIN overrides it for measuring.
    public static let numberMargin = Double(ProcessInfo.processInfo.environment["KAIRO_WHISPER_NUMBER_MARGIN"] ?? "") ?? 0.6
    /// A buffer this long confirms all but its last segment, agreed or not…
    public let maxBuffer: Double
    /// …and is cut at the last confirmed segment even without a sentence end.
    public let cutAfter: Double
    /// The model hears `window` seconds at most (30 for Whisper as published, 15 for Kairo's shortened encoder): a buffer
    /// this long is finished and started over.
    public let hardCut: Double
    /// With nothing new this long, what was heard is a finished sentence.
    public static let quietFinal = 2.5
    /// The least audio a pass reads (seconds). Whisper invents words on very short stretches ("I don't know."), and two passes
    /// agreeing on an invention confirm it. KAIRO_WHISPER_MIN_WINDOW overrides it for measuring.
    public static let minWindow = Double(ProcessInfo.processInfo.environment["KAIRO_WHISPER_MIN_WINDOW"] ?? "") ?? 0.5
    /// Loudness is measured in steps this long (seconds).
    public static let frame = 0.1
    /// A pass that ends this long before its audio…
    public static let stoppedGap = 2.0
    /// …with at least this much speech-loud audio after its last word stopped early.
    public static let stoppedSpeech = 0.8

    /// The loudness of 16 kHz audio in `frame` steps.
    public static func loudness(_ pcm: [Float]) -> [Float] {
        let n = Int(16_000 * frame)
        return stride(from: 0, to: pcm.count, by: n).map { i in
            let c = pcm[i..<min(i + n, pcm.count)]
            return (c.reduce(Float(0)) { $0 + $1 * $1 } / Float(c.count)).squareRoot()
        }
    }

    /// The model stopped well before the audio did while the preacher was still talking: its last word ends more than
    /// `stoppedGap` seconds before the window's end, and the audio after it is as loud as the speech it did hear. Then words
    /// were dropped, and the caller decodes again from a shorter prefix, keeping the longer result. The same rule as
    /// whisper-ggml's stream_policy.rs.
    public static func stoppedEarly(_ segments: [Segment], window: Double, frames: [Float]) -> Bool {
        guard let lastEnd = segments.last(where: { !$0.words.isEmpty })?.end, window - lastEnd >= stoppedGap, !frames.isEmpty else { return false }
        let split = min(Int(lastEnd / frame) + 3, frames.count)
        let heard = frames[..<split].sorted()
        let after = frames[split...]
        guard !heard.isEmpty else { return false }
        let speech = heard[heard.count * 3 / 4]
        let speaking = Double(after.filter { $0 >= speech * 0.5 }.count) * frame
        return speech > 0 && speaking >= stoppedSpeech
    }

    public private(set) var bufferStart = 0.0
    /// Words confirmed in this buffer: the forced prefix of the next pass.
    public private(set) var confirmed: [String] = []
    private var doneInBuffer = 0
    private var previous: [String]?
    private var utterance: [String] = []
    private var lastInterim = ""
    private var lastChange = 0.0
    /// The preacher is still talking at the end of the window (set by the caller before each pass from the audio's loudness).
    /// Words that stop changing while speech goes on are a stalled pass, not a finished sentence.
    public var speaking = false

    /// `window`: the seconds of audio the model reads at once.
    public init(window: Double = 30) {
        hop = Double(ProcessInfo.processInfo.environment["KAIRO_WHISPER_HOP"] ?? "") ?? (window <= 15 ? 1.0 : 1.5)
        hardCut = min(25, window - 1)
        maxBuffer = min(14, window - 3)
        cutAfter = maxBuffer
    }

    public var prefix: String { confirmed.joined(separator: " ") }

    /// The forced prefix without its last `n` words, for a pass that starts a little earlier than what was confirmed.
    public func prefix(dropping n: Int) -> String { confirmed.dropLast(n).joined(separator: " ") }

    /// A pass came back with fewer words than the last one although more audio has arrived: the model stopped right after the
    /// forced prefix and the words it had heard a pass ago are gone ("…drew near to the house," then "he heard music and dancing"
    /// lost, Begg 2026-11-28). The caller decodes again from a shorter prefix.
    public func shrank(to count: Int) -> Bool {
        guard let p = previous, !confirmed.isEmpty else { return false }
        return count + 1 < p.count
    }

    static let numberWords: Set<String> = Set("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred first second third fourth fifth".split(separator: " ").map(String.init))

    public static func norm(_ w: String) -> String {
        String(w.lowercased().unicodeScalars.filter { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "'" })
    }

    static func endsSentence(_ w: String) -> Bool {
        var s = Substring(w)
        while let l = s.last, l == "\"" || l == "”" || l == "'" || l == "’" { s = s.dropLast() }
        guard let l = s.last else { return false }
        return l == "." || l == "?" || l == "!"
    }

    static func isNumber(_ w: String) -> Bool {
        w.unicodeScalars.contains { ("0"..."9").contains($0) } || numberWords.contains(norm(w))
    }

    /// The pass without a loop: Whisper sometimes says a phrase over and over ("Romans 12 verse 15, Romans 12 verse 15,
    /// Romans 12 verse 15…"), and numbers picked out of the loop went up (Adeboye, 30 Nov 2026). A phrase of two to eight
    /// words said three times running is kept twice, and the pass ends there.
    public static func withoutLoop(_ segments: [Segment]) -> [Segment] {
        let words = segments.flatMap(\.words).map(norm)
        var keep = words.count
        search: for start in 0..<words.count {
            for n in 2...8 where start + 3 * n <= words.count {
                let a = words[start..<start + n]
                if Array(a) == Array(words[start + n..<start + 2 * n]) && Array(a) == Array(words[start + 2 * n..<start + 3 * n]) {
                    keep = start + 2 * n
                    break search
                }
            }
        }
        guard keep < words.count else { return segments }
        var out: [Segment] = []
        var left = keep
        for s in segments where left > 0 {
            let n = min(left, s.words.count)
            out.append(Segment(words: Array(s.words.prefix(n)), start: s.start, end: s.end, ends: s.ends.map { Array($0.prefix(n)) }))
            left -= n
        }
        return out
    }

    /// `a`'s words are the first words of `b`, and `b` has more.
    static func isWordPrefix(_ a: String, of b: String) -> Bool {
        let aw = a.split(separator: " ").map { norm(String($0)) }, bw = b.split(separator: " ").map { norm(String($0)) }
        return aw.count < bw.count && Array(bw.prefix(aw.count)) == aw
    }

    /// The tail (`words` from `start`) up to its first number the last pass didn't also hear: that waits for a second pass to
    /// agree on it. "Agree" is local: the same number after the same word ("Psalm 82", "verse 6") in the last pass, wherever it
    /// stood there. Agreement from the start of the stretch let an unsettled word earlier in the sentence hold a citation back
    /// for the whole sentence (the accented clip, 28 Nov 2026: "Psalm 82 verse 6" shown 6 to 10 s late).
    static func holdingNumbers(_ words: [String], from start: Int, lastPass: [String], whole: [Bool] = []) -> [String] {
        var heard = Set<String>()
        if lastPass.count > 1 { for i in 1..<lastPass.count { heard.insert(norm(lastPass[i - 1]) + " " + norm(lastPass[i])) } }
        for k in start..<words.count where isNumber(words[k]) {
            // Heard whole by the audio's own clock: it shows at once, a pass sooner than agreement would allow.
            if k < whole.count && whole[k] { continue }
            // A number with two words after it in this pass wasn't cut off by the end of the audio: it shows at once. Only one
            // at the very end waits for the next pass ("Psalm 82.2" read as the audio ended, "82, verse 6" a pass later).
            if words.count - k > 2 { continue }
            if !(k > 0 && heard.contains(norm(words[k - 1]) + " " + norm(words[k]))) { return Array(words[start..<k]) }
        }
        return Array(words[start...])
    }

    /// Whether the last second of the window is speech: as loud as the speech in the window (its 75th loudest step) by half.
    /// A quiet room, or a pause, is not. The same rule as whisper-ggml's stream_policy.rs.
    public static func stillSpeaking(_ frames: [Float]) -> Bool {
        let tail = Int(1.0 / frame)
        guard frames.count > tail else { return false }
        let speech = frames.sorted()[frames.count * 3 / 4]
        let last = frames.suffix(tail).max() ?? 0
        return speech > 0.002 && last >= speech * 0.5
    }

    /// The window holds speech: its 75th loudest step is as loud as quiet speech.
    public static func isSpeech(_ frames: [Float]) -> Bool {
        guard frames.count >= 5 else { return false }
        return frames.sorted()[frames.count * 3 / 4] > 0.01
    }

    /// Whether the audio window since `bufferStart` is worth transcribing at all.
    public func worthPass(audioEnd: Double, peak: Float) -> Bool {
        audioEnd - bufferStart >= Self.minWindow && peak >= 0.003
    }

    /// One pass's result, heard at audio time `t` (seconds since the stream began). `segments` are the words with their
    /// times relative to the window that was transcribed (which began at `bufferStart`).
    public func apply(_ heard: [Segment], at t: Double) -> Output {
        var out = Output()
        let segments = Self.withoutLoop(heard)
        let words = segments.flatMap(\.words)
        // Which words ended `numberMargin` before the window did: heard whole.
        let windowEnd = t - bufferStart
        let whole: [Bool] = segments.flatMap { s in s.ends.map { $0.map { windowEnd - $0 >= Self.numberMargin } } ?? Array(repeating: false, count: s.words.count) }
        let lastPass = previous ?? []
        var agree = 0
        if let prev = previous {
            while agree < words.count && agree < prev.count && Self.norm(words[agree]) == Self.norm(prev[agree]) { agree += 1 }
        }
        if t - bufferStart > maxBuffer && segments.count >= 2 {
            agree = max(agree, segments.dropLast().reduce(0) { $0 + $1.words.count })
        }
        // A number among the last words that the audio may have cut off ("verse 2." for "verse 26" as the window ended) is
        // not confirmed, however many passes agree on it: confirmed, it would be a final and the next pass's forced prefix,
        // and the rest of it could never be heard (Adeboye, 30 Nov 2026: Matthew 16:2 sent for 16:26).
        if agree > doneInBuffer, let k = (doneInBuffer..<agree).first(where: { k in Self.isNumber(words[k]) && words.count - k <= 2 && !(k < whole.count && whole[k]) }) {
            agree = k
        }
        if agree > doneInBuffer {
            for w in words[doneInBuffer..<agree] {
                utterance.append(w)
                if Self.endsSentence(w) { out.finals.append(utterance.joined(separator: " ")); utterance = [] }
            }
            doneInBuffer = agree
            confirmed = Array(words[..<agree])
        }
        // Move the buffer on past the last segment wholly confirmed, at a sentence end or once it has run long.
        var cum = 0, cutWords = 0
        var cutAt: Double?
        var sentenceEnd = false
        for s in segments {
            cum += s.words.count
            if cum <= doneInBuffer {
                cutAt = s.end
                cutWords = cum
                sentenceEnd = s.words.last.map(Self.endsSentence) ?? false
            }
        }
        var current = words
        var currentWhole = whole
        if let c = cutAt, c > 0.5, sentenceEnd || t - bufferStart > cutAfter {
            bufferStart += c
            confirmed = Array(confirmed.dropFirst(cutWords))
            current = Array(words.dropFirst(cutWords))
            currentWhole = Array(whole.dropFirst(cutWords))
            doneInBuffer -= cutWords
            out.cutWords = cutWords
        }
        previous = current
        let tail = Self.holdingNumbers(current, from: min(doneInBuffer, current.count), lastPass: lastPass, whole: currentWhole)
        var shown = (utterance + tail).joined(separator: " ")
        // Steady text: a pass that only stops short of what is on screen takes nothing back (Whisper's last words flicker
        // from pass to pass). A different word, or a finished sentence, still replaces it.
        if out.finals.isEmpty && Self.isWordPrefix(shown, of: lastInterim) {
            shown = lastInterim
        }
        if shown != lastInterim {
            lastChange = t
            lastInterim = shown
            if !shown.isEmpty { out.interim = shown }
        }
        // A buffer that has run to Whisper's limit, or a long quiet: what was heard is finished, and the stream starts afresh.
        if t - bufferStart > hardCut || (!utterance.isEmpty && t - lastChange >= Self.quietFinal && !speaking) {
            let rest = (utterance + current.dropFirst(min(doneInBuffer, current.count))).joined(separator: " ")
            if !rest.isEmpty { out.finals.append(rest) }
            // After a quiet the stream starts again where the words stopped changing, not now: when the model stops
            // short while the preacher goes on ("…the angels of God" then four seconds of speech lost, Begg 2026-11-28),
            // that audio is read afresh. A hard cut has read to its end, so it starts at now.
            let quiet = t - bufferStart <= hardCut
            restart(at: quiet ? max(bufferStart, lastChange) : t)
            if quiet { lastChange = t }
        }
        return out
    }

    /// The audio ended: what is left, as a final.
    public func finish() -> Output {
        let rest = (utterance + (previous ?? []).dropFirst(min(doneInBuffer, previous?.count ?? 0))).joined(separator: " ")
        restart(at: bufferStart)
        return Output(finals: rest.isEmpty ? [] : [rest], interim: nil)
    }

    /// Starts over at `t`: nothing confirmed, nothing waiting.
    public func restart(at t: Double) {
        bufferStart = t
        confirmed = []
        doneInBuffer = 0
        previous = nil
        utterance = []
        lastInterim = ""
        lastChange = t
    }
}
