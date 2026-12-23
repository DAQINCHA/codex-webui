import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TURN_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, filterAppModels, getComposerAutocomplete, resolveComposerPlaceholder, selectModelState } from "../public/ui-core.js";

test("loads five turns per history page", () => {
  assert.equal(DEFAULT_TURN_PAGE_SIZE, 5);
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
  test("uses plan, follow-up and new conversation prompts", () => {
    assert.equal(resolveComposerPlaceholder({ isPlanModeActive: true, followUpType: "local" }), "描述任务，让 Codex 制定计划…");
    assert.equal(resolveComposerPlaceholder({ followUpType: "local" }), "补充修改要求");
    assert.equal(resolveComposerPlaceholder({ followUpType: "cloud" }), "创建本地任务并引用此云端任务");
    assert.equal(resolveComposerPlaceholder(), "交给 Codex 处理");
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
