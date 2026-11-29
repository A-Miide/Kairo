//! What this computer can run: its chip, memory and graphics card, and from them which speech engine fits.
//!
//! The best speech model only helps if it keeps up with the preacher, and how fast it runs depends on the machine. On an
//! Apple Silicon Mac it runs on the Neural Engine; on a PC with a real graphics card it can run there; on a computer
//! with neither, the standard engine is the one that keeps up. Measured on an M1 (2026-11-27): Whisper large-v3-turbo
//! takes ~0.9 s a pass on the Neural Engine and 7.5 to 16 s on the processor alone, against a 1.5 s budget.
//!
//! This module only looks and decides. `tier` is a pure function of what was found, so the same rule is tested on any
//! machine. It never changes which engine is running: that is `offline.rs`.

use serde::Serialize;

/// The graphics card the speech model could run on.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Gpu {
    pub name: String,
    /// Memory on the card itself, in MB. Integrated graphics report little here, because they share the computer's memory.
    pub dedicated_mb: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Capability {
    pub os: &'static str,
    pub arch: &'static str,
    pub apple_silicon: bool,
    pub ram_mb: u64,
    pub cores: usize,
    pub cpu: String,
    pub gpu: Option<Gpu>,
}

/// Which speech engine a computer is suited to.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    /// Whisper large-v3-turbo on the Neural Engine (Apple Silicon).
    Neural,
    /// Whisper large-v3-turbo on a graphics card with room for it.
    Gpu,
    /// The standard streaming engine, which keeps up on an ordinary processor.
    Standard,
}

impl Tier {
    /// A plain sentence for the person using the app.
    pub fn describe(self) -> &'static str {
        match self {
            Tier::Neural => "Whisper turbo on this Mac's Neural Engine",
            Tier::Gpu => "Whisper turbo on this computer's graphics card",
            Tier::Standard => "the standard engine, which keeps up on this computer",
        }
    }
}

/// Enough memory for the model and the app together; a machine that reports 8 GB shows a little under it.
const MIN_RAM_MB: u64 = 7_500;
/// The model needs about 1 GB on the card; 2 GB leaves room for the video output sharing it.
const MIN_GPU_MB: u64 = 2_000;

/// The engine a computer is suited to. Conservative on purpose: anything unknown falls to the standard engine, which is
/// what every computer runs today, so a wrong guess never makes speech slower than it is.
pub fn tier(c: &Capability) -> Tier {
    if c.ram_mb < MIN_RAM_MB {
        return Tier::Standard;
    }
    if c.apple_silicon {
        return Tier::Neural;
    }
    match &c.gpu {
        Some(g) if g.dedicated_mb >= MIN_GPU_MB => Tier::Gpu,
        _ => Tier::Standard,
    }
}

pub fn detect() -> Capability {
    let (ram_mb, cpu) = system();
    Capability {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        apple_silicon: cfg!(all(target_os = "macos", target_arch = "aarch64")),
        ram_mb,
        cores: std::thread::available_parallelism().map_or(1, |n| n.get()),
        cpu,
        gpu: gpu(),
    }
}

/// One line for the log, so a log from any computer says what it was.
pub fn log_line(c: &Capability) -> String {
    let gpu = c.gpu.as_ref().map_or("none found".to_string(), |g| format!("{} ({} MB)", g.name, g.dedicated_mb));
    format!(
        "[Capability] {} {} | {} | {} cores | {:.1} GB RAM | graphics: {} | suited to: {}",
        c.os,
        c.arch,
        c.cpu,
        c.cores,
        c.ram_mb as f64 / 1024.0,
        gpu,
        tier(c).describe()
    )
}

#[cfg(target_os = "macos")]
fn system() -> (u64, String) {
    fn sysctl_u64(name: &std::ffi::CStr) -> Option<u64> {
        let mut v: u64 = 0;
        let mut len = std::mem::size_of::<u64>();
        let ok = unsafe { libc::sysctlbyname(name.as_ptr(), (&mut v as *mut u64).cast(), &mut len, std::ptr::null_mut(), 0) } == 0;
        ok.then_some(v)
    }
    fn sysctl_str(name: &std::ffi::CStr) -> Option<String> {
        let mut buf = [0u8; 128];
        let mut len = buf.len();
        let ok = unsafe { libc::sysctlbyname(name.as_ptr(), buf.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) } == 0;
        ok.then(|| String::from_utf8_lossy(&buf[..len.saturating_sub(1)]).to_string())
    }
    let ram = sysctl_u64(c"hw.memsize").unwrap_or(0) / (1024 * 1024);
    (ram, sysctl_str(c"machdep.cpu.brand_string").unwrap_or_else(|| "unknown processor".into()))
}

#[cfg(windows)]
fn system() -> (u64, String) {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    let ram = unsafe { GlobalMemoryStatusEx(&mut status) }.map(|_| status.ullTotalPhys / (1024 * 1024)).unwrap_or(0);
    (ram, std::env::var("PROCESSOR_IDENTIFIER").unwrap_or_else(|_| "unknown processor".into()))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn system() -> (u64, String) {
    let ram = std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|t| t.lines().find(|l| l.starts_with("MemTotal:")).and_then(|l| l.split_whitespace().nth(1).and_then(|n| n.parse::<u64>().ok())))
        .map_or(0, |kb| kb / 1024);
    (ram, "unknown processor".into())
}

