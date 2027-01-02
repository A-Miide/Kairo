//! The sound input on Windows, as the device hears it: opened with WASAPI's raw stream option, so
//! none of Windows' own processing (Voice Clarity, Voice Focus, noise suppression, automatic gain,
//! the device's "audio enhancements") reaches Kairo.
//!
//! Church PC, 22 Nov 2026: with Voice Clarity on the USB input, the choir was removed as noise and
//! Kairo was handed near-silence, much of it exact digital zeros, for seven minutes; the speech that
//! did come through sat at full scale whoever spoke (the automatic gain). The owner restarted
//! Kairo several times; the sound came back only when someone spoke again. cpal (native_audio.rs)
//! opens the input without the raw option, so it gets whatever Windows' effects leave.
//!
//! A device that refuses the raw option is taken directly instead (WASAPI's exclusive mode): its own samples in its own
//! format, with nothing of Windows in between, whatever its sound settings say. The church's Focusrite refused raw on
//! every opening (18 Dec 2026), and Kairo had carried on with whatever Windows left of the sound. While Kairo holds an
//! input directly no other app can use it, so one that something else is using is left shared, and the operator is told.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use crate::native_audio::{mono_bytes, Sample};
use windows::Win32::Devices::Properties;
use windows::Win32::Foundation::{FALSE, S_OK};
use windows::Win32::Media::Audio::{
    eCapture, eConsole, AudioCategory_Other, AudioClientProperties, AudioSessionStateActive, IAudioCaptureClient, IAudioClient, IAudioClient2,
    IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY, AUDCLNT_BUFFERFLAGS_SILENT,
    AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED, AUDCLNT_E_DEVICE_INVALIDATED, AUDCLNT_E_DEVICE_IN_USE, AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMOPTIONS_RAW,
    DEVICE_STATE_ACTIVE, WAVEFORMATEX, WAVEFORMATEXTENSIBLE, WAVEFORMATEXTENSIBLE_0,
};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::KernelStreaming::{KSDATAFORMAT_SUBTYPE_PCM, WAVE_FORMAT_EXTENSIBLE};
use windows::Win32::Media::Multimedia::{KSDATAFORMAT_SUBTYPE_IEEE_FLOAT, WAVE_FORMAT_IEEE_FLOAT};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, StructuredStorage, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};
use windows::Win32::System::Threading::{AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::core::w;

/// A raw capture running on its own thread; stopped when dropped.
pub struct RawCapture {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for RawCapture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// How the sound is taken from the device.
#[derive(Clone, Debug, PartialEq)]
pub enum Way {
    /// Shared with other apps, Windows' processing off.
    Raw,
    /// The device's own samples, nothing in between; no other app can use it meanwhile.
    Direct,
    /// Windows' processing may be on: raw was refused, and it couldn't be taken directly because of `why`.
    Processed { why: String, in_use: bool },
}

/// What was opened: the device's name, its rate and channels, and how its sound is taken.
pub struct RawOpened {
    pub name: String,
    pub rate: u32,
    pub channels: usize,
    pub way: Way,
    /// Whether Windows has the input muted, and its level (0–1), where the system says.
    pub muted: Option<bool>,
    pub volume: Option<f32>,
    pub capture: RawCapture,
}

/// Opens the input `matches` accepts (by its name; the default input when `want_default`), and
/// sends its blocks, mono f32, to `tx`. A failure while capturing sets `failed` and `why`.
pub fn open(
    matches: impl Fn(&str) -> bool + Send + 'static,
    want_default: bool,
    tx: mpsc::Sender<Vec<f32>>,
    failed: Arc<AtomicBool>,
    why: Arc<Mutex<String>>,
) -> Result<RawOpened, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_t = stop.clone();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<Ready, String>>();
    let thread = std::thread::Builder::new()
        .name("kairo-capture-raw".into())
        .spawn(move || unsafe {
            if let Err(e) = run(&matches, want_default, &tx, &stop_t, &ready_tx) {
                // Before it was ready: the caller hears it. After: the capture loop sees `failed`.
                let _ = ready_tx.send(Err(e.clone()));
                *crate::util::lock(&why) = e;
                failed.store(true, Ordering::Relaxed);
            }
        })
        .map_err(|e| e.to_string())?;
    let capture = RawCapture { stop, thread: Some(thread) };
    match ready_rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(Ready { name, rate, channels, way, muted, volume })) => Ok(RawOpened { name, rate, channels, way, muted, volume, capture }),
        Ok(Err(e)) => Err(e),
        Err(_) => Err("the input didn't start".into()),
    }
}

