import { mkdirSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import { showsPath } from './tui-mention';

function createWorkspace(): string {
  const workspace = test.info().outputPath('workspace');
  mkdirSync(workspace, { recursive: true });
  return workspace;
}

function slashed(path: string): string {
  return path.replaceAll('\\', '/');
}

test('takes the relative path the @ menu lists when fd finds the files', () => {
  expect(showsPath('src/beta.ts', 'src/beta.ts', createWorkspace())).toBe(true);
});

test('takes the absolute path the @ menu lists without fd, whole or cut short in the file name or in the workspace folder', () => {
  const workspace = createWorkspace();
  const root = slashed(workspace);
  const full = `${root}/src/beta.ts`;
  const shown = [full, full.slice(0, -3), root.slice(0, -3)];
  expect(shown.filter((path) => !showsPath(path, 'src/beta.ts', workspace))).toEqual([]);
});

test('refuses an empty path, another file, another folder and another root', () => {
  const workspace = createWorkspace();
  const root = slashed(workspace);
  const shown = ['', 'lib/beta.ts', `${root}/src/beta.tsx`, `${root}/lib/beta.ts`, `${root}/lib/b`, '/elsewhere/workspace/src/beta.ts'];
  expect(shown.filter((path) => showsPath(path, 'src/beta.ts', workspace))).toEqual([]);
});
