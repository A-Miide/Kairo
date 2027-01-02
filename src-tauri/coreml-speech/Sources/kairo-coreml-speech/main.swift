// The offline speech engine on Apple Silicon: Nemotron Speech Streaming (560 ms) as Core ML, on
// the Neural Engine through FluidAudio. Measured on an 8 GB M1 playing the service in Safari
// (2026-10-27): ~4% of one core live on singing, against ~155% for the same model on the CPU
// (sherpa-onnx); detection on the eval sermons the same or better (replay --offline).
//
// It speaks the speech worker's protocol (kairo-server/src/offline.rs, run_worker), so the
// server runs it exactly as it runs that one:
//   kairo-coreml-speech <model dir> <language|->
//   stdin: u32 length (little-endian) + 16 kHz 16-bit mono PCM; a zero length finishes;
//          u32::MAX + one byte: singing heard (1) or not (0).
//          u32::MAX - 1 + one byte: music heard (1) or not (0): after a while of it the engine decodes for a song.
//   stdout: "K1 ready", then "K1 " + JSON per line: {"k":"i"|"l"|"f","t":…} what was heard
//          (interim, locked, final; this engine sends no locked words), with "d":[{"w":word number,"t":the word,"p":how sure,
//          "o":[[other word,how likely],…]},…] for the words it doubted, {"k":"s","ms":…,"sung":…}
//          audio dropped to stay live.
// KAIRO_SPEECH_ACK=1 (offline-transcribe only): {"k":"a"} after each frame, so a recording is
// transcribed on its own clock.
//   kairo-coreml-speech --compare <encoder.mlmodelc> <encoder.mlmodelc>: how far apart the two
//   encoders' outputs are on the same input, "K1 compare <difference>"; exits 0 when within
//   `compareTolerance` (kairo-server coreml_encoder.rs, before it keeps a rewritten encoder).

import AVFoundation
import CoreML
import FluidAudio
import Foundation

let sampleRate = 16_000.0
/// The recogniser restarts its context at a pause once this many words are in it.
let resetAfterWords = 300
/// Stalls decoded again on the side (`Transcriber.side`); KAIRO_RECOVER_STALLS=0 turns it off, for measuring.
let recoverStalls = ProcessInfo.processInfo.environment["KAIRO_RECOVER_STALLS"] != "0"
/// KAIRO_DEBUG_GAPS=1: each stall and what was found in it, on standard error.
let debugGaps = ProcessInfo.processInfo.environment["KAIRO_DEBUG_GAPS"] == "1"
/// An utterance ends after this long with no new word (offline.rs UTTERANCE_END_SECS).
let utteranceEndSecs = 1.2
/// No word for this long while the audio is speech: a stall, decoded again on the side once words come.
let stallSecs = 0.8
/// Taken off the "nothing said" score at every decoding step, as the ONNX engine does (offline.rs
/// BLANK_PENALTY; FluidAudio patched for it, patches/fluidaudio-blank-penalty.patch and
/// fluidaudio-multilingual-blank-penalty.patch). Without it this recogniser heard a short word after a pause as silence
/// ("in Psalm eighty two verse six" came out "in eighty two verse six", 19 Nov 2026), and next to nothing of a song.
/// The song one is swapped in after `songDecodingOnAfterSecs` of music or singing (a song's first lines matter most for
/// naming it) and out after `songDecodingOffAfterSecs` without, so preaching keeps the speech one. Measured with offline-transcribe (30 Nov 2026), song words of 3 min of sung worship (clean /
/// clipped like the church's feed) and a 6-minute sermon window (Enough is Enough):
///   English model: speech 1.0 (20 Nov: words lost 423 -> 279, same verses, 1 wrong send); songs 2.5: 133 -> 157 clean,
///     105 -> 180 clipped, stray words in proportion (3.5 heard more but strayed more).
///   Nemotron 3.5 (Lab): it had none, and said least of all of a song (90 / 58). Speech 1.5: one more verse of the
///     sermon's six, nothing wrong; songs 3.5: 176 / 123 (2.5: 136 / 86; 5.0 is mostly stray words).
func penalties(multilingual: Bool) -> (speech: Float, song: Float) {
    (penaltyFromEnvironment("KAIRO_BLANK_PENALTY") ?? (multilingual ? 1.5 : 1.0),
     penaltyFromEnvironment("KAIRO_SONG_BLANK_PENALTY") ?? (multilingual ? 3.5 : 2.5))
}
let songDecodingOnAfterSecs = 3.0
let songDecodingOffAfterSecs = 8.0

/// A penalty set for a measuring run (offline-transcribe), else nil.
func penaltyFromEnvironment(_ name: String) -> Float? {
    ProcessInfo.processInfo.environment[name].flatMap(Float.init)
}

