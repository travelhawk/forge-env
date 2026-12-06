import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node20",
  platform: "node",
  clean: true,
  sourcemap: false,
  banner: { js: "#!/usr/bin/env node" },
  // Optional native module, loaded lazily (see core/keyring.ts).
  external: ["@napi-rs/keyring"],
});
