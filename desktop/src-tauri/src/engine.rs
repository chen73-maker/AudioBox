use crate::output::{self, SaveAttempt};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    ffi::OsString,
    fs::{self, File},
    io::{self, BufRead, BufReader},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    thread,
};
use tauri::ipc::Channel;
use tempfile::{Builder, TempDir, TempPath};

const FFMPEG: &[u8] = include_bytes!(env!("AUDIOBOX_FFMPEG_PATH"));
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const NO_AUDIO: &str = "该视频没有可提取的音频。";
const BUSY: &str = "正在处理另一个转换任务，请稍后重试。";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Mp3,
    Wav,
    M4a,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Mp3 => "mp3",
            Self::Wav => "wav",
            Self::M4a => "m4a",
        }
    }

    fn args(self) -> &'static [&'static str] {
        match self {
            Self::Mp3 => &["-c:a", "libmp3lame", "-q:a", "2"],
            Self::Wav => &["-c:a", "pcm_s16le", "-rf64", "auto"],
            Self::M4a => &["-c:a", "aac", "-b:a", "192k"],
        }
    }
}

#[derive(Clone, Serialize)]
pub struct Progress {
    phase: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    percent: Option<u64>,
}

struct Audio {
    id: u32,
    file: TempPath,
    format: Format,
    filename: OsString,
    size: u64,
    saved_file: Option<PathBuf>,
}

struct Scratch {
    audio: Option<Audio>,
    next_id: u32,
    ffmpeg: PathBuf,
    dir: TempDir,
}

impl Scratch {
    fn new() -> io::Result<Self> {
        let dir = Builder::new().prefix("AudioBox-").tempdir()?;
        let ffmpeg = dir.path().join("ffmpeg.exe");
        io::copy(&mut GzDecoder::new(FFMPEG), &mut File::create(&ffmpeg)?)?;
        Ok(Self {
            audio: None,
            next_id: 0,
            ffmpeg,
            dir,
        })
    }
}

#[derive(Default)]
pub struct Engine {
    scratch: Mutex<Option<Scratch>>,
    child: Mutex<Option<Child>>,
    closing: AtomicBool,
}

#[derive(Default)]
struct Diagnostics {
    no_audio: bool,
    bad_input: bool,
    out_of_space: bool,
    errors: VecDeque<String>,
}

impl Diagnostics {
    fn record(&mut self, text: &str) {
        self.no_audio |=
            text.contains("matches no streams") || text.contains("does not contain any stream");
        self.bad_input |=
            text.contains("Error opening input") || text.contains("moov atom not found");
        self.out_of_space |= text.contains("No space left on device");
        let lower = text.to_ascii_lowercase();
        if [
            "error",
            "failed",
            "invalid",
            "denied",
            "not found",
            "no space",
            "not supported",
            "does not contain",
            "matches no streams",
        ]
        .iter()
        .any(|pattern| lower.contains(pattern))
        {
            if self.errors.len() == 3 {
                self.errors.pop_front();
            }
            self.errors.push_back(text.trim().to_owned());
        }
    }

    fn message(self, summary: &str, status: ExitStatus, input: &Path, output: &Path) -> String {
        let mut message = format!(
            "{summary}（FFmpeg 退出码 {}）。",
            status
                .code()
                .map_or_else(|| status.to_string(), |code| code.to_string())
        );
        for line in self.errors {
            let sanitized = line
                .replace(input.to_string_lossy().as_ref(), "[源文件]")
                .replace(output.to_string_lossy().as_ref(), "[转换音频]");
            message.push('\n');
            message.extend(sanitized.chars().take(240));
        }
        message
    }
}

fn duration_micros(line: &str) -> Option<u64> {
    let clock = line.trim().strip_prefix("Duration: ")?.split(',').next()?;
    let mut fields = clock.split(':');
    let hours: u64 = fields.next()?.parse().ok()?;
    let minutes: u64 = fields.next()?.parse().ok()?;
    let seconds: f64 = fields.next()?.parse().ok()?;
    let duration = (hours as f64 * 3600.0 + minutes as f64 * 60.0 + seconds) * 1_000_000.0;
    (duration > 0.0 && duration.is_finite()).then_some(duration as u64)
}

