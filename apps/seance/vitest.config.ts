import { defineConfig } from "vitest/config";

// JSX comes from tsconfig.base.json ("react-jsx"). Each test file starts its own PGlite, so one worker. A build's
// output (.next, including a standalone copy of the app and its tests) is never tested.
export default defineConfig({
  test: { maxWorkers: 1, reporters: ["verbose"], exclude: ["**/node_modules/**", "**/.next/**"] },
});
