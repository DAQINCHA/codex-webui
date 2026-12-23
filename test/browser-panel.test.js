import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { browserSandboxFor, normalizeBrowserUrl } from "../public/browser-panel.js";

describe("browser panel URLs", () => {
  test("normalizes host-like input to HTTPS", () => {
    assert.deepEqual(normalizeBrowserUrl(" example.com/docs "), {
      url: "https://example.com/docs",
      error: "",
    });
  });

  test("preserves supported HTTP URLs", () => {
    assert.deepEqual(normalizeBrowserUrl("http://127.0.0.1:8899/api/health?panel=1"), {
      url: "http://127.0.0.1:8899/api/health?panel=1",
      error: "",
    });
  });

  test("rejects unsafe schemes and embedded credentials", () => {
    assert.ok((normalizeBrowserUrl("javascript:alert(1)").error).includes("http:// 和 https://"));
    assert.ok((normalizeBrowserUrl("https://user:secret@example.com").error).includes("登录凭据"));
    assert.equal(normalizeBrowserUrl(" ").error, "请输入网址");
  });

  test("enables same-origin website behavior without exposing the WebUI origin", () => {
    const app = "http://127.0.0.1:8899/";
    assert.ok((browserSandboxFor("https://example.com/app", app)).includes("allow-same-origin"));
    assert.ok(!(browserSandboxFor("http://127.0.0.1:8899/api/health", app)).includes("allow-same-origin"));
  });
});
