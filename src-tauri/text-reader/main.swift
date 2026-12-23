// kairo-text-reader: reads the words in a picture with the Mac's own Vision framework, for an order of service that is a photo
// or a scan. Nothing is downloaded, written to disk or sent anywhere, and its memory is gone when it ends.
//
//   kairo-text-reader --check       says whether it works here
//   kairo-text-reader < picture     one line: {"width":…,"height":…,"angle":…,"pieces":[{"text":…,"x":…,"y":…,"w":…,"h":…,"sure":…}],"rough":…}
//
// Places are in the picture's own pixels, from the top left. `angle` is how far the page leans, in degrees, clockwise.
import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import Vision

struct Piece: Encodable { let text: String, x, y, w, h: Double, sure: Float }
struct Page: Encodable { let width, height: Int, angle: Double, pieces: [Piece], rough: Bool }

/// Clean type has next to no misread words; a blurred or leaning photo, or handwriting, has many.
let ODD = 0.03

func fail(_ why: String) -> Never {
    FileHandle.standardError.write(Data((why + "\n").utf8))
    exit(1)
}

func read(_ img: CGImage, _ level: VNRequestTextRecognitionLevel) throws -> Page {
    let ask = VNRecognizeTextRequest()
    ask.recognitionLevel = level
    ask.usesLanguageCorrection = true
    if level == .accurate { ask.automaticallyDetectsLanguage = true }
    try VNImageRequestHandler(cgImage: img).perform([ask])
    let w = Double(img.width), h = Double(img.height)
    var pieces: [Piece] = [], leans: [(angle: Double, long: Double)] = []
    for o in ask.results ?? [] {
        guard let best = o.topCandidates(1).first else { continue }
        // The middle and the size along the line itself, so a leaning page keeps its letters' true height.
        let (tl, tr, bl) = (o.topLeft, o.topRight, o.bottomLeft)
        let along = (x: (tr.x - tl.x) * w, y: (tl.y - tr.y) * h), down = (x: (bl.x - tl.x) * w, y: (tl.y - bl.y) * h)
        let long = hypot(along.x, along.y), tall = hypot(down.x, down.y)
        let middle = (x: (tl.x * w + along.x / 2 + down.x / 2), y: ((1 - tl.y) * h + along.y / 2 + down.y / 2))
        pieces.append(Piece(text: best.string, x: middle.x - long / 2, y: middle.y - tall / 2, w: long, h: tall, sure: best.confidence))
        if long > tall * 4 { leans.append((atan2(along.y, along.x) * 180 / .pi, long)) }
    }
    leans.sort { $0.angle < $1.angle }
    return Page(width: img.width, height: img.height, angle: leans.isEmpty ? 0 : leans[leans.count / 2].angle, pieces: pieces, rough: false)
}

