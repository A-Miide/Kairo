//! Puts in place what the app bundles but git doesn't hold: the meaning
//! models (bge-small-en-v1.5, the MiniLM cross-encoder — pinned revisions,
//! checksum-verified) and the verse index built from them for this
//! numbering of the Bible. Run before bundling (`tauri.conf.json`'s
//! beforeBuildCommand) and once on a fresh checkout; anything already right
//! is left alone.

use std::io::Read;
use std::path::Path;
use std::process::Command;

use kairo_eval::{meaning, root};
use sha2::{Digest, Sha256};

struct File {
    repo: &'static str,
    revision: &'static str,
    path: &'static str,
    /// Under databases/bibles.
    local: &'static str,
    size: u64,
    sha256: &'static str,
}

const BGE: &str = "Xenova/bge-small-en-v1.5";
const BGE_REV: &str = "ea104dacec62c0de699686887e3f920caeb4f3e3";
const MINILM: &str = "Xenova/ms-marco-MiniLM-L-6-v2";
const MINILM_REV: &str = "a09144355adeed5f58c8ed011d209bf8ee5a1fec";

// Object selection for Screens → Photo setup: MobileSAM (Apache 2.0), ONNX export by Acly (MIT).
const SAM: &str = "Acly/MobileSAM";
const SAM_REV: &str = "0d3b403339b4674a82493d5e97964dd78089ddc8";
const FILES: &[File] = &[
    File { repo: "PaddlePaddle/PP-OCRv6_small_det_onnx", revision: "28fe5895c24fd108c19eb3e8479f4ab385fbfc62", path: "inference.onnx", local: "reader/det.onnx", size: 9880512, sha256: "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e" },
    File { repo: "PaddlePaddle/PP-OCRv6_small_rec_onnx", revision: "b8f84f0b80c529de40b4fbb3544b84fa7233a513", path: "inference.onnx", local: "reader/rec.onnx", size: 21159378, sha256: "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634" },
    File { repo: SAM, revision: SAM_REV, path: "mobile_sam_image_encoder.onnx", local: "sam/mobile_sam_image_encoder.onnx", size: 28157093, sha256: "580f5fb648ea1062c0aabc26217aed56921985f03f0cbbd852bba81d760cc749" },
    File { repo: SAM, revision: SAM_REV, path: "sam_mask_decoder_multi.onnx", local: "sam/sam_mask_decoder_multi.onnx", size: 16496559, sha256: "8976b90a87ba50a6a72217a5ff994f7d25ce16f2229fcc1ed259e1294c622ffe" },
    File { repo: BGE, revision: BGE_REV, path: "config.json", local: "model/Xenova/bge-small-en-v1.5/config.json", size: 683, sha256: "fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350" },
    File { repo: BGE, revision: BGE_REV, path: "tokenizer.json", local: "model/Xenova/bge-small-en-v1.5/tokenizer.json", size: 711396, sha256: "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66" },
    File { repo: BGE, revision: BGE_REV, path: "tokenizer_config.json", local: "model/Xenova/bge-small-en-v1.5/tokenizer_config.json", size: 366, sha256: "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3" },
    File { repo: BGE, revision: BGE_REV, path: "onnx/model_quantized.onnx", local: "model/Xenova/bge-small-en-v1.5/onnx/model_quantized.onnx", size: 34014426, sha256: "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4" },
    File { repo: MINILM, revision: MINILM_REV, path: "config.json", local: "reranker_model/Xenova/ms-marco-MiniLM-L-6-v2/config.json", size: 824, sha256: "d827779a72d27ae68cf878a6fc2e954542663fe21ca515d9f4783fc96be2d37e" },
    File { repo: MINILM, revision: MINILM_REV, path: "tokenizer.json", local: "reranker_model/Xenova/ms-marco-MiniLM-L-6-v2/tokenizer.json", size: 711396, sha256: "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66" },
    File { repo: MINILM, revision: MINILM_REV, path: "tokenizer_config.json", local: "reranker_model/Xenova/ms-marco-MiniLM-L-6-v2/tokenizer_config.json", size: 1242, sha256: "0b29c7bfc889e53b36d9dd3e686dd4300f6525110eaa98c76a5dafceb2029f53" },
    File { repo: MINILM, revision: MINILM_REV, path: "onnx/model_int8.onnx", local: "reranker_model/Xenova/ms-marco-MiniLM-L-6-v2/onnx/model_int8.onnx", size: 23012404, sha256: "a13ec391ca99f49886694e12d3e800521f36d4267d7d448c34421c541a2baf50" },
];