/// What the capture thread says once the input is running.
struct Ready {
    name: String,
    rate: u32,
    channels: usize,
    way: Way,
    muted: Option<bool>,
    volume: Option<f32>,
}

unsafe fn run(
    matches: &dyn Fn(&str) -> bool,
    want_default: bool,
    tx: &mpsc::Sender<Vec<f32>>,
    stop: &AtomicBool,
    ready: &mpsc::Sender<Result<Ready, String>>,
) -> Result<(), String> {
    CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(e("COM"))?;
    let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(e("devices"))?;
    let device: IMMDevice = if want_default {
        enumerator.GetDefaultAudioEndpoint(eCapture, eConsole).map_err(e("default input"))?
    } else {
        let list = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE).map_err(e("inputs"))?;
        let count = list.GetCount().map_err(e("inputs"))?;
        (0..count)
            .filter_map(|i| list.Item(i).ok())
            .find(|d| name_of(d).is_some_and(|n| matches(&n)))
            .ok_or_else(|| "no such input".to_string())?
    };
    let name = name_of(&device).unwrap_or_else(|| "Input".into());
    // Windows' own mute and level for this input: raw mode doesn't bypass them, and a muted input still delivers its
    // hiss. Read, never changed: another app may share the input, and someone may have muted it on purpose.
    let endpoint: Option<IAudioEndpointVolume> = device.Activate(CLSCTX_ALL, None).ok();
    let muted = endpoint.as_ref().and_then(|v| v.GetMute().ok()).map(|b| b.as_bool());
    let volume = endpoint.as_ref().and_then(|v| v.GetMasterVolumeLevelScalar().ok());
    let client: IAudioClient2 = device.Activate(CLSCTX_ALL, None).map_err(e("open"))?;
    // Windows' processing off. Asked before Initialize, as the API requires.
    let props = AudioClientProperties {
        cbSize: std::mem::size_of::<AudioClientProperties>() as u32,
        bIsOffload: FALSE,
        eCategory: AudioCategory_Other,
        Options: AUDCLNT_STREAMOPTIONS_RAW,
    };
    let raw = client.SetClientProperties(&props).is_ok();
    let format = client.GetMixFormat().map_err(e("format"))?;
    let mix = layout_of(format);
    let way = if raw {
        Way::Raw
    } else {
        match open_direct(&device, &mix) {
            Ok((direct, layout)) => {
                CoTaskMemFree(Some(format as *const _));
                let opened = Ready { name, rate: layout.rate, channels: layout.channels, way: Way::Direct, muted, volume };
                return capture(&direct, layout.sample, opened, tx, stop, ready);
            }
            Err((why, in_use)) => Way::Processed { why, in_use },
        }
    };
    // 100 ms of buffer, in 100-ns units; polled every 10 ms.
    let begun = client.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, BUFFER, 0, format, None).map_err(e(&name));
    let bits = (*format).wBitsPerSample;
    CoTaskMemFree(Some(format as *const _));
    begun?;
    let sample = mix.sample.ok_or_else(|| format!("{name}: unsupported sample format ({bits}-bit)"))?;
    capture((&client).into(), sample, Ready { name, rate: mix.rate, channels: mix.channels, way, muted, volume }, tx, stop, ready)
}

/// 100 ms, in 100-ns units.
const BUFFER: i64 = 1_000_000;

/// A format's shape: `sample` is None for one Kairo can't read.
struct Layout<S> {
    rate: u32,
    channels: usize,
    sample: S,
}

