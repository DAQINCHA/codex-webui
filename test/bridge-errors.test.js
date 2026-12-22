import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { NO_ACTIVE_TURN, THREAD_ACTIVE_WRITER, THREAD_NOT_FOUND, bridgeErrorCode, createBridgeError, rpcErrorPayload, threadInputErrorMessage } from "../public/bridge-errors.js";

describe("Codex bridge errors", () => {
  test("distinguishes an active thread writer from a missing thread", () => {
    const conflict = "failed to initialize thread persistence: thread-store conflict: thread 019fffa7 already has an active writer";
    assert.equal(bridgeErrorCode(conflict), THREAD_ACTIVE_WRITER);
    assert.ok((threadInputErrorMessage(conflict)).includes("另一个 Codex 应用或 CLI"));
    assert.equal(bridgeErrorCode("Thread not found"), THREAD_NOT_FOUND);
    assert.ok((threadInputErrorMessage("Thread not found")).includes("找不到此任务"));
  });

  test("recognizes a stale turn with no active turn to steer or interrupt", () => {
    assert.equal(bridgeErrorCode("No active turn to steer"), NO_ACTIVE_TURN);
    assert.equal(bridgeErrorCode(new Error("no active turn to interrupt")), NO_ACTIVE_TURN);
    assert.ok((threadInputErrorMessage("No active turn to steer")).includes("上一轮已结束"));
    const payload = rpcErrorPayload(9, new Error("No active turn to steer"));
    assert.equal(payload.code, NO_ACTIVE_TURN);
    assert.equal(createBridgeError(payload.error, payload.code).code, NO_ACTIVE_TURN);
    assert.equal(bridgeErrorCode(createBridgeError("No active turn to steer", "codex_error")), NO_ACTIVE_TURN);
  });

  test("preserves the structured code across RPC payloads and browser errors", () => {
    const payload = rpcErrorPayload(7, new Error("thread abc already has an active writer"));
    assert.deepEqual(payload, { type: "rpc/error", id: 7, error: "thread abc already has an active writer", code: THREAD_ACTIVE_WRITER });
    const error = createBridgeError(payload.error, payload.code);
    assert.equal(error.message, payload.error);
    assert.equal(error.code, THREAD_ACTIVE_WRITER);
  });
});
