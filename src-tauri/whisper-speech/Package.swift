// swift-tools-version:5.10
// The offline speech engine on Apple Silicon, second kind: Whisper large-v3-turbo as Core ML, on the Neural
// Engine (WhisperKit, MIT), as a program of its own that speaks the speech worker's protocol (kairo-server/src/offline.rs),
// like kairo-coreml-speech does for Nemotron. Built by scripts/build-whisper-speech.sh into src-tauri/bin.
import PackageDescription

let package = Package(
    name: "kairo-whisper-speech",
    platforms: [.macOS(.v14)],
    dependencies: [
        // Pinned: a new WhisperKit is measured (scripts/eval/engine_acceptance.py) before it's taken.
        .package(url: "https://github.com/argmaxinc/argmax-oss-swift.git", exact: "0.18.0"),
    ],
    targets: [
        // The streaming rules, with no model in them, so they are tested on their own.
        .target(name: "StreamPolicy"),
        .executableTarget(
            name: "kairo-whisper-speech",
            dependencies: ["StreamPolicy", .product(name: "WhisperKit", package: "argmax-oss-swift")]
        ),
        // The policy's checks as a small program (`swift run policy-check`): the command-line tools have no test framework.
        .executableTarget(name: "policy-check", dependencies: ["StreamPolicy"]),
    ]
)
