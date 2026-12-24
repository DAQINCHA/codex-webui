import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { codexIconSvg } from "../public/codex-icons.js";
import { accountPlanLabel, formatAge, themeButtonState, uiError } from "../public/i18n.js";

describe("简体中文界面", () => {
  test("主界面只有一个主题按钮，模板可直接打开", () => {
    const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    assert.match(html, /<html lang="zh-CN">/);
    assert.equal(html.match(/id="cycleTheme"/g)?.length, 1);
    assert.match(html, /id="manageTasks"/);
    assert.doesNotMatch(html, /settingsDialog|webui-simple|webui-font|webui-language/);
  });

  test("图标对应当前主题，连续切换三次回到跟随系统", () => {
    const system = themeButtonState(null);
    assert.deepEqual(themeButtonState("unknown"), system);
    const light = themeButtonState(system.next);
    const dark = themeButtonState(light.next);
    assert.deepEqual(themeButtonState(dark.next), system);
    assert.deepEqual([system.next, light.next, dark.next], ["light", "dark", "system"]);
    assert.deepEqual([system.icon, light.icon, dark.icon], ["monitor", "sun", "moon"]);
    for (const state of [system, light, dark]) assert.match(codexIconSvg(state.icon), /^<svg /);
    assert.equal(dark.title, "当前深色，切换到跟随系统");
  });

  test("只翻译已知错误，其他内容保持原样", () => {
    assert.equal(uiError(new Error("Incorrect password")), "密码错误");
    assert.equal(uiError("Working"), "Working");
    assert.equal(uiError("/tmp/Settings.md"), "/tmp/Settings.md");
  });

  test("头像菜单按账号套餐区分 Pro 档位，未知套餐不猜测", () => {
    assert.equal(accountPlanLabel("prolite"), "ChatGPT Pro 100");
    assert.equal(accountPlanLabel("pro"), "ChatGPT Pro 200");
    assert.equal(accountPlanLabel("promax"), "ChatGPT Pro 500");
    assert.equal(accountPlanLabel("plus"), "ChatGPT Plus");
    assert.equal(accountPlanLabel("unknown"), "ChatGPT 账号");
    assert.equal(accountPlanLabel(null), "ChatGPT 账号");
  });

  test("以中文显示会话时间", () => {
    assert.equal(formatAge(7200, 7200000), "刚刚");
    assert.equal(formatAge(7140, 7200000), "1 分钟前");
    assert.equal(formatAge(3600, 7200000), "1 小时前");
  });
});