/// How many of the words look misread, 0 to 1: a symbol, a capital or a figure in the middle of one ("Pray•r", "weLooMe", "8110am"). The
/// reader's own measure gives those the same marks as good ones.
func oddness(_ p: Page) -> Double {
    let words = p.pieces.flatMap { $0.text.split(whereSeparator: { " /-–—&,;:()".contains($0) }) }.map { $0.trimmingCharacters(in: .punctuationCharacters) }.filter { !$0.isEmpty }
    guard !words.isEmpty else { return 1 }
    let good = #"^([0-9]+([.'’][0-9]+)*(am|pm|st|nd|rd|th|s)?|(Mc|Mac|O['’]|Di|De|La)?\p{Lu}?[\p{Ll}\p{M}'’.]*|[\p{Lu}\p{M}'’.]+s?)$"#
    return Double(words.filter { $0.range(of: good, options: .regularExpression) == nil }.count) / Double(words.count)
}
/// The careful reader runs on the Neural Engine, which can take a minute to get ready or refuse: it has a few seconds, and nil means
/// going on without it.
func careful(_ img: CGImage, seconds: Double) -> Page? {
    var page: Page?
    let done = DispatchSemaphore(value: 0)
    Thread.detachNewThread { let p = try? read(img, .accurate); page = p; done.signal() }
    return done.wait(timeout: .now() + seconds) == .success ? page : nil
}
/// How far the lines lean, in degrees, clockwise: at the right angle the rows are darkest where there is writing and lightest between
/// lines, so the angle with the greatest difference from row to row wins. (The quick reader's own boxes never lean.)
func leaning(_ img: CGImage) -> Double {
    let w = min(700, img.width), h = max(1, img.height * w / img.width)
    var dots = [UInt8](repeating: 255, count: w * h)
    guard let c = CGContext(data: &dots, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return 0 }
    c.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    // Edges between one row and the next, so a shadow across the page counts for little.
    var ink: [(x: Double, y: Double, v: Double)] = []
    for y in 1..<max(2, h) { for x in stride(from: w / 20, to: w * 19 / 20, by: 2) { let v = abs(Int(dots[y * w + x]) - Int(dots[(y - 1) * w + x])); if v > 24 { ink.append((Double(x - w / 2), Double(y), Double(v))) } } }
    func contrast(_ degrees: Double) -> Double {
        let t = tan(degrees * .pi / 180)
        var rows = [Double](repeating: 0, count: h + w)
        for p in ink { rows[Int(p.y - p.x * t) + w / 2] += p.v }
        return rows.reduce(0) { $0 + $1 * $1 }
    }
    let rough = stride(from: -12.0, through: 12, by: 0.5).max { contrast($0) < contrast($1) } ?? 0
    let best = stride(from: rough - 0.5, through: rough + 0.5, by: 0.1).max { contrast($0) < contrast($1) } ?? 0
    return contrast(best) > contrast(0) * 1.1 ? best : 0
}
/// The page set straight, larger, with even light and dark letters.
func cleaned(_ img: CGImage, lean: Double) -> CGImage? {
    let big = min(2, 5000 / Double(max(img.width, img.height)))
    let turned = CIImage(cgImage: img).transformed(by: CGAffineTransform(rotationAngle: lean * .pi / 180)).applyingFilter("CILanczosScaleTransform", parameters: ["inputScale": big])
    let clear = turned.applyingFilter("CIDocumentEnhancer", parameters: ["inputAmount": 1.0]).applyingFilter("CISharpenLuminance", parameters: ["inputSharpness": 0.8])
    return CIContext().createCGImage(clear, from: turned.extent.integral)
}
/// The quick reader does a clean page in under a second. Where words look misread, the page is cleaned up and read again; if some still
/// do, the careful reader is asked, last because nothing else can be read until it is done. Failing that, `rough` says to check the words.
func readBest(_ img: CGImage) throws -> Page {
    let lean = leaning(img), quick = try read(img, .fast)
    if lean == 0 && oddness(quick) <= ODD { return quick }
    let again = cleaned(img, lean: lean).flatMap { try? read($0, .fast) }
    let best = again.map { lean != 0 || oddness($0) < oddness(quick) ? $0 : quick } ?? quick
    if oddness(best) <= ODD { return best }
    if let p = careful(img, seconds: 12), !p.pieces.isEmpty { return p }
    return Page(width: best.width, height: best.height, angle: best.angle, pieces: best.pieces, rough: true)
}

if CommandLine.arguments.contains("--check") {
    let c = CGContext(data: nil, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    do { _ = try read(c.makeImage()!, .fast); print("{\"works\":true}") } catch { fail("\(error)") }
    exit(0)
}
let data = FileHandle.standardInput.readDataToEndOfFile()
guard let src = CGImageSourceCreateWithData(data as CFData, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("not a picture") }
do { FileHandle.standardOutput.write(try JSONEncoder().encode(readBest(img))) } catch { fail("\(error)") }
_exit(0)   // the careful reader may still be busy
