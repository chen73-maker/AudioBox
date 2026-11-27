import type { Convert, Format, Platform } from "../../shared/conversion";
import { audioFilename, noAudioMessage } from "../../shared/conversion";

const MiB = 1024 * 1024;
const maxInputBytes = 512 * MiB;
const maxWavBytes = 384 * MiB;

const encoders: Record<Format, { encoding: string[]; mime: string }> = {
  mp3: { encoding: ["-c:a", "libmp3lame", "-q:a", "2"], mime: "audio/mpeg" },
  wav: { encoding: ["-c:a", "pcm_s16le", "-rf64", "auto"], mime: "audio/wav" },
  m4a: { encoding: ["-c:a", "aac", "-b:a", "192k"], mime: "audio/mp4" },
};

type Probe = {
  error?: unknown;
  streams?: { duration?: string; sample_rate?: string; channels?: number }[];
  format?: { duration?: string };
};

const convert: Convert = async (video, format, notify, signal) => {
  if (video.kind !== "file") throw new Error("请选择 MP4 文件。");
  if (typeof WebAssembly === "undefined" || typeof Worker === "undefined" || location.protocol === "file:") {
    throw new Error("此浏览器无法运行本地转换。请用新版 Chrome、Edge、Firefox 或 Safari 打开 HTTP 或 HTTPS 网页。");
  }
  if (video.file.size > maxInputBytes) {
    throw new Error("文件超过网页版 512 MB 上限，请使用 Windows 版转换。");
  }
  try {
    if (!(await video.file.slice(0, 16).arrayBuffer()).byteLength) throw new Error();
  } catch {
    throw new Error("无法读取该视频，文件可能已移动、受保护或内容为空。");
  }
  const [{ FFmpeg, FFFSType }, { default: coreURL }, { default: wasmURL }] = await Promise.all([
    import("@ffmpeg/ffmpeg"),
    import("@ffmpeg/core?url"),
    import("@ffmpeg/core/wasm?url"),
  ]).catch(() => {
    throw new Error("无法加载转换组件，请检查网页连接后重试。");
  });
  signal.throwIfAborted();

  const ffmpeg = new FFmpeg();
  let phase: "loading" | "probe" | "convert" = "loading";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let memoryError = false;
  const stop = () => ffmpeg.terminate();
  const armWatchdog = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, 120_000);
  };
  ffmpeg.on("log", ({ message }) => {
    memoryError ||= /out of memory|memory access out of bounds|cannot enlarge memory|cannot allocate memory|allocation failed|oom/i.test(message);
  });
  signal.addEventListener("abort", stop, { once: true });
  armWatchdog();

  try {
    await ffmpeg.load({
      coreURL: new URL(coreURL, location.href).href,
      wasmURL: new URL(wasmURL, location.href).href,
    });
    phase = "probe";
    armWatchdog();
    await ffmpeg.createDir("/source");
    const mounted = await ffmpeg.mount(FFFSType.WORKERFS, {
      blobs: [{ name: "input.mp4", data: video.file }],
    }, "/source");
    if (!mounted) throw new Error("此浏览器无法读取本地视频，请更新浏览器后重试。");

    const input = ["-protocol_whitelist", "file", "-f", "mov"];
    const source = "/source/input.mp4";
    const probeFile = "/probe.json";
    await ffmpeg.ffprobe([
      "-v", "error", ...input, "-select_streams", "a:0",
      "-show_entries", "stream=duration,sample_rate,channels:format=duration",
      "-show_error", "-of", "json", "-o", probeFile, source,
    ]);
    if (memoryError) throw new RangeError();
    // The single-threaded core can return -1 after writing a valid ffprobe report.
    const report = await ffmpeg.readFile(probeFile, "utf8").catch(() => "");
    const probe: Probe = report ? JSON.parse(String(report)) : {};
    if (probe.error || !probe.format || !probe.streams) {
      throw new Error("无法解析 MP4 文件，文件可能已损坏或格式不正确。");
    }
    const audio = probe.streams?.[0];
    if (!audio) throw new Error(noAudioMessage);
    const duration = Number(audio.duration) || Number(probe.format?.duration);
    const durationKnown = Number.isFinite(duration) && duration > 0;
    if (format === "wav" && durationKnown
      && duration * (Number(audio.sample_rate) || 48_000) * (audio.channels || 2) * 2 > maxWavBytes) {
      throw new Error("预计 WAV 文件超过网页版 384 MB 上限，请使用 Windows 版转换。");
    }

    phase = "convert";
    armWatchdog();
    let lastPercent = -1;
    notify({ phase: "convert", percent: durationKnown ? 0 : undefined });
    ffmpeg.on("progress", ({ time }) => {
      armWatchdog();
      if (!durationKnown || !Number.isFinite(time)) return;
      const percent = Math.max(0, Math.min(99, Math.floor(time / (duration * 10_000))));
      if (percent > lastPercent) {
        lastPercent = percent;
        notify({ phase: "convert", percent });
      }
    });
    const output = `/audio.${format}`;
    const { encoding, mime } = encoders[format];
    const conversionStatus = await ffmpeg.exec([
      "-v", "error", "-xerror", ...input, "-i", source, "-map", "0:a:0", "-vn", "-sn", "-dn",
      "-map_metadata", "-1", "-map_chapters", "-1", "-abort_on", "empty_output+empty_output_stream",
      ...encoding, output,
    ]);
    if (conversionStatus !== 0 && memoryError) throw new RangeError();
    if (conversionStatus !== 0) throw new Error("转换失败，音轨可能为空、已损坏或使用了不支持的编码。");
    armWatchdog();
    const bytes = await ffmpeg.readFile(output);
    if (typeof bytes === "string" || !bytes.byteLength || !(bytes.buffer instanceof ArrayBuffer)) {
      throw new Error("转换没有生成可下载的音频。");
    }
    const blob = new Blob([new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)], { type: mime });
    const url = URL.createObjectURL(blob);
    return {
      kind: "web",
      output: async () => {
        const link = document.createElement("a");
        link.href = url;
        link.download = audioFilename(video.name, format);
        document.body.append(link);
        link.click();
        link.remove();
      },
      dispose: () => URL.revokeObjectURL(url),
    };
  } catch (reason) {
    if (signal.aborted) throw signal.reason;
    const detail = reason instanceof Error ? reason.message : String(reason);
    if (memoryError || reason instanceof RangeError || /out of bounds|out of memory|allocation failed/i.test(detail)) {
      throw new Error("浏览器内存不足，无法完成转换。请关闭其他标签页或使用 Windows 版。");
    }
    if (timedOut) {
      throw new Error(phase === "loading" ? "加载转换组件超时，请检查网页连接后重试。" : "视频处理超时，请尝试较小的文件或使用 Windows 版。");
    }
    if (phase === "loading") {
      throw new Error("无法启动本地转换组件，请更新浏览器或重新加载网页。");
    }
    if (reason instanceof Error && /[\u3400-\u9fff]/.test(reason.message)) throw reason;
    throw new Error("无法读取或转换该视频，请确认文件完整并重试。");
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
    stop();
  }
};

export default { kind: "web", convert } satisfies Platform;