/// The verse index, built once from these models and this KJV and kept as a
/// release file: a fresh build machine downloads it in seconds instead of
/// embedding 31,102 verses. Checked by its checksum and its verse count;
/// anything else, and it's built here.
const PREBUILT_INDEX: &str = kairo_server::kairo_download!("bundle-data-v1/verse_index.bge-small.kvx");
const PREBUILT_INDEX_SHA256: &str = "da8fab69c2f2fc3a0b92f45c99fda1d3f6896e429c5808fc5c5211cb41ea8dcc";

fn fetch_prebuilt_index(target: &Path, verses: usize) -> bool {
    let partial = target.with_extension("part");
    let ok = Command::new("curl").args(["-fsSL", "--retry", "3", "-o"]).arg(&partial).arg(PREBUILT_INDEX).status().is_ok_and(|s| s.success())
        && sha256(&partial).as_deref() == Some(PREBUILT_INDEX_SHA256)
        && kairo_semantic::VerseIndex::load(&partial).is_ok_and(|i| i.len() == verses);
    if ok {
        std::fs::rename(&partial, target).is_ok()
    } else {
        let _ = std::fs::remove_file(&partial);
        false
    }
}

fn sha256(path: &Path) -> Option<String> {
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn right(path: &Path, f: &File) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.len() == f.size) && sha256(path).as_deref() == Some(f.sha256)
}

fn fetch(f: &File, dest: &Path) {
    std::fs::create_dir_all(dest.parent().unwrap()).expect("model folder");
    let url = format!("https://huggingface.co/{}/resolve/{}/{}", f.repo, f.revision, f.path);
    println!("fetching {} ({:.1} MB)", f.local, f.size as f64 / 1e6);
    let partial = dest.with_extension("part");
    // curl ships with macOS, Windows 10+ and every CI image.
    let ok = Command::new("curl").args(["-fSL", "--retry", "5", "--retry-delay", "3", "-o"]).arg(&partial).arg(&url).status().is_ok_and(|s| s.success());
    if !ok {
        panic!("download failed: {url}");
    }
    std::fs::rename(&partial, dest).expect("move download into place");
    if !right(dest, f) {
        let _ = std::fs::remove_file(dest);
        panic!("{} did not match its checksum", f.local);
    }
}

fn main() {
    let bibles = root().join("databases/bibles");
    for f in FILES {
        let dest = bibles.join(f.local);
        if !right(&dest, f) {
            fetch(f, &dest);
        }
    }
    println!("meaning models present and verified");

    let target = bibles.join("verse_index.bge-small.kvx");
    let verses = kairo_bible::Corpus::load(&bibles).expect("kjv").len();
    // Present and built for this numbering of the Bible.
    if kairo_semantic::VerseIndex::load(&target).is_ok_and(|i| i.len() == verses) {
        println!("verse index present: {}", target.display());
        return;
    }
    if fetch_prebuilt_index(&target, verses) {
        println!("verse index downloaded and verified: {}", target.display());
        return;
    }
    // Builds (or reuses) the cached index, then copies it into place.
    let _ = meaning("bge-small.json", None, &["KJV"]);
    let cached = root().join("eval-results/semantic-cache/bge-small.KJV.kvx");
    std::fs::copy(&cached, &target).expect("copy verse index");
    println!("verse index built: {}", target.display());
}
