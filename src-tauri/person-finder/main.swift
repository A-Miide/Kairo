// Finds the people in a camera's picture with the Mac's own Vision framework, for following a person
// (docs/CAMERA_FOLLOW.md). A program of its own, so its memory is gone when nobody is followed.
//
//   kairo-person-finder            pictures in, people out, until the input ends
//   kairo-person-finder --check    says whether it works here
//
// In: a picture's length (4 bytes, little end first), then the picture (JPEG). Out, one line for each picture:
// `P1 [person, …]`, as `kairo_video_control::follow::Person` reads it. Nothing is written to disk or sent anywhere.
//
// Ported from Churchfront Video's `Tracker.swift` and `Identity.swift` (Copyright 2026 Churchfront LLC, Apache License
// 2.0) and changed: what is found is written as text, and a look as its numbers instead of an object of Vision's.
import CoreGraphics
import Foundation
import ImageIO
import Vision

struct Box: Encodable {
    var x = 0.0, y = 0.0, w = 0.0, h = 0.0
    init(_ r: CGRect) { x = r.minX; y = r.minY; w = r.width; h = r.height }
}

struct Person: Encodable {
    var body: Box, core: Box, eye: [Double]
    var scale: Double?
    var hips = false, ankles = false, facing = 0
    var shoulderSpan: Double?
    var look: [Float]?
    var outline = false
}

/// What someone looks like: Vision's fingerprint of the picture of them. Two of the same person sit close together.
/// Nil when they are too small to tell.
func look(_ img: CGImage, _ box: Box) -> [Float]? {
    let w = Double(img.width), h = Double(img.height)
    // The middle of the box: arms held out reach into the background on both sides.
    let r = CGRect(x: (box.x + box.w * 0.1) * w, y: box.y * h, width: box.w * 0.8 * w, height: box.h * h)
        .integral.intersection(CGRect(x: 0, y: 0, width: w, height: h))
    guard r.width >= 20, r.height >= 24, let crop = img.cropping(to: r) else { return nil }
    let req = VNGenerateImageFeaturePrintRequest()
    req.revision = VNGenerateImageFeaturePrintRequestRevision2  // looks only compare within one revision
    guard (try? VNImageRequestHandler(cgImage: crop).perform([req])) != nil, let p = req.results?.first as? VNFeaturePrintObservation,
          p.elementType == .float else { return nil }
    return p.data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
}

