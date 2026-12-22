import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TURN_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, createTurnWindow, filterAppModels, getComposerAutocomplete, resolveComposerPlaceholder, selectModelState } from "../public/ui-core.js";

describe("conversation turn window", () => {
  test("uses a small default page for fast first paint", () => {
    assert.equal(DEFAULT_TURN_PAGE_SIZE, 5);
  });

  test("opens a long conversation with only the newest turns", () => {
    const turns = Array.from({ length: 2693 }, (_, i) => ({ id: `turn-${i}` }));
    const view = createTurnWindow(turns, 80);
    assert.equal(view.visible.length, 80);
    assert.equal(view.visible[0].id, "turn-2613");
    assert.equal(view.hiddenCount, 2613);
  });

  test("loads an older page without losing the newest turns", () => {
    const turns = Array.from({ length: 200 }, (_, i) => ({ id: `turn-${i}` }));
    const first = createTurnWindow(turns, 80);
    const second = createTurnWindow(turns, 80, first.start, 80);
    assert.equal(second.visible.length, 160);
    assert.equal(second.visible[0].id, "turn-40");
    assert.equal(second.visible.at(-1)?.id, "turn-199");
    assert.equal(second.hiddenCount, 40);
  });
});

describe("latest request gate", () => {
  test("invalidates an older async response when a new request starts", () => {
    const gate = createLatestRequestGate();
    const oldRequest = gate.next();
    const currentRequest = gate.next();
    assert.equal(gate.isCurrent(oldRequest), false);
    assert.equal(gate.isCurrent(currentRequest), true);
  });
});

describe("model selection", () => {
  test("keeps the full catalog for the desktop model picker", () => {
    const models = [
      { model: "gpt-6-astra", displayName: "GPT-6-Astra" },
      { model: "o3", displayName: "o3" },
      { model: "codex-mini", displayName: "Codex Mini" },
      { id: "gpt-6.1-sol", displayName: "GPT-6.1-Sol" },
      { id: "group/fast", displayName: "Fast routing group" },
    ];
    assert.deepEqual(filterAppModels(models), models);
    assert.notEqual(filterAppModels(models), models);
    assert.deepEqual(filterAppModels(null), []);
  });

  test("selects a model and its advertised default effort", () => {
    const models = [
      { model: "gpt-6-luna", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
      { model: "gpt-6.1-sol", defaultReasoningEffort: "low", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }] },
    ];
    assert.deepEqual(selectModelState(models, "gpt-6.1-sol"), { model: "gpt-6.1-sol", effort: "low", efforts: ["low", "xhigh"] });
  });

  test("falls back to the catalog default when saved model is missing", () => {
    const models = [
      { model: "gpt-6-astra", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
    ];
    assert.equal(selectModelState(models, "removed-model").model, "gpt-6-astra");
  });
});

describe("composer placeholder", () => {
  test("matches the native state priority and follow-up variants", () => {
    assert.equal(resolveComposerPlaceholder({ isGoalModeActive: true, isPlanModeActive: true }), "描述你的目标和具体的完成标准");
    assert.equal(resolveComposerPlaceholder({ isPlanModeActive: true }), "描述任务，让 Codex 制定计划…");
    assert.equal(resolveComposerPlaceholder({ placeholderText: "Waiting for worktree setup…" }), "Waiting for worktree setup…");
    assert.equal(resolveComposerPlaceholder({ followUpType: "local", composerMode: "local" }), "补充修改要求");
    assert.equal(resolveComposerPlaceholder({ followUpType: "local", composerMode: "local", isBackgroundSubagentsPanelVisible: true }), "补充要求，或输入 @ 提及助手");
    assert.equal(resolveComposerPlaceholder({ followUpType: "cloud", composerMode: "local" }), "创建本地任务并引用此云端任务");
    assert.equal(resolveComposerPlaceholder({ followUpType: "cloud", composerMode: "cloud", cloudStartingState: "working-tree" }), "创建云端任务，包含当前代码并引用此任务");
    assert.equal(resolveComposerPlaceholder({ composerMode: "cloud" }), "让 Codex 在云端执行任务");
    assert.equal(resolveComposerPlaceholder({ isHome: true, composerMode: "local" }), "交给 Codex 处理");
  });
});

describe("composer autocomplete", () => {
  test("recognizes slash commands only in the leading composer token", () => {
    assert.deepEqual(getComposerAutocomplete("/pla", 4), { type: "slash", query: "pla", start: 0, end: 4 });
    assert.deepEqual(getComposerAutocomplete("  /model", 8), { type: "slash", query: "model", start: 2, end: 8 });
    assert.equal(getComposerAutocomplete("explain /plan", 13), null);
  });

  test("recognizes an at mention at the cursor and replaces only that token", () => {
    const match = getComposerAutocomplete("review @pack next", 12);
    assert.deepEqual(match, { type: "mention", query: "pack", start: 7, end: 12 });
    assert.deepEqual(applyComposerSuggestion("review @pack next", match , "@package.json"), { text: "review @package.json next", cursor: 20 });
  });

  test("adds a trailing space when completing at the end", () => {
    const slash = getComposerAutocomplete("/plan", 5) ;
    assert.deepEqual(applyComposerSuggestion("/plan", slash, "/plan"), { text: "/plan ", cursor: 6 });
  });
});
