// Parakeet Ultra on the Neural Engine (Kairo Lab): a whole-clip model, heard a sentence at a time.
//
// Every `UltraTuning.hop` seconds of sound it hears everything since the last settled pause (plus `context` seconds before
// it, while the sentence is young). Words that agree with a pass at least `agreeSpan` older, and are not among the newest
// four, are locked; a sentence is settled at a pause. The method was measured with the Metal build first
// (engine-test/live.py; Kairo replay of five sermons, 20 Dec 2026: 204 of 218 verses found and 32 wrong sends, Nemotron
// 203 and 47). A model folder with `JointDecisionv3.mlmodelc` is this engine (FluidInference/parakeet-ultra-coreml).
//
// Live, sound is read on its own thread (main.swift's reader and Inbox) and every pass hears the newest of it, so a slow
// pass makes the next one hear more instead of queueing. With KAIRO_SPEECH_ACK=1 (offline-transcribe) every frame is heard
// in step and answered.

import AVFoundation
import CoreML
import FluidAudio
import Foundation

enum UltraTuning {
    static let hop = Double(ProcessInfo.processInfo.environment["ULTRA_HOP"] ?? "") ?? 0.6
    static let context = 3.0
    /// A sentence running past this is settled at its widest pause.
    static let maxSentence = 15.0
    /// A pause this long ends a sentence…
    static let gap = 0.35
    /// …once it is this long, unless the pause is long (`longPause`).
    static let minSentence = 6.0
    static let longPause = 1.5
    /// The newest words stay changeable, as Nemotron's (offline.rs LIVE_TAIL_WORDS); locked in runs of at least `minLock`.
    static let tail = 4
    static let maxLive = tail + 4
    static let minLock = 3
    /// ULTRA_LOCK=0: no words locked; a sentence goes out whole when it settles, heard in one pass (as the Mac Nemotron).
    static let lock = ProcessInfo.processInfo.environment["ULTRA_LOCK"] != "0"
    /// Words lock once they agree with a pass at least this much older.
    static let agreeSpan = 0.6
    /// A number ending this close to the newest sound is neither shown nor locked: it may still grow ("thirty" before "-two";
    /// first hearings of "verse 32" as "verse 2" put verse 2 up, sermon 1, 20 Dec 2026).
    static let numberSettle = 0.6
    /// A pause this long after the newest word ends the sentence for the verse finder, which searches a short quote only at a
    /// sentence's end: the words so far go out final, but the model keeps hearing the whole sentence (settling it here would
    /// cut what it hears). Before this the end came only with a settle (6 s in, or a 1.5 s pause), and "In the beginning God
    /// created" waited until verse 2 was read on and won (scripture mix, 21 Dec 2026). Measured at 0.5 s: five sermons 207 of
    /// 218 found either way, wrong sends 33 → 32, citations up 2.7 s after (was 2.8, slowest tenth 4.6, was 5.0); the scripture
    /// mix 54 of 61 (was 53), citations 2.6 s (was 3.2), quotes 1.5 s (was 2.2). ULTRA_END_GAP=0 turns it off.
    static let endGap = Double(ProcessInfo.processInfo.environment["ULTRA_END_GAP"] ?? "") ?? 0.5
    static let trace = ProcessInfo.processInfo.environment["ULTRA_TRACE"] == "1"
    /// Quiet this long (no pass run), one short pass on the newest second keeps the model in memory: after five quiet minutes
    /// on an 8 GB Mac the first words came out a minute late while macOS read the model back in (Lab, 21 Dec 2026).
    static let keepWarm = 20.0
    /// A pass this slow is noted when it happens: usual ones take 0.15 s, and one of 41.6 s froze a live test (21 Dec 2026).
    static let slowPass = 2.0
}

private let numberWord = try! NSRegularExpression(
    pattern: "^(\\d+|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|"
        + "seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|first|second|third|fourth|fifth)$",
    options: [.caseInsensitive])
/// Punctuation at a word's end: Nemotron never wrote any, and Kairo's verse finder was tuned on its text. Stripped, five
/// sermons went from 43 wrong sends to 32 (20 Dec 2026).
private let trailingPunctuation = try! NSRegularExpression(pattern: "[.,!?;:](?=\\s|$)")

func ultraPlain(_ text: String) -> String {
    let r = NSRange(text.startIndex..., in: text)
    return trailingPunctuation.stringByReplacingMatches(in: text, range: r, withTemplate: "")
        .split(whereSeparator: \.isWhitespace).joined(separator: " ")
}

struct UltraWord {
    var start: Double
    var end: Double
    var text: String
    var mid: Double { (start + end) / 2 }
    var key: String { text.lowercased().filter { $0.isLetter || $0.isNumber } }
    var isNumber: Bool {
        let k = key
        return numberWord.firstMatch(in: k, range: NSRange(k.startIndex..., in: k)) != nil
    }
}

