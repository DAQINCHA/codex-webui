import { createTaskQueue } from "../lib/task-queue.js";
import { createLibrary } from "../lib/library.js";
import { setImmediate as nextTick } from "node:timers/promises";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPasswordSession, createStoredPassword, isAllowedBrowserRpcMethod, isRequestAuthorized, parseCookieHeader, resolvePublicAsset, storedPasswordSessionSecret, verifyPasswordSession, verifyStoredPassword } from "../lib/server-security.js";

describe("WebUI server security boundary", () => {
  test("allows only the RPC methods used by the browser client", () => {
    for (const method of ["model/list", "permissionProfile/list", "account/logout", "account/rateLimits/read", "thread/list", "thread/read", "thread/archive", "thread/delete", "thread/resume", "thread/turns/list", "host/thread/live", "host/thread/fork", "host/library", "host/queue", "host/skills", "thread/name/set", "thread/start", "thread/compact/start", "turn/start", "turn/steer", "turn/interrupt"]) {
      assert.equal(isAllowedBrowserRpcMethod(method), true);
    }
    for (const method of ["fs/readFile", "fs/writeFile", "fs/remove", "fs/copy", "config/read", "account/read", "skills/list"]) {
      assert.equal(isAllowedBrowserRpcMethod(method), false);
    }
  });

  test("serves regular files under public and never follows symbolic links", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-public-"));
    try {
      writeFileSync(join(root, "style.css"), "body{}\n");
      writeFileSync(join(root, "favicon.svg"), "<svg/>\n");
      writeFileSync(join(root, "i18n.js"), "export {};\n");
      writeFileSync(join(root, "unknown.txt"), "static file\n");
      assert.equal(resolvePublicAsset("/style.css", root), realpathSync(join(root, "style.css")));
      assert.equal(resolvePublicAsset("/favicon.svg", root), realpathSync(join(root, "favicon.svg")));
      assert.equal(resolvePublicAsset("/i18n.js", root), realpathSync(join(root, "i18n.js")));
      assert.equal(resolvePublicAsset("/unknown.txt", root), realpathSync(join(root, "unknown.txt")));
      assert.equal(resolvePublicAsset("/%2e%2e/data/store", root), null);
      assert.equal(resolvePublicAsset("/%ZZ", root), null);

      rmSync(join(root, "style.css"));
      symlinkSync(join(root, "unknown.txt"), join(root, "style.css"));
      assert.equal(resolvePublicAsset("/style.css", root), null);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("requires a shared token for non-loopback clients", () => {
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "localhost:8899", authorization: null, accessToken: null }), true);
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "localhost:8899", authorization: null, accessToken: "correct horse" }), true);
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "localhost:8899", authorization: "Basic Y29kZXg6Y29ycmVjdCBob3JzZQ==", accessToken: "correct horse" }), true);
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "codex.example.com", authorization: null, accessToken: null }), false);
    assert.equal(isRequestAuthorized({ remoteAddress: "198.51.100.20", hostHeader: "codex.example.com", authorization: null, accessToken: null }), false);
    assert.equal(isRequestAuthorized({ remoteAddress: "198.51.100.20", hostHeader: "codex.example.com", authorization: "Basic Zm9vOmJhcg==", accessToken: "correct horse" }), false);
    assert.equal(isRequestAuthorized({ remoteAddress: "198.51.100.20", hostHeader: "codex.example.com", authorization: "Basic Y29kZXg6Y29ycmVjdCBob3JzZQ==", accessToken: "correct horse" }), true);
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "localhost:8899", authorization: null, accessToken: null, origin: "https://evil.example" }), false);
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "localhost:8899", authorization: null, accessToken: null, forwardedFor: "198.51.100.20" }), false);
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "localhost:8899", authorization: "Basic Y29kZXg6Y29ycmVjdCBob3JzZQ==", accessToken: "correct horse", forwardedFor: "198.51.100.20" }), true);
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "localhost:8899", authorization: null, accessToken: "correct horse", allowLoopback: false }), false);
    assert.equal(isRequestAuthorized({ remoteAddress: "127.0.0.1", hostHeader: "localhost:8899", authorization: "Basic Y29kZXg6Y29ycmVjdCBob3JzZQ==", accessToken: "correct horse", allowLoopback: false }), true);
  });

  test("creates signed browser sessions without storing the configured password", () => {
    const session = createPasswordSession("correct horse", { now: 1_700_000_000_000, ttlMs: 60_000 });
    assert.ok(!(session.token).includes("correct horse"));
    assert.equal(session.expiresAt, 1_700_000_060_000);
    assert.equal(verifyPasswordSession(session.token, "correct horse", { now: 1_700_000_030_000 }), true);
    assert.equal(verifyPasswordSession(session.token, "wrong horse", { now: 1_700_000_030_000 }), false);
    assert.equal(verifyPasswordSession(session.token, "correct horse", { now: 1_700_000_060_001 }), false);
    assert.equal(verifyPasswordSession(`${session.token}x`, "correct horse", { now: 1_700_000_030_000 }), false);
  });

  test("hashes managed passwords and derives a stable session secret", () => {
    const credential = createStoredPassword("correct horse battery staple", { salt: "0123456789abcdef" });
    assert.ok(!(JSON.stringify(credential)).includes("correct horse battery staple"));
    assert.equal(verifyStoredPassword("correct horse battery staple", credential), true);
    assert.equal(verifyStoredPassword("wrong horse battery staple", credential), false);
    const secret = storedPasswordSessionSecret(credential);
    assert.equal(secret, storedPasswordSessionSecret(credential));
    assert.notEqual(secret, credential.hash);
    const session = createPasswordSession(secret, { now: 1_700_000_000_000, ttlMs: 60_000 });
    assert.equal(verifyPasswordSession(session.token, secret, { now: 1_700_000_030_000 }), true);
  });

  test("accepts the signed session cookie for same-origin LAN HTTP requests", () => {
    const session = createPasswordSession("correct horse", { now: 1_700_000_000_000, ttlMs: 60_000 });
    const cookie = `other=1; codex_webui_session=${encodeURIComponent(session.token)}; theme=dark`;
    assert.equal(parseCookieHeader(cookie).codex_webui_session, session.token);
    assert.equal(isRequestAuthorized({ remoteAddress: "192.168.2.40", hostHeader: "192.168.2.10:8899", authorization: null, accessToken: "correct horse", cookie, now: 1_700_000_030_000 }), true);
    assert.equal(isRequestAuthorized({ remoteAddress: "192.168.2.40", hostHeader: "192.168.2.10:8899", authorization: null, accessToken: "correct horse", cookie, now: 1_700_000_060_001 }), false);
    assert.equal(isRequestAuthorized({ remoteAddress: "192.168.2.40", hostHeader: "192.168.2.10:8899", authorization: null, accessToken: "correct horse", cookie, origin: "https://evil.example", now: 1_700_000_030_000 }), false);
  });
});

