//! Who made a file, for the Received list (inbox.rs): Word and PowerPoint files keep the name of the person who last
//! saved them, and of the one who started them, in `docProps/core.xml`. Other files carry no name.
//!
//! Only that small part of the file is read. A file the sync app keeps online only is left alone: reading it would
//! download it.

use std::fs::{File, Metadata};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// The names file: a few hundred bytes in real files.
const MAX_CORE: u64 = 64 * 1024;
/// The list of what is inside: far more than any deck has.
const MAX_DIRECTORY: u64 = 4 * 1024 * 1024;
const MAX_NAME: usize = 80;

/// Names a program writes when nobody gave one.
const NOBODY: &[&str] = &["kairo", "microsoft office user", "microsoft account", "user", "admin", "administrator", "python-docx", "pptxgenjs", "unknown", "windows user"];

/// Whether the file's contents are on this computer (a cloud drive can show a file that is still only online).
#[cfg(target_os = "macos")]
fn is_here(m: &Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const SF_DATALESS: u32 = 0x4000_0000;
    m.st_flags() & SF_DATALESS == 0
}

#[cfg(windows)]
fn is_here(m: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // FILE_ATTRIBUTE_OFFLINE, RECALL_ON_OPEN, RECALL_ON_DATA_ACCESS
    m.file_attributes() & (0x1000 | 0x4_0000 | 0x40_0000) == 0
}

#[cfg(not(any(target_os = "macos", windows)))]
fn is_here(_: &Metadata) -> bool {
    true
}

/// The person who last saved a Word or PowerPoint file, else who started it; `Some(None)` when it has no name in it.
/// None when that can't be told yet: the file can't be read, or isn't on this computer.
pub(crate) fn of(path: &Path) -> Option<Option<String>> {
    // Asked before the file is opened: opening it can be enough to download it.
    let m = std::fs::metadata(path).ok()?;
    if !is_here(&m) {
        return None;
    }
    let mut f = File::open(path).ok()?;
    let xml = core_xml(&mut f, m.len()).and_then(|b| String::from_utf8(b).ok()).unwrap_or_default();
    Some(["cp:lastModifiedBy", "dc:creator"].iter().find_map(|tag| name_in(&xml, tag)))
}

fn u16_at(b: &[u8], at: usize) -> Option<u64> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?).into())
}

fn u32_at(b: &[u8], at: usize) -> Option<u64> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?).into())
}

fn read_at(f: &mut File, at: u64, len: u64) -> Option<Vec<u8>> {
    f.seek(SeekFrom::Start(at)).ok()?;
    let mut b = vec![0; usize::try_from(len).ok()?];
    f.read_exact(&mut b).ok()?;
    Some(b)
}

/// `docProps/core.xml` out of the zip that a Word or PowerPoint file is, found from the list at its end.
fn core_xml(f: &mut File, size: u64) -> Option<Vec<u8>> {
    let tail_len = size.min(22 + 65_535);
    let tail = read_at(f, size - tail_len, tail_len)?;
    let end = tail.windows(4).rposition(|w| w == b"PK\x05\x06")?;
    let (dir_len, dir_at) = (u32_at(&tail, end + 12)?, u32_at(&tail, end + 16)?);
    if dir_len > MAX_DIRECTORY || dir_at.checked_add(dir_len)? > size {
        return None;
    }
    let dir = read_at(f, dir_at, dir_len)?;
    let mut at = 0;
    while dir.get(at..at + 4)? == b"PK\x01\x02" {
        let (method, packed, plain) = (u16_at(&dir, at + 10)?, u32_at(&dir, at + 20)?, u32_at(&dir, at + 24)?);
        let (name, extra, note) = (u16_at(&dir, at + 28)?, u16_at(&dir, at + 30)?, u16_at(&dir, at + 32)?);
        let local = u32_at(&dir, at + 42)?;
        let name_at = at + 46;
        if dir.get(name_at..name_at + name as usize)? == b"docProps/core.xml" {
            if packed > MAX_CORE || plain > MAX_CORE {
                return None;
            }
            let head = read_at(f, local, 30)?;
            let body = read_at(f, local + 30 + u16_at(&head, 26)? + u16_at(&head, 28)?, packed)?;
            return match method {
                0 => Some(body),
                8 => {
                    let mut out = Vec::new();
                    flate2::read::DeflateDecoder::new(&body[..]).take(MAX_CORE).read_to_end(&mut out).ok()?;
                    Some(out)
                }
                _ => None,
            };
        }
        at = name_at + (name + extra + note) as usize;
    }
    None
}