func ultraNote(_ s: String) {
    FileHandle.standardError.write("[Ultra] \(s)\n".data(using: .utf8)!)
}

final class UltraListener {
    let asr: AsrManager
    let sampleRate = 16_000.0
    var audio: [Float] = []
    /// Seconds of sound dropped from the front of `audio`, and received in all.
    var base = 0.0
    var end = 0.0
    var nextPass = UltraTuning.hop
    /// Where the sentence still being heard starts.
    var cut = 0.0
    var heard: [UltraWord] = []
    var lastRun = Date()
    var kept: [(at: Double, words: [UltraWord])] = []
    var locked = 0
    var live = ""
    var passes = 0
    var slowest = 0.0
    var busy = 0.0
    var lastNote = Date()

    init(asr: AsrManager) { self.asr = asr }

    func add(_ samples: [Float]) {
        audio.append(contentsOf: samples)
        end += Double(samples.count) / sampleRate
    }

    /// A pass, when one is due, on the newest sound. Returns whether one ran.
    func due() async -> Bool {
        guard end >= nextPass else { return false }
        await step(now: end, last: false)
        nextPass = end + UltraTuning.hop
        trim()
        return true
    }

    func trim() {
        let keepFrom = max(0, cut - UltraTuning.context - 1)
        if keepFrom - base > 30 {
            let drop = Int((keepFrom - base) * sampleRate)
            audio.removeFirst(min(drop, audio.count))
            base += Double(drop) / sampleRate
        }
    }

    func span(_ a: Double, _ b: Double) -> ArraySlice<Float> {
        let i = max(0, min(audio.count, Int((a - base) * sampleRate)))
        let j = max(i, min(audio.count, Int((b - base) * sampleRate)))
        return audio[i..<j]
    }

    /// The newest 1.2 s is quiet next to the loudest tenth of the 10 s before: nothing new to hear.
    func quiet(_ now: Double) -> Bool {
        guard now > 3 else { return false }
        let levels = frameLevels(span(max(0, now - 10), now))
        guard levels.count > 60 else { return false }
        let floor = max(levels.sorted()[levels.count * 9 / 10] - 12, -55)
        let recent = levels.suffix(60)
        return Double(recent.filter { $0 > floor }.count) / Double(recent.count) < 0.04
    }

    func run(_ from: Double, _ now: Double) async -> [UltraWord] {
        let samples = Array(span(from, now))
        guard samples.count >= Int(sampleRate) / 4 else { return [] }
        let started = Date()
        lastRun = started
        var state = TdtDecoderState.make()
        let result = try? await asr.transcribe(samples, decoderState: &state)
        busy += Date().timeIntervalSince(started)
        passes += 1
        var words: [UltraWord] = []
        // A word starts at a piece beginning with the word mark; the mark can come as a piece of its own (before a number:
        // "▁", "2", "0"), and then the next piece starts the word.
        var newWord = true
        for t in result?.tokenTimings ?? [] {
            let piece = t.token
            let startsWord = newWord || piece.hasPrefix("\u{2581}") || piece.hasPrefix(" ") || words.isEmpty
            let text = piece.replacingOccurrences(of: "\u{2581}", with: "").trimmingCharacters(in: .whitespaces)
            newWord = text.isEmpty && startsWord
            if text.isEmpty { continue }
            if startsWord {
                words.append(UltraWord(start: from + t.startTime, end: from + t.endTime, text: text))
            } else if !words.isEmpty {
                words[words.count - 1].text += text
                words[words.count - 1].end = from + t.endTime
            }
        }
        return words
    }

    func emit(_ k: String, _ words: ArraySlice<UltraWord>) {
        let t = ultraPlain(words.map(\.text).joined(separator: " "))
        if !t.isEmpty { say(["k": k, "t": t]) }
    }

