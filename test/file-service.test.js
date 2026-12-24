import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveLocalFile } from "../lib/file-service.js";
import { resolveLocalVideo, videoRange } from "../lib/video-service.js";

describe("local agent file download boundary", () => {
  test("resolves absolute, relative, file URL and sandbox file references inside an allowed root", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-file-"));
    const folder = join(root, "generated files");
    const file = join(folder, "report.txt");
    try {
      mkdirSync(folder);
      writeFileSync(file, "download me");
      const canonicalFile = realpathSync(file);
      assert.partialDeepStrictEqual(resolveLocalFile(file, { cwd: root, home: root, allowedRoots: [root] }), { path: canonicalFile, filename: "report.txt", size: 11 });
      assert.equal(resolveLocalFile("./generated%20files/report.txt", { cwd: root, home: root, allowedRoots: [root] }).path, canonicalFile);
      assert.equal(resolveLocalFile(new URL(`file://${file}`).href, { cwd: root, home: root, allowedRoots: [root] }).path, canonicalFile);
      assert.equal(resolveLocalFile(`sandbox:${file.replaceAll(" ", "%20")}`, { cwd: root, home: root, allowedRoots: [root] }).path, canonicalFile);
      assert.throws(() => resolveLocalVideo(file, { allowedRoots:[root] }), /Video unavailable/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects paths outside the boundary, directories, symbolic links, invalid paths and oversized files", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-file-root-"));
    const outside = mkdtempSync(join(tmpdir(), "codex-webui-file-outside-"));
    try {
      const outsideFile = join(outside, "outside.txt");
      const localFile = join(root, "large.bin");
      writeFileSync(outsideFile, "outside");
      writeFileSync(localFile, Buffer.alloc(8));
      symlinkSync(outsideFile, join(root, "linked.txt"));

      assert.throws(() => resolveLocalFile(outsideFile, { cwd: root, home: root, allowedRoots: [root] }));
      assert.throws(() => resolveLocalFile(root, { cwd: root, home: root, allowedRoots: [root] }));
      assert.throws(() => resolveLocalFile(join(root, "linked.txt"), { cwd: root, home: root, allowedRoots: [root] }));
      assert.throws(() => resolveLocalFile(localFile, { cwd: root, home: root, allowedRoots: [root], maxBytes: 4 }));
      assert.throws(() => resolveLocalFile("bad\0path", { cwd: root, home: root, allowedRoots: [root] }));
      assert.throws(() => resolveLocalFile("a".repeat(8193), { cwd: root, home: root, allowedRoots: [root] }));
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("video seeks use inclusive, bounded ranges and reject invalid requests", () => {
  assert.deepEqual(videoRange("bytes=0-1", 100), {start:0, end:1});
  assert.deepEqual(videoRange("bytes=64-", 100), {start:64, end:99});
  assert.deepEqual(videoRange("bytes=-16", 100), {start:84, end:99});
  assert.deepEqual(videoRange("bytes=50-200", 100), {start:50, end:99});
  assert.deepEqual(videoRange("bytes=-200", 100), {start:0, end:99});
  for (const value of ["bytes=-", "bytes=-0", "bytes=100-", "bytes=9-1", "bytes=0-2,5-7", "items=1-2"]) {
    assert.equal(videoRange(value, 100), null);
  }
});
