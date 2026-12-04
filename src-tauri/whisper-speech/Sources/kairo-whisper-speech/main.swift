// The offline speech engine on Apple Silicon, second kind: Whisper large-v3-turbo as Core ML, on the Neural Engine
// (WhisperKit). It speaks the speech worker's protocol (kairo-server/src/offline.rs, run_worker), like kairo-coreml-speech:
//   kairo-whisper-speech <model dir> <language|->      (the tokenizer's files are in <model dir>/tokenizer)
//   stdin: u32 length (little-endian) + 16 kHz 16-bit mono PCM; a zero length finishes;
//          u32::MAX + one byte: singing heard (1) or not (0) (not used: Whisper hears sung words as it hears speech).
//   stdout: "K1 ready", then "K1 " + JSON per line: {"k":"i"|"f","t":…} what was heard (interim, final).
// KAIRO_SPEECH_ACK=1 (offline-transcribe only): {"k":"a"} after each frame, so a recording is transcribed on its own clock.
//
// Whisper hears a whole stretch at a time, so the text is made live by StreamPolicy (Sources/StreamPolicy): a pass every 1.5 s
// of audio, words two passes agree on confirmed and fed back as the forced prefix, numbers held until they settle.
// The first start after a macOS or Kairo update spends minutes preparing the model for the Neural Engine (prewarm below);
// the server waits for "ready" and runs Nemotron meanwhile (offline.rs).

import Foundation
import StreamPolicy
import WhisperKit

let sampleRate = 16_000.0
let singingFrame = UInt32.max
/// Retries of a pass that looks unsure, at a higher temperature (WhisperKit): they rescue speech it would drop but make a
/// pass slower and the run less repeatable. Measured: 5 (its default) found the most on the accented and the slow sets.
let fallbacks = Int(ProcessInfo.processInfo.environment["KAIRO_WHISPER_FALLBACKS"] ?? "") ?? 5
let trace = ProcessInfo.processInfo.environment["KAIRO_WHISPER_TRACE"] == "1"
/// Word timings from each pass (WhisperKit's alignment heads), so a number heard well before the audio's end shows at once
/// (StreamPolicy.numberMargin). KAIRO_WHISPER_WORD_TIMES=0 turns them off for measuring.
let wordTimes = ProcessInfo.processInfo.environment["KAIRO_WHISPER_WORD_TIMES"] != "0"

let out = FileHandle.standardOutput
func say(_ line: String) { out.write(("K1 " + line + "\n").data(using: .utf8)!) }
func say(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: data, encoding: .utf8) else { return }
    say(s)
}
func note(_ text: String) { FileHandle.standardError.write((text + "\n").data(using: .utf8)!) }
func emit(_ o: Output) {
    for f in o.finals { say(["k": "f", "t": f]) }
    if let i = o.interim { say(["k": "i", "t": i]) }
}

/// This program's memory, in MB, as Activity Monitor counts it (the footprint: the model's Core ML buffers included, which the
/// resident size leaves out).
func residentMB() -> Int {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size) / 4
    let r = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
    }
    return r == KERN_SUCCESS ? Int(info.phys_footprint >> 20) : 0
}

/// What the reader hands the decoder: audio with when it arrived, or the end.
final class Inbox: @unchecked Sendable {
    private var items: [[Float]?] = []
    private let cond = NSCondition()
    private var _gone = false
    var gone: Bool {
        get { cond.lock(); defer { cond.unlock() }; return _gone }
        set { cond.lock(); _gone = newValue; cond.unlock() }
    }
    func put(_ item: [Float]?) { cond.lock(); items.append(item); cond.signal(); cond.unlock() }
    /// Everything waiting, once there is something: audio chunks in order, ending in nil if the end came.
    func takeAll() -> [[Float]?] {
        cond.lock(); defer { cond.unlock() }
        while items.isEmpty { cond.wait() }
        let all = items
        items.removeAll()
        return all
    }
}