unsafe fn layout_of(format: *const WAVEFORMATEX) -> Layout<Option<Sample>> {
    // The struct is packed: its fields are read without assuming they're aligned.
    let f = *format;
    let tag = u32::from(f.wFormatTag);
    let sub = (tag == WAVE_FORMAT_EXTENSIBLE).then(|| std::ptr::addr_of!((*(format as *const WAVEFORMATEXTENSIBLE)).SubFormat).read_unaligned());
    let float = tag == WAVE_FORMAT_IEEE_FLOAT || sub == Some(KSDATAFORMAT_SUBTYPE_IEEE_FLOAT);
    let sample = match (float, f.wBitsPerSample) {
        (true, 32) => Some(Sample::F32),
        (false, 16) => Some(Sample::I16),
        (false, 24) => Some(Sample::I24),
        (false, 32) => Some(Sample::I32),
        _ => None,
    };
    Layout { rate: f.nSamplesPerSec, channels: f.nChannels.max(1) as usize, sample }
}

/// Takes the device directly, in a format of its own, beginning from the rate and channels Windows runs it at.
/// Refused: why, and whether because something else is using it.
unsafe fn open_direct(device: &IMMDevice, mix: &Layout<Option<Sample>>) -> Result<(IAudioClient, Layout<Sample>), (String, bool)> {
    let said = |err: windows::core::Error| (err.to_string(), err.code() == AUDCLNT_E_DEVICE_IN_USE);
    if in_use(device) {
        return Err(("something else is using this input".into(), true));
    }
    let mut client: IAudioClient = device.Activate(CLSCTX_ALL, None).map_err(said)?;
    let mut channels = vec![mix.channels, 2, 1];
    channels.dedup();
    let mut rates = vec![mix.rate, 48_000, 44_100];
    rates.dedup();
    let mut found = None;
    'formats: for &rate in &rates {
        for &ch in &channels {
            // (bytes per sample, bits that count): whole 32-bit, 24 in 32, packed 24, 16, then float.
            for (sample, valid) in [(Sample::I32, 32), (Sample::I32, 24), (Sample::I24, 24), (Sample::I16, 16), (Sample::F32, 32)] {
                let w = format_for(rate, ch, sample, valid);
                if client.IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, std::ptr::addr_of!(w.Format), None) == S_OK {
                    found = Some((w, Layout { rate, channels: ch, sample }));
                    break 'formats;
                }
            }
        }
    }
    let Some((w, layout)) = found else { return Err(("the device offers no format to take directly (or Windows doesn't allow it)".into(), false)) };
    let fmt = std::ptr::addr_of!(w.Format);
    let mut period = 0i64;
    client.GetDevicePeriod(Some(&mut period), None).map_err(said)?;
    match client.Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, 0, BUFFER, period, fmt, None) {
        // The driver wants a buffer of a whole number of its own blocks: it says the nearest, and a fresh client is needed.
        Err(err) if err.code() == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED => {
            let frames = client.GetBufferSize().map_err(said)?;
            let buffer = (10_000_000.0 * f64::from(frames) / f64::from(layout.rate)).round() as i64;
            client = device.Activate(CLSCTX_ALL, None).map_err(said)?;
            client.Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, 0, buffer, period, fmt, None).map_err(said)?;
        }
        other => other.map_err(said)?,
    }
    Ok((client, layout))
}

/// Whether anything (another app, or Kairo's own guide track) is recording from this input now. Taking it directly would
/// stop that: a livestream would go silent.
unsafe fn in_use(device: &IMMDevice) -> bool {
    let Ok(sessions) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None).and_then(|m| m.GetSessionEnumerator()) else { return false };
    (0..sessions.GetCount().unwrap_or(0)).any(|i| sessions.GetSession(i).and_then(|s| s.GetState()).is_ok_and(|s| s == AudioSessionStateActive))
}

