import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";
export interface TempHome {
  root: string;
  home: string;
  cleanup(): void;
}

/** A throwaway FORGE_ENV_HOME in key-file mode. Never touches ~/.forge-env. */
export function useTempHome(): TempHome {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "forge-env-test-"));
  const home = path.join(root, "home");
  vi.stubEnv("FORGE_ENV_HOME", home);
  vi.stubEnv("FORGE_ENV_KEY_MODE", "file");
  // Keeps the migration hint away from a real ~/.envault.
  vi.stubEnv("ENVAULT_STORE", path.join(root, "no-envault", "store.json"));
  return {
    root,
    home,
    cleanup() {
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

