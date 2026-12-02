import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import {
  ErrorCodes,
  KimiError,
  type CreatedWorktree,
  type WorktreeCreateEvent,
} from '@moonshot-ai/kimi-code-sdk';
import type { Component, Focusable } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import {
  WorktreeCreationController,
  type WorktreeCreationHost,
} from '#/tui/controllers/worktree-creation';
import { waitForAssertion } from '#test/helpers/waitFor';

let savedHome: string | undefined;
let savedProfile: string | undefined;

const WORKTREE_PATH = '/home/me/.kimi-code/worktrees/wd_repo/fix-login';
const HEAD = 'abcdef1234567890';

function createdWorktree(overrides: Partial<CreatedWorktree> = {}): CreatedWorktree {
  return {
    worktree: {
      path: WORKTREE_PATH,
      name: 'fix-login',
      head: HEAD,
      branch: undefined,
      missing: false,
      managed: true,
    },
    repoRoot: '/repo',
    sourceRoot: '/repo',
    cwd: WORKTREE_PATH,
    cwdFallback: false,
    copiedFiles: [],
    sourceDirty: false,
    setupScript: undefined,
    ...overrides,
  };
}

type CreateOptions = { signal?: AbortSignal; onEvent?: (event: WorktreeCreateEvent) => void };
type SetupOptions = { signal?: AbortSignal; onOutput?: (text: string) => void };

function emitUntil(
  onEvent: ((event: WorktreeCreateEvent) => void) | undefined,
  last: 'check' | 'add' | 'all',
): void {
  onEvent?.({ type: 'step', step: 'check', status: 'started' });
  if (last === 'check') return;
  onEvent?.({ type: 'step', step: 'check', status: 'finished' });
  onEvent?.({ type: 'planned', name: 'fix-login', path: WORKTREE_PATH, head: HEAD });
  onEvent?.({ type: 'step', step: 'add', status: 'started' });
  if (last === 'add') return;
  onEvent?.({ type: 'step', step: 'add', status: 'finished' });
  onEvent?.({ type: 'step', step: 'include', status: 'started' });
  onEvent?.({ type: 'step', step: 'include', status: 'finished' });
}

function succeed(created = createdWorktree()) {
  return (_input: unknown, options: CreateOptions | undefined) => {
    emitUntil(options?.onEvent, 'all');
    return Promise.resolve(created);
  };
}

function makeHost() {
  const transcript: Component[] = [];
  let mounted: (Component & Focusable) | undefined;
  const host = {
    harness: {
      createWorktree: mock(succeed()),
      runWorktreeSetupScript: mock((_input: unknown, _options?: SetupOptions) =>
        Promise.resolve({ exitCode: 0 }),
      ),
      removeWorktree: mock(async () => {}),
    },
    state: {
      appState: { workDir: '/repo' },
      transcriptContainer: {
        children: transcript,
        addChild: (component: Component) => transcript.push(component),
        removeChild: (component: Component) => transcript.splice(transcript.indexOf(component), 1),
      },
      ui: { requestRender: mock() },
    },
    mountEditorReplacement: mock((panel: Component & Focusable) => {
      mounted = panel;
    }),
    restoreEditor: mock(() => {
      mounted = undefined;
    }),
    applyWorkLocation: mock(async () => {}),
    showError: mock(),
    exitWithError: mock(),
    stop: mock(async () => {}),
  };
  const controller = new WorktreeCreationController(host as unknown as WorktreeCreationHost);
  const text = (): string =>
    stripVTControlCharacters(
      transcript.map((component) => component.render(120).join('\n')).join('\n'),
    );
  const picker = async (title: string): Promise<Component & Focusable> => {
    await waitForAssertion(() => {
      expect(mounted).toBeDefined();
    });
    expect(stripVTControlCharacters(mounted!.render(80).join('\n'))).toContain(title);
    return mounted!;
  };
  return { host, controller, text, picker };
}

beforeEach(() => {
  savedHome = process.env['HOME'];
  savedProfile = process.env['USERPROFILE'];
  process.env['HOME'] = '/home/me';
  process.env['USERPROFILE'] = '/home/me';
});

afterEach(() => {
  if (savedHome === undefined) delete process.env['HOME'];
  else process.env['HOME'] = savedHome;
  if (savedProfile === undefined) delete process.env['USERPROFILE'];
  else process.env['USERPROFILE'] = savedProfile;
});

