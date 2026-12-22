// Requires a running WebUI on localhost.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

const base = "http://127.0.0.1:8899";

describe("review patch HTTP API", () => {
  test("requires POST and validates its JSON payload", async () => {
    const get = await fetch(`${base}/api/review/patch`);
    assert.equal(get.status, 405);

    const invalid = await fetch(`${base}/api/review/patch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(invalid.status, 400);
    assert.partialDeepStrictEqual(await invalid.json(), { error: "Missing review patch parameters" });

    const injected = await fetch(`${base}/api/review/patch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd: "/tmp", diff: "diff --git a/a b/a", action: "reapply" }),
    });
    assert.equal(injected.status, 400);
    assert.match((await injected.json()).error, /client-supplied/i);
  });
});
