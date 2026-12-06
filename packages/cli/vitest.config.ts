import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // forks: tests use process.chdir, which worker threads do not support
    pool: "forks",
    testTimeout: 20000,
  },
});