fn format_for(rate: u32, channels: usize, sample: Sample, valid: u16) -> WAVEFORMATEXTENSIBLE {
    let align = (channels * sample.bytes()) as u16;
    WAVEFORMATEXTENSIBLE {
        Format: WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_EXTENSIBLE as u16,
            nChannels: channels as u16,
            nSamplesPerSec: rate,
            nAvgBytesPerSec: rate * u32::from(align),
            nBlockAlign: align,
            wBitsPerSample: sample.bytes() as u16 * 8,
            cbSize: (std::mem::size_of::<WAVEFORMATEXTENSIBLE>() - std::mem::size_of::<WAVEFORMATEX>()) as u16,
        },
        Samples: WAVEFORMATEXTENSIBLE_0 { wValidBitsPerSample: valid },
        // Front centre, or front left and right; more than that isn't laid out as speakers.
        dwChannelMask: match channels { 1 => 0x4, 2 => 0x3, _ => 0 },
        SubFormat: if sample == Sample::F32 { KSDATAFORMAT_SUBTYPE_IEEE_FLOAT } else { KSDATAFORMAT_SUBTYPE_PCM },
    }
}

unsafe fn capture(
    client: &IAudioClient,
    sample: Sample,
    opened: Ready,
    tx: &mpsc::Sender<Vec<f32>>,
    stop: &AtomicBool,
    ready: &mpsc::Sender<Result<Ready, String>>,
) -> Result<(), String> {
    let name = opened.name.clone();
    let name = name.as_str();
    let channels = opened.channels;
    let cap: IAudioCaptureClient = client.GetService().map_err(e(name))?;
    // This thread before others, as sound programs ask for: on a busy computer it woke late and the device's buffer overran.
    let mut task = 0u32;
    let priority = AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &mut task).ok();
    client.Start().map_err(e(name))?;
    let _ = ready.send(Ok(opened));
    // Gaps the device reports (sound it had no room to keep), told in the log: a first one is only the start.
    let (mut gaps, mut blocks, mut told) = (0u32, 0u64, std::time::Instant::now());
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(10));
        loop {
            let waiting = match cap.GetNextPacketSize() {
                Ok(n) => n,
                Err(err) => return Err(lost(err, name)),
            };
            if waiting == 0 {
                break;
            }
            let (mut data, mut frames, mut flags) = (std::ptr::null_mut::<u8>(), 0u32, 0u32);
            if let Err(err) = cap.GetBuffer(&mut data, &mut frames, &mut flags, None, None) {
                return Err(lost(err, name));
            }
            blocks += 1;
            if blocks > 1 && flags & (AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32) != 0 {
                gaps += 1;
            }
            let n = frames as usize;
            let block: Vec<f32> = if flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 || data.is_null() {
                vec![0.0; n]
            } else {
                mono_bytes(std::slice::from_raw_parts(data, n * channels * sample.bytes()), channels, sample)
            };
            let _ = cap.ReleaseBuffer(frames);
            let _ = tx.send(block);
        }
        if gaps > 0 && told.elapsed() >= Duration::from_secs(10) {
            crate::routes::write_debug_global("server:audio-gaps", serde_json::json!({ "gaps": gaps, "input": name }));
            (gaps, told) = (0, std::time::Instant::now());
        }
    }
    let _ = client.Stop();
    if let Some(p) = priority {
        let _ = AvRevertMmThreadCharacteristics(p);
    }
    Ok(())
}

/// An error, said with what was being done.
fn e(what: &str) -> impl FnOnce(windows::core::Error) -> String + '_ {
    move |err| format!("{what}: {err}")
}

/// The system's words for a capture that stopped.
fn lost(err: windows::core::Error, name: &str) -> String {
    if err.code() == AUDCLNT_E_DEVICE_INVALIDATED {
        format!("{name}: the requested device is no longer available")
    } else {
        format!("{name}: {err}")
    }
}

/// A device's friendly name, as cpal reads it (so the same input matches by the same name).
unsafe fn name_of(device: &IMMDevice) -> Option<String> {
    let store = device.OpenPropertyStore(STGM_READ).ok()?;
    let mut value = store.GetValue(&Properties::DEVPKEY_Device_FriendlyName as *const _ as *const _).ok()?;
    let v = &value.as_raw().Anonymous.Anonymous;
    if v.vt != VT_LPWSTR.0 {
        return None;
    }
    let ptr = *(&v.Anonymous as *const _ as *const *const u16);
    let mut len = 0;
    while *ptr.add(len) != 0 {
        len += 1;
    }
    let name = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
    StructuredStorage::PropVariantClear(&mut value).ok();
    Some(name)
}
