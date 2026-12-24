import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildApprovalModel,
  parseUnifiedDiff,
  summarizeActivity,
  createReviewPreferences,
  splitDiffHunk,
  unifiedDiffFromFileChanges,
} from "../public/codex-surfaces.js";

describe("Codex approval surfaces", () => {
  test("models command approval with ordered Codex decisions", () => {
    const similar = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["node", "--test"] } };
    const model = buildApprovalModel({
      method: "item/commandExecution/requestApproval",
      params: {
        command: "node --test test/ui-core.test.js",
        cwd: "/home/test-user/projects/codex-webui",
        reason: "Run the focused test suite",
        proposedExecpolicyAmendment: ["node", "--test"],
        availableDecisions: ["accept", "acceptForSession", similar, "decline", "cancel"],
      },
    });
    assert.equal(model.kind, "exec");
    assert.equal(model.identity, "终端");
    assert.equal(model.title, "允许 Codex 运行这条命令吗？");
    assert.equal(model.primary.label, "仅允许一次");
    assert.equal(model.primary.decision, "accept");
    assert.deepEqual(model.options, [
      { label: "本次对话中允许", decision: "acceptForSession" },
      { label: "允许类似命令", decision: similar },
      { label: "停止本轮任务", decision: "cancel", destructive: true },
    ]);
    assert.equal(model.deny.decision, "decline");

    const limited = buildApprovalModel({
      method: "item/commandExecution/requestApproval",
      params: { proposedExecpolicyAmendment: ["node", "--test"], availableDecisions: ["accept", "cancel"] },
    });
    assert.deepEqual(limited.options, []);
    assert.equal(limited.deny.decision, "cancel");

    const legacy = buildApprovalModel({
      method: "item/commandExecution/requestApproval",
      params: { proposedExecpolicyAmendment: ["node", "--test"] },
    });
    assert.deepEqual(legacy.options, [{ label: "允许类似命令", decision: similar }]);
  });

  test("models file approval with conversation scope", () => {
    const model = buildApprovalModel({
      method: "item/fileChange/requestApproval",
      params: { reason: "Write the generated files", grantRoot: "/home/test-user/projects/codex-webui" },
    });
    assert.equal(model.kind, "patch");
    assert.equal(model.identity, "编辑文件");
    assert.equal(model.title, "允许 Codex 编辑以下文件吗？");
    assert.deepEqual(model.options, [{ label: "允许所有编辑", decision: "acceptForSession" }]);
  });

  test("returns the exact permissions object and selected scope", () => {
    const permissions = { network: { enabled: true }, fileSystem: { read: ["/tmp"] } };
    const model = buildApprovalModel({
      method: "item/permissions/requestApproval",
      params: { reason: "Access network and temporary files", permissions },
    });
    assert.equal(model.kind, "permission");
    assert.equal(model.identity, "权限");
    assert.equal(model.title, "允许 Codex 访问互联网并查看 /tmp 的内容吗？");
    assert.deepEqual(model.primary.decision, { permissions, scope: "turn", strictAutoReview: false });
    assert.deepEqual(model.options[0].decision, { permissions, scope: "session", strictAutoReview: false });
    assert.deepEqual(model.deny.decision, { permissions: {}, scope: "turn" });
  });

  test("keeps persistent network policy separate from the session scope action", () => {
    const amendment = { action: "allow", host: "registry.npmjs.org" };
    const model = buildApprovalModel({
      method: "item/commandExecution/requestApproval",
      params: {
        networkApprovalContext: { host: amendment.host },
        proposedNetworkPolicyAmendments: [amendment],
      },
    });
    assert.equal(model.title, "允许 Codex 连接 registry.npmjs.org 吗？");
    assert.equal(model.leading?.label, "始终允许 registry.npmjs.org");
    assert.deepEqual(model.leading?.decision, { applyNetworkPolicyAmendment: { network_policy_amendment: amendment } });
    assert.deepEqual(model.options, [{ label: "本次对话中允许", decision: "acceptForSession" }]);

    const block = { applyNetworkPolicyAmendment: { network_policy_amendment: { ...amendment, action: "deny" } } };
    const restricted = buildApprovalModel({
      method: "item/commandExecution/requestApproval",
      params: { networkApprovalContext: { host: amendment.host }, availableDecisions: ["accept", block, "cancel"] },
    });
    assert.equal(restricted.leading, null);
    assert.deepEqual(restricted.options, [{ label: "始终拒绝 registry.npmjs.org", decision: block, destructive: true }]);
  });
});

