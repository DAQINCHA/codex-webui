import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildAccountIdentity,
  createAccountIdentityLoader,
  fetchProfileAvatar,
  isAllowedProfileAvatarUrl,
  isLocalAccountRequest,
  toPublicAccountIdentity,
} from "../lib/profile-service.js";

function deferred() {
  let resolve;
  const promise = new Promise(next => { resolve = next; });
  return { promise, resolve };
}

describe("account profile security", () => {
  test("publishes only same-origin display fields", () => {
    const identity = {
      type: "chatgpt",
      displayName: "Profile Name",
      imageUrl: "https://cdn.auth0.com/avatars/pn.png",
      email: "private@example.com",
      planType: "plus",
      initials: "PN",
    };
    const result = toPublicAccountIdentity(identity);
    assert.deepEqual(result, {
      type: "chatgpt",
      displayName: "Profile Name",
      avatarUrl: "/api/account/avatar",
      planType: "plus",
      initials: "PN",
    });
    assert.ok(!(JSON.stringify(result)).includes("private@example.com"));
    assert.ok(!(JSON.stringify(result)).includes("cdn.auth0.com"));
    assert.deepEqual(toPublicAccountIdentity(identity, { remote: true }), {
      type: "chatgpt", remote: true, avatarUrl: "/api/account/avatar", planType: "plus",
    });
    assert.equal(toPublicAccountIdentity({ ...identity, imageUrl: null }, { remote: true }).avatarUrl, null);
    assert.equal(toPublicAccountIdentity({
      type: "chatgpt",
      displayName: "private@example.com",
      imageUrl: null,
      email: "private@example.com",
      planType: "plus",
      initials: "PR",
    }).displayName, "Profile");
  });

  test("recognizes direct localhost requests for private account details", () => {
    assert.equal(isLocalAccountRequest("127.0.0.1", "127.0.0.1", "same-origin"), true);
    assert.equal(isLocalAccountRequest("::1", "localhost", "none"), true);
    assert.equal(isLocalAccountRequest("::ffff:127.0.0.1", "127.0.0.1"), true);
    assert.equal(isLocalAccountRequest("198.51.100.20", "127.0.0.1", "same-origin"), false);
    assert.equal(isLocalAccountRequest("127.0.0.1", "codex.example.com", "same-origin"), false);
    assert.equal(isLocalAccountRequest("127.0.0.1", "127.0.0.1", "cross-site"), false);
  });

  test("bounds public account strings from upstream data", () => {
    const displayName = "A".repeat(500);
    const result = buildAccountIdentity(
      { account: { type: "chatgpt", email: `${"b".repeat(400)}@example.com`, planType: "p".repeat(100) } },
      { displayName, imageUrl: null, username: null },
);
    assert.equal(result.displayName.length, 160);
    assert.equal(result.email.length, 320);
    assert.equal(result.planType.length, 64);
  });

  test("accepts only known public avatar hosts", () => {
    assert.equal(isAllowedProfileAvatarUrl("https://cdn.auth0.com/avatars/pn.png"), true);
    assert.equal(isAllowedProfileAvatarUrl("https://files.oaiusercontent.com/file-avatar.png"), true);
    assert.equal(isAllowedProfileAvatarUrl("https://evil.example/avatar.png"), false);
    assert.equal(isAllowedProfileAvatarUrl("http://cdn.auth0.com/avatar.png"), false);
    assert.equal(isAllowedProfileAvatarUrl("https://cdn.auth0.com.evil.example/avatar.png"), false);
  });

  test("proxies avatars without redirects and rejects non-image content", async () => {
    let init;
    const avatar = await fetchProfileAvatar("https://cdn.auth0.com/avatars/pn.png", async (_input, options) => {
      init = options;
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png", "content-length": "4" } });
    });
    assert.equal(init?.redirect, "error");
    assert.equal(avatar.contentType, "image/png");
    assert.deepEqual([...avatar.body], [137, 80, 78, 71]);

    await assert.rejects(fetchProfileAvatar("https://evil.example/avatar.png", fetch), /Avatar URL is not allowed/);
    await assert.rejects(fetchProfileAvatar("https://cdn.auth0.com/avatar.txt", async () => new Response("hello", { headers: { "content-type": "text/plain" } })), /Unsupported avatar content type/);
  });

  test("does not let stale account loads replace the current cache", async () => {
    const first = deferred();
    const second = deferred();
    let calls = 0;
    const loader = createAccountIdentityLoader(async () => (++calls === 1 ? first.promise : second.promise), 60_000);

    const oldRequest = loader.get();
    loader.invalidate();
    const currentRequest = loader.get();
    second.resolve({ displayName: "Current" });
    assert.deepEqual(await currentRequest, { displayName: "Current" });
    first.resolve({ displayName: "Old" });
    assert.deepEqual(await oldRequest, { displayName: "Old" });
    assert.deepEqual(await loader.get(), { displayName: "Current" });
  });
});
