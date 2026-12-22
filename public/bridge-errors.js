export const THREAD_ACTIVE_WRITER = "thread_active_writer";
export const THREAD_NOT_FOUND = "thread_not_found";
export const NO_ACTIVE_TURN = "no_active_turn";

export function bridgeErrorMessage(value, fallback = "请求 Codex 失败") {
  if (value instanceof Error && value.message) return value.message;
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object" && typeof value.message === "string" && value.message.trim()) return value.message.trim();
  return fallback;
}

export function bridgeErrorCode(value) {
  if (value && typeof value === "object" && typeof value.code === "string" && value.code && value.code !== "codex_error") return value.code;
  const message = bridgeErrorMessage(value, "");
  if (/thread-store conflict|already has an active writer/i.test(message)) return THREAD_ACTIVE_WRITER;
  if (/\bno active turn\b/i.test(message)) return NO_ACTIVE_TURN;
  if (/\bthread(?:\s+[0-9a-f-]+)?\s+(?:was\s+)?not found\b/i.test(message)) return THREAD_NOT_FOUND;
  return "codex_error";
}

export function createBridgeError(value, code = "") {
  const error = new Error(bridgeErrorMessage(value));
  error.code = code || bridgeErrorCode(value);
  return error;
}

export function rpcErrorPayload(id, value) {
  return {
    type: "rpc/error",
    id,
    error: bridgeErrorMessage(value),
    code: bridgeErrorCode(value),
  };
}

export function threadInputErrorMessage(value) {
  const code = bridgeErrorCode(value);
  if (code === THREAD_ACTIVE_WRITER) return "此任务正在另一个 Codex 应用或 CLI 中运行。请先在那里关闭或结束任务，然后重试。";
  if (code === THREAD_NOT_FOUND) return "找不到此任务。请刷新任务列表后重试。";
  if (code === NO_ACTIVE_TURN) return "上一轮已结束，请重新发送。";
  return bridgeErrorMessage(value);
}
