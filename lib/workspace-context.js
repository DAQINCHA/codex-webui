import { basename } from 'node:path';
import { isDirectory, resolveBrowsePath } from './folder-service.js';

export function readWorkspaceContext(input, allowedRoots) {
  const cwd = resolveBrowsePath(input, allowedRoots);
  if (!isDirectory(cwd)) throw new Error('Directory not found');
  return { cwd, project: basename(cwd) || cwd };
}
