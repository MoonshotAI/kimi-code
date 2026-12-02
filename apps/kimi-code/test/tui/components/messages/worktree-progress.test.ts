import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { stripVTControlCharacters } from 'node:util';

import { t } from '#/i18n';
import {
  WorktreeProgressComponent,
  type WorktreeProgress,
} from '#/tui/components/messages/worktree-progress';
import { BRAILLE_SPINNER_FRAMES } from '#/tui/constant/rendering';
import { restoreEnvs, setEnv } from '#test/helpers/stubs';

const PATH = '/home/me/.kimi-code/worktrees/wd_repo/fix-login';
const HEAD = 'abcdef1234567890';

function rendered(progress: WorktreeProgress, width = 120): string {
  const component = new WorktreeProgressComponent(() => {});
  component.update(progress);
  const text = component
    .render(width)
    .map((line) => stripVTControlCharacters(line).trimEnd())
    .join('\n');
  component.dispose();
  return text;
}

describe('WorktreeProgressComponent', () => {
  beforeEach(() => {
    setEnv('HOME', '/home/me');
    setEnv('USERPROFILE', '/home/me');
  });

  afterEach(() => {
    restoreEnvs();
  });

  it('titles itself before and after the name is known', () => {
    expect(
      rendered({
        phase: 'creating',
        rows: [{ step: 'check', status: 'done', sourceDir: '/home/me/code/repo' }],
      }),
    ).toBe(
      [
        '',
        `● ${t('tui.worktree.progress.creating')}`,
        `  ✓ ${t('tui.worktree.progress.checkDone', { path: '~/code/repo' })}`,
      ].join('\n'),
    );
  });

  it('renders finished steps with their details and a running step spinner', () => {
    expect(
      rendered({
        phase: 'creating',
        name: 'fix-login',
        rows: [
          { step: 'check', status: 'done', sourceDir: '/home/me/code/repo' },
          { step: 'add', status: 'done', path: PATH, head: HEAD },
          { step: 'include', status: 'running', copiedFiles: [] },
        ],
      }),
    ).toBe(
      [
        '',
        `● ${t('tui.worktree.progress.creatingNamed', { name: 'fix-login' })}`,
        `  ✓ ${t('tui.worktree.progress.checkDone', { path: '~/code/repo' })}`,
        `  ✓ ${t('tui.worktree.progress.addDone', { path: '~/.kimi-code/worktrees/wd_repo/fix-login' })}  ${t('tui.worktree.progress.addDetail', { sha: 'abcdef1' })}`,
        `  ${BRAILLE_SPINNER_FRAMES[0]!} ${t('tui.worktree.progress.includeRunning', { file: '.worktreeinclude' })}`,
      ].join('\n'),
    );
    expect(
      rendered({
        phase: 'creating',
        name: 'fix-login',
        rows: [
          { step: 'check', status: 'done', sourceDir: '/home/me/code/repo' },
          { step: 'add', status: 'done', path: PATH, head: HEAD },
          {
            step: 'include',
            status: 'done',
            copiedFiles: ['.env', 'apps/web/.env.local', 'b', 'c', 'd'],
          },
        ],
      }),
    ).toBe(
      [
        '',
        `● ${t('tui.worktree.progress.creatingNamed', { name: 'fix-login' })}`,
        `  ✓ ${t('tui.worktree.progress.checkDone', { path: '~/code/repo' })}`,
        `  ✓ ${t('tui.worktree.progress.addDone', { path: '~/.kimi-code/worktrees/wd_repo/fix-login' })}  ${t('tui.worktree.progress.addDetail', { sha: 'abcdef1' })}`,
        `  ✓ ${t('tui.worktree.progress.includeDone_other', { count: '5', file: '.worktreeinclude' })}  .env, apps/web/.env.local, b${t('tui.worktree.progress.moreFiles', { count: '2' })}`,
      ].join('\n'),
    );
  });

  it('hides the include row when nothing was copied and shows a single copied file', () => {
    const base = { step: 'check', status: 'done', sourceDir: '/repo' } as const;
    expect(
      rendered({
        phase: 'creating',
        name: 'x',
        rows: [base, { step: 'include', status: 'done', copiedFiles: [] }],
      }),
    ).toBe(
      [
        '',
        `● ${t('tui.worktree.progress.creatingNamed', { name: 'x' })}`,
        `  ✓ ${t('tui.worktree.progress.checkDone', { path: '/repo' })}`,
      ].join('\n'),
    );
    expect(
      rendered({
        phase: 'creating',
        name: 'x',
        rows: [{ step: 'include', status: 'done', copiedFiles: ['.env'] }],
      }),
    ).toContain(
      `✓ ${t('tui.worktree.progress.includeDone_one', { count: '1', file: '.worktreeinclude' })}  .env`,
    );
  });

  it('shows the last error lines under a failed step', () => {
    const output = Array.from({ length: 10 }, (_, index) => `line ${String(index + 1)}`);
    expect(
      rendered({
        phase: 'stopped',
        name: 'fix-login',
        rows: [{ step: 'add', status: 'failed', path: PATH, head: HEAD, output }],
      }),
    ).toBe(
      [
        '',
        `● ${t('tui.worktree.progress.creatingNamed', { name: 'fix-login' })}`,
        `  ✗ ${t('tui.worktree.progress.addFailed', { path: '~/.kimi-code/worktrees/wd_repo/fix-login' })}`,
        ...output.slice(2).map((line) => `    ${line}`),
      ].join('\n'),
    );
  });

  it('collapses into the entered line with its notes, or the cancel line', () => {
    expect(
      rendered({
        phase: 'entered',
        name: 'fix-login',
        sourceDir: '/home/me/code/repo',
        sourceDirty: false,
      }),
    ).toBe(['', `✓ ${t('tui.worktree.progress.entered', { name: 'fix-login' })}`].join('\n'));
    expect(
      rendered({
        phase: 'entered',
        name: 'fix-login',
        sourceDir: '/home/me/code/repo',
        sourceDirty: true,
        missingSubdir: 'packages/foo',
      }),
    ).toBe(
      [
        '',
        `✓ ${t('tui.worktree.progress.entered', { name: 'fix-login' })}`,
        `  ${t('tui.worktree.progress.sourceDirty', { path: '~/code/repo' })}`,
        `  ${t('tui.worktree.progress.missingSubdir', { path: 'packages/foo' })}`,
      ].join('\n'),
    );
    expect(rendered({ phase: 'cancelled', sourceDir: '/home/me/code/repo' })).toBe(
      ['', `● ${t('tui.worktree.progress.cancelled', { path: '~/code/repo' })}`].join('\n'),
    );
    expect(
      rendered({
        phase: 'moved',
        name: 'fix-login',
        sourceDir: '/home/me/code/repo',
        sourceDirty: true,
        missingSubdir: 'packages/foo',
      }),
    ).toBe(
      [
        '',
        `✓ ${t('tui.worktree.progress.moved', { name: 'fix-login' })}`,
        `  ${t('tui.worktree.progress.sourceDirty', { path: '~/code/repo' })}`,
        `  ${t('tui.worktree.progress.missingSubdirMoved', { path: 'packages/foo' })}`,
      ].join('\n'),
    );
    expect(
      rendered({
        phase: 'move_failed',
        name: 'fix-login',
        sourceDir: '/home/me/code/repo',
        reason: 'Session busy.',
      }),
    ).toBe(
      [
        '',
        `✗ ${t('tui.worktree.progress.moveFailed', { name: 'fix-login' })}`,
        '  Session busy.',
        `  ${t('tui.worktree.progress.moveFailedStays', { path: '~/code/repo', name: 'fix-login' })}`,
      ].join('\n'),
    );
  });

  it('keeps every line within a narrow width', () => {
    const component = new WorktreeProgressComponent(() => {});
    component.update({
      phase: 'creating',
      name: 'fix-login',
      rows: [{ step: 'add', status: 'running', path: PATH, head: HEAD }],
    });
    for (const width of [1, 10, 30]) {
      for (const line of component.render(width)) {
        expect(stripVTControlCharacters(line).length).toBeLessThanOrEqual(width);
      }
    }
    component.dispose();
  });
});