/// Whether the engine decodes for a song (offline.rs SongDecoding): music heard for a moment turns it on, its absence
/// for a while turns it off.
struct SongDecoding {
    var on = false
    var otherFor = 0.0

    /// `secs` of audio heard with music or without: the new state when it changes.
    mutating func chunk(music: Bool, secs: Double) -> Bool? {
        if music == on {
            otherFor = 0
            return nil
        }
        otherFor += secs
        if otherFor < (music ? songDecodingOnAfterSecs : songDecodingOffAfterSecs) { return nil }
        on = music
        otherFor = 0
        return music
    }
}
/// Audio waiting longer than this is dropped and recognition starts at the newest, unless this
/// computer decodes fast enough to catch up (`Pace`); then only past `maxBehindHard` (offline.rs).
let maxBehind = 4.0
let maxBehindHard = 15.0
let maxBehindSinging = 1.0
/// Decoding a stalled stretch again holds the newest sound back a second or two. As a song began that was taken for falling
/// behind and its first words were dropped: this long after, that wait isn't counted.
let repairCaughtUpSecs = 10.0
/// Decoding at least this much faster than real time catches up on a backlog instead of dropping it.
let minPace = 1.25
/// The pace is measured over this much of the latest audio.
let paceWindow = 30.0

/// How fast this computer decodes: seconds of audio per second spent decoding, over the latest
/// `paceWindow` of audio. A stall (the disk, a busy moment) barely moves it; a computer that can't
/// keep up shows it within half a minute.
struct Pace {
    private var spans: [(audio: Double, busy: Double)] = []
    private var audio = 0.0
    private var busy = 0.0
    mutating func add(audio a: Double, busy b: Double) {
        spans.append((a, b))
        audio += a
        busy += b
        while let first = spans.first, audio - first.audio >= paceWindow {
            audio -= first.audio
            busy -= first.busy
            spans.removeFirst()
        }
    }
    var value: Double { busy > 0 ? audio / busy : .infinity }
}

/// The catch-up rule (offline.rs too_far_behind): audio that arrived `waited` seconds ago and isn't
/// decoded yet is dropped only when this computer can't catch up on it, or it's too old to use.
func tooFarBehind(_ waited: Double, pace: Double) -> Bool {
    waited > maxBehindHard || (waited > maxBehind && pace < minPace)
}
let singingFrame = UInt32.max
let musicFrame = UInt32.max - 1

let out = FileHandle.standardOutput
func say(_ line: String) {
    out.write(("K1 " + line + "\n").data(using: .utf8)!)
}
func say(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: data, encoding: .utf8) else { return }
    say(s)
}

enum Heard {
    case interim(String, [Doubt] = []), final(String, [Doubt] = [])
    func emit() {
        let (kind, text, doubts) = switch self {
        case .interim(let t, let d): ("i", t, d)
        case .final(let t, let d): ("f", t, d)
        }
        var line: [String: Any] = ["k": kind, "t": text]
        if !doubts.isEmpty { line["d"] = doubts.map(\.asJson) }
        say(line)
    }
}

/// A word the recogniser wasn't sure of: which of the text's words it is, how sure it was (0 to 1), and what else it
/// might have been, likeliest first.
struct Doubt {
    var word: Int
    var written: String
    var sure: Float
    var others: [(String, Float)]
    var asJson: [String: Any] {
        func short(_ p: Float) -> Double { (Double(p) * 1000).rounded() / 1000 }
        return ["w": word, "t": written, "p": short(sure), "o": others.map { [$0.0, short($0.1)] as [Any] }]
    }
}

/// Below this, a word is reported as doubted.
let doubtBelow: Float = 0.9

/// The doubted words among those the pieces spell. A word is as sure as its least sure piece. Another piece in one
/// place gives another word: "six" + "ty" for "six" + "teen", and "sixty" for "six" where the next word began.
func doubts(_ pieces: [TokenTiming]) -> [Doubt] {
    func plain(_ s: String) -> String { String(s.lowercased().filter { $0.isLetter || $0.isNumber || $0 == "'" }) }
    func starts(_ s: String) -> Bool { s.hasPrefix("▁") || s.hasPrefix(" ") }
    var words: [(text: String, sure: Float, others: [String: Float])] = []
    for piece in pieces {
        if starts(piece.token) || words.isEmpty { words.append(("", 1, [:])) }
        let at = words.count - 1
        let before = words[at].text
        let now = before + plain(piece.token)
        var sure = piece.confidence
        for other in piece.alternatives {
            let continues = !starts(other.token)
            if before.isEmpty, continues, at > 0 {
                // The word before might have gone on.
                let longer = words[at - 1].text + plain(other.token)
                if longer != words[at - 1].text { words[at - 1].others[longer, default: 0] += other.probability }
                sure += other.probability
                continue
            }
            let word = continues || before.isEmpty ? before + plain(other.token) : before
            if word == now { sure += other.probability } else if !word.isEmpty { words[at].others[word, default: 0] += other.probability }
        }
        words[at].text = now
        words[at].sure = min(words[at].sure, sure)
    }
    return words.enumerated().compactMap { i, w in
        let sure = min(w.sure, 1 - (w.others.values.max() ?? 0))
        guard sure < doubtBelow, !w.text.isEmpty else { return nil }
        return Doubt(word: i, written: w.text, sure: sure, others: w.others.sorted { $0.value > $1.value }.prefix(3).map { ($0.key, $0.value) })
    }
}