/// The best graphics card, by memory on the card. Software renderers are skipped. Windows and Intel Macs are asked; Apple
/// Silicon is decided by the chip itself.
#[cfg(windows)]
fn gpu() -> Option<Gpu> {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }.ok()?;
    let mut best: Option<Gpu> = None;
    let mut i = 0;
    while let Ok(adapter) = unsafe { factory.EnumAdapters1(i) } {
        i += 1;
        let mut d = windows::Win32::Graphics::Dxgi::DXGI_ADAPTER_DESC1::default();
        if unsafe { adapter.GetDesc1(&mut d) }.is_err() {
            continue;
        }
        // 2 = DXGI_ADAPTER_FLAG_SOFTWARE: the "Basic Render Driver", not a card.
        if d.Flags & 2 != 0 {
            continue;
        }
        let len = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
        let found = Gpu { name: String::from_utf16_lossy(&d.Description[..len]), dedicated_mb: (d.DedicatedVideoMemory as u64) / (1024 * 1024) };
        if best.as_ref().is_none_or(|b| found.dedicated_mb > b.dedicated_mb) {
            best = Some(found);
        }
    }
    best
}

/// An Intel Mac's graphics: a card with its own memory (AMD, in MacBook Pros and iMacs) reports it as "VRAM"; Intel's built-in
/// graphics share the computer's memory and report it as shared, which counts as none here.
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
fn gpu() -> Option<Gpu> {
    let out = std::process::Command::new("/usr/sbin/system_profiler").args(["SPDisplaysDataType", "-json"]).output().ok()?;
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    v["SPDisplaysDataType"].as_array()?.iter().filter_map(|card| {
        let vram = card["spdisplays_vram"].as_str().or_else(|| card["_spdisplays_vram"].as_str())?;
        Some(Gpu { name: card["sppci_model"].as_str().unwrap_or("graphics card").to_string(), dedicated_mb: vram_mb(vram)? })
    }).max_by_key(|g| g.dedicated_mb)
}

/// "4 GB" or "1536 MB" as megabytes.
#[cfg_attr(not(all(target_os = "macos", target_arch = "x86_64")), allow(dead_code))]
fn vram_mb(text: &str) -> Option<u64> {
    let mut parts = text.split_whitespace();
    let n: f64 = parts.next()?.parse().ok()?;
    match parts.next()?.to_ascii_uppercase().as_str() {
        "GB" => Some((n * 1024.0) as u64),
        "MB" => Some(n as u64),
        _ => None,
    }
}

#[cfg(not(any(windows, all(target_os = "macos", target_arch = "x86_64"))))]
fn gpu() -> Option<Gpu> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cap(apple_silicon: bool, ram_mb: u64, gpu_mb: Option<u64>) -> Capability {
        Capability {
            os: "test",
            arch: "test",
            apple_silicon,
            ram_mb,
            cores: 4,
            cpu: "test".into(),
            gpu: gpu_mb.map(|dedicated_mb| Gpu { name: "card".into(), dedicated_mb }),
        }
    }

    #[test]
    fn apple_silicon_with_enough_memory_gets_the_neural_engine() {
        assert_eq!(tier(&cap(true, 8_192, None)), Tier::Neural);
        assert_eq!(tier(&cap(true, 16_384, None)), Tier::Neural);
    }

    #[test]
    fn a_pc_with_a_graphics_card_and_8_gb_gets_the_gpu_engine() {
        assert_eq!(tier(&cap(false, 8_192, Some(4_096))), Tier::Gpu);
        assert_eq!(tier(&cap(false, 16_384, Some(2_048))), Tier::Gpu);
    }

    #[test]
    fn too_little_card_memory_or_no_card_keeps_the_standard_engine() {
        assert_eq!(tier(&cap(false, 8_192, Some(512))), Tier::Standard); // integrated graphics
        assert_eq!(tier(&cap(false, 8_192, None)), Tier::Standard);
    }

    #[test]
    fn too_little_memory_keeps_the_standard_engine_whatever_the_hardware() {
        assert_eq!(tier(&cap(true, 4_096, None)), Tier::Standard);
        assert_eq!(tier(&cap(false, 4_096, Some(8_192))), Tier::Standard);
    }

    #[test]
    fn unknown_memory_is_the_standard_engine() {
        assert_eq!(tier(&cap(true, 0, None)), Tier::Standard);
    }

    #[test]
    fn the_log_line_says_what_the_machine_is() {
        let line = log_line(&cap(false, 8_192, Some(4_096)));
        assert!(line.contains("8.0 GB RAM") && line.contains("card (4096 MB)") && line.contains("graphics card"), "{line}");
    }

    #[test]
    fn an_intel_macs_card_memory_is_read_in_gb_or_mb() {
        assert_eq!(vram_mb("4 GB"), Some(4096));
        assert_eq!(vram_mb("1536 MB"), Some(1536));
        assert_eq!(vram_mb("shared"), None);
    }

    #[test]
    fn detect_finds_this_machine() {
        let c = detect();
        assert!(c.cores >= 1 && c.ram_mb > 0, "{c:?}");
        println!("{}", log_line(&c));
    }
}
