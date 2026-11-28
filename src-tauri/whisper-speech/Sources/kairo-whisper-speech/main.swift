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

    let policy = StreamPolicy()
    /// The audio from the buffer's start on, and the sample count before it.
    var samples: [Float] = []
    var origin = 0
    var lastPass = 0.0
    var passes: [Double] = []
    var lastReport = 0.0
    var shrinkRetries = 0
    let special = pipe.tokenizer?.specialTokens.specialTokenBegin ?? Int.max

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
        if audioEnd - lastPass >= StreamPolicy.hop {
            lastPass = audioEnd
            let from = max(0, Int(policy.bufferStart * sampleRate) - origin)
            let window = Array(samples[min(from, samples.count)...])
            let peak = window.reduce(Float(0)) { max($0, abs($1)) }
            var segments: [Segment] = []
            if policy.worthPass(audioEnd: audioEnd, peak: peak) {
                var tokens: [Int]?
                if !policy.prefix.isEmpty, let tok = pipe.tokenizer {
                    let ids = tok.encode(text: " " + policy.prefix).filter { $0 < special }
                    tokens = ids.isEmpty ? nil : ids
                }
                let options = DecodingOptions(verbose: false, task: .transcribe, language: language, temperature: 0, temperatureFallbackCount: fallbacks, withoutTimestamps: false, wordTimestamps: false, prefixTokens: tokens)
                let started = Date()
                do {
                    let result = try await pipe.transcribe(audioArray: window, decodeOptions: options)
                    segments = (result.first?.segments ?? []).map { Segment(words: words($0.text), start: Double($0.start), end: Double($0.end)) }.filter { !$0.words.isEmpty }
                    // Shorter than the last pass although more audio came: the model stopped right after the forced prefix and the words
                    // it had just heard are gone. Once more from a prefix four words shorter, keeping whichever has more words.
                    let count = segments.reduce(0) { $0 + $1.words.count }
                    if policy.shrank(to: count) {
                        let shorter = policy.prefix(dropping: 4)
                        let ids = shorter.isEmpty ? [] : (pipe.tokenizer?.encode(text: " " + shorter).filter { $0 < special } ?? [])
                        var again = options
                        again.prefixTokens = ids.isEmpty ? nil : ids
                        if let r2 = try? await pipe.transcribe(audioArray: window, decodeOptions: again) {
                            let seg2 = (r2.first?.segments ?? []).map { Segment(words: words($0.text), start: Double($0.start), end: Double($0.end)) }.filter { !$0.words.isEmpty }
                            if seg2.reduce(0, { $0 + $1.words.count }) > count { segments = seg2; shrinkRetries += 1 }
                        }
                    }
                } catch {
                    note("[Whisper] a pass failed: \(error.localizedDescription)")
                }
                passes.append(Date().timeIntervalSince(started))
            }
            let before = policy.bufferStart
            emit(policy.apply(segments, at: audioEnd))
            // The audio before the buffer's start is not heard again.
            let drop = min(samples.count, max(0, Int((policy.bufferStart - before) * sampleRate)))
            if drop > 0 { samples.removeFirst(drop); origin += drop }
        }
        // One line a minute in the log: how this engine is doing on this computer.
        if audioEnd - lastReport >= 60, !passes.isEmpty {
            lastReport = audioEnd
            let sorted = passes.sorted()
            note(String(format: "[Whisper] %d passes in the last minute: median %.2f s, 95th %.2f s, longest %.2f s; memory %d MB; %d shrunk passes redone", sorted.count, sorted[sorted.count / 2], sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))], sorted.last!, residentMB(), shrinkRetries))
            passes.removeAll()
        }
        if ack { say(["k": "a"]) }
    }
}

exit(await run())
