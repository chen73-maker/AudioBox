import type projectLinks from "./project-links.json";

export type ProjectLink = keyof typeof projectLinks;
export const formats = ["mp3", "wav", "m4a"] as const;
export type Format = (typeof formats)[number];

export type Video =
  | { kind: "file"; name: string; file: File }
  | { kind: "path"; name: string; path: string };

export type Progress = {
  phase: "prepare" | "convert" | "verify";
  percent?: number;
};

export type SaveLocation = { directory: string; notice?: string };
export type SaveResult = SaveLocation | null;

export type ConvertedAudio =
  | { kind: "web"; output: () => Promise<void>; dispose: () => void }
  | {
      kind: "desktop";
      initialLocation: () => Promise<SaveLocation>;
      chooseDirectory: (current: string) => Promise<string | null>;
      output: (directory: string) => Promise<SaveResult>;
      openFolder: () => Promise<void>;
      dispose: () => void;
    };

export type Convert = (
  video: Video,
  format: Format,
  progress: (update: Progress) => void,
  signal: AbortSignal,
) => Promise<ConvertedAudio>;

export type Platform =
  | { kind: "web"; convert: Convert }
  | {
      kind: "desktop";
      convert: Convert;
      choose: () => Promise<string | null>;
      openProjectLink: (link: ProjectLink) => Promise<void>;
      observeDrop: (
        highlight: (active: boolean) => void,
        receive: (paths: string[]) => void,
      ) => Promise<() => void>;
    };

export const noAudioMessage = "该视频没有可提取的音频。";

export function isMp4(name: string): boolean {
  return /\.mp4$/i.test(name);
}

export function audioFilename(name: string, format: Format): string {
  return `${name.slice(0, -4) || "audio"}.${format}`;
}

export function displayError(reason: unknown): string {
  if (reason instanceof Error && reason.message) return reason.message;
  if (typeof reason === "string" && reason) return reason;
  return "操作失败，请重试。";
}
