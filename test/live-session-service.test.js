import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LiveSessionStore, parseRollout } from "../lib/live-session-service.js";

const line = (type, payload, timestamp = "2026-08-11T06:26:25.000Z") => JSON.stringify({ timestamp, type, payload }) + "\n";

describe("Desktop-style live session reader", () => {
  test("keeps assistant images and merges a generation with its saved path", () => {
    const image = {type:"output_image", image_url:"/tmp/render.png"};
    const state = parseRollout(
      line("event_msg", {type:"task_started", turn_id:"turn-1"}) +
      line("response_item", {type:"image_generation_call", id:"ig", result:"iVBORw0KGgo="}) +
      line("event_msg", {type:"item_completed", turn_id:"turn-1", item:{type:"ImageGeneration", id:"ig", saved_path:"/tmp/gen.png"}}) +
      line("response_item", {type:"message", id:"answer", role:"assistant", content:[image]})
    );
    assert.equal(state.turn.items.length, 2);
    assert.partialDeepStrictEqual(state.turn.items[0], {type:"imageGeneration", savedPath:"/tmp/gen.png", result:"iVBORw0KGgo="});
    assert.deepEqual(state.turn.items[1].content, [image]);
  });

  test("evicts the least recently used thread path and clears stale paths", () => {
    const store = new LiveSessionStore();
    for (let i = 0; i < 256; i++) store.rememberThread({ id: String(i), path: `session-${i}` });
    assert.equal(store.pathFor("0"), "session-0");
    store.rememberThread({ id: "256", path: "session-256" });
    assert.equal(store.pathFor("1"), undefined);
    assert.equal(store.pathFor("0"), "session-0");
    store.forgetThread("0");
    assert.equal(store.pathFor("0"), undefined);
    store.clear();
    assert.equal(store.pathFor("256"), undefined);
  });

  test("reconstructs an active CLI command and its available output", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-1", started_at: 10 }),
      line("event_msg", { type: "user_message", message: "Start the task." }),
      line("response_item", { type: "message", id: "msg-1", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Running now." }] }),
      line("response_item", { type: "custom_tool_call", id: "tool-1", call_id: "call-1", name: "exec", input: 'const r = await tools.exec_command({cmd:"for i in 1 2; do echo $i; done",workdir:"/tmp"}); text(r);' }),
      line("response_item", { type: "custom_tool_call_output", call_id: "call-1", output: "Script running with cell ID 5\nWall time 11.1 seconds\nOutput:\n1\n" }),
      line("event_msg", { type: "user_message", message: "Also check the stylesheet." }),
      line("event_msg", {
        type: "patch_apply_end",
        call_id: "exec-1",
        turn_id: "turn-1",
        stdout: "Success. Updated the following files:\nM /tmp/app.css\n",
        stderr: "",
        success: true,
        status: "completed",
        changes: {
          "/tmp/app.css": { type: "update", unified_diff: "@@ -1 +1 @@\n-old\n+new\n", move_path: null },
          "/tmp/new.ts": { type: "add", content: "export const ready = true;\n" },
        },
      }),
    ].join("");
    const state = parseRollout(input);
    assert.equal(state.active, true);
    assert.equal(state.turn.status, "inProgress");
    assert.partialDeepStrictEqual(state.turn.items.find((item) => item.type === "agentMessage"), { text: "Running now.", phase: "commentary" });
    assert.partialDeepStrictEqual(state.turn.items.find((item) => item.type === "commandExecution"), { command: "for i in 1 2; do echo $i; done", status: "inProgress", aggregatedOutput: "1\n" });
    assert.deepEqual(state.turn.items.filter((item) => item.type === "userMessage").map(({content}) => ({content})), [{ content: [{ type: "text", text: "Also check the stylesheet." }] }]);
    assert.partialDeepStrictEqual(state.turn.items.find((item) => item.type === "fileChange"), {
      status: "completed",
      changes: [{
        path: "/tmp/app.css",
        kind: { type: "update", move_path: null },
        diff: "@@ -1 +1 @@\n-old\n+new\n",
      }, {
        path: "/tmp/new.ts",
        kind: { type: "add", move_path: null },
        diff: "@@ -0,0 +1,1 @@\n+export const ready = true;\n",
      }],
    });
  });

  test("increments without rereading history and stops exposing a completed turn", () => {
    const directory = mkdtempSync(join(tmpdir(), "codex-live-session-"));
    const path = join(directory, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      writeFileSync(path, line("event_msg", { type: "task_started", turn_id: "turn-2", started_at: 20 }) + line("response_item", { type: "custom_tool_call", id: "tool-2", call_id: "call-2", name: "exec", input: 'const r=await tools.exec_command({cmd:"node --test"}); text(r);' }));
      assert.partialDeepStrictEqual(store.read(path).turn.items[0], { command: "node --test", status: "inProgress" });
      appendFileSync(path, line("response_item", { type: "custom_tool_call_output", call_id: "call-2", output: [{ type: "input_text", text: "Script completed\nWall time 1.0 seconds\nOutput:\n" }, { type: "input_text", text: '{"exit_code":0,"output":"2 pass\\n"}' }] }));
      assert.partialDeepStrictEqual(store.read(path).turn.items[0], { status: "completed", aggregatedOutput: "2 pass\n", exitCode: 0 });
      appendFileSync(path, line("event_msg", { type: "task_complete", turn_id: "turn-2", completed_at: 22 }));
      assert.partialDeepStrictEqual(store.read(path), { active: false, turn: null });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  test("stops exposing an interrupted turn", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-aborted", started_at: 40 }),
      line("response_item", { type: "custom_tool_call", id: "tool-aborted", call_id: "call-aborted", name: "exec", input: 'const r=await tools.exec_command({cmd:"sleep 60"}); text(r);' }),
      line("event_msg", { type: "turn_aborted", turn_id: "turn-aborted", reason: "interrupted", completed_at: 42 }),
    ].join("");
    const state = parseRollout(input);
    assert.equal(state.active, false);
    assert.partialDeepStrictEqual(state.turn, { id: "turn-aborted", status: "interrupted", completedAt: 42 });
    assert.partialDeepStrictEqual(state.turn.items[0], { status: "interrupted" });

    const directory = mkdtempSync(join(tmpdir(), "codex-live-session-"));
    const path = join(directory, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      writeFileSync(path, input);
      assert.partialDeepStrictEqual(store.read(path), { active: false, turn: null });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  test("appends CLI steering and file edits once during incremental reads", () => {
    const directory = mkdtempSync(join(tmpdir(), "codex-live-session-"));
    const path = join(directory, "rollout.jsonl");
    const store = new LiveSessionStore();
    try {
      writeFileSync(path,
        line("event_msg", { type: "task_started", turn_id: "turn-3", started_at: 30 })
        + line("event_msg", { type: "user_message", message: "Initial prompt" }),
);
      assert.equal(store.read(path).turn.items.length, 0);

      appendFileSync(path,
        line("event_msg", { type: "user_message", message: "Steer the active task" }, "2026-08-11T06:26:26.000Z")
        + line("event_msg", {
          type: "patch_apply_end",
          turn_id: "turn-3",
          success: true,
          status: "completed",
          changes: { "/tmp/live.ts": { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b\n", move_path: null } },
        }, "2026-08-11T06:26:27.000Z"),
);
      const updated = store.read(path).turn;
      assert.equal(updated.items.length, 2);
      assert.partialDeepStrictEqual(updated.items[0], {
        id: "host-user-turn-3-2",
        type: "userMessage",
        content: [{ type: "text", text: "Steer the active task" }],
      });
      assert.partialDeepStrictEqual(updated.items[1], {
        id: "host-patch-turn-3-1",
        type: "fileChange",
        changes: [{ path: "/tmp/live.ts", diff: "@@ -1 +1 @@\n-a\n+b\n" }],
      });
      assert.equal(store.read(path).turn.items.length, 2);
      const message = Buffer.from(line("response_item", {
        type: "message", id: "msg-3", role: "assistant", content: "中文".repeat(50000),
      }));
      const split = message.indexOf("中") + 1;
      appendFileSync(path, message.subarray(0, split));
      assert.equal(store.read(path).turn.items.length, 2);
      appendFileSync(path, message.subarray(split));
      const latest = store.read(path);
      assert.equal(latest.turn.items.at(-1).text, "中文".repeat(50000));
      store.clear();
      assert.deepEqual(store.read(path), latest);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  test("replays completed user items with the app-server IDs and preserves repeated steers", () => {
    const userItem = (id, text, turnId = "turn-live") =>
      line("event_msg", {
        type: "item_completed",
        turn_id: turnId,
        item: { type: "UserMessage", id, content: [{ type: "text", text }] },
      });
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-live" }),
      line("event_msg", { type: "user_message", message: "Opening prompt" }),
      userItem("opening-item", "Opening prompt"),
      line("response_item", { type: "message", role: "assistant", id: "commentary-item", phase: "commentary", content: [{ type: "output_text", text: "Working." }] }),
      userItem("other-turn-item", "Wrong turn", "older-turn"),
      userItem("steer-item-one", "Continue"),
      userItem("steer-item-one", "Continue"),
      line("event_msg", { type: "user_message", message: "Continue" }),
      userItem("steer-item-two", "Continue"),
    ].join("");
    const { turn } = parseRollout(input);
    assert.deepEqual(turn.items.map((item) => item.id), [
      "opening-item", "commentary-item", "steer-item-one", "steer-item-two",
    ]);
    assert.partialDeepStrictEqual(turn.items[2], {
      type: "userMessage", content: [{ type: "text", text: "Continue" }], status: "completed",
    });
  });

  test("stops exposing an interrupted turn when the abort omits its turn id", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-aborted-no-id", started_at: 50 }),
      line("response_item", { type: "custom_tool_call", id: "tool-aborted-no-id", call_id: "call-aborted-no-id", name: "exec", input: 'const r=await tools.exec_command({cmd:"sleep 60"}); text(r);' }),
      line("event_msg", { type: "turn_aborted", reason: "interrupted", completed_at: 52 }),
    ].join("");
    const state = parseRollout(input);
    assert.equal(state.active, false);
    assert.partialDeepStrictEqual(state.turn, { id: "turn-aborted-no-id", status: "interrupted", completedAt: 52 });
    assert.partialDeepStrictEqual(state.turn.items[0], { status: "interrupted" });
  });

  test("keeps the live turn when an abort names a different turn", () => {
    const input = [
      line("event_msg", { type: "task_started", turn_id: "turn-current", started_at: 60 }),
      line("event_msg", { type: "turn_aborted", turn_id: "turn-previous", reason: "interrupted", completed_at: 61 }),
    ].join("");
    const state = parseRollout(input);
    assert.equal(state.active, true);
    assert.partialDeepStrictEqual(state.turn, { id: "turn-current", status: "inProgress" });
  });
});