func people(_ img: CGImage) throws -> [Person] {
    let pose = VNDetectHumanBodyPoseRequest()
    let rects = VNDetectHumanRectanglesRequest()
    rects.upperBodyOnly = true
    try VNImageRequestHandler(cgImage: img).perform([pose, rects])

    var found: [Person] = []
    for o in pose.results ?? [] {
        guard let pts = try? o.recognizedPoints(.all) else { continue }
        func at(_ j: VNHumanBodyPoseObservation.JointName) -> CGPoint? {
            guard let p = pts[j], p.confidence >= 0.3 else { return nil }
            return CGPoint(x: p.location.x, y: 1 - p.location.y)
        }
        func mid(_ a: CGPoint?, _ b: CGPoint?) -> CGPoint? {
            guard let a, let b else { return a ?? b }
            return CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
        }
        guard let eye = mid(at(.leftEye), at(.rightEye)) ?? at(.nose) ?? mid(at(.leftEar), at(.rightEar)) else { continue }
        let ls = at(.leftShoulder), rs = at(.rightShoulder)
        let shoulders = mid(ls, rs) ?? at(.neck)
        let all = pts.values.filter { $0.confidence >= 0.3 }.map { CGPoint(x: $0.location.x, y: 1 - $0.location.y) }
        guard let minX = all.map(\.x).min(), let maxX = all.map(\.x).max(), let maxY = all.map(\.y).max() else { continue }
        // One unit of size, the drop from the eyes to the shoulders, from the longest span in view: eyes to ankles is
        // about 7.8 of them on a standing adult, eyes to hips about 3.7. The larger of the two keeps someone sitting
        // down from looking far away.
        let hip = mid(at(.leftHip), at(.rightHip)) ?? at(.root)
        let ankle = mid(at(.leftAnkle), at(.rightAnkle))
        var long: [Double] = []
        if let a = ankle, a.y - eye.y > 0.05 { long.append(Double(a.y - eye.y) / 7.8) }
        if let h = hip, h.y - eye.y > 0.03 { long.append(Double(h.y - eye.y) / 3.7) }
        let short = shoulders.map { Double($0.y - eye.y) }.flatMap { $0 > 0.01 ? $0 : nil }
        let scale = long.max() ?? short
        // The top of the head is about half that drop above the eyes.
        let top = eye.y - (scale ?? 0.05) * 0.6
        // Head and torso without the arms or legs: a raised arm leaves this where it is.
        let trunk = [eye, shoulders, ls, rs, hip, at(.leftHip), at(.rightHip), at(.nose), at(.leftEar), at(.rightEar)].compactMap { $0 }
        let left = trunk.map(\.x).min() ?? eye.x, right = trunk.map(\.x).max() ?? eye.x, bottom = trunk.map(\.y).max() ?? eye.y
        // With only the head in view, allow for the shoulders.
        let pad = shoulders == nil ? (scale ?? 0.05) : 0
        var p = Person(body: Box(CGRect(x: minX, y: top, width: max(0.02, maxX - minX), height: max(0.02, maxY - top))),
                       core: Box(CGRect(x: left - pad, y: top, width: max(0.02, right - left + pad * 2), height: max(0.02, bottom - top))),
                       eye: [eye.x, eye.y], scale: scale)
        p.hips = hip != nil
        p.ankles = ankle != nil
        // Facing: the nose sits off the line between the shoulders on the side they face; in profile only one ear shows.
        if let nose = at(.nose) {
            if let l = ls, let r = rs {
                let w = abs(l.x - r.x), off = (nose.x - (l.x + r.x) / 2) / max(w, 0.01)
                if w > 0.02, abs(off) > 0.3 { p.facing = off > 0 ? 1 : -1 }
            } else if let ear = at(.leftEar) ?? at(.rightEar), at(.leftEar) == nil || at(.rightEar) == nil {
                p.facing = nose.x > ear.x ? 1 : -1
            }
        }
        // Across is in widths; a 16:9 width is 16/9 heights.
        if let l = ls, let r = rs, let s = scale, s > 0.005 { p.shoulderSpan = Double(abs(l.x - r.x)) * 16 / 9 / s }
        found.append(p)
    }
    // People too small or turned away for landmarks still show as a body: an outline, with no size.
    for r in rects.results ?? [] where r.confidence > 0.3 {
        let b = r.boundingBox, box = CGRect(x: b.minX, y: 1 - b.maxY, width: b.width, height: b.height)
        let known = found.contains { p in
            box.intersects(CGRect(x: p.body.x, y: p.body.y, width: p.body.w, height: p.body.h)) && box.contains(CGPoint(x: p.eye[0], y: p.eye[1]))
        }
        if !known { found.append(Person(body: Box(box), core: Box(box), eye: [box.midX, box.minY + box.height * 0.12], outline: true)) }
    }
    // The biggest few are told apart.
    let biggest = found.indices.sorted { found[$0].body.w * found[$0].body.h > found[$1].body.w * found[$1].body.h }
    for i in biggest.prefix(6) { found[i].look = look(img, found[i].body) }
    return found
}

func picture(_ jpeg: Data) -> CGImage? {
    CGImageSourceCreateWithData(jpeg as CFData, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) }
}

func say(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func bytes(_ n: Int) -> Data? {
    var got = Data()
    while got.count < n {
        guard let more = try? FileHandle.standardInput.read(upToCount: n - got.count), !more.isEmpty else { return nil }
        got.append(more)
    }
    return got
}

if CommandLine.arguments.contains("--check") {
    let blank = CGContext(data: nil, width: 640, height: 360, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)?.makeImage()
    let ok = blank.map { (try? people($0))?.isEmpty == true && look($0, Box(CGRect(x: 0, y: 0, width: 1, height: 1)))?.isEmpty == false } ?? false
    say(ok ? "ok" : "Vision doesn't work here")
    exit(ok ? 0 : 1)
}

let json = JSONEncoder()
while let head = bytes(4) {
    let n = head.enumerated().reduce(0) { $0 + Int($1.element) << (8 * $1.offset) }
    guard n > 0, n <= 4_000_000, let jpeg = bytes(n) else { break }
    let line: String = autoreleasepool {
        do {
            guard let img = picture(jpeg) else { return "P1 []" }
            return "P1 " + String(decoding: try json.encode(people(img)), as: UTF8.self)
        } catch { return "E1 \(error.localizedDescription)" }
    }
    say(line)
}
