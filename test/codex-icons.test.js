import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { codexInterfaceMark } from "../public/codex-brand.js";
import { codexIcon, codexIconNodes, hydrateCodexIcons } from "../public/codex-icons.js";

describe("Codex icon assets", () => {
  test("uses the exact Lucide 0.456 paths extracted from Codex.app", () => {
    assert.ok((codexIconNodes.paperclip).includes("m21.44 11.05-9.19 9.19"));
    assert.ok((codexIconNodes.panelLeft).includes('width="18" height="18" x="3" y="3" rx="2"'));
    assert.ok((codexIconNodes.panelBottom).includes("M3 15h18"));
    assert.ok((codexIconNodes.refreshCw).includes("M3 12a9 9 0 0 1 9-9"));
    assert.ok((codexIconNodes.folderOpen).includes("m6 14 1.5-2.9"));
  });

  test("renders the monochrome Codex knot without the application icon or wordmark glyphs", () => {
    const html = codexInterfaceMark("assistant-mark");
    assert.ok(html.includes('data-codex-interface-mark'));
    assert.ok(html.includes('viewBox="0 0 28 28"'));
    assert.ok(html.includes("M11.9434 0.430908"));
    assert.ok(!html.includes("M71.5488 20.428"));
    assert.ok(!html.includes("img"));
  });

  test("renders a standard icon slot", () => {
    const html = codexIcon("arrowUp", "send-icon");
    assert.ok(html.includes('class="icon-slot send-icon"'));
    assert.ok(html.includes('viewBox="0 0 24 24"'));
    assert.ok(html.includes("M12 19V5"));
  });

  test("renders the filled stop square used by the active composer", () => {
    const html = codexIcon("square", "stop-icon");
    assert.ok(html.includes('class="icon-slot stop-icon"'));
    assert.ok(html.includes('fill="currentColor"'));
    assert.ok(html.includes('stroke="none"'));
  });

  test("hydrates static placeholders", () => {
    const nodes = [{ dataset: { icon: "plus" }, innerHTML: "" }];
    hydrateCodexIcons({ querySelectorAll: () => nodes });
    assert.ok((nodes[0].innerHTML).includes("M5 12h14"));
  });
});
