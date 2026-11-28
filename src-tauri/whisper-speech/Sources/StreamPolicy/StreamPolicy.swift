// How Whisper, which hears a whole stretch of audio at a time, is turned into the live text the detector reads.
//
// Every `hop` seconds the audio since the buffer's start is transcribed whole. Words two passes in a row agree on are
// confirmed; what comes after is a tentative tail, shown at once so detection does not wait for it to settle. Confirmed
// words are fed back as the decoder's forced prefix, so the next pass cannot rewrite them (this is what removed the
// rewriting that sent wrong verses). A chapter or verse number is held back from the tail until two passes agree on it:
// Whisper's first read of a number is often cut off mid-word and corrected a pass later ("Psalm 82.2" then "82, verse 6").
// The buffer is cut after a finished sentence, or once it has run `cutAfter` seconds.
//
// Tuned and measured with the replay tool and the acceptance check (docs/ENGINE_ACCEPTANCE.md); the constants are from
// those runs, not guesses.

import Foundation

public struct Segment {
    public var words: [String]
    public var start: Double
    public var end: Double
    public init(words: [String], start: Double, end: Double) { self.words = words; self.start = start; self.end = end }
}

public struct Output: Equatable {
    /// Sentences that ended, in order.
    public var finals: [String] = []
    /// The running text (confirmed words and the tail) when it changed.
    public var interim: String?
    public init(finals: [String] = [], interim: String? = nil) { self.finals = finals; self.interim = interim }
}

public final class StreamPolicy {
    /// Seconds of audio between passes.
    public static let hop = 1.5
    /// A buffer this long confirms all but its last segment, agreed or not.
    public static let maxBuffer = 14.0
    /// …and is cut at the last confirmed segment even without a sentence end.
    public static let cutAfter = 14.0
    /// Whisper hears 30 s at most: a buffer this long is finished and started over.
    public static let hardCut = 25.0
    /// With nothing new this long, what was heard is a finished sentence.
    public static let quietFinal = 2.5

    public private(set) var bufferStart = 0.0
    /// Words confirmed in this buffer: the forced prefix of the next pass.
    public private(set) var confirmed: [String] = []
    private var doneInBuffer = 0
    private var previous: [String]?
    private var utterance: [String] = []
    private var lastInterim = ""
    private var lastChange = 0.0

    public init() {}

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

    static func norm(_ w: String) -> String {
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

    /// The tail up to its first number: that waits for a second pass to agree on it.
    static func holdingNumbers(_ tail: [String]) -> [String] {
        if let i = tail.firstIndex(where: isNumber) { return Array(tail[..<i]) }
        return tail
    }

    /// Whether the audio window since `bufferStart` is worth transcribing at all.
    public func worthPass(audioEnd: Double, peak: Float) -> Bool {
        audioEnd - bufferStart >= 0.5 && peak >= 0.003
    }

    /// One pass's result, heard at audio time `t` (seconds since the stream began). `segments` are the words with their
    /// times relative to the window that was transcribed (which began at `bufferStart`).
    public func apply(_ segments: [Segment], at t: Double) -> Output {
        var out = Output()
        let words = segments.flatMap(\.words)
        var agree = 0
        if let prev = previous {
            while agree < words.count && agree < prev.count && Self.norm(words[agree]) == Self.norm(prev[agree]) { agree += 1 }
        }
        if t - bufferStart > Self.maxBuffer && segments.count >= 2 {
            agree = max(agree, segments.dropLast().reduce(0) { $0 + $1.words.count })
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
        if let c = cutAt, c > 0.5, sentenceEnd || t - bufferStart > Self.cutAfter {
            bufferStart += c
            confirmed = Array(confirmed.dropFirst(cutWords))
            current = Array(words.dropFirst(cutWords))
            doneInBuffer -= cutWords
        }
        previous = current
        let tail = Self.holdingNumbers(Array(current.dropFirst(min(doneInBuffer, current.count))))
        let shown = (utterance + tail).joined(separator: " ")
        if shown != lastInterim {
            lastChange = t
            lastInterim = shown
            if !shown.isEmpty { out.interim = shown }
        }
        // A buffer that has run to Whisper's limit, or a long quiet: what was heard is finished, and the stream starts afresh.
        if t - bufferStart > Self.hardCut || (!utterance.isEmpty && t - lastChange >= Self.quietFinal) {
            let rest = (utterance + current.dropFirst(min(doneInBuffer, current.count))).joined(separator: " ")
            if !rest.isEmpty { out.finals.append(rest) }
            // After a quiet the stream starts again where the words stopped changing, not now: when the model stops
            // short while the preacher goes on ("…the angels of God" then four seconds of speech lost, Begg 2026-11-28),
            // that audio is read afresh. A hard cut has read to its end, so it starts at now.
            let quiet = t - bufferStart <= Self.hardCut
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