/// Each 20 ms frame's level in dBFS.
func frameLevels(_ samples: ArraySlice<Float>) -> [Float] {
    let frame = Int(sampleRate) / 50
    var out: [Float] = []
    var i = samples.startIndex
    while i + frame <= samples.endIndex {
        var sum: Float = 0
        for j in i..<(i + frame) { sum += samples[j] * samples[j] }
        out.append(10 * log10(sum / Float(frame) + 1e-12))
        i += frame
    }
    return out
}

/// The share of `samples`' frames within 12 dB of the speaker's level (the loudest tenth of the 10 s before them):
/// speech, not the music or the room under a pause. A fixed -40 dBFS took a sermon's music bed for speech at nearly
/// every pause (1,490 times in 38 minutes of Enough is Enough).
func speechShare(_ samples: ArraySlice<Float>, before: ArraySlice<Float>) -> Double {
    let reference = frameLevels(before).sorted()
    guard reference.count >= 50 else { return 0 }
    let speaker = reference[reference.count * 9 / 10]
    let levels = frameLevels(samples)
    guard !levels.isEmpty else { return 0 }
    return Double(levels.filter { $0 > max(speaker - 12, -40) }.count) / Double(levels.count)
}

/// The recogniser: the English Nemotron Kairo ships, or (Kairo Lab only, lab.rs) Nemotron 3.5 for several languages, told the
/// service's language. A model folder whose metadata.json lists language prompts (`prompt_dictionary`) is the second. Nemotron 3.5 can't save and restore its decoding
/// state, so stalls aren't decoded again on the side with it; it re-decodes a stretch heard as silence itself (FluidAudio's
/// blank rescue).
enum Engine {
    case english(StreamingNemotronAsrManager)
    case multilingual(StreamingNemotronMultilingualAsrManager)

    static func isMultilingual(_ dir: URL) -> Bool {
        let meta = try? Data(contentsOf: dir.appendingPathComponent("metadata.json"))
        return (meta.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["prompt_dictionary"] != nil
    }

    /// The model decodes in chunks of this many samples (560 ms for the English model, the folder's tier for Nemotron 3.5).
    var chunkSamples: Int {
        get async {
            switch self {
            case .english: return 8_960
            case .multilingual(let m): return await m.config.chunkSamples
            }
        }
    }
    var blankPenalties: (speech: Float, song: Float) {
        if case .multilingual = self { return penalties(multilingual: true) }
        return penalties(multilingual: false)
    }

    func setBlankPenalty(_ penalty: Float) async {
        switch self {
        case .english(let m): await m.setBlankPenalty(penalty)
        case .multilingual(let m): await m.setBlankPenalty(penalty)
        }
    }

    var canSaveState: Bool {
        if case .english = self { return true }
        return false
    }

    func feed(_ samples: [Float], _ buf: AVAudioPCMBuffer) async throws {
        switch self {
        case .english(let m):
            try await m.appendAudio(buf)
            try await m.processBufferedAudio()
        case .multilingual(let m):
            _ = try await m.process(samples: samples)
        }
    }
    func partial() async -> String {
        switch self {
        case .english(let m): return await m.getPartialTranscript()
        case .multilingual(let m): return await m.getPartialTranscript()
        }
    }
    func timings() async -> [TokenTiming] {
        switch self {
        case .english(let m): return await m.getTokenTimings()
        case .multilingual(let m): return await m.getTokenTimings()
        }
    }
    func reset() async {
        switch self {
        case .english(let m): await m.reset()
        case .multilingual(let m): await m.reset()
        }
    }
    func finish() async throws -> String {
        switch self {
        case .english(let m): return try await m.finish()
        case .multilingual(let m): return try await m.finish()
        }
    }
    /// The decoding state, where this recogniser can save it.
    func snapshot() async -> NemotronSnapshot? {
        if case .english(let m) = self { return try? await m.snapshot() }
        return nil
    }
    func restore(_ s: NemotronSnapshot) async {
        if case .english(let m) = self { await m.restore(s) }
    }
}

/// One recognition stream: audio in, what was heard out. Unlike the ONNX engine (offline.rs) no
/// words are locked in while a sentence runs on: this recogniser never revises a word once it has
/// one, and its words come a chunk at a time, so locking cut sentences into pieces detection read
/// worse. Measured through this program on the two eval sermons (offline-transcribe --coreml,
/// 2026-10-27): locked, 59 verses found and 1 wrong; not locked, 62 found (the ONNX engine: 62)
/// and the two "wrong" both verses the preacher read that the answer key doesn't list
/// (Habakkuk 3:2, Haggai 2:3).
final class Transcriber {
    let engine: Engine
    let chunkSamples: Int
    /// Stalls are decoded again on the side: wanted, and this recogniser can save its state.
    let recover: Bool
    let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!
    /// Words of the recogniser's text already sent as finals.
    var locked = 0
    var lastPartial = ""
    /// Samples fed since the recogniser last started over.
    var fed = 0
    /// Tokens heard when the last utterance ended.
    var tokensAtEnd = 0
    /// The last half minute of audio fed (for decoding again from the last word), and the sample count since the
    /// recogniser last started over at which it begins.
    var history: [Float] = []
    var historyStart = 0
    /// An utterance ended while speech went on: where its last word ended (samples since the recogniser started
    /// over). The stretch up to the next word heard is decoded fresh once that word comes.
    var gapFrom: Int?
    /// Tokens and words heard when that stall began.
    var gapTokens = 0
    var gapWords = 0
    /// While a stall lasts: a second decoder state, fresh from where it began, fed each new piece as it comes, and
    /// what it has heard so far. Its words go out with the live text, so nothing found in a stall arrives late.
    var side: NemotronSnapshot?
    var sideText = ""
    /// When a stretch the recogniser had stalled on was last decoded again, and how long that took.
    var repair: (at: Date, took: Double)?

