import { defineConfig } from "vitest/config";

// JSX comes from tsconfig.base.json ("react-jsx"). Each test file starts its own PGlite, so one worker.
export default defineConfig({
  test: { maxWorkers: 1, reporters: ["verbose"] },
});