/// The text of `<tag>…</tag>`, as a name fit to show: one line, not too long, and not a program's own.
fn name_in(xml: &str, tag: &str) -> Option<String> {
    let open = xml.find(&format!("<{tag}"))?;
    let rest = &xml[open..];
    let from = rest.find('>')? + 1;
    if rest[..from].ends_with("/>") {
        return None;
    }
    let text = &rest[from..from + rest[from..].find('<')?];
    let text = text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&");
    let clean: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let name: String = clean.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_NAME).collect();
    (!name.is_empty() && !NOBODY.contains(&name.to_lowercase().as_str())).then_some(name)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    /// A Word file as far as this module looks: a zip with another file first, then `docProps/core.xml`.
    pub(crate) fn office_file(core: &str, packed: bool) -> Vec<u8> {
        let deflated = |b: &[u8]| {
            let mut e = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
            e.write_all(b).unwrap();
            e.finish().unwrap()
        };
        let (mut out, mut dir, mut n) = (Vec::new(), Vec::new(), 0u16);
        for (name, plain) in [("word/document.xml", b"<w/>".to_vec()), ("docProps/core.xml", core.as_bytes().to_vec())] {
            let (method, body) = if packed { (8u16, deflated(&plain)) } else { (0, plain.clone()) };
            let at = out.len() as u32;
            let sizes = [(body.len() as u32).to_le_bytes(), (plain.len() as u32).to_le_bytes()].concat();
            out.extend([&b"PK\x03\x04\x14\0\0\0"[..], &method.to_le_bytes(), &[0; 8], &sizes, &(name.len() as u16).to_le_bytes(), &[0; 2], name.as_bytes(), &body].concat());
            dir.extend([&b"PK\x01\x02\x14\0\x14\0\0\0"[..], &method.to_le_bytes(), &[0; 8], &sizes, &(name.len() as u16).to_le_bytes(), &[0; 12], &at.to_le_bytes(), name.as_bytes()].concat());
            n += 1;
        }
        let at = out.len() as u32;
        out.extend(&dir);
        out.extend([&b"PK\x05\x06\0\0\0\0"[..], &n.to_le_bytes(), &n.to_le_bytes(), &(dir.len() as u32).to_le_bytes(), &at.to_le_bytes(), &[0; 2]].concat());
        out
    }

    fn author(bytes: &[u8]) -> Option<String> {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!("kairo-author-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        std::fs::write(&p, bytes).unwrap();
        let got = of(&p).expect("a file that is there can be looked at");
        let _ = std::fs::remove_file(&p);
        got
    }

    #[test]
    fn who_last_saved_it_then_who_started_it() {
        let both = "<cp:coreProperties><dc:creator>Grace O</dc:creator><cp:lastModifiedBy>Tunde &amp; Ada</cp:lastModifiedBy></cp:coreProperties>";
        assert_eq!(author(&office_file(both, true)).as_deref(), Some("Tunde & Ada"));
        assert_eq!(author(&office_file(both, false)).as_deref(), Some("Tunde & Ada"));
        assert_eq!(author(&office_file("<a><dc:creator>Grace\n O</dc:creator><cp:lastModifiedBy/></a>", true)).as_deref(), Some("Grace O"));
        assert_eq!(author(&office_file("<a><dc:creator>Grace</dc:creator><cp:lastModifiedBy>Microsoft Office User</cp:lastModifiedBy></a>", true)).as_deref(), Some("Grace"));
    }

    #[test]
    fn no_name_and_broken_files_say_nothing() {
        assert_eq!(author(&office_file("<a><dc:creator>Kairo</dc:creator></a>", true)), None);
        assert_eq!(author(&office_file("<a><dc:creator></dc:creator></a>", true)), None);
        assert_eq!(author(b""), None);
        assert_eq!(author(b"just some words"), None);
        let whole = office_file("<a><dc:creator>Grace</dc:creator></a>", true);
        for cut in 0..whole.len() {
            author(&whole[..cut]);   // never a panic, wherever it was cut off
            let mut bent = whole.clone();
            bent[cut] ^= 0xff;
            author(&bent);
        }
    }
}
