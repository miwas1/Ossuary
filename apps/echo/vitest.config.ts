import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next.js may set tsconfig's jsx to "preserve"; tests always compile JSX with the automatic runtime.
  esbuild: { jsx: "automatic" },
  test: { maxWorkers: 1, reporters: ["verbose"] },
});