    func step(now: Double, last: Bool) async {
        let started = Date()
        let from = max(0, cut - (now - cut < 5 ? UltraTuning.context : 0))
        if last || !quiet(now) {
            heard = await run(from, now)
        } else if Date().timeIntervalSince(lastRun) >= UltraTuning.keepWarm {
            _ = await run(max(0, now - 1), now)
        }
        var w = heard.filter { $0.mid >= cut }
        let took = Date().timeIntervalSince(started)
        slowest = max(slowest, took)
        if took >= UltraTuning.slowPass { ultraNote(String(format: "slow pass: %.1f s for %.1f s of sound", took, now - from)) }
        if UltraTuning.trace {
            ultraNote(String(format: "pass at %.1f s, from %.1f, %d words, took %.2f", now, from, w.count, took))
        }
        if last {
            if locked < w.count { emit("f", w[locked...]) }
            live = ""
            return
        }
        // Words two passes at least `agreeSpan` apart agree on.
        let prev = (kept.last { now - $0.at >= UltraTuning.agreeSpan - 0.05 }?.words ?? []).filter { $0.mid >= cut }
        var k = 0
        while k < min(w.count, prev.count) && w[k].key == prev[k].key { k += 1 }
        var upTo = min(k, w.count - UltraTuning.tail)
        while upTo > locked && w.count - upTo < UltraTuning.maxLive && w[upTo - 1].isNumber { upTo -= 1 }
        if UltraTuning.lock && upTo >= locked + UltraTuning.minLock {
            emit("l", w[locked..<upTo])
            locked = upTo
        }
        // Settle at the latest pause that has passed, else at the widest one once the sentence runs too long.
        var gaps: [(gap: Double, j: Int)] = []
        if w.count > 1 {
            for j in 0..<(w.count - 1) where now - w[j + 1].start >= 0.8 { gaps.append((w[j + 1].start - w[j].end, j)) }
        }
        if let lastWord = w.last, now - lastWord.end >= max(UltraTuning.gap, 0.5) + 0.3 { gaps.append((now - lastWord.end, w.count - 1)) }
        let ok = gaps.filter { g in
            (g.gap >= UltraTuning.gap || (".?!".contains(w[g.j].text.last ?? " ") && w[g.j].end - cut > 3))
                && (w[g.j].end - cut >= UltraTuning.minSentence || g.gap > UltraTuning.longPause)
        }
        let pick = ok.last ?? (!gaps.isEmpty && now - cut > UltraTuning.maxSentence ? gaps.max { $0.gap < $1.gap } : nil)
        if let p = pick {
            let j = p.j
            if locked <= j { emit("f", w[locked...j]) }
            live = ""
            locked = max(0, locked - (j + 1))
            let next = j + 1 < w.count ? w[j + 1].start : now - 0.2
            cut = (w[j].end + next) / 2
            w = Array(w[(j + 1)...])
        } else if w.isEmpty && now - cut > 3 {
            cut = now - 1
        } else if UltraTuning.endGap > 0, UltraTuning.lock, let lastWord = w.last, locked < w.count, k >= w.count,
            now - lastWord.end >= max(UltraTuning.endGap, UltraTuning.numberSettle)
        {
            // A pause, and two passes agree on every word: the sentence so far is final, the window stays.
            emit("f", w[locked...])
            locked = w.count
        }
        kept = kept.filter { now - $0.at < 2 * UltraTuning.agreeSpan } + [(now, heard)]
        var shown = locked < w.count ? Array(w[locked...]) : []
        while let lastWord = shown.last, lastWord.isNumber, now - lastWord.end < UltraTuning.numberSettle {
            shown.removeLast()
        }
        let text = ultraPlain(shown.map(\.text).joined(separator: " "))
        if !text.isEmpty && text != live { say(["k": "i", "t": text]) }
        live = text
        if Date().timeIntervalSince(lastNote) > 60 {
            ultraNote(String(format: "%d passes, %.2f s each, slowest %.2f s in the last minute", passes, busy / Double(max(passes, 1)), slowest))
            slowest = 0
            lastNote = Date()
        }
    }

    func finish() async {
        if end > cut { await step(now: end, last: true) }
    }
}

/// Whether `dir` holds the Ultra Core ML build.
func isUltraFolder(_ dir: URL) -> Bool {
    FileManager.default.fileExists(atPath: dir.appendingPathComponent("JointDecisionv3.mlmodelc").path)
}

func runUltra(dir: URL, inbox: Inbox, ack: Bool) async -> Int32 {
    let asr: AsrManager
    do {
        let started = Date()
        let models = try AsrModels.loadLocal(from: dir, version: .ultra, configuration: AsrModels.defaultConfiguration())
        asr = AsrManager(config: .default)
        try await asr.loadModels(models)
        var state = TdtDecoderState.make()
        _ = try await asr.transcribe([Float](repeating: 0, count: 16_000 * 2), decoderState: &state)
        ultraNote(String(format: "loaded in %.1f s", Date().timeIntervalSince(started)))
    } catch {
        FileHandle.standardError.write("[Offline] \(error.localizedDescription)\n".data(using: .utf8)!)
        return 2
    }
    let pinned = pinCompiledModel()
    ultraNote(pinned > 0 ? "\(pinned >> 20) MB of the compiled model locked in memory" : "the compiled model isn't locked in memory")
    say("ready")
    inbox.startReading()
    let listener = UltraListener(asr: asr)
    while true {
        let items = inbox.takeAll()
        for item in items {
            guard let (_, samples) = item else {
                if !inbox.gone { await listener.finish() }
                if ack { say(["k": "a"]) }
                return 0
            }
            listener.add(samples)
            if ack {
                _ = await listener.due()
                say(["k": "a"])
            }
        }
        if !ack { _ = await listener.due() }
    }
}
