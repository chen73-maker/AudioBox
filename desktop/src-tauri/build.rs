fn main() {
    println!("cargo:rerun-if-env-changed=AUDIOBOX_FFMPEG_PATH");
    let ffmpeg = std::env::var("AUDIOBOX_FFMPEG_PATH")
        .expect("Build the bundled FFmpeg with scripts/Prepare-NativeFfmpeg.ps1 first.");
    println!("cargo:rerun-if-changed={ffmpeg}");
    tauri_build::build();
}