func readExactly(_ n: Int) -> Data? {
    var data = Data()
    while data.count < n {
        // readData hands back autoreleased memory and the reader thread has no pool of its own (see kairo-coreml-speech).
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

/// A word as heard, with the tokens the model spelled it with (empty when they couldn't be matched to the text).
struct HeardWord { let text: String; let tokens: [Int] }

/// A pass's segments as the policy reads them, and every word of them with its tokens. The words come from the segment's text;
/// its tokens are matched to them by where a word starts (a token beginning with a space), and kept only when they spell the
/// same words, so a mismatch falls back to spelling the prefix afresh, as before.
func heard(_ result: [TranscriptionSegment], tokenizer: WhisperTokenizer?, special: Int) -> ([Segment], [HeardWord]) {
    var segments: [Segment] = []
    var all: [HeardWord] = []
    for seg in result {
        let ws = words(seg.text)
        guard !ws.isEmpty else { continue }
        segments.append(Segment(words: ws, start: Double(seg.start), end: Double(seg.end), ends: seg.words.flatMap { endsOf(ws, $0) }))
        var built: [(String, [Int])] = []
        if let tok = tokenizer {
            for t in seg.tokens where t < special {
                let piece = tok.decode(tokens: [t])
                if piece.hasPrefix(" ") || built.isEmpty { built.append(("", [])) }
                built[built.count - 1].0 += piece
                built[built.count - 1].1.append(t)
            }
            built = built.map { ($0.0.trimmingCharacters(in: .whitespaces), $0.1) }.filter { !$0.0.isEmpty }
        }
        let same = built.count == ws.count && zip(built, ws).allSatisfy { StreamPolicy.norm($0.0) == StreamPolicy.norm($1) }
        all += same ? built.map { HeardWord(text: $0.0, tokens: $0.1) } : ws.map { HeardWord(text: $0, tokens: []) }
    }
    return (segments, all)
}

/// When each of the text's words ends: the timing of the word its last letter falls in. Whisper's timed words are its own
/// pieces ("82," and " verse"), matched to the text's words by their letters in order; nil when they don't spell the same.
func endsOf(_ ws: [String], _ timed: [WordTiming]) -> [Double]? {
    var marks: [(Int, Double)] = []
    var n = 0
    for t in timed {
        n += StreamPolicy.norm(t.word).count
        marks.append((n, Double(t.end)))
    }
    var ends: [Double] = []
    var m = 0
    for w in ws {
        m += StreamPolicy.norm(w).count
        guard let hit = marks.first(where: { $0.0 >= m }) else { return nil }
        ends.append(hit.1)
    }
    return m == n ? ends : nil
}

func words(_ text: String) -> [String] {
    text.replacingOccurrences(of: #"<\|[^|]*\|>"#, with: "", options: .regularExpression)
        .split(whereSeparator: \.isWhitespace).map(String.init)
}

func run() async -> Int32 {
    let args = CommandLine.arguments
    guard args.count >= 3 else {
        note("usage: kairo-whisper-speech <model dir> <language|->")
        return 2
    }
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0)
    // Kairo gone (quit, updated, crashed) while the model loads: nothing will close stdin, so go too.
    let parent = getppid()
    Thread.detachNewThread {
        while true {
            Thread.sleep(forTimeInterval: 1)
            if getppid() != parent { exit(0) }
        }
    }
    let language: String? = (args[2] == "-" || args[2] == "auto" || args[2].isEmpty) ? nil : String(args[2].prefix(2))
    let pipe: WhisperKit
    let loading = Date()
    do {
        var config = WhisperKitConfig(modelFolder: args[1], tokenizerFolder: URL(fileURLWithPath: args[1]).appendingPathComponent("tokenizer"), verbose: false, prewarm: true, load: true, download: false)
        // KAIRO_WHISPER_COMPUTE: "ane" (the default: the Neural Engine, fastest, minutes to prepare after an update), "gpu" or "cpu"
        // (no preparation, slower): for measuring.
        switch ProcessInfo.processInfo.environment["KAIRO_WHISPER_COMPUTE"] {
        case "gpu": config.computeOptions = ModelComputeOptions(melCompute: .cpuAndGPU, audioEncoderCompute: .cpuAndGPU, textDecoderCompute: .cpuAndGPU, prefillCompute: .cpuOnly)
        case "cpu": config.computeOptions = ModelComputeOptions(melCompute: .cpuOnly, audioEncoderCompute: .cpuOnly, textDecoderCompute: .cpuOnly, prefillCompute: .cpuOnly)
        default: break
        }
        pipe = try await WhisperKit(config)
        note(String(format: "[Whisper] model loaded in %.1f s", Date().timeIntervalSince(loading)))
    } catch {
        note("[Whisper] \(error.localizedDescription)")
        return 2
    }
    let ack = ProcessInfo.processInfo.environment["KAIRO_SPEECH_ACK"] == "1"
    say("ready")

    let inbox = Inbox()
    let reader = Thread {
        while true {
            guard let len = readExactly(4) else { inbox.gone = true; inbox.put(nil); return }
            let n = len.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }.littleEndian
            if n == singingFrame {
                guard readExactly(1) != nil else { inbox.gone = true; inbox.put(nil); return }
                continue
            }
            if n == 0 { inbox.put(nil); return }   // the server's "finish": the last words still matter
            guard let pcm = readExactly(Int(n)) else { inbox.gone = true; inbox.put(nil); return }
            inbox.put(pcm.withUnsafeBytes { raw in raw.bindMemory(to: Int16.self).map { Float(Int16(littleEndian: $0)) / 32768.0 } })
        }
    }
    reader.qualityOfService = .userInitiated
    reader.start()

    // The model's window (30 s as published; Kairo's shortened encoder reads 15 s, so a pass costs about half).
    let policy = StreamPolicy(window: Double(pipe.featureExtractor.windowSamples ?? 480_000) / sampleRate)
    note(String(format: "[Whisper] reading windows of %.0f s", Double(pipe.featureExtractor.windowSamples ?? 480_000) / sampleRate))
    /// The audio from the buffer's start on, and the sample count before it.
    var samples: [Float] = []
    var origin = 0
    var lastPass = 0.0
    var passes: [Double] = []
    var lastReport = 0.0
    var shrinkRetries = 0
    var earlyRetries = 0
    var emptyRetries = 0
    let special = pipe.tokenizer?.specialTokens.specialTokenBegin ?? Int.max
    // The words of the last pass with their tokens, and how many of them the buffer has moved past.
    var lastWords: [HeardWord] = []
    var wordsCut = 0
    /// The forced prefix for the next pass (the confirmed words, less the last `drop`), as the tokens the model chose for them on
    /// the last pass; spelled afresh only if those words aren't the last pass's.
    func prefixTokens(dropping drop: Int) -> [Int]? {
        let n = policy.confirmed.count - drop
        guard n > 0 else { return nil }
        if lastWords.count >= wordsCut + n {
            let own = lastWords[wordsCut..<(wordsCut + n)]
            if zip(own, policy.confirmed[..<n]).allSatisfy({ !$0.tokens.isEmpty && StreamPolicy.norm($0.text) == StreamPolicy.norm($1) }) {
                return own.flatMap(\.tokens)
            }
        }
        let ids = pipe.tokenizer?.encode(text: " " + policy.confirmed[..<n].joined(separator: " ")).filter { $0 < special } ?? []
        return ids.isEmpty ? nil : ids
    }

    while true {
        var finished = false
        for item in inbox.takeAll() {
            guard let chunk = item else { finished = true; break }
            samples.append(contentsOf: chunk)
        }
        let audioEnd = Double(origin + samples.count) / sampleRate
        if finished {
            // Closed: no one is listening any more. Finished: the last words.
            if !inbox.gone { emit(policy.finish()) }
            return 0
        }
        if audioEnd - lastPass >= policy.hop {
            lastPass = audioEnd
            let from = max(0, Int(policy.bufferStart * sampleRate) - origin)
            let window = Array(samples[min(from, samples.count)...])
            let peak = window.reduce(Float(0)) { max($0, abs($1)) }
            var segments: [Segment] = []
            var words: [HeardWord] = []
            var timings: TranscriptionTimings?
            let ran = policy.worthPass(audioEnd: audioEnd, peak: peak)
            if ran {
                let prefix = prefixTokens(dropping: 0)
                // A pass writes at most what the audio could hold (speech is about 4 tokens a second; 8 leaves room for
                // timestamps and fast talkers): a pass stuck repeating itself used to write to the 224-token limit, 4 to 13 s
                // live, and every word after it waited (30 Nov 2026).
                let room = (prefix?.count ?? 0) + 12 + Int(Double(window.count) / sampleRate * 8)
                let options = DecodingOptions(verbose: false, task: .transcribe, language: language, temperature: 0, temperatureFallbackCount: fallbacks, sampleLength: min(Constants.maxTokenContext, room), withoutTimestamps: false, wordTimestamps: wordTimes, prefixTokens: prefix)
                let started = Date()
                do {
                    let result = try await pipe.transcribe(audioArray: window, decodeOptions: options)
                    timings = result.first?.timings
                    (segments, words) = heard(result.first?.segments ?? [], tokenizer: pipe.tokenizer, special: special)
                    // Shorter than the last pass although more audio came, or stopped well before the audio while the preacher
                    // went on: words were dropped. Once more from a prefix four words shorter, keeping whichever has more words.
                    let count = words.count
                    let early = StreamPolicy.stoppedEarly(segments, window: Double(window.count) / sampleRate, frames: StreamPolicy.loudness(window))
                    if policy.shrank(to: count) || (early && !policy.confirmed.isEmpty) {
                        var again = options
                        again.prefixTokens = prefixTokens(dropping: 4)
                        if let r2 = try? await pipe.transcribe(audioArray: window, decodeOptions: again) {
                            let h2 = heard(r2.first?.segments ?? [], tokenizer: pipe.tokenizer, special: special)
                            if h2.1.count > count { (segments, words) = h2; shrinkRetries += 1 }
                        }
                        if early { earlyRetries += 1 }
                    }
                    // Nothing back although the window is speech: WhisperKit's quality checks threw the pass away (a stretch
                    // that starts mid-sentence makes its first word look unsure). Measured 28 Nov 2026: five empty passes in a
                    // row, 7 s with nothing on screen while the preacher talked. Once more with those checks off, for this case
                    // only (off everywhere, they cost the accented speaker verses).
                    if words.isEmpty && StreamPolicy.isSpeech(StreamPolicy.loudness(window)) {
                        var again = options
                        again.firstTokenLogProbThreshold = nil
                        again.logProbThreshold = nil
                        again.noSpeechThreshold = nil
                        if let r2 = try? await pipe.transcribe(audioArray: window, decodeOptions: again) {
                            (segments, words) = heard(r2.first?.segments ?? [], tokenizer: pipe.tokenizer, special: special)
                            if !words.isEmpty { emptyRetries += 1 }
                        }
                    }
                } catch {
                    note("[Whisper] a pass failed: \(error.localizedDescription)")
                }
                passes.append(Date().timeIntervalSince(started))
                // KAIRO_WHISPER_TRACE=1 (measuring): every pass, its window, prefix length and the words it came back with.
                if trace {
                    note(String(format: "[pass] t=%.1f window=%.1fs prefix=%d words=%d: %@", audioEnd, Double(window.count) / sampleRate, policy.confirmed.count, words.count, words.suffix(14).map(\.text).joined(separator: " ")))
                    if let tm = timings {
                        note(String(format: "[time] total %.2f mel %.2f encode %.2f prefill %.2f decode %.2f (%d tokens) words %.2f fallback %.2f", Date().timeIntervalSince(started), tm.logmels, tm.encoding, tm.prefill, tm.decodingLoop, Int(tm.totalDecodingLoops), tm.decodingWordTimestamps, tm.decodingFallback))
                    }
                }
            }
            let before = policy.bufferStart
            policy.speaking = StreamPolicy.stillSpeaking(StreamPolicy.loudness(window))
            let out = policy.apply(segments, at: audioEnd)
            emit(out)
            if ran {
                lastWords = words
                wordsCut = out.cutWords
            }
            // The audio before the buffer's start is not heard again.
            let drop = min(samples.count, max(0, Int((policy.bufferStart - before) * sampleRate)))
            if drop > 0 { samples.removeFirst(drop); origin += drop }
        }
        // One line a minute in the log: how this engine is doing on this computer.
        if audioEnd - lastReport >= 60, !passes.isEmpty {
            lastReport = audioEnd
            let sorted = passes.sorted()
            note(String(format: "[Whisper] %d passes in the last minute: median %.2f s, 95th %.2f s, longest %.2f s; memory %d MB; %d short passes redone and kept (%d stopped early); %d empty passes heard again", sorted.count, sorted[sorted.count / 2], sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))], sorted.last!, residentMB(), shrinkRetries, earlyRetries, emptyRetries))
            passes.removeAll()
        }
        if ack { say(["k": "a"]) }
    }
}

exit(await run())