impl Engine {
    pub fn convert(
        &self,
        input: &Path,
        format: Format,
        progress: Channel<Progress>,
    ) -> Result<u32, String> {
        if !input.is_absolute()
            || !input
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("mp4"))
        {
            return Err("请选择扩展名为 .mp4 的文件。".into());
        }
        let readable = File::open(input).and_then(|file| file.metadata());
        if !readable.is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0) {
            return Err("无法读取该视频，文件可能已移动、受保护或内容为空。".into());
        }
        let mut scratch = self.scratch.try_lock().map_err(|_| BUSY.to_owned())?;
        if self.closing.load(Ordering::Acquire) {
            return Err("AudioBox 正在关闭。".into());
        }
        if scratch.is_none() {
            *scratch = Some(
                Scratch::new()
                    .map_err(|_| "无法创建转换工作区，请检查临时目录的权限和磁盘空间。")?,
            );
        }
        let scratch = scratch.as_mut().expect("scratch initialized");
        scratch.audio = None;
        let suffix = format!(".{}", format.extension());
        let output = Builder::new()
            .prefix("audio-")
            .suffix(&suffix)
            .tempfile_in(scratch.dir.path())
            .map_err(|_| "无法创建临时音频文件，请检查磁盘空间。")?
            .into_temp_path();
        self.convert_file(&scratch.ffmpeg, input, &output, format, &progress)?;
        let size = fs::metadata(&output)
            .ok()
            .filter(|metadata| metadata.is_file() && metadata.len() > 0)
            .map(|metadata| metadata.len())
            .ok_or("转换没有生成可保存的音频。")?;
        let _ = progress.send(Progress {
            phase: "verify",
            percent: None,
        });
        self.verify_audio(&scratch.ffmpeg, &output)?;
        scratch.next_id = scratch.next_id.wrapping_add(1);
        let id = scratch.next_id;
        let filename = PathBuf::from(input.file_name().ok_or("无法读取源视频文件名。")?)
            .with_extension(format.extension())
            .into_os_string();
        scratch.audio = Some(Audio {
            id,
            file: output,
            format,
            filename,
            size,
            saved_file: None,
        });
        Ok(id)
    }

    fn convert_file(
        &self,
        binary: &Path,
        input: &Path,
        output: &Path,
        format: Format,
        progress: &Channel<Progress>,
    ) -> Result<(), String> {
        let mut command = Command::new(binary);
        command
            .args([
                "-hide_banner",
                "-nostdin",
                "-y",
                "-nostats",
                "-xerror",
                "-progress",
                "pipe:1",
            ])
            .args([
                "-protocol_whitelist",
                "file,pipe",
                "-f",
                "mov",
                "-discard:v",
                "all",
                "-i",
            ])
            .arg(input)
            .args([
                "-map",
                "0:a:0",
                "-vn",
                "-sn",
                "-dn",
                "-map_metadata",
                "-1",
                "-map_chapters",
                "-1",
            ])
            .args(["-abort_on", "empty_output+empty_output_stream"])
            .args(format.args())
            .arg(output);
        let _ = progress.send(Progress {
            phase: "convert",
            percent: None,
        });
        let (status, diagnostics) = self.run_ffmpeg(command, Some(progress))?;
        if status.success() {
            return Ok(());
        }
        if diagnostics.no_audio {
            return Err(NO_AUDIO.into());
        }
        let summary = if diagnostics.bad_input {
            "无法解析 MP4 文件，文件可能已损坏或格式不正确"
        } else if diagnostics.out_of_space {
            "磁盘空间不足，无法生成音频"
        } else {
            "FFmpeg 转换失败，请检查以下错误信息"
        };
        Err(diagnostics.message(summary, status, input, output))
    }

    fn verify_audio(&self, binary: &Path, output: &Path) -> Result<(), String> {
        let mut command = Command::new(binary);
        command
            .args([
                "-hide_banner",
                "-v",
                "error",
                "-nostdin",
                "-xerror",
                "-protocol_whitelist",
                "file,pipe",
                "-i",
            ])
            .arg(output)
            .args([
                "-map",
                "0:a:0",
                "-vn",
                "-sn",
                "-dn",
                "-abort_on",
                "empty_output+empty_output_stream",
                "-f",
                "null",
                "-",
            ]);
        let (status, diagnostics) = self.run_ffmpeg(command, None)?;
        if status.success() {
            Ok(())
        } else {
            Err(diagnostics.message("生成的音频未通过播放校验", status, output, output))
        }
    }

    fn run_ffmpeg(
        &self,
        mut command: Command,
        progress: Option<&Channel<Progress>>,
    ) -> Result<(ExitStatus, Diagnostics), String> {
        let (stdout, stderr) = {
            let mut running = self.child.lock().map_err(|_| "无法启动转换任务。")?;
            if self.closing.load(Ordering::Acquire) {
                return Err("AudioBox 正在关闭。".into());
            }
            let mut child = command
                .stdin(Stdio::null())
                .stdout(if progress.is_some() {
                    Stdio::piped()
                } else {
                    Stdio::null()
                })
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|error| format!("无法启动内置 FFmpeg。{error}"))?;
            let pipes = (
                child.stdout.take(),
                child.stderr.take().expect("FFmpeg stderr pipe"),
            );
            *running = Some(child);
            pipes
        };
        let duration = AtomicU64::new(0);
        let diagnostics = thread::scope(|scope| {
            let read_errors = scope.spawn(|| {
                let mut diagnostics = Diagnostics::default();
                let mut reader = BufReader::new(stderr);
                let mut line = Vec::new();
                while let Ok(count) = reader.read_until(b'\n', &mut line) {
                    if count == 0 {
                        break;
                    }
                    let text = String::from_utf8_lossy(&line);
                    if let Some(micros) = duration_micros(&text) {
                        duration.store(micros, Ordering::Relaxed);
                    }
                    diagnostics.record(&text);
                    line.clear();
                }
                diagnostics
            });
            if let (Some(stdout), Some(progress)) = (stdout, progress) {
                let mut previous = None;
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    let Some(elapsed) = line
                        .strip_prefix("out_time_us=")
                        .and_then(|value| value.parse::<u64>().ok())
                    else {
                        continue;
                    };
                    let total = duration.load(Ordering::Relaxed);
                    if total == 0 {
                        continue;
                    }
                    let percent = elapsed.saturating_mul(100).saturating_div(total).min(99);
                    if previous.is_none_or(|last| percent > last) {
                        previous = Some(percent);
                        let _ = progress.send(Progress {
                            phase: "convert",
                            percent: Some(percent),
                        });
                    }
                }
            }
            read_errors.join().unwrap_or_default()
        });
        let status = self
            .child
            .lock()
            .map_err(|_| "无法确认转换结果。")?
            .take()
            .expect("started FFmpeg")
            .wait()
            .map_err(|_| "无法确认转换结果。")?;
        Ok((status, diagnostics))
    }

    fn with_audio<T>(
        &self,
        id: u32,
        operation: impl FnOnce(&mut Audio) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut scratch = self.scratch.try_lock().map_err(|_| BUSY.to_owned())?;
        let audio = scratch
            .as_mut()
            .and_then(|workspace| workspace.audio.as_mut())
            .filter(|audio| audio.id == id)
            .ok_or("转换结果已失效，请重新转换。")?;
        operation(audio)
    }

    pub fn save_name(&self, id: u32) -> Result<(OsString, Format), String> {
        self.with_audio(id, |audio| Ok((audio.filename.clone(), audio.format)))
    }

    pub fn save(
        &self,
        id: u32,
        destination: &Path,
        overwrite: bool,
    ) -> Result<SaveAttempt, String> {
        self.with_audio(id, |audio| {
            let attempt = output::save_file(
                &audio.file,
                audio.size,
                destination,
                audio.format.extension(),
                overwrite,
            )?;
            if matches!(attempt, SaveAttempt::Saved { .. }) {
                audio.saved_file = Some(destination.to_owned());
            }
            Ok(attempt)
        })
    }

    pub fn saved_directory(&self, id: u32) -> Result<PathBuf, String> {
        self.with_audio(id, |audio| {
            let file = audio.saved_file.as_ref().ok_or("请先成功保存音频。")?;
            if !output::verify_file(file, audio.size) {
                return Err("已保存的音频已移动、删除或修改，请重新保存后打开输出文件夹。".into());
            }
            Ok(file.parent().ok_or("无法确定音频的保存目录。")?.to_owned())
        })
    }

    pub fn discard(&self, id: u32) {
        if let Ok(mut slot) = self.scratch.try_lock() {
            if let Some(scratch) = slot.as_mut() {
                if scratch.audio.as_ref().is_some_and(|audio| audio.id == id) {
                    scratch.audio = None;
                }
            }
        }
    }

    pub fn close(&self) {
        self.closing.store(true, Ordering::Release);
        if let Ok(mut running) = self.child.lock() {
            if let Some(child) = running.as_mut() {
                let _ = child.kill();
            }
        }
        if let Ok(mut scratch) = self.scratch.lock() {
            scratch.take();
        }
    }
}
