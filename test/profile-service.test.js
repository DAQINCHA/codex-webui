import { publicLimits } from "../lib/usage.js";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildAccountIdentity, fetchCodexProfile, profileInitials } from "../lib/profile-service.js";

const temporaryDirectories = [];
afterEach(() => {
  while (temporaryDirectories.length) rmSync(temporaryDirectories.pop() , { recursive: true, force: true });
});

describe("Codex account profile", () => {
  test("uses the same authenticated profile endpoint as Codex Desktop without exposing tokens", async () => {
    const directory = mkdtempSync(join(tmpdir(), "codex-webui-profile-"));
    temporaryDirectories.push(directory);
    const authPath = join(directory, "auth.json");
    const accessToken = "test-access-token-" + "x".repeat(1024);
    writeFileSync(authPath, JSON.stringify({
      tokens: {
        access_token: accessToken,
        account_id: "account-123",
        refresh_token: "must-not-leak",
      },
    }));

    let request;
    let redirect;
    const profile = await fetchCodexProfile({
      authPath,
      fetchImpl: async (input, init) => {
        request = new Request(input, init);
        redirect = init?.redirect;
        return Response.json({
          profile: {
            username: "zimu",
            display_name: "Zimu Yang",
            profile_picture_url: "https://cdn.auth0.com/avatars/test.png",
          },
          stats: {},
          metadata: {},
        });
      },
    });

    assert.equal(request?.url, "https://chatgpt.com/backend-api/wham/profiles/me");
    assert.equal(request?.headers.get("authorization"), "Bearer " + accessToken);
    assert.equal(request?.headers.get("chatgpt-account-id"), "account-123");
    assert.equal(redirect, "error");
    assert.deepEqual(profile, {
      displayName: "Zimu Yang",
      imageUrl: "https://cdn.auth0.com/avatars/test.png",
      username: "zimu",
    });
    assert.ok(!(JSON.stringify(profile)).includes("test-access-token"));
    assert.ok(!(JSON.stringify(profile)).includes("must-not-leak"));
  });

  test("follows the Desktop fallback order for account labels", () => {
    assert.deepEqual(buildAccountIdentity(
      { account: { type: "chatgpt", email: "person@example.com", planType: "plus" }, requiresOpenaiAuth: true },
      { displayName: "Profile Name", imageUrl: "https://cdn.auth0.com/avatars/test.png", username: "profile" },
), {
      type: "chatgpt",
      displayName: "Profile Name",
      imageUrl: "https://cdn.auth0.com/avatars/test.png",
      email: "person@example.com",
      planType: "plus",
      initials: "PN",
    });

    assert.equal(buildAccountIdentity(
      { account: { type: "chatgpt", email: "person@example.com", planType: "plus" }, requiresOpenaiAuth: true },
      null,
).displayName, "person@example.com");
    assert.equal(buildAccountIdentity({ account: { type: "apiKey" }, requiresOpenaiAuth: true }, null).displayName, "API key");
    assert.equal(buildAccountIdentity({ account: null, requiresOpenaiAuth: true }, null).displayName, "Settings");
  });

  test("formats compact initials for account profiles", () => {
    assert.equal(profileInitials("Zimu Yang"), "ZY");
    assert.equal(profileInitials(" Codex "), "CO");
    assert.equal(profileInitials(""), "?");
  });
});

test("quota reports keep only actual numeric windows and discard expired snapshots", () => {
  const primary = {used_percent:30,window_minutes:10080,resets_at:4};
  const limits = publicLimits({limit_id:"codex",primary,credits:{balance:"hidden"}}, 2000);
  assert.deepEqual(limits, {primary:{usedPercent:30,windowDurationMins:10080,resetsAt:4},secondary:null});
  assert.equal(publicLimits({primary}, 4000), null);
  assert.equal(publicLimits({primary,limit_id:"other"}, 1000), null);
  const secondary = {usedPercent:10,windowDurationMins:300,resetsAt:6};
  assert.deepEqual(publicLimits({primary,secondary}, 2000), {...limits,secondary});
});
