import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The UI is built into dist/ui and served read-only by `tinyfab serve`. Nothing loads from a CDN.
// `npm run dev:ui` proxies /api to a running tinyfab (TINYFAB_URL, default http://127.0.0.1:4317).
export default defineConfig({
  root: here("."),
  base: "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": here("./src"),
      // The current floor drawing, shared with the classic UI until task 28 replaces it.
      "@classic/floor": here("../ui/floor.js"),
    },
  },
  build: {
    outDir: here("../dist/ui"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 800,
  },
  server: {
    proxy: { "/api": { target: process.env.TINYFAB_URL ?? "http://127.0.0.1:4317", changeOrigin: true } },
  },
});
