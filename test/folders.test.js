import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listFolders, resolveBrowsePath } from "../lib/folder-service.js";

describe("folder browser", () => {
  test("permits explicitly added workspace roots and excludes sensitive paths", () => {
    const home = join(tmpdir(), "codex-webui-home");
    const extra = join(tmpdir(), "codex-webui-workspaces");
    assert.equal(resolveBrowsePath(extra, [home, extra], home), extra);
    assert.equal(resolveBrowsePath(extra, ["/"], home), extra);
    assert.equal(resolveBrowsePath("/", ["/"], home), "/");
    for (const path of ["/proc", "/sys", "/run/credentials"]) {
      assert.throws(() => resolveBrowsePath(path, ["/"]), /outside allowed roots/);
    }
    for (const child of ["secrets", ".ssh", ".codex", "data"]) {
      assert.throws(() => resolveBrowsePath(join(extra, child), [extra]), /outside allowed roots/);
      assert.throws(() => resolveBrowsePath(join(extra, child), ["/"]), /outside allowed roots/);
    }
  });

  test("lists only visible directories in stable order", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-folders-"));
    mkdirSync(join(root, "zeta"));
    mkdirSync(join(root, "Alpha"));
    mkdirSync(join(root, ".secret"));
    writeFileSync(join(root, "file.txt"), "x");
    assert.deepEqual(listFolders(root).folders.map((item) => item.name), ["Alpha", "zeta"]);
    assert.equal(Object.hasOwn(listFolders(root), "files"), false);
    writeFileSync(join(root, ".private"), "x");
    symlinkSync(join(root, "file.txt"), join(root, "file-link"));
    assert.deepEqual(listFolders(root, [root], { includeFiles: true }).files, [
      { name: "file.txt", path: join(root, "file.txt") },
    ]);
  });

  test("allows browsing only under configured roots", () => {
    const home = join(tmpdir(), "codex-webui-home");
    assert.equal(resolveBrowsePath("~/projects", [home], home), join(home, "projects"));
    assert.throws(() => resolveBrowsePath("/etc", [home], home), /outside allowed roots/);
  });

  test("returns parent only when parent is still allowed", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-parent-"));
    const child = join(root, "child"); mkdirSync(child);
    assert.equal(listFolders(child, [root]).parent, root);
    assert.equal(listFolders(root, [root]).parent, null);
  });

  test("rejects a symbolic link that escapes an allowed root", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-symlink-root-"));
    const outside = mkdtempSync(join(tmpdir(), "codex-webui-symlink-outside-"));
    const link = join(root, "outside");
    symlinkSync(outside, link);
    assert.throws(() => resolveBrowsePath(link, [root], root), /outside allowed roots/);
    assert.throws(() => listFolders(link, [root]), /outside allowed roots/);
  });
});