    init(engine: Engine) async {
        self.engine = engine
        chunkSamples = await engine.chunkSamples
        recover = recoverStalls && engine.canSaveState
    }

    func buffer(_ samples: [Float]) -> AVAudioPCMBuffer? {
        guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)) else { return nil }
        buf.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { buf.floatChannelData![0].update(from: $0.baseAddress!, count: samples.count) }
        return buf
    }

    func accept(_ samples: [Float]) async throws {
        guard let buf = buffer(samples) else { return }
        try await engine.feed(samples, buf)
        fed += samples.count
        if let s = side, let main = await engine.snapshot() {
            await engine.restore(s)
            try? await engine.feed(samples, buf)
            sideText = await engine.partial()
            side = await engine.snapshot()
            await engine.restore(main)
        }
        if recover {
            history.append(contentsOf: samples)
            let keep = Int(sampleRate) * 30
            if history.count > keep + Int(sampleRate) * 5 {
                let drop = history.count - keep
                history.removeFirst(drop)
                historyStart += drop
            }
        }
    }

    /// The side decoder starts fresh on `samples`, the running state put back after.
    func startSide(_ samples: [Float]) async {
        guard let main = await engine.snapshot(), let buf = buffer(samples) else { return }
        await engine.reset()
        try? await engine.feed(samples, buf)
        sideText = await engine.partial()
        side = await engine.snapshot()
        await engine.restore(main)
    }

    /// `samples` decoded from a fresh start on the side: the running state is saved first and put back after, so
    /// the context the rest of the sermon is heard with is kept.
    func decodeFresh(_ samples: [Float]) async -> String {
        guard let saved = await engine.snapshot(), let buf = buffer(samples) else { return "" }
        await engine.reset()
        var text = ""
        do {
            try await engine.feed(samples, buf)
            text = try await engine.finish()
        } catch {}
        await engine.restore(saved)
        return text
    }

    /// The doubted words from the `from`th to before the `to`th, numbered from the first of them. None when the pieces
    /// don't spell as many words as the text has.
    func doubted(_ timings: [TokenTiming], words: Int, from: Int, to: Int) -> [Doubt] {
        guard timings.filter({ $0.token.hasPrefix("▁") || $0.token.hasPrefix(" ") }).count == words else { return [] }
        return doubts(timings).filter { from <= $0.word && $0.word < to }.map { Doubt(word: $0.word - from, written: $0.written, sure: $0.sure, others: $0.others) }
    }

    /// The time the latest repair took, for as long as the sound that waited behind it may still be waiting.
    func heldBack() -> Double {
        guard let r = repair, Date().timeIntervalSince(r.at) < repairCaughtUpSecs else { return 0 }
        return r.took
    }

    func words() async -> [String] {
        await engine.partial().split(whereSeparator: \.isWhitespace).map(String.init)
    }

    func startOver() async {
        await engine.reset()
        locked = 0
        fed = 0
        tokensAtEnd = 0
        lastPartial = ""
        history = []
        historyStart = 0
        gapFrom = nil
        side = nil
        sideText = ""
    }

    /// Says what changed since last asked.
    func pump() async -> [Heard] {
        let words = await words()
        locked = min(locked, words.count)
        let timings = await engine.timings()
        // What has been decoded: whole chunks only.
        let decoded = Double(fed - fed % chunkSamples) / sampleRate
        // Speech going on where the recogniser has heard nothing for a while, mid-sentence or at its end: the running
        // context can score real words as silence, and the same audio decoded fresh is heard ("…never recognized" |
        // "[whom God created here in Psalm eighty two, verse six]" | "Heaven say", 24 Nov 2026). Where it begins is
        // kept; once words come again the stretch is decoded on the side, the running context untouched (starting
        // afresh at every end lost more words than it found).
        if recover, gapFrom == nil, let last = timings.last, decoded - last.endTime >= stallSecs {
            let from = min(history.count, max(0, Int(last.endTime * sampleRate) - historyStart))
            let before = history[max(0, from - Int(sampleRate) * 10)..<from]
            let share = history.count - from >= Int(stallSecs * sampleRate) ? speechShare(history[from...], before: before) : 0
            if share >= 0.6 {
                gapFrom = Int(last.endTime * sampleRate)
                gapTokens = timings.count
                gapWords = words.count
                await startSide(Array(history[from...]))
            }
            if debugGaps { FileHandle.standardError.write("[gap] quiet from \(last.endTime)s, speech \(share) -> \(gapFrom != nil)\n".data(using: .utf8)!) }
        }
        // Ended: 1.2 s decoded past the last word's end (ending 1.2 s after the last new word
        // instead made longer sentences, and found fewer verses: 60 against 62).
        if timings.count > tokensAtEnd, let last = timings.last, decoded - last.endTime >= utteranceEndSecs {
            var heard: [Heard] = []
            let rest = words[locked...].joined(separator: " ")
            if !rest.isEmpty { heard.append(.final(rest, doubted(timings, words: words.count, from: locked, to: words.count))) }
            lastPartial = ""
            locked = words.count
            tokensAtEnd = timings.count
            if words.count >= resetAfterWords {
                await startOver()
            }
            return heard
        }
        var recovered: [Heard] = []
        if let g = gapFrom, timings.count > gapTokens {
            gapFrom = nil
            side = nil
            sideText = ""
            let to = Int(max(0, timings[gapTokens].startTime - 0.1) * sampleRate) - historyStart
            let from = max(0, g - historyStart)
            if to > from + Int(sampleRate) / 2, to <= history.count {
                let began = Date()
                let found = await decodeFresh(Array(history[from..<to]))
                repair = (Date(), Date().timeIntervalSince(began))
                if debugGaps { FileHandle.standardError.write("[gap] decoded \(Double(to - from) / sampleRate)s: \(found)\n".data(using: .utf8)!) }
                if found.split(whereSeparator: \.isWhitespace).count >= 2 {
                    // In order: the words before the stall end their sentence, then the words found in it.
                    if gapWords > locked, gapWords <= words.count {
                        recovered.append(.final(words[locked..<gapWords].joined(separator: " "), doubted(timings, words: words.count, from: locked, to: gapWords)))
                        locked = gapWords
                        lastPartial = ""
                    }
                    recovered.append(.final(found))
                }
            }
        }
        // During a stall, the side decoder's words follow the live text, as soon as it hears them.
        let live = (words[locked...] + (sideText.isEmpty ? [] : [sideText])).joined(separator: " ")
        guard !live.isEmpty && live != lastPartial else { return recovered }
        lastPartial = live
        return recovered + [.interim(live, doubted(timings, words: words.count, from: locked, to: words.count))]
    }

    /// Recognition fell behind and the waiting audio was dropped: what was heard so far ends as a
    /// final, and the recogniser starts fresh at the next audio.
    func cut() async -> Heard? {
        let words = await words()
        let rest = words[min(locked, words.count)...].joined(separator: " ")
        await startOver()
        return rest.isEmpty ? nil : .final(rest)
    }

    /// The audio has ended: whatever is left, as a final.
    func finish() async -> Heard? {
        let text = (try? await engine.finish()) ?? ""
        let words = text.split(whereSeparator: \.isWhitespace).map(String.init)
        let rest = words[min(locked, words.count)...].joined(separator: " ")
        return rest.isEmpty ? nil : .final(rest)
    }
}

