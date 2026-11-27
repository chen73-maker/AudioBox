import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import type { Convert, Platform, Progress, SaveLocation } from "../../shared/conversion";

const directoryKey = "audiobox:last-saved-directory";
const staleDirectory = "上次保存目录已失效，请重新选择目录。";

type SaveAttempt =
  | { status: "saved"; directory: string }
  | { status: "targetExists" }
  | { status: "directoryMissing"; directory: string };

function rememberedDirectory(): string {
  try {
    return localStorage.getItem(directoryKey) ?? "";
  } catch {
    return "";
  }
}

function directoryExists(directory: string): Promise<boolean> {
  return invoke("save_directory_exists", { directory });
}

async function ensureDirectory(directory: string): Promise<boolean> {
  if (await directoryExists(directory)) return true;
  const create = await confirm(`保存目录不存在，是否创建？\n\n${directory}`, {
    title: "创建保存目录",
    kind: "warning",
    okLabel: "创建",
    cancelLabel: "取消",
  });
  if (!create) return false;
  await invoke("create_save_directory", { directory });
  return true;
}

const convert: Convert = async (video, format, notify, signal) => {
  if (video.kind !== "path") throw new Error("请选择 MP4 文件。");
  const progress = new Channel<Progress>();
  progress.onmessage = (update) => {
    if (!signal.aborted) notify(update);
  };
  const id = await invoke<number>("convert_audio", { path: video.path, format, progress });
  const slash = Math.max(video.path.lastIndexOf("\\"), video.path.lastIndexOf("/"));
  let restoredDirectory = "";
  return {
    kind: "desktop",
    initialLocation: async (): Promise<SaveLocation> => {
      const previous = rememberedDirectory();
      if (!previous) return { directory: video.path.slice(0, slash + 1) };
      if (await directoryExists(previous).catch(() => false)) {
        restoredDirectory = previous;
        return { directory: previous };
      }
      return { directory: "", notice: staleDirectory };
    },
    chooseDirectory: async (current) => {
      const currentDirectory = current.trim();
      return open({
        title: "选择保存目录",
        defaultPath: currentDirectory && await directoryExists(currentDirectory).catch(() => false)
          ? currentDirectory : undefined,
        multiple: false,
        directory: true,
      });
    },
    output: async (value) => {
      const directory = value.trim().replace(/^"(.*)"$/, "$1");
      if (!directory) throw new Error("请选择保存目录，或输入完整路径。");
      if (directory === restoredDirectory && !await directoryExists(directory)) throw new Error(staleDirectory);
      if (!await ensureDirectory(directory)) return null;
      const destination = await invoke<string | null>("choose_audio_destination", { id, directory });
      if (!destination) return null;
      const write = (overwrite: boolean) => invoke<SaveAttempt>("save_audio", { id, destination, overwrite });
      let result = await write(false);
      if (result.status === "directoryMissing") {
        if (!await ensureDirectory(result.directory)) return null;
        result = await write(false);
      }
      if (result.status === "targetExists") {
        const overwrite = await confirm(`音频文件已存在，是否覆盖？\n\n${destination}`, {
          title: "覆盖音频文件",
          kind: "warning",
          okLabel: "覆盖",
          cancelLabel: "取消",
        });
        if (!overwrite) return null;
        result = await write(true);
      }
      if (result.status !== "saved") throw new Error("保存位置在操作期间已变化，请重新选择。");
      restoredDirectory = result.directory;
      try {
        localStorage.setItem(directoryKey, result.directory);
      } catch {
        return { directory: result.directory, notice: "音频已保存。此设备无法记住保存目录。" };
      }
      return { directory: result.directory };
    },
    openFolder: () => invoke<void>("open_output_folder", { id }),
    dispose: () => { void invoke("discard_audio", { id }).catch(() => {}); },
  };
};

export default {
  kind: "desktop",
  convert,
  openProjectLink: (link) => invoke<void>("open_project_link", { link }),
  choose: () => open({
    title: "选择 MP4 文件",
    filters: [{ name: "MP4", extensions: ["mp4"] }],
    multiple: false,
    directory: false,
  }),
  observeDrop: (highlight, receive) => getCurrentWebview().onDragDropEvent(({ payload }) => {
    highlight(payload.type === "enter" || payload.type === "over");
    if (payload.type === "drop") receive(payload.paths);
  }),
} satisfies Platform;
