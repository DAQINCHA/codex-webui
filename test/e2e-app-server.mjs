// Requires a signed-in local Codex CLI. Run directly with --send-prompt to include a real prompt.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { createServer } from "node:net";
import { existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
let port = 0;
let proc;
const controller = new AbortController();
let seq = 1;
const notifications = [];
const authorization = `Basic ${Buffer.from("codex:integration-access-token").toString("base64")}`;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Could not allocate a test port"));
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function waitFor(check, timeout = 20_000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = async () => {
      try {
        const result = await check();
        if (result !== undefined) return resolve(result);
        if (Date.now() - started > timeout) return reject(new Error("Timed out waiting for condition"));
        setTimeout(tick, 30);
      } catch (error) {
        if (Date.now() - started > timeout) return reject(error);
        setTimeout(tick, 30);
      }
    };
    tick();
  });
}

async function rpc(method, params = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/api/rpc`, {
    method: "POST", headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ id: seq++, method, params }),
  });
  const reply = await response.json();
  if (reply.type !== "rpc/result") throw new Error(reply.error);
  return reply.result;
}

before(async () => {
  port = await freePort();
  proc = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", CODEX_WEBUI_PASSWORD: "", CODEX_WEBUI_ACCESS_TOKEN: "integration-access-token" },
    stdio: "ignore",
  });
  await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { authorization } });
    return (await response.json()).codex ? true : undefined;
  });
  const events = await fetch(`http://127.0.0.1:${port}/api/events`, {
    headers: { authorization, "x-forwarded-for": "192.0.2.1" },
    signal: controller.signal,
  });
  assert.equal(events.status, 200);
  assert.match(events.headers.get("content-type"), /^text\/event-stream/);
  const lines = createInterface({ input: Readable.fromWeb(events.body) });
  lines.on("line", line => {
    if (!line.startsWith("data: ")) return;
    const msg = JSON.parse(line.slice(6));
    if (msg.type === "codex/notification") notifications.push(msg.payload);
  });
  lines.on("error", error => { if (!controller.signal.aborted) throw error; });
}, { timeout: 30_000 });

after(async () => {
  controller.abort();
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = once(proc, "exit");
  proc.kill("SIGTERM");
  const timer = setTimeout(() => proc.kill("SIGKILL"), 7000);
  try { await exited; } finally { clearTimeout(timer); }
});

describe("Codex WebUI app-server bridge", () => {
  test("requires authentication when a reverse proxy forwards requests", async () => {
    const headers = { "x-forwarded-for": "192.0.2.1" };
    for (const path of ["/api/health", "/api/events", "/app.js", "/markdown.js"]) {
      const denied = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
      assert.equal(denied.status, 401);
      assert.match(denied.headers.get("www-authenticate"), /Basic/);
    }
    const allowed = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: { ...headers, authorization },
    });
    assert.equal(allowed.status, 200);
  });

  test("loads models and threads from the real Codex app-server", async () => {
    const [models, threads] = await Promise.all([
      rpc("model/list", { limit: 5 }),
      rpc("thread/list", { limit: 3, sortKey: "recency_at", sortDirection: "desc" }),
    ]);
    assert.ok(models.data.length > 0);
    assert.equal(typeof models.data[0].model, "string");
    assert.ok(threads.data.length > 0);
    assert.equal(typeof threads.data[0].id, "string");
    const live = await rpc("host/thread/live", { threadId: threads.data[0].id });
    assert.equal(typeof live.active, "boolean");
    assert.equal(live.turn === null || live.turn?.status === "inProgress", true);
  });

  test("blocks filesystem and configuration RPC methods from browser clients", async () => {
    const probe = join(ROOT, `.security-rpc-probe-${process.pid}.txt`);
    const writeProbe = join(ROOT, `.security-rpc-write-probe-${process.pid}.txt`);
    writeFileSync(probe, "harmless probe\n");
    try {
      await assert.rejects(rpc("fs/readFile", { path: probe }), /not available|not allowed/i);
      await assert.rejects(rpc("fs/writeFile", { path: writeProbe, dataBase64: Buffer.from("blocked").toString("base64") }), /not available|not allowed/i);
      await assert.rejects(rpc("config/read", {}), /not available|not allowed/i);
      assert.equal(existsSync(writeProbe), false);
    } finally {
      rmSync(probe, { force: true });
      rmSync(writeProbe, { force: true });
    }
  });

  test("does not serve public-directory symbolic links", async () => {
    const target = join(ROOT, `.security-static-target-${process.pid}.txt`);
    const name = `security-static-probe-${process.pid}`;
    const link = join(ROOT, "public", name);
    const regularName = `security-static-regular-${process.pid}`;
    const regular = join(ROOT, "public", regularName);
    writeFileSync(target, "harmless probe\n");
    symlinkSync(target, link);
    writeFileSync(regular, "harmless probe\n");
    try {
      const response = await fetch(`http://127.0.0.1:${port}/${name}`, { headers: { authorization } });
      assert.equal(response.status, 404);
      const regularResponse = await fetch(`http://127.0.0.1:${port}/${regularName}`, { headers: { authorization } });
      assert.equal(regularResponse.status, 200);
    } finally {
      rmSync(link, { force: true });
      rmSync(regular, { force: true });
      rmSync(target, { force: true });
    }
  });

  test("streams a real turn to completion", { timeout: 70_000, skip: !process.argv.includes("--send-prompt") }, async () => {
    const started = await rpc("thread/start", {
      cwd: ROOT,
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
      sessionStartSource: "startup",
    });
    const threadId = started.thread.id;
    const turn = await rpc("turn/start", {
      threadId,
      input: [{ type: "text", text: "Reply with exactly WEBUI_OK and do not use tools." }],
      effort: "low",
      approvalPolicy: "never",
    });
    const turnId = turn.turn.id;
    const completed = await waitFor(() => notifications.find((n) => n.method === "turn/completed" && n.params.threadId === threadId && n.params.turn.id === turnId), 60_000);
    const deltas = notifications.filter((n) => n.method === "item/agentMessage/delta" && n.params.threadId === threadId && n.params.turnId === turnId).map((n) => n.params.delta).join("");
    if (completed.params.turn.status !== "completed") throw new Error(`Real turn failed: ${JSON.stringify({ status: completed.params.turn.status, error: completed.params.turn.error || completed.params.turn.failure || null })}`);
    assert.equal(completed.params.turn.status, "completed");
    assert.ok(deltas.includes("WEBUI_OK"));
  });
});
