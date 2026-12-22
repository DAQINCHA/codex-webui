import { spawnSync } from "node:child_process";
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyReviewPatch } from "../lib/review-service.js";

const allowedRoot = tmpdir();
const fixture = mkdtempSync(join(allowedRoot, "codex-webui-review-fixture-"));
const file = join(fixture, "sample.txt");
let diff = "";

function git(...args) {
  const result = spawnSync("git", args, { cwd: fixture });
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

before(() => {
  git("init", "-q");
  git("config", "user.name", "Codex WebUI Test");
  git("config", "user.email", "121076223+DAQINCHA@users.noreply.github.com");
  writeFileSync(file, "before\n");
  git("add", "sample.txt");
  git("commit", "-qm", "initial");
  writeFileSync(file, "after\nextra\n");
  diff = git("diff", "--", "sample.txt");
});

beforeEach(() => writeFileSync(file, "after\nextra\n"));
after(() => rmSync(fixture, { recursive: true, force: true }));

describe("review patch service", () => {
  test("undoes and reapplies the exact unified diff inside a git repository", async () => {
    const undone = await applyReviewPatch({ cwd: fixture, diff, action: "undo" }, [allowedRoot]);
    assert.partialDeepStrictEqual(undone, { ok: true, action: "undo", root: realpathSync(fixture) });
    assert.equal(readFileSync(file, "utf8"), "before\n");

    const reapplied = await applyReviewPatch({ cwd: fixture, diff, action: "reapply" }, [allowedRoot]);
    assert.partialDeepStrictEqual(reapplied, { ok: true, action: "reapply", root: realpathSync(fixture) });
    assert.equal(readFileSync(file, "utf8"), "after\nextra\n");
  });

  test("rejects paths outside the allowed roots", async () => {
    await assert.rejects(applyReviewPatch({ cwd: fixture, diff, action: "undo" }, [join(allowedRoot, "elsewhere")]), /outside allowed roots/);
    assert.equal(readFileSync(file, "utf8"), "after\nextra\n");
  });

  test("rejects non-git directories and unsupported operations", async () => {
    const plain = join(fixture, "plain");
    mkdirSync(plain, { recursive: true });
    await assert.rejects(applyReviewPatch({ cwd: plain, diff, action: "undo" }, [allowedRoot]), /Git repository/);
    await assert.rejects(applyReviewPatch({ cwd: fixture, diff, action: "delete" }, [allowedRoot]), /Unsupported review action/);
    assert.equal(existsSync(file), true);
  });

  test("rejects symbolic links and sensitive repository targets", async () => {
    const symlinkDiff = "diff --git a/public/leak b/public/leak\nnew file mode 120000\nindex 0000000..1111111\n--- /dev/null\n+++ b/public/leak\n@@ -0,0 +1 @@\n+/etc/hosts\n\\ No newline at end of file\n";
    await assert.rejects(applyReviewPatch({ cwd: fixture, diff: symlinkDiff, action: "reapply" }, [allowedRoot]), /symbolic link|symlink/i);
    assert.equal(existsSync(join(fixture, "public", "leak")), false);

    const envDiff = "diff --git a/.env b/.env\nnew file mode 100644\nindex 0000000..2222222\n--- /dev/null\n+++ b/.env\n@@ -0,0 +1 @@\n+SECRET=test\n";
    await assert.rejects(applyReviewPatch({ cwd: fixture, diff: envDiff, action: "reapply" }, [allowedRoot]), /protected|sensitive/i);
    assert.equal(existsSync(join(fixture, ".env")), false);

    const quotedEnvDiff = "diff --git \"a/\\056env\" \"b/\\056env\"\nnew file mode 100644\nindex 0000000..2222222\n--- /dev/null\n+++ \"b/\\056env\"\n@@ -0,0 +1 @@\n+SECRET=test\n";
    await assert.rejects(applyReviewPatch({ cwd: fixture, diff: quotedEnvDiff, action: "reapply" }, [allowedRoot]), /protected|sensitive/i);
    assert.equal(existsSync(join(fixture, ".env")), false);

    const existingTarget = join(fixture, "existing-target.txt");
    const existingLink = join(fixture, "existing-link.txt");
    writeFileSync(existingTarget, "before\n");
    symlinkSync("existing-target.txt", existingLink);
    const existingLinkDiff = "diff --git a/existing-link.txt b/existing-link.txt\nindex 1a2b3c4..5d6e7f8 120000\n--- a/existing-link.txt\n+++ b/existing-link.txt\n@@ -1 +1 @@\n-existing-target.txt\n\\ No newline at end of file\n+other-target.txt\n\\ No newline at end of file\n";
    await assert.rejects(applyReviewPatch({ cwd: fixture, diff: existingLinkDiff, action: "reapply" }, [allowedRoot]), /symbolic link|symlink/i);

    const gitlinkDiff = "diff --git a/submodule b/submodule\nnew file mode 160000\nindex 0000000..1234567\n--- /dev/null\n+++ b/submodule\n@@ -0,0 +1 @@\n+Subproject commit 1234567890123456789012345678901234567890\n";
    await assert.rejects(applyReviewPatch({ cwd: fixture, diff: gitlinkDiff, action: "reapply" }, [allowedRoot]), /unsupported file mode/i);
  });
});
