import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as unknown[][]);
vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    constructor(...args: unknown[]) {
      calls.push(args);
    }
    async setPassword() {}
  },
}));

afterEach(() => {
  calls.length = 0;
  vi.unstubAllEnvs();
});

describe("OS keychain entry (FR-02)", () => {
  it("pins Linux to Secret Service, so a kernel keyring that is lost on reboot is never used", async () => {
    vi.stubEnv("FORGE_ENV_KEYCHAIN_SERVICE", "forge-env-test-mock");
    const { keychainBackend } = await import("../src/core/keyring.js");
    await keychainBackend.save("abc123", "AGE-SECRET-KEY-1MOCK");
    expect(calls).toEqual([["forge-env-test-mock", "store-key-abc123", { linux: { store: "secret-service" } }]]);
  });
});
