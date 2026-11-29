import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // "@" is the React UI's source folder, as in web/vite.config.ts, so its pages render in tests.
  resolve: { alias: { "@": fileURLToPath(new URL("./web/src", import.meta.url)) } },
  test: { include: ["test/**/*.test.ts"], testTimeout: 20000 },
});
