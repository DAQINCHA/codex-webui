import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createGeneratedImages, resolveLocalImage } from "../lib/image-service.js";
import { resolveLocalFile } from "../lib/file-service.js";

describe("local agent image boundary", () => {
  test("resolves absolute, relative and file URL image references inside an allowed root", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-image-"));
    const image = join(root, "preview.png");
    try {
      writeFileSync(image, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const canonicalImage = realpathSync(image);
      const mediaShares = {hosts:new Set(["192.0.2.7", "100.64.0.7"]), roots:new Map([["blender/projects", root]])};
      const options = {mediaShares, allowedRoots:[root]};
      for (const path of ["\\\\192.0.2.7\\blender\\projects\\preview.png", "smb://100.64.0.7/BLENDER/projects/preview.png",
        "//192.0.2.7/blender/projects/preview.png", "file://192.0.2.7/blender/projects/preview.png",
        "/Volumes/blender/projects/preview.png", "file:///Volumes/blender/projects/preview.png"]) {
        assert.equal(resolveLocalImage(path, options).path, canonicalImage);
        assert.equal(resolveLocalFile(path, options).path, canonicalImage);
      }
      assert.throws(() => resolveLocalImage("smb://other/blender/projects/preview.png", options), /Unknown media share/);
      assert.throws(() => resolveLocalImage("smb://192.0.2.7/blender/projects/%2e%2e/preview.png", options), /Unknown media share/);
      assert.throws(() => resolveLocalImage("smb://192.0.2.7/blender/projects/preview.png",
        {mediaShares, allowedRoots:[process.cwd()]}), /outside allowed roots/);
      assert.partialDeepStrictEqual(resolveLocalImage(image, { cwd: root, home: root, allowedRoots: [root] }), { path: canonicalImage, contentType: "image/png", size: 4 });
      assert.equal(resolveLocalImage("./preview.png", { cwd: root, home: root, allowedRoots: [root] }).path, canonicalImage);
      assert.equal(resolveLocalImage(new URL(`file://${image}`).href, { cwd: root, home: root, allowedRoots: [root] }).path, canonicalImage);

      const generated = createGeneratedImages(() => root, root);
      generated.observe("a", [{type:"agentMessage", text:image}]);
      assert.throws(() => generated.lookup("a", image));
      generated.observe("a", [{type:"imageGeneration", savedPath:image}]);
      assert.equal(generated.lookup("a", "~/preview.png").path, canonicalImage);
      generated.observe("b", [{type:"imageView", path:image}]);
      assert.throws(() => generated.lookup("b", image));
      assert.throws(() => generated.lookup("unknown", image));
      generated.forget("a");
      assert.throws(() => generated.lookup("a", image));
      generated.observe("a", [{type:"imageGeneration", result:{path:image}}]);
      assert.equal(generated.lookup("a", image).path, canonicalImage);

      const history = createGeneratedImages(() => dirname(root), root);
      history.observe(basename(root), [{type:"agentMessage", text:image}]);
      history.observe("other", [{type:"agentMessage", text:image}]);
      assert.equal(history.lookup(basename(root), image).path, canonicalImage);
      assert.throws(() => history.lookup("other", image));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects paths outside the boundary, symbolic links, non-images and oversized files", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-webui-image-root-"));
    const outside = mkdtempSync(join(tmpdir(), "codex-webui-image-outside-"));
    try {
      const outsideImage = join(outside, "outside.png");
      writeFileSync(outsideImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      writeFileSync(join(root, "notes.txt"), "not an image");
      writeFileSync(join(root, "large.png"), Buffer.alloc(8));
      symlinkSync(outsideImage, join(root, "linked.png"));

      const generated = createGeneratedImages(() => root, root);
      generated.observe("a", [outsideImage, join(root, "linked.png"), join(root, "notes.txt")].map(savedPath =>
        ({type:"imageGeneration", savedPath})));
      assert.equal(generated.lookup("a", outsideImage), null);
      assert.throws(() => generated.lookup("a", join(root, "linked.png")));
      assert.throws(() => generated.lookup("a", join(root, "notes.txt")));

      assert.throws(() => resolveLocalImage(outsideImage, { cwd: root, home: root, allowedRoots: [root] }));
      assert.throws(() => resolveLocalImage(join(root, "linked.png"), { cwd: root, home: root, allowedRoots: [root] }));
      assert.throws(() => resolveLocalImage(join(root, "notes.txt"), { cwd: root, home: root, allowedRoots: [root] }));
      assert.throws(() => resolveLocalImage(join(root, "large.png"), { cwd: root, home: root, allowedRoots: [root], maxBytes: 4 }));
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
