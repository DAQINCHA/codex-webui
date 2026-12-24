import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TURN_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, createModelPreferences, filterAppModels, getComposerAutocomplete, resolveComposerPlaceholder, selectModelState, sidebarThreadView } from "../public/ui-core.js";

test("loads five turns per history page", () => {
  assert.equal(DEFAULT_TURN_PAGE_SIZE, 5);
});

describe("sidebar folder previews", () => {
  test("shows up to four recent rows and expands the full folder without changing its order", () => {
    for (const count of [1, 2, 3, 4, 5, 10, 60]) {
      const threads = Array.from({length: count}, (_, i) => ({id: String(count - i)}));
      const group = {key: "/project", threads};
      const preview = sidebarThreadView(group);
      assert.equal(preview.canExpand, count > 4);
      assert.deepEqual(preview.rows, threads.slice(0, 4));
      assert.equal(sidebarThreadView(group, true).rows.length, count);
      assert.deepEqual(sidebarThreadView(group), preview);
    }
  });

  test("keeps projects independent and leaves pins and projectless tasks alone", () => {
    const threads = [6, 5, 4, 3, 2, 1];
    assert.equal(sidebarThreadView({key: "project:a", threads}, true).rows.length, 6);
    assert.equal(sidebarThreadView({key: "project:b", threads}).rows.length, 4);
    for (const key of ["__pinned__", "__tasks__"]) {
      assert.deepEqual(sidebarThreadView({key, threads}), {folder: false, canExpand: false, rows: threads});
    }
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

  test("remembers effort per thread and model, and only manual choices seed new chats", () => {
    const models = ["one", "two"].map(model => ({
      model, defaultReasoningEffort: "medium",
      supportedReasoningEfforts: ["low", "medium", "high"].map(reasoningEffort => ({reasoningEffort})),
    }));
    const data = new Map([["codex-webui-model", "two"], ["codex-webui-effort:two", "high"]]);
    const storage = {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: key => data.delete(key),
    };
    const prefs = createModelPreferences(storage);
    const legacy = prefs.load(models, "old");
    assert.equal(legacy.model, "two");
    assert.equal(legacy.effort, "high");
    prefs.save("a", {model: "one", effort: "high"}, {manual: true});
    prefs.save("b", {model: "one", effort: "low"}, {manual: true});
    assert.equal(prefs.load(models, "a").effort, "high");
    assert.equal(prefs.load(models, "b").effort, "low");
    prefs.save("a", {model: "two", effort: "medium"}, {manual: true});
    prefs.save("branch", prefs.load(models, "b"));

    const reopened = createModelPreferences(storage);
    assert.deepEqual(reopened.load(models, "old"), legacy);
    assert.deepEqual(reopened.load(models, "branch"), reopened.load(models, "b"));
    assert.equal(reopened.load(models, "a").model, "two");
    assert.equal(reopened.load(models, "a", {model: "one", previousEffort: "medium"}).effort, "high");
    const limited = [{...models[0], supportedReasoningEfforts: [{reasoningEffort: "medium"}]}];
    assert.equal(reopened.load(limited, "a").model, "one");
    assert.equal(reopened.load(limited, "b").effort, "medium");
    assert.equal(reopened.load(models, "b").effort, "low");
    assert.deepEqual(reopened.load(models, null), reopened.load(models, "a"));
    reopened.save(null, {model: "two", effort: "low"}, {manual: true});
    reopened.save("new", reopened.load(models, null));
    assert.equal(reopened.load(models, "new").effort, "low");
    assert.equal(reopened.load(models, "a").effort, "medium");
    reopened.remove("a");
    assert.deepEqual(reopened.load(models, "a"), legacy);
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