/// What the reader hands the decoder: audio with when it arrived, or the end.
final class Inbox: @unchecked Sendable {
    private var items: [(Date, [Float])?] = []
    private let cond = NSCondition()
    // Set by the reader thread, read by the decode loop: under the same lock as the queue.
    private var _singing = false
    private var _music = false
    private var _gone = false
    var singing: Bool {
        get { cond.lock(); defer { cond.unlock() }; return _singing }
        set { cond.lock(); _singing = newValue; cond.unlock() }
    }
    var music: Bool {
        get { cond.lock(); defer { cond.unlock() }; return _music }
        set { cond.lock(); _music = newValue; cond.unlock() }
    }
    var gone: Bool {
        get { cond.lock(); defer { cond.unlock() }; return _gone }
        set { cond.lock(); _gone = newValue; cond.unlock() }
    }

    func put(_ item: (Date, [Float])?) {
        cond.lock(); items.append(item); cond.signal(); cond.unlock()
    }
    /// The next item, waiting for one.
    func take() -> (Date, [Float])?? {
        cond.lock(); defer { cond.unlock() }
        while items.isEmpty { cond.wait() }
        return items.removeFirst()
    }
    /// Everything waiting, once there is something.
    func takeAll() -> [(Date, [Float])?] {
        cond.lock(); defer { cond.unlock() }
        while items.isEmpty { cond.wait() }
        let all = items
        items.removeAll()
        return all
    }
    /// Reads standard input on a thread of its own into this inbox: sound, the singing and music flags, the end.
    func startReading() {
        let reader = Thread { [self] in
            while true {
                guard let len = readExactly(4) else { gone = true; put(nil); return }
                let n = len.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }.littleEndian
                if n == singingFrame {
                    guard let on = readExactly(1) else { gone = true; put(nil); return }
                    singing = on[0] == 1
                    continue
                }
                if n == musicFrame {
                    guard let on = readExactly(1) else { gone = true; put(nil); return }
                    music = on[0] == 1
                    continue
                }
                // A zero length is the server's "finish": the last words still matter.
                if n == 0 { put(nil); return }
                guard let pcm = readExactly(Int(n)) else { gone = true; put(nil); return }
                let samples = pcm.withUnsafeBytes { raw in
                    raw.bindMemory(to: Int16.self).map { Float(Int16(littleEndian: $0)) / 32768.0 }
                }
                put((Date(), samples))
            }
        }
        reader.qualityOfService = .userInitiated
        reader.start()
    }
    /// Everything still waiting (audio samples dropped, and whether the end was among them).
    func drain() -> (Int, Bool) {
        cond.lock(); defer { cond.unlock() }
        var n = 0
        var ended = false
        while !items.isEmpty {
            if let item = items.removeFirst() { n += item.1.count } else { ended = true; break }
        }
        return (n, ended)
    }
}

