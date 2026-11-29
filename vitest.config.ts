import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // "@" is the web UI's source root, so tests can render its components (test/web-task.test.ts).
  resolve: { alias: { "@": fileURLToPath(new URL("./web/src", import.meta.url)) } },
  test: { include: ["test/**/*.test.ts"], testTimeout: 20000 },
});