describe("WebUI task policy and history", () => {
  test("Plan overrides a full-access profile, with no execution fallback on rejection", async () => {
    const calls = [];
    const tasks = createTaskQueue({
      approvals:new Map(), workspace:() => tmpdir(), broadcast:() => {},
      request:async (method, params) => {
        calls.push({method, params});
        throw new Error("Plan unsupported");
      }
    });
    const params = {
      threadId:"main", input:[{type:"text", text:"plan"}], permissions:"unrestricted",
      sandboxPolicy:{type:"dangerFullAccess"}, collaborationMode:{mode:"plan",settings:{model:"test"}}
    };
    await assert.rejects(tasks.rpc("turn/start", params), /Plan unsupported/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "turn/start");
    assert.equal(calls[0].params.collaborationMode.mode, "plan");
    assert.equal(calls[0].params.permissions, null);
    assert.equal(calls[0].params.approvalPolicy, "never");
    assert.deepEqual(calls[0].params.sandboxPolicy, {type:"readOnly",networkAccess:false});
  });

  test("queue is isolated, supports cancel and steer, pauses after failure and resumes in order", async () => {
    const calls = [];
    const tasks = createTaskQueue({
      approvals:new Map(), workspace:() => tmpdir(), broadcast:() => {},
      request:async (method, params) => {
        if (method === "thread/resume") return {thread:{status:{type:"idle"}}};
        calls.push([method, params.input[0].text]);
        return {turn:{id:"next"}};
      }
    });
    const threadId = "main";
    const control = (action, id) => tasks.rpc("host/queue", {threadId, action, id, expectedTurnId:"first"});
    tasks.notify("turn/started", {threadId, turn:{id:"first"}});
    for (const text of ["a","b","c","d"]) {
      await tasks.rpc("host/queue", {threadId, action:"add", turn:{input:[{type:"text",text}]}});
    }
    const [a, b] = tasks.snapshot()[0].items;
    await control("pause");
    const input = [{type:"text", text:"长消息".repeat(100)}, {type:"localImage", path:"image.png"}];
    const queue = await tasks.rpc("host/queue", {threadId, action:"add", turn:{input}});
    const last = queue.items.at(-1);
    assert.equal(last.text.length, 160);
    const withdrawn = await control("withdraw", last.id);
    assert.deepEqual(withdrawn.withdrawn, input);
    assert.deepEqual(withdrawn.items, tasks.snapshot()[0].items);
    assert.equal(tasks.snapshot()[0].withdrawn, undefined);
    await assert.rejects(control("withdraw", last.id), /已开始发送或已撤回/);
    assert.deepEqual((await control("cancel", a.id)).withdrawn, [{type:"text", text:"a"}]);
    await control("insert", b.id);
    assert.deepEqual(calls, [["turn/steer","b"]]);
    await control("resume");
    tasks.notify("turn/completed", {threadId:"other", turn:{id:"other",status:"completed"}});
    tasks.notify("turn/completed", {threadId, turn:{id:"first",status:"failed"}});
    await nextTick();
    assert.ok(tasks.snapshot()[0].paused);
    assert.equal(calls.length, 1);
    await control("resume");
    await nextTick();
    assert.deepEqual(calls.at(-1), ["turn/start","c"]);
    tasks.notify("turn/completed", {threadId, turn:{id:"next",status:"completed"}});
    await nextTick();
    assert.deepEqual(calls.at(-1), ["turn/start","d"]);
    assert.equal(tasks.snapshot().length, 0);
  });

  test("compact requests reach Codex and cannot overlap a turn", async () => {
    const calls = [];
    const tasks = createTaskQueue({
      approvals:new Map(), workspace:() => tmpdir(), broadcast:() => {},
      request:async method => { calls.push(method); return {} }
    });
    const threadId = "compact";
    await tasks.rpc("thread/compact/start", {threadId});
    await assert.rejects(tasks.rpc("turn/start", {threadId}), /当前会话/);
    tasks.notify("thread/compacted", {threadId});
    assert.deepEqual(calls, ["thread/compact/start"]);
    assert.deepEqual(tasks.snapshot(), []);
  });

  test("revision forks before the selected turn and refuses an unbounded copy", async () => {
    const calls = [];
    const source = {id:"source",turns:[{id:"first"},{id:"second"}]};
    const library = createLibrary({
      dataDir:join(tmpdir(), "unused-"+process.pid), workspace:() => tmpdir(), broadcast:() => {},
      request:async (method, params) => {
        calls.push({method,params});
        return {thread:method === "thread/read" ? source : {...source,id:"child"}};
      }
    });
    await assert.rejects(library.fork({threadId:"source", turnId:"second", kind:"retry"}), /原会话未修改/);
    assert.deepEqual(calls.map(call => call.method), ["thread/read","thread/fork"]);
    assert.equal(calls[1].params.lastTurnId, "first");
    assert.deepEqual(library.snapshot().branches, []);
  });
});
