import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readWorkspaceContext } from '../lib/workspace-context.js';

describe('workspace composer context', () => {
  test('reports the selected folder and project name', () => {
    const root=mkdtempSync(join(tmpdir(),'codex-webui-context-'));
    try {
      const repo=join(root,'sample-project');mkdirSync(repo);
      assert.deepEqual(readWorkspaceContext(repo,[root]), {cwd:repo,project:'sample-project'});
    } finally { rmSync(root,{recursive:true,force:true}); }
  });

  test('supports the workspace root and rejects escaped paths', () => {
    const root=mkdtempSync(join(tmpdir(),'codex-webui-context-'));
    try {
      assert.deepEqual(readWorkspaceContext(root,[root]), {cwd:root,project:root.split('/').at(-1)});
      assert.throws(()=>readWorkspaceContext('/private/tmp',[root]), /outside allowed roots/);
    } finally { rmSync(root,{recursive:true,force:true}); }
  });
});
