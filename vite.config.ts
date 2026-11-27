import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const pathFromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ mode }) => ({
  root: pathFromRoot("./web"),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@platform": pathFromRoot(mode === "desktop" ? "./desktop/src/platform.ts" : "./web/src/platform.ts"),
    },
  },
  optimizeDeps: { exclude: ["@ffmpeg/ffmpeg"] },
  server: { fs: { allow: [pathFromRoot("./")] } },
  build: {
    outDir: process.env.AUDIOBOX_UI_OUT ?? (mode === "desktop"
      ? pathFromRoot("./builds/desktop-ui")
      : pathFromRoot("./web/dist")),
    emptyOutDir: true,
    target: ["chrome105", "edge105", "firefox102", "safari16.4"],
  },
}));
