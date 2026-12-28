tauri-plugin-single-instance 2.4.5 (Tauri Programme, Apache-2.0 OR MIT) without its Linux half, so that `zbus`
(RUSTSEC-2026-0724) is not among Kairo's packages. The macOS and Windows code is unchanged; `src/lib.rs` only lost
the Linux module, its D-Bus name and the deep-link option Kairo doesn't use. Linux uses `crates/kairo-server/src/one_copy.rs`.

Go back to the published crate once a stable release of it uses zbus 6.9 or newer.
