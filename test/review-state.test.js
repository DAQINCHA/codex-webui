import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ReviewDiffStore, parseReviewPatchRequest } from "../lib/review-state.js";

describe("server-owned review state", () => {
  test("stores app-server diff notifications by thread and turn", () => {
    const store = new ReviewDiffStore(2);
    store.record({ threadId: "thread-1", turnId: "turn-1", diff: "diff one" });
    store.record({ threadId: "thread-2", turnId: "turn-2", diff: "diff two" });
    assert.deepEqual(store.get("thread-1", "turn-1"), { threadId: "thread-1", turnId: "turn-1", diff: "diff one" });
    store.record({ threadId: "thread-3", turnId: "turn-3", diff: "diff three" });
    assert.equal(store.get("thread-1", "turn-1"), null);
  });

  test("enforces undo then reapply without replay", () => {
    const store = new ReviewDiffStore();
    store.record({ threadId: "thread-1", turnId: "turn-1", diff: "diff one" });
    assert.throws(() => store.begin("thread-1", "turn-1", "reapply"), /not available/i);
    assert.equal(store.begin("thread-1", "turn-1", "undo").diff, "diff one");
    assert.throws(() => store.begin("thread-1", "turn-1", "undo"), /in progress/i);
    store.finish("thread-1", "turn-1", "undo", true);
    assert.throws(() => store.begin("thread-1", "turn-1", "undo"), /not available/i);
    assert.equal(store.begin("thread-1", "turn-1", "reapply").diff, "diff one");
    store.finish("thread-1", "turn-1", "reapply", false);
    assert.equal(store.begin("thread-1", "turn-1", "reapply").diff, "diff one");
  });

  test("keeps review operation state when the same live diff is recorded again", () => {
    const store = new ReviewDiffStore();
    store.record({ threadId: "thread-1", turnId: "turn-1", diff: "diff one" });
    store.begin("thread-1", "turn-1", "undo");
    store.finish("thread-1", "turn-1", "undo", true);
    store.record({ threadId: "thread-1", turnId: "turn-1", diff: "diff one" });
    assert.throws(() => store.begin("thread-1", "turn-1", "undo"), /not available/i);
    assert.equal(store.begin("thread-1", "turn-1", "reapply").diff, "diff one");
  });

  test("rejects client-supplied cwd and diff", () => {
    assert.throws(() => parseReviewPatchRequest({ cwd: "/tmp", diff: "malicious", action: "reapply" }), /client-supplied/i);
    assert.doesNotThrow(() => parseReviewPatchRequest({ threadId: "thread-1", turnId: "turn-1", action: "reapply" }));
    assert.deepEqual(parseReviewPatchRequest({ threadId: "thread-1", turnId: "turn-1", action: "undo" }), { threadId: "thread-1", turnId: "turn-1", action: "undo" });
  });
});
