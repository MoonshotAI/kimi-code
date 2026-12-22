import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WorktreeProgressComponent, type WorktreeProgress } from '#/tui/components/messages/worktree-progress';
import { BRAILLE_SPINNER_FRAMES, BRAILLE_SPINNER_INTERVAL_MS } from '#/tui/constant/rendering';

import { copyRows, settle } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const SOURCE = '/srv/projects/a-long-project-name/with/a/nested/checkout';
const PATH = '/srv/worktrees/a-long-project-name/fix-login';
const HEAD = 'abcdef1234567890';
const OUTPUT = Array.from({ length: 12 }, (_, line) => `fatal: reason ${String(line)} ${'long '.repeat(line * 3)}`);

const RUNNING: WorktreeProgress = {
  phase: 'creating',
  name: 'fix-login',
  rows: [
    { step: 'check', status: 'done', sourceDir: SOURCE },
    { step: 'add', status: 'running', path: PATH, head: HEAD },
  ],
};
const STATES: readonly WorktreeProgress[] = [
  { phase: 'creating', rows: [] },
  { phase: 'creating', rows: [{ step: 'check', status: 'running', sourceDir: SOURCE }] },
  RUNNING,
  {
    phase: 'creating',
    name: 'fix-login',
    rows: [
      { step: 'add', status: 'done', path: PATH, head: HEAD },
      { step: 'include', status: 'running', copiedFiles: [] },
    ],
  },
  {
    phase: 'stopped',
    name: 'fix-login',
    rows: [
      { step: 'add', status: 'done', path: PATH, head: HEAD },
      { step: 'include', status: 'done', copiedFiles: ['.env.local', 'a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'] },
      { step: 'include', status: 'done', copiedFiles: [] },
    ],
  },
  { phase: 'stopped', rows: [{ step: 'check', status: 'failed', sourceDir: SOURCE, output: OUTPUT }] },
  { phase: 'stopped', rows: [{ step: 'add', status: 'failed', path: PATH, head: HEAD, output: ['', '  中文 output'] }] },
  { phase: 'stopped', rows: [{ step: 'include', status: 'failed', copiedFiles: [] }] },
  { phase: 'entered', name: 'fix-login', sourceDir: SOURCE, sourceDirty: false },
  { phase: 'moved', name: 'fix-login', sourceDir: SOURCE, sourceDirty: true, missingSubdir: 'packages/app' },
  { phase: 'move_failed', name: 'fix-login', sourceDir: SOURCE, reason: 'The session is busy.' },
  { phase: 'cancelled', sourceDir: SOURCE },
];

function progress(state: WorktreeProgress, onTick: () => void = () => {}): WorktreeProgressComponent {
  const component = new WorktreeProgressComponent(onTick);
  component.update(state);
  return component;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  copies.length = 0;
});

describe('worktree progress elements', () => {
  it('look like their rendered lines in every phase', async () => {
    await expectMessagesDrawnAsLines(() => STATES.map((state) => progress(state)), {
      'after two spinner frames': () => {
        vi.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS);
      },
      'after the last step': (messages) => {
        for (const message of messages) message.update(STATES[4]!);
      },
    });
  });

  it('spins in place, and copies the steps without their marks', async () => {
    let render = (): void => {};
    const message = progress(RUNNING, () => {
      render();
    });
    await withMessages(
      [message],
      async (screen) => {
        render = () => {
          screen.state.ui.requestRender();
        };
        const shown = (): string => screen.vt.getViewport().join('\n');
        expect(shown()).toContain(`${BRAILLE_SPINNER_FRAMES[0]!} Creating /srv`);
        vi.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS);
        await settle(screen);
        expect(shown()).toContain(`${BRAILLE_SPINNER_FRAMES[1]!} Creating /srv`);
        expect(await copyRows(screen, copies, 'Creating worktree', 'Creating /srv')).toBe(
          `Creating worktree fix-login\nChecked ${SOURCE}\nCreating ${PATH}`,
        );
        expect(await findOnScreen(screen, 'nested/checkout')).toBe('1/1');
      },
      { width: 70 },
    );
  });
});
