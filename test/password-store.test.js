import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createStoredPassword } from "../lib/server-security.js";
import { loadStoredPassword, passwordStorePath, saveStoredPassword } from "../lib/password-store.js";

describe("managed LAN password store", () => {
  test("resolves the configured location", () => {
    assert.equal(passwordStorePath({ CODEX_WEBUI_AUTH_STORE: "./custom-auth.json" }), join(process.cwd(), "custom-auth.json"));
    assert.equal(passwordStorePath({ CODEX_HOME: "/tmp/codex-home" }), "/tmp/codex-home/codex-webui-auth.json");
  });

  test("writes only the credential hash with private permissions and never overwrites", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-password-store-"));
    const path = join(root, "nested", "auth.json");
    const password = "correct horse battery staple";
    const credential = createStoredPassword(password, { salt: "0123456789abcdef" });
    try {
      saveStoredPassword(path, credential);
      const raw = readFileSync(path, "utf8");
      assert.ok(!raw.includes(password));
      assert.deepEqual(loadStoredPassword(path), credential);
      assert.equal(statSync(path).mode & 0o777, 0o600);
      assert.throws(() => saveStoredPassword(path, credential));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects malformed credential files", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-password-store-invalid-"));
    const path = join(root, "auth.json");
    try {
      writeFileSync(path, '{"version":1,"algorithm":"scrypt"}\n');
      assert.throws(() => loadStoredPassword(path), /Invalid Codex WebUI password store/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