func readExactly(_ n: Int) -> Data? {
    var data = Data()
    while data.count < n {
        // readData hands back autoreleased memory, and the reader thread has no pool of its own to free it: every
        // piece of audio read was kept for the whole session (about 15 MB a minute live, 25 Nov 2026).
        let more = autoreleasepool { () -> Bool in
            let chunk = FileHandle.standardInput.readData(ofLength: n - data.count)
            if chunk.isEmpty { return false }
            data.append(chunk)
            return true
        }
        if !more { return nil }
    }
    return data
}

/// Locks the compiled model into memory for as long as this program runs; returns the bytes locked.
///
/// Core ML doesn't decode from the model's weight files: it compiles them once into its cache
/// (com.apple.e5rt.e5bundlecache, 1.1 GB for the encoder on the CPU) and maps that, and the
/// encoder reads all of it every chunk. Mapped from a file, those are clean pages, the first thing
/// macOS takes back when memory runs short, so decoding waited on the disk. Measured on an 8 GB M1
/// listening to YouTube in Safari through BlackHole (2026-10-31): 740 MB of the 1.1 GB in memory,
/// ~800 MB read back from the disk every 10 s, and 54 s of 80 s of speech dropped. The ONNX engine
/// locks its weights the same way (onnx_weights.rs, pin).
///
/// Only a mapping of its own is locked: the files Core ML mapped are found by walking this
/// process's regions, then opened and mapped again read-only here, which locks the same pages.
/// Locking Core ML's regions in place instead panicked the kernel on macOS 27.2 (2026-10-31): a
/// region's file name comes from the next region with a file, so a region without one (the
/// commpage) was locked too.
func pinCompiledModel() -> Int {
    let me = getpid()
    var files = Set<String>()
    var address: UInt64 = 0
    var info = proc_regionwithpathinfo()
    let infoSize = Int32(MemoryLayout<proc_regionwithpathinfo>.stride)
    while proc_pidinfo(me, PROC_PIDREGIONPATHINFO, address, &info, infoSize) == infoSize {
        let path = withUnsafeBytes(of: info.prp_vip.vip_path) { String(cString: $0.bindMemory(to: CChar.self).baseAddress!) }
        if path.contains("e5bundlecache") { files.insert(path) }
        let next = info.prp_prinfo.pri_address + info.prp_prinfo.pri_size
        if next <= address { break }
        address = next
    }
    var locked = 0
    for path in files {
        let fd = open(path, O_RDONLY)
        guard fd >= 0 else { continue }
        defer { close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size > 0 else { continue }
        let len = Int(st.st_size)
        // Kept mapped (and locked) until this program ends.
        guard let map = mmap(nil, len, PROT_READ, MAP_SHARED, fd, 0), map != MAP_FAILED else { continue }
        if mlock(map, len) == 0 { locked += len } else { munmap(map, len) }
    }
    return locked
}

/// The encoder's outputs, rewritten (coreml_encoder.rs) against as published, may differ by this
/// much (relative to the published one's size) on any chunk. Measured on an 8 GB M1 with macOS 27.2
/// (2026-10-31), 8 chunks: at most 2.3% for the rewrite Kairo ships (5% with all 193 linears
/// rewritten); one with its scales left out, 217%. An encoder computing wrong is off by about
/// 100%, or not a number.
let compareTolerance = 0.05
let compareChunks = 8

/// Runs both encoders on the same made-up mel chunks (each carrying its own state from chunk to
/// chunk, as decoding does) and says how far apart they came out: the largest difference over the
/// chunks, the distance between the outputs over the size of the first's.
func compareEncoders(_ a: String, _ b: String, units: MLComputeUnits) -> Int32 {
    let config = MLModelConfiguration()
    config.computeUnits = units
    func array(_ shape: [Int], _ type: MLMultiArrayDataType, _ fill: (Int) -> Double) throws -> MLMultiArray {
        let m = try MLMultiArray(shape: shape.map { NSNumber(value: $0) }, dataType: type)
        for i in 0..<m.count { m[i] = NSNumber(value: fill(i)) }
        return m
    }
    // The same numbers every time and on every Mac: a linear congruential generator, made normal.
    var seed: UInt64 = 20261031
    func uniform() -> Double {
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        return (Double(seed >> 11) + 0.5) / Double(1 << 53)
    }
    func normal() -> Double { sqrt(-2 * log(uniform())) * cos(2 * Double.pi * uniform()) }
    do {
        let models = try [a, b].map { try MLModel(contentsOf: URL(fileURLWithPath: $0), configuration: config) }
        var states = try models.map { _ in
            [
                "cache_channel": try array([1, 24, 70, 1024], .float32) { _ in 0 },
                "cache_len": try array([1], .int32) { _ in 0 },
                "cache_time": try array([1, 24, 1024, 8], .float32) { _ in 0 },
            ]
        }
        var worst = 0.0
        for _ in 0..<compareChunks {
            let mel = try array([1, 128, 65], .float32) { _ in 2 * normal() }
            let length = try array([1], .int32) { _ in 65 }
            var encoded: [MLMultiArray] = []
            for (i, model) in models.enumerated() {
                var inputs = states[i]
                inputs["mel"] = mel
                inputs["mel_length"] = length
                let out = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: inputs))
                guard let e = out.featureValue(for: "encoded")?.multiArrayValue,
                      let channel = out.featureValue(for: "cache_channel_out")?.multiArrayValue,
                      let len = out.featureValue(for: "cache_len_out")?.multiArrayValue,
                      let time = out.featureValue(for: "cache_time_out")?.multiArrayValue
                else { throw CocoaError(.featureUnsupported) }
                encoded.append(e)
                states[i] = ["cache_channel": channel, "cache_len": len, "cache_time": time]
            }
            var (diff, size) = (0.0, 0.0)
            for j in 0..<encoded[0].count {
                let (x, y) = (encoded[0][j].doubleValue, encoded[1][j].doubleValue)
                diff += (x - y) * (x - y)
                size += x * x
            }
            // Not a number (NaN) fails too: NaN is never within the tolerance.
            let d = size > 0 ? sqrt(diff / size) : .infinity
            worst = d.isNaN || d > worst ? d : worst
        }
        say("compare \(worst)")
        return worst <= compareTolerance ? 0 : 1
    } catch {
        FileHandle.standardError.write("[Offline] \(error.localizedDescription)\n".data(using: .utf8)!)
        return 2
    }
}

