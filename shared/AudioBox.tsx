import { useCallback, useEffect, useRef, useState } from "react";
import { ProjectMenu } from "./ProjectMenu";
import { displayError, formats, isMp4 } from "./conversion";
import type { ConvertedAudio, Format, Platform, Progress, Video } from "./conversion";

type Status =
  | { kind: "idle" }
  | { kind: "busy"; progress: Progress }
  | { kind: "done"; saved?: boolean; error?: string }
  | { kind: "error"; message: string };

function localPath(path: string): Video {
  return { kind: "path", name: path.split(/[\\/]/).at(-1) ?? "", path };
}

export function AudioBox({ platform }: { platform: Platform }) {
  const [video, setVideo] = useState<Video | null>(null);
  const [format, setFormat] = useState<Format>("mp3");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [over, setOver] = useState(false);
  const [saving, setSaving] = useState(false);
  const [directory, setDirectory] = useState("");
  const [directoryNotice, setDirectoryNotice] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const operation = useRef<AbortController | null>(null);
  const output = useRef<ConvertedAudio | null>(null);
  const dialogOpen = useRef(false);
  const dragDepth = useRef(0);

  const clearOutput = useCallback(() => {
    output.current?.dispose();
    output.current = null;
  }, []);

  const pick = useCallback((files: Video[]) => {
    if (operation.current || dialogOpen.current) return;
    clearOutput();
    setVideo(null);
    if (files.length !== 1) {
      setStatus({ kind: "error", message: "请一次选择一个 MP4 文件。" });
      return;
    }
    const candidate = files[0];
    if (!isMp4(candidate.name)) {
      setStatus({ kind: "error", message: "请选择扩展名为 .mp4 的文件。" });
      return;
    }
    setVideo(candidate);
    setStatus({ kind: "idle" });
  }, [clearOutput]);

  useEffect(() => () => {
    operation.current?.abort();
    clearOutput();
  }, [clearOutput]);

  useEffect(() => {
    if (platform.kind !== "desktop") return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void platform.observeDrop(
      (active) => setOver(active && !operation.current && !dialogOpen.current),
      (paths) => pick(paths.map(localPath)),
    ).then((unsubscribe) => {
      if (disposed) unsubscribe();
      else stop = unsubscribe;
    }).catch(() => {
      if (!disposed) setStatus({ kind: "error", message: "拖放暂不可用，请点击选择文件。" });
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [pick, platform]);

  function pickBrowserFiles(files: FileList | null) {
    if (files?.length) {
      pick(Array.from(files, (file) => ({ kind: "file", name: file.name, file })));
    }
  }

  async function choose() {
    if (operation.current || dialogOpen.current) return;
    if (platform.kind === "web") {
      fileInput.current?.click();
      return;
    }
    dialogOpen.current = true;
    try {
      const path = await platform.choose();
      dialogOpen.current = false;
      if (path) pick([localPath(path)]);
    } catch (reason) {
      const message = displayError(reason);
      setStatus(output.current ? { kind: "done", error: message } : { kind: "error", message });
    } finally {
      dialogOpen.current = false;
    }
  }

  async function run() {
    if (!video || operation.current || dialogOpen.current) return;
    const ready = output.current;
    if (ready) {
      dialogOpen.current = true;
      setSaving(true);
      try {
        if (ready.kind === "web") {
          await ready.output();
          setStatus({ kind: "done" });
        } else {
          const saved = await ready.output(directory);
          if (saved) {
            setDirectory(saved.directory);
            setDirectoryNotice(saved.notice ?? "");
            setStatus({ kind: "done", saved: true });
          }
        }
      } catch (reason) {
        setStatus({ kind: "done", error: displayError(reason) });
      } finally {
        dialogOpen.current = false;
        setSaving(false);
      }
      return;
    }
    const controller = new AbortController();
    operation.current = controller;
    setOver(false);
    setStatus({ kind: "busy", progress: { phase: "prepare" } });
    try {
      const result = await platform.convert(video, format, (progress) => {
        if (!controller.signal.aborted) setStatus({ kind: "busy", progress });
      }, controller.signal);
      const location = result.kind === "desktop" ? await result.initialLocation() : null;
      if (controller.signal.aborted) result.dispose();
      else {
        output.current = result;
        setDirectory(location?.directory ?? "");
        setDirectoryNotice(location?.notice ?? "");
        setStatus({ kind: "done" });
      }
    } catch (reason) {
      if (!controller.signal.aborted) setStatus({ kind: "error", message: displayError(reason) });
    } finally {
      operation.current = null;
    }
  }

  async function chooseDirectory() {
    const ready = output.current;
    if (ready?.kind !== "desktop" || dialogOpen.current) return;
    dialogOpen.current = true;
    setSaving(true);
    try {
      const selected = await ready.chooseDirectory(directory);
      if (selected) {
        setDirectory(selected);
        setDirectoryNotice("");
        setStatus((current) => current.kind === "done" ? { ...current, error: undefined } : current);
      }
    } catch (reason) {
      setStatus((current) => current.kind === "done" ? { ...current, error: displayError(reason) } : current);
    } finally {
      dialogOpen.current = false;
      setSaving(false);
    }
  }

  async function openFolder() {
    const ready = output.current;
    if (ready?.kind !== "desktop" || dialogOpen.current) return;
    dialogOpen.current = true;
    try {
      await ready.openFolder();
    } catch (reason) {
      setStatus((current) => current.kind === "done" ? { ...current, error: displayError(reason) } : current);
    } finally {
      dialogOpen.current = false;
    }
  }

  const disabled = status.kind === "busy" || saving;
  const progressLabels = { prepare: "正在读取视频…", convert: "正在转换…", verify: "正在检查音频…" };
  const busyText = status.kind === "busy" ? progressLabels[status.progress.phase] : "";
  const doneAction = platform.kind === "web" ? "下载音频" : "保存音频";

  return (
    <main
      className={platform.kind === "desktop" ? "screen screen-desktop" : "screen"}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => event.preventDefault()}
    >
      <ProjectMenu platform={platform} />
      <div className="converter">
        <header className="brand">
          <div className="brand-mark" aria-hidden="true">
            <i /><i /><i /><i /><i />
          </div>
          <h1>AudioBox <span>音匣</span></h1>
          <p>轻松提取视频中的音频</p>
        </header>

        <section className="card" aria-label="音频转换">
          {platform.kind === "web" && (
            <input
              ref={fileInput}
              type="file"
              accept=".mp4,video/mp4"
              aria-label="选择 MP4 文件"
              hidden
              onChange={(event) => {
                pickBrowserFiles(event.target.files);
                event.target.value = "";
              }}
            />
          )}
          <button
            type="button"
            className={`dropzone${over ? " is-over" : ""}${video ? " has-file" : ""}`}
            disabled={disabled}
            onClick={() => void choose()}
            onDragEnter={(event) => {
              if (platform.kind !== "web" || disabled || !event.dataTransfer.types.includes("Files")) return;
              dragDepth.current++;
              setOver(true);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              if (platform.kind === "web" && !disabled) event.dataTransfer.dropEffect = "copy";
            }}
            onDragLeave={() => {
              dragDepth.current = Math.max(0, dragDepth.current - 1);
              if (dragDepth.current === 0) setOver(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              dragDepth.current = 0;
              setOver(false);
              if (platform.kind === "web" && !disabled) pickBrowserFiles(event.dataTransfer.files);
            }}
          >
            <span className="file-icon" aria-hidden="true" />
            <span className="drop-label" title={video?.name}>{video?.name ?? "拖入 MP4 文件或点击选择"}</span>
          </button>

          <fieldset className="formats" aria-label="音频格式" disabled={disabled}>
            {formats.map((item) => (
              <label key={item} className="format">
                <input
                  type="radio"
                  name="audio-format"
                  value={item}
                  checked={format === item}
                  onChange={() => {
                    clearOutput();
                    setFormat(item);
                    if (video) setStatus({ kind: "idle" });
                  }}
                />
                <span>{item.toUpperCase()}</span>
              </label>
            ))}
          </fieldset>

          {platform.kind === "desktop" && status.kind === "done" && (
            <div className="save-location">
              <label htmlFor="save-directory">保存目录</label>
              <div className="save-location-controls">
                <input
                  id="save-directory"
                  type="text"
                  value={directory}
                  title={directory || undefined}
                  placeholder="选择文件夹或输入完整路径"
                  spellCheck={false}
                  disabled={disabled}
                  onChange={(event) => {
                    setDirectory(event.target.value);
                    setDirectoryNotice("");
                    setStatus((current) => current.kind === "done" ? { ...current, error: undefined } : current);
                  }}
                />
                <button type="button" className="secondary" disabled={disabled} onClick={() => void chooseDirectory()}>
                  浏览
                </button>
              </div>
              {directoryNotice && <p className="directory-notice" role="status">{directoryNotice}</p>}
            </div>
          )}

          <div className="status" aria-live="polite">
            {status.kind === "busy" && (
              <>
                <div className="progress-label">
                  <span>{busyText}</span>
                  {status.progress.percent !== undefined && <span aria-hidden="true">{status.progress.percent}%</span>}
                </div>
                <progress max={100} value={status.progress.percent} aria-label={busyText} />
              </>
            )}
            {status.kind === "done" && (
              <div className="done-row">
                <div className="done-text"><i aria-hidden="true" />{status.saved ? "音频已保存" : "转换完成"}</div>
                {status.saved && platform.kind === "desktop" && (
                  <button type="button" className="open-folder" disabled={disabled} onClick={() => void openFolder()}>
                    打开输出文件夹
                  </button>
                )}
              </div>
            )}
            {(status.kind === "error" || (status.kind === "done" && status.error)) && (
              <div className="error-text" role="alert">{status.kind === "error" ? status.message : status.error}</div>
            )}
          </div>

          <button
            type="button"
            className="primary"
            disabled={disabled || !video}
            onClick={() => void run()}
          >
            {saving ? "正在处理…" : status.kind === "done" ? doneAction : "开始转换"}
          </button>
        </section>
      </div>
    </main>
  );
}