describe('WorktreeCreationController', () => {
  it('creates the worktree and applies the work location', async () => {
    const { host, controller, text } = makeHost();
    host.harness.createWorktree.mockImplementation(
      succeed(
        createdWorktree({
          copiedFiles: ['.env', 'a/.env.local', 'b', 'c', 'd'],
          sourceDirty: true,
          cwdFallback: true,
        }),
      ),
    );
    host.state.appState.workDir = '/repo/packages/foo';

    await controller.run({ name: 'fix-login', base: 'v1.2.0' });

    expect(host.harness.createWorktree).toHaveBeenCalledWith(
      { cwd: '/repo/packages/foo', name: 'fix-login', base: 'v1.2.0' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(host.applyWorkLocation).toHaveBeenCalledWith({
      cwd: WORKTREE_PATH,
      projectRoot: '/repo',
      isGitRepo: true,
      worktree: { root: WORKTREE_PATH, name: 'fix-login', repoRoot: '/repo' },
    });
    expect(text()).toContain(t('tui.worktree.progress.entered', { name: 'fix-login' }));
    expect(text()).toContain(t('tui.worktree.progress.sourceDirty', { path: '/repo' }));
    expect(controller.busy).toBe(false);
  });

  it('exits with the engine message when the check step fails', async () => {
    const { host, controller } = makeHost();
    host.harness.createWorktree.mockImplementation(
      (_input: unknown, options: CreateOptions | undefined) => {
        emitUntil(options?.onEvent, 'check');
        return Promise.reject(
          new KimiError(
            ErrorCodes.WORKTREE_ALREADY_EXISTS,
            `A worktree already exists at ${WORKTREE_PATH}.`,
            { details: { path: WORKTREE_PATH } },
          ),
        );
      },
    );

    await controller.run({ name: 'fix-login' });

    expect(host.exitWithError).toHaveBeenCalledWith(
      [
        t('tui.worktree.status.errorLine', {
          message: `A worktree already exists at ${WORKTREE_PATH}.`,
        }),
        t('tui.worktree.status.alreadyExistsHint'),
      ].join('\n'),
    );
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
    expect(host.applyWorkLocation).not.toHaveBeenCalled();
  });

  it('hands a refused request back to the caller without exiting', async () => {
    const { host, controller, text } = makeHost();
    const refusal = new KimiError(
      ErrorCodes.WORKTREE_INVALID_NAME,
      'Worktree names cannot contain spaces.',
    );
    host.harness.createWorktree.mockImplementation(
      (_input: unknown, options: CreateOptions | undefined) => {
        emitUntil(options?.onEvent, 'check');
        return Promise.reject(refusal);
      },
    );
    const onRejected = mock();
    const onAccepted = mock();

    await controller.run({ name: 'fix login' }, { onRejected, onAccepted });

    expect(onRejected).toHaveBeenCalledWith(refusal);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(host.exitWithError).not.toHaveBeenCalled();
    expect(text()).toBe('');
    expect(controller.busy).toBe(false);
  });

  it('does not claim to have entered a worktree the caller could not enter', async () => {
    const { controller, text } = makeHost();

    await controller.run({}, { enter: () => Promise.resolve(false) });

    expect(text()).not.toContain(t('tui.worktree.progress.entered', { name: 'fix-login' }));
    expect(controller.busy).toBe(false);
  });

  it('rejects before creating a worktree when beforeCreate throws', async () => {
    const { host, controller, text } = makeHost();
    const onRejected = mock();

    await controller.run(
      { name: 'fix-login', mode: 'move' },
      {
        beforeCreate: () => {
          throw new Error('Background task is still running.');
        },
        onRejected,
      },
    );

    expect(host.harness.createWorktree).not.toHaveBeenCalled();
    expect(onRejected).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Background task is still running.' }),
    );
    expect(text()).toBe('');
  });

  it('reports moved session completion and preserves the created worktree if moving throws', async () => {
    const { controller, text } = makeHost();

    await controller.run({ name: 'fix-login', mode: 'move' }, { enter: () => Promise.resolve(true) });
    expect(text()).toBe(
      ['', `✓ ${t('tui.worktree.progress.moved', { name: 'fix-login' })}`].join('\n'),
    );

    const failed = makeHost();
    const repoDir = mkdtempSync(join(tmpdir(), 'kimi-wt-sub-fail-'));
    const subDir = join(repoDir, 'packages', 'sub');
    mkdirSync(subDir, { recursive: true });
    try {
      failed.host.state.appState = { workDir: subDir, projectRoot: repoDir } as {
        workDir: string;
        projectRoot?: string;
      };
      failed.host.harness.createWorktree.mockImplementationOnce(
        succeed(createdWorktree({ repoRoot: repoDir, sourceRoot: repoDir })),
      );
      await failed.controller.run(
        { name: 'fix-login', mode: 'move' },
        {
          enter: () => {
            throw new Error('Turn is running.');
          },
        },
      );
      const normalized = failed.text().replaceAll(/\n\s+/g, ' ');
      expect(normalized).toContain(
        `✗ ${t('tui.worktree.progress.moveFailed', { name: 'fix-login' })}`,
      );
      expect(normalized).toContain('Turn is running.');
      expect(normalized).toContain(
        t('tui.worktree.progress.moveFailedStays', { path: subDir, name: 'fix-login' }),
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('runs the setup script after confirming the prompt', async () => {
    const { host, controller, text, picker } = makeHost();
    host.harness.createWorktree.mockImplementation(
      succeed(createdWorktree({ setupScript: '/repo/.kimi-code/worktree-setup.sh' })),
    );

    const run = controller.run({});
    const prompt = await picker(t('tui.worktree.choices.setupTitle'));
    prompt.handleInput!('\r');
    await run;

    expect(host.harness.runWorktreeSetupScript).toHaveBeenCalledWith(
      { worktreePath: WORKTREE_PATH, sourceRoot: '/repo' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(text()).toContain(t('tui.worktree.progress.entered', { name: 'fix-login' }));
  });

  it('skips the setup script when the prompt is skipped', async () => {
    const { host, controller, picker } = makeHost();
    host.harness.createWorktree.mockImplementation(
      succeed(createdWorktree({ setupScript: '/repo/.kimi-code/worktree-setup.sh' })),
    );

    const run = controller.run({});
    const prompt = await picker(t('tui.worktree.choices.setupTitle'));
    prompt.handleInput!('\u001B[B');
    prompt.handleInput!('\r');
    await run;

    expect(host.harness.runWorktreeSetupScript).not.toHaveBeenCalled();
    expect(host.applyWorkLocation).toHaveBeenCalled();
  });

  it('offers a choice after a failed setup script and continues when asked', async () => {
    const { host, controller, text, picker } = makeHost();
    host.harness.createWorktree.mockImplementation(
      succeed(createdWorktree({ setupScript: '/repo/.kimi-code/worktree-setup.sh' })),
    );
    host.harness.runWorktreeSetupScript.mockImplementation(
      (_input: unknown, options: SetupOptions | undefined) => {
        options?.onOutput?.('boom\n');
        return Promise.resolve({ exitCode: 2 });
      },
    );

    const run = controller.run({});
    const setupPrompt = await picker(t('tui.worktree.choices.setupTitle'));
    setupPrompt.handleInput!('\r');
    const failedPrompt = await picker(t('tui.worktree.choices.setupFailedTitle'));
    expect(text()).toContain(t('tui.worktree.progress.setupFailed', { code: '2' }));
    failedPrompt.handleInput!('\u001B[B');
    failedPrompt.handleInput!('\r');
    await run;

    expect(host.applyWorkLocation).toHaveBeenCalled();
  });

  it('reports a cancelled creation and stays idle', async () => {
    const { host, controller, text } = makeHost();
    host.harness.createWorktree.mockImplementation(
      (_input: unknown, options: CreateOptions | undefined) =>
        new Promise<CreatedWorktree>((_resolve, reject) => {
          options?.onEvent?.({ type: 'step', step: 'check', status: 'started' });
          options?.signal?.addEventListener('abort', () => {
            reject(
              new KimiError(ErrorCodes.WORKTREE_CANCELLED, 'Worktree creation cancelled'),
            );
          });
        }),
    );

    const run = controller.run({ name: 'fix-login' });
    await waitForAssertion(() => {
      expect(controller.busy).toBe(true);
    });
    expect(controller.cancel()).toBe(true);
    await run;

    expect(text()).toContain(
      t('tui.worktree.progress.cancelled', {
        path: '/repo',
      }),
    );
    expect(host.applyWorkLocation).not.toHaveBeenCalled();
    expect(controller.busy).toBe(false);
  });
});