/// The CPU, unless KAIRO_COMPUTE_UNITS says otherwise ("ane": the Neural Engine, "gpu",
/// "all"). On an 8 GB M1 with macOS 27.2 (2026-10-30), 60 s of sermon took 12–15 s on the CPU
/// (16 s of CPU work, 1.3 GB at most), and 40–48 s on the Neural Engine (30 s of CPU work,
/// 2.2 GB), which also needs macOS to spend 6 minutes or more preparing the model after every
/// macOS or Kairo update; the same words either way. Live it fell behind and dropped audio.
/// Nemotron 3.5 (Kairo Lab) defaults to `fallback`, the Neural Engine its encoder was built for.
func computeUnits(_ fallback: MLComputeUnits = .cpuOnly) -> MLComputeUnits {
    switch ProcessInfo.processInfo.environment["KAIRO_COMPUTE_UNITS"] {
    case "ane": return .cpuAndNeuralEngine
    case "gpu": return .cpuAndGPU
    case "all": return .all
    case "cpu": return .cpuOnly
    default: return fallback
    }
}

func run() async -> Int32 {
    let args = CommandLine.arguments
    guard args.count >= 2 else {
        FileHandle.standardError.write("usage: kairo-coreml-speech <model dir> <language|->\n".data(using: .utf8)!)
        return 2
    }
    // Live speech goes before a browser tab or video player on a busy media machine (offline.rs).
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0)
    // Kairo gone (quit, updated, crashed) while the model loads or the line is quiet: nothing will
    // close stdin to end this, so go too. An update's restart left one running alone (2026-10-30).
    let parent = getppid()
    Thread.detachNewThread {
        while true {
            Thread.sleep(forTimeInterval: 1)
            if getppid() != parent { exit(0) }
        }
    }
    let units = computeUnits()
    if args[1] == "--compare", args.count >= 4 {
        return compareEncoders(args[2], args[3], units: units)
    }
    let dir = URL(fileURLWithPath: args[1])
    if isUltraFolder(dir) {
        return await runUltra(dir: dir, inbox: Inbox(), ack: ProcessInfo.processInfo.environment["KAIRO_SPEECH_ACK"] == "1")
    }
    let engine: Engine
    do {
        if Engine.isMultilingual(dir) {
            let m = StreamingNemotronMultilingualAsrManager(
                configuration: MLModelConfigurationUtils.defaultConfiguration(computeUnits: computeUnits(.cpuAndNeuralEngine)))
            try await m.loadModels(from: dir)
            let language = args.count >= 3 && args[2] != "-" ? args[2] : nil
            await m.setLanguage(language)
            FileHandle.standardError.write("[Offline] Nemotron 3.5, \(await m.config.chunkMs) ms chunks, language \(language ?? "auto") (prompt \(await m.promptId()))\n".data(using: .utf8)!)
            engine = .multilingual(m)
        } else {
            let m = StreamingNemotronAsrManager(configuration: MLModelConfigurationUtils.defaultConfiguration(computeUnits: units))
            try await m.loadModels(from: dir)
            engine = .english(m)
        }
        await engine.setBlankPenalty(engine.blankPenalties.speech)
    } catch {
        FileHandle.standardError.write("[Offline] \(error.localizedDescription)\n".data(using: .utf8)!)
        return 2
    }
    let pinned = pinCompiledModel()
    FileHandle.standardError.write((pinned > 0
        ? "[Offline] \(pinned >> 20) MB of the compiled model locked in memory\n"
        : "[Offline] the compiled model isn't locked in memory\n").data(using: .utf8)!)
    let ack = ProcessInfo.processInfo.environment["KAIRO_SPEECH_ACK"] == "1"
    say("ready")

    let inbox = Inbox()
    inbox.startReading()

    let heard = await Transcriber(engine: engine)
    var pace = Pace()
    var song = SongDecoding()
    while true {
        guard let item = inbox.take(), let (arrived, samples) = item else {
            // Closed: no one is listening any more. Finished: the last words.
            if !inbox.gone, let h = await heard.finish() { h.emit() }
            return 0
        }
        let sung = inbox.singing
        let waited = Date().timeIntervalSince(arrived)
        let heldBack = heard.heldBack()
        if tooFarBehind(waited, pace: pace.value) || (sung && waited > maxBehindSinging + heldBack) {
            // Behind live speech and not catching up: drop what is waiting, say so, start fresh
            // at the newest.
            let (more, ended) = inbox.drain()
            if let h = await heard.cut() { h.emit() }
            say(["k": "s", "ms": (samples.count + more) * 1000 / Int(sampleRate), "sung": sung])
            if ended { return 0 }
            continue
        }
        if let on = song.chunk(music: inbox.music || sung, secs: Double(samples.count) / sampleRate) {
            await engine.setBlankPenalty(on ? engine.blankPenalties.song : engine.blankPenalties.speech)
            FileHandle.standardError.write("[Offline] decoding for \(on ? "a song" : "speech")\n".data(using: .utf8)!)
        }
        let started = Date()
        do {
            try await heard.accept(samples)
        } catch {
            FileHandle.standardError.write("[Offline] \(error.localizedDescription)\n".data(using: .utf8)!)
            return 3
        }
        for h in await heard.pump() { h.emit() }
        pace.add(audio: Double(samples.count) / sampleRate, busy: Date().timeIntervalSince(started))
        if ack { say(["k": "a"]) }
    }
}

exit(await run())