describe("Codex review surfaces", () => {
  test("parses aggregated unified diffs into changed files and lines", () => {
    const review = parseUnifiedDiff(`diff --git a/src/a.ts b/src/a.ts\nindex 111..222 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n const a = 1;\n-const old = true;\n+const next = true;\n+export { next };\ndiff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n`);
    assert.equal(review.fileCount, 2);
    assert.equal(review.linesAdded, 3);
    assert.equal(review.linesDeleted, 2);
    assert.equal(review.files[0].path, "src/a.ts");
    assert.equal(review.files[0].hunks[0].lines[1].type, "delete");
    assert.equal(review.files[0].hunks[0].lines[2].type, "add");
  });

  test("reconstructs a turn diff from app-server file change items", () => {
    const diff = unifiedDiffFromFileChanges([
      { path: "src/a.ts", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-old\n+new" },
      { path: "src/new.ts", kind: { type: "add" }, diff: "@@ -0,0 +1 @@\n+created" },
    ]);
    const review = parseUnifiedDiff(diff);
    assert.equal(review.fileCount, 2);
    assert.equal(review.linesAdded, 2);
    assert.equal(review.linesDeleted, 1);
    assert.deepEqual(review.files.map(file => file.path), ["src/a.ts", "src/new.ts"]);
    assert.ok(diff.includes("--- /dev/null\n+++ b/src/new.ts"));
  });
});

describe("Codex review controls", () => {
  test("restores only supported review preferences", () => {
    assert.deepEqual(createReviewPreferences({ mode: "split", wrap: true, expanded: false }), { mode: "split", wrap: true, expanded: false });
    assert.deepEqual(createReviewPreferences({ mode: "broken", wrap: "yes" }), { mode: "unified", wrap: false, expanded: true });
  });

  test("aligns deletion and insertion blocks for split diff", () => {
    const rows = splitDiffHunk({ lines: [
      { type: "context", text: "same" },
      { type: "delete", text: "old one" },
      { type: "delete", text: "old two" },
      { type: "add", text: "new one" },
      { type: "context", text: "after" },
    ] });
    assert.deepEqual(rows, [
      { left: { type: "context", text: "same" }, right: { type: "context", text: "same" } },
      { left: { type: "delete", text: "old one" }, right: { type: "add", text: "new one" } },
      { left: { type: "delete", text: "old two" }, right: null },
      { left: { type: "context", text: "after" }, right: { type: "context", text: "after" } },
    ]);
  });
});

describe("Codex execution state", () => {
  test("uses active and completed copy driven by item status", () => {
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "inProgress", command: "node --test" }), { label: "正在运行命令", active: true, category: "command" });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "fileChange", status: "completed", changes: [{ path: "a.ts" }] }), { label: "已编辑 1 个文件", active: false, tone: "success" });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "webSearch", status: "failed", query: "Codex" }), { label: "搜索失败", active: false, tone: "error" });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "imageView", status: "completed", imagePaths: ["/tmp/result.png"] }), { label: "已查看图片", detail: "/tmp/result.png", category: "image", active: false });
  });

  test("uses native exploration verbs for file commands", () => {
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "inProgress", command: "cat public/app.js" }), { label: "正在读取", detail: "public/app.js", category: "read", active: true });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "completed", command: "cat public/app.js" }), { label: "已读取", detail: "public/app.js", category: "read", active: false });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "inProgress", command: "rg -n native public" }), { label: "正在搜索", category: "search", active: true });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "completed", command: "ls public" }), { label: "已列出", detail: "public 中的文件", category: "list", active: false });
  });

  test("does not disguise compound or mutating commands as exploration", () => {
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "inProgress", command: "cat public/app.js && rm public/app.js" }), { label: "正在运行命令", detail: "cat public/app.js && rm public/app.js", category: "command" });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "completed", command: "find . -delete" }), { label: "已运行命令", detail: "find . -delete", category: "command" });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "completed", command: "fd native public --exec rm {}" }), { label: "已运行命令", detail: "fd native public --exec rm {}", category: "command" });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "completed", command: "find . -fprint /tmp/out" }), { label: "已运行命令", detail: "find . -fprint /tmp/out", category: "command" });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "completed", command: "find . -fls /tmp/out" }), { label: "已运行命令", detail: "find . -fls /tmp/out", category: "command" });
    assert.partialDeepStrictEqual(summarizeActivity({ type: "commandExecution", status: "completed", command: "fd native public --exec=rm {}" }), { label: "已运行命令", detail: "fd native public --exec=rm {}", category: "command" });
  });
});
