import { stripVTControlCharacters } from 'node:util';

import { TuiDomScreen, type Component } from '@moonshot-ai/pi-tui';
import { AnsiComponentElement, DOM_ELEMENT, Span, type DomComponent, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal, type VirtualTerminalCell } from '@moonshot-ai/pi-tui/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BackgroundAgentStatusComponent } from '#/tui/components/messages/background-agent-status';
import { CronMessageComponent } from '#/tui/components/messages/cron-message';
import { PluginCommandComponent } from '#/tui/components/messages/plugin-command';
import { SkillActivationComponent } from '#/tui/components/messages/skill-activation';
import { NoticeMessageComponent, StatusMessageComponent } from '#/tui/components/messages/status-message';
import { SwarmModeMarkerComponent } from '#/tui/components/messages/swarm-markers';
import { WorktreeProgressComponent, type WorktreeProgress } from '#/tui/components/messages/worktree-progress';
import { BRAILLE_SPINNER_FRAMES, BRAILLE_SPINNER_INTERVAL_MS } from '#/tui/constant/rendering';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';

import { copyRows, screenCells, settle, type Screen } from '../../../helpers/element-parity';
import {
  asLines,
  expectMessagesDrawnAsLines,
  findOnScreen,
  textRows,
  withLook,
  withMessages,
} from '../../../helpers/message-parity';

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
const TRANSCRIPT_GUTTER = 1;
const LONG =
  'Connected to the staging server and loaded 14 tools, so prompts can use them from the next turn on without a restart.';
const PRICING = 'https://example.test/pricing';
const LINK = /\u001B\]8;[^;]*;([^\u0007\u001B]+)(?:\u0007|\u001B\\)(.*?)\u001B\]8;[^;]*;(?:\u0007|\u001B\\)/gs;

const RUNNING: WorktreeProgress = {
  phase: 'creating',
  name: 'fix-login',
  rows: [
    { step: 'check', status: 'done', sourceDir: SOURCE },
    { step: 'add', status: 'running', path: PATH, head: HEAD },
  ],
};
const WORKTREE_STATES: readonly WorktreeProgress[] = [
  { phase: 'creating', rows: [] },
  { phase: 'creating', rows: [{ step: 'check', status: 'running', sourceDir: SOURCE }] },
  RUNNING,
  {
    phase: 'stopped',
    name: 'fix-login',
    rows: [
      { step: 'add', status: 'done', path: PATH, head: HEAD },
      { step: 'include', status: 'done', copiedFiles: ['.env.local', 'a.txt', 'b.txt', 'c.txt', 'd.txt'] },
      { step: 'include', status: 'done', copiedFiles: [] },
    ],
  },
  { phase: 'stopped', rows: [{ step: 'check', status: 'failed', sourceDir: SOURCE, output: ['fatal: not a git repository', '', '  中文 output'] }] },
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

function messages(): Component[] {
  return [
    new StatusMessageComponent('Model switched.'),
    new StatusMessageComponent('Failed:\r\n\tfirst reason\n\n  second reason 中文 👨‍👩‍👧‍👦\n', 'error'),
    new StatusMessageComponent('Connected.', 'success'),
    new NoticeMessageComponent('Plan mode: ON', 'Plan file: /tmp/plan.md\nsecond line'),
    new NoticeMessageComponent('Session moved', undefined),
    new SkillActivationComponent('review', 'src/app.ts', 'user-slash'),
    new SkillActivationComponent('a-very-long-skill-name-'.repeat(3), undefined),
    new PluginCommandComponent('acme', 'deploy', 'prod'),
    new CronMessageComponent('Check the deploy and report anything that looks off.', {
      cron: '*/15 * * * *',
      jobId: 'job-with-a-very-long-identifier',
      missedCount: 3,
    }),
    new CronMessageComponent('multi\nline\tprompt', { stale: true }),
    new BackgroundAgentStatusComponent({ phase: 'started', headline: 'explore agent started in background', detail: 'Explore the project structure' }),
    new BackgroundAgentStatusComponent({ phase: 'completed', headline: 'bash task completed in background' }),
    new BackgroundAgentStatusComponent({ phase: 'killed', headline: 'bash task killed', detail: 'npm run dev' }),
    new SwarmModeMarkerComponent('active'),
    new SwarmModeMarkerComponent('inactive'),
    ...WORKTREE_STATES.map((state) => progress(state)),
  ];
}

function descendants(element: Element): Element[] {
  return [element, ...element.children.flatMap(descendants)];
}

function domScreen(screen: Screen): TuiDomScreen {
  const { ui } = screen.state;
  if (!(ui instanceof TuiDomScreen)) throw new Error('not drawn by TuiDomScreen');
  return ui;
}

function rowsOf(screen: Screen, from: string, count: number): string[] {
  const rows = textRows(screen).map((row) => row.slice(TRANSCRIPT_GUTTER));
  const top = rows.findIndex((row) => row.includes(from));
  if (top < 0) throw new Error(`no "${from}" on the screen:\n${rows.join('\n')}`);
  return rows.slice(top, top + count);
}

function cellAt(screen: Screen, text: string, offset = 0): VirtualTerminalCell {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return screen.vt.getCell(rows[y]!.indexOf(text) + offset, y);
}

function highlighted(screen: Screen, top: number, count: number): string[] {
  const { vt } = screen;
  return Array.from({ length: count }, (_, row) =>
    Array.from({ length: vt.columns }, (_, x) => {
      const cell = vt.getCell(x, top + row);
      return cell.inverse ? cell.chars : '';
    }).join(''),
  ).filter((row) => row !== '');
}

function styleAt(screen: Screen, text: string, offset = 0): string {
  const cell = cellAt(screen, text, offset);
  return `${String(cell.fg)}/${String(cell.bg)}${cell.bold ? ' bold' : ''}`;
}

function rgb(hex: string): number {
  return Number.parseInt(hex.slice(1), 16);
}

async function linksWritten(messages: readonly Component[]): Promise<string[]> {
  const write = vi.spyOn(VirtualTerminal.prototype, 'write');
  try {
    await withMessages(messages, () => {});
    const output = write.mock.calls.map(([data]) => data).join('');
    const links = [...output.matchAll(LINK)].map(([, href, text]) => `${stripVTControlCharacters(text!)} -> ${href!}`);
    return [...new Set(links)];
  } finally {
    write.mockRestore();
  }
}

function hints(): Component[] {
  return [
    new StatusMessageComponent(['Use ', { command: '/dance off' }, ' to stop.']),
    new StatusMessageComponent(['Upgrade: ', { text: PRICING, href: PRICING }], 'warning'),
  ];
}

async function drawnBoth(message: () => Component, width: number, run: (lines: Screen, elements: Screen) => void): Promise<void> {
  await withLook({ theme: 'dark', trueColor: true }, () =>
    withMessages([asLines(message())], (lines) => withMessages([message()], (elements) => {
      run(lines, elements);
    }, { width }), { width }),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  copies.length = 0;
});

describe('status messages as elements', () => {
  it('are drawn by their own elements', async () => {
    const shown = messages();
    await withMessages(shown, (screen) => {
      const wrapped = descendants(domScreen(screen).document.root)
        .filter((element): element is AnsiComponentElement => element instanceof AnsiComponentElement)
        .map((element) => element.component);
      for (const message of shown) {
        expect(wrapped).not.toContain(message);
        expect((message as DomComponent)[DOM_ELEMENT]().isConnected).toBe(true);
      }
    }, { height: 200 });
  });

  it('look like their rendered lines', async () => {
    await expectMessagesDrawnAsLines(messages, {
      'after a spinner frame': () => {
        vi.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS);
      },
      'after the worktree steps change': (shown) => {
        for (const message of shown) if (message instanceof WorktreeProgressComponent) message.update(WORKTREE_STATES[3]!);
      },
    });
  });

  it('hide an empty status, which renders no lines', async () => {
    const empty = new StatusMessageComponent('');
    expect(empty.render(80)).toEqual([]);
    expect(empty.hidden).toBe(true);
    const shown = new StatusMessageComponent('Shown');
    expect(shown.render(80)).not.toEqual([]);
    expect(shown.hidden).toBe(false);
    await withMessages([new StatusMessageComponent('Before'), empty, new StatusMessageComponent('After')], (screen) => {
      expect(rowsOf(screen, 'Before', 2)).toEqual(['  Before', '  After']);
    });
  });

  it('indent every row of a wrapped or multiline text, where the lines indented only the first', async () => {
    await drawnBoth(() => new StatusMessageComponent(LONG, 'success'), 44, (lines, elements) => {
      expect(rowsOf(lines, 'Connected', 3)).toEqual([
        '  Connected to the staging server and',
        'loaded 14 tools, so prompts can use them',
        'from the next turn on without a restart.',
      ]);
      expect(rowsOf(elements, 'Connected', 3)).toEqual([
        '  Connected to the staging server and',
        '  loaded 14 tools, so prompts can use them',
        '  from the next turn on without a restart.',
      ]);
    });
    await drawnBoth(() => new NoticeMessageComponent('Rejected: Run command — "first\nsecond"', 'detail'), 80, (lines, elements) => {
      expect(rowsOf(lines, 'Rejected', 3)).toEqual(['  Rejected: Run command — "first', 'second"', '  detail']);
      expect(rowsOf(elements, 'Rejected', 3)).toEqual(['  Rejected: Run command — "first', '  second"', '  detail']);
    });
    await drawnBoth(() => new SkillActivationComponent('review', 'x '.repeat(30)), 44, (lines, elements) => {
      expect(rowsOf(lines, 'x x', 2)).toEqual([`  ${'x '.repeat(20).trimEnd()}`, 'x '.repeat(10).trimEnd()]);
      expect(rowsOf(elements, 'x x', 2)).toEqual([`  ${'x '.repeat(20).trimEnd()}`, `  ${'x '.repeat(10).trimEnd()}`]);
    });
  });

  it('color the ellipsis of a cut line like the text it cuts', async () => {
    await drawnBoth(() => new SwarmModeMarkerComponent('active'), 10, (lines, elements) => {
      expect(rowsOf(lines, 'Swarm', 1)).toEqual(['● Swarm…']);
      expect(rowsOf(elements, 'Swarm', 1)).toEqual(['● Swarm…']);
      expect(styleAt(lines, '…')).not.toBe(styleAt(lines, 'Swarm'));
      expect(styleAt(elements, '…')).toBe(styleAt(elements, 'Swarm'));
    });
  });

  it('draw a command bold in the primary color and a link with its address, as the lines did', async () => {
    await withLook({ theme: 'dark', trueColor: true }, async () => {
      expect(hints().map((hint) => hint.render(80))).toEqual([
        new StatusMessageComponent(`Use ${currentTheme.boldFg('primary', '/dance off')} to stop.`).render(80),
        new StatusMessageComponent(`Upgrade: ${toTerminalHyperlink(PRICING, PRICING)}`, 'warning').render(80),
      ]);
      await withMessages(hints().map(asLines), (lines) =>
        withMessages(hints(), (elements) => {
          expect(screenCells(elements.vt)).toEqual(screenCells(lines.vt));
          expect(cellAt(elements, '/dance off')).toMatchObject({ fg: rgb(darkColors.primary), bold: true });
          expect(cellAt(elements, 'Use')).toMatchObject({ fg: rgb(darkColors.textDim), bold: false });
        }),
      );
      expect(await linksWritten(hints())).toEqual([`${PRICING} -> ${PRICING}`]);
      expect(await linksWritten(hints().map(asLines))).toEqual([`${PRICING} -> ${PRICING}`]);
    });
  });

  it('recolor a command after a theme switch, where the lines keep the color they were drawn with', async () => {
    await withLook({ theme: 'dark', trueColor: true }, () =>
      withMessages(hints().map(asLines), (lines) =>
        withMessages(hints(), async (elements) => {
          currentTheme.setPalette(lightColors);
          for (const { state } of [lines, elements]) {
            state.transcriptContainer.invalidate();
            state.ui.requestRender();
          }
          await Promise.all([settle(lines), settle(elements)]);
          expect(cellAt(lines, 'Use').fg).toBe(rgb(lightColors.textDim));
          expect(cellAt(elements, 'Use').fg).toBe(rgb(lightColors.textDim));
          expect(cellAt(lines, '/dance off').fg).toBe(rgb(darkColors.primary));
          expect(cellAt(elements, '/dance off').fg).toBe(rgb(lightColors.primary));
        }),
      ),
    );
  });

  it('link the path in a notice to its file', async () => {
    const notice = new NoticeMessageComponent('Export complete', '/tmp/kimi export.zip', 'file:///tmp/kimi%20export.zip');
    expect(notice.render(80).join('\n')).toContain(
      currentTheme.fg('textDim', toTerminalHyperlink('/tmp/kimi export.zip', 'file:///tmp/kimi%20export.zip')),
    );
    const links = descendants(notice).filter((element): element is Span => element instanceof Span && element.href !== undefined);
    expect(links.map((link) => [link.textContent, link.href])).toEqual([['/tmp/kimi export.zip', 'file:///tmp/kimi%20export.zip']]);
    await withLook({ theme: 'dark', trueColor: true }, () =>
      withMessages([notice], (screen) => {
        expect(rowsOf(screen, 'Export complete', 2)).toEqual(['  Export complete', '  /tmp/kimi export.zip']);
      }),
    );
  });

  it('copy their text without markers or indentation, and are found by search', async () => {
    const shown = [
      new StatusMessageComponent('First status.\nSecond line.'),
      new NoticeMessageComponent('Plan mode: ON', 'Plan file: /tmp/plan.md'),
      new SkillActivationComponent('review', 'src/app.ts', 'user-slash'),
      new CronMessageComponent('Check the deploy.', { cron: '0 9 * * *' }),
      new BackgroundAgentStatusComponent({ phase: 'failed', headline: 'explore agent failed', detail: 'boom' }),
      new SwarmModeMarkerComponent('ended'),
      progress(WORKTREE_STATES[3]!),
    ];
    await withMessages(shown, async (screen) => {
      expect(await copyRows(screen, copies, 'First status.', 'Copied 5 files')).toBe(
        [
          'First status.\nSecond line.',
          'Plan mode: ON\nPlan file: /tmp/plan.md',
          'Activated skill: review\nsrc/app.ts',
          'Scheduled reminder fired\n0 9 * * *\nCheck the deploy.',
          'explore agent failed (boom)',
          'Swarm ended',
          [
            'Creating worktree fix-login',
            `Created ${PATH}  detached at abcdef1`,
            'Copied 5 files from .worktreeinclude  .env.local, a.txt, b.txt +2 more',
          ].join('\n'),
        ].join('\n\n'),
      );
      expect(await findOnScreen(screen, 'Plan file')).toBe('1/1');
    }, { width: 120 });
  });

  it('highlight and copy the text of worktree steps, paths included, without their marks or indentation', async () => {
    const message = progress(RUNNING);
    const texts = ['Creating worktree fix-login', `Checked ${SOURCE}`, `Creating ${PATH}`];
    await withMessages([message], async (screen) => {
      expect(await copyRows(screen, copies, 'Creating worktree', `Creating ${PATH}`)).toBe(texts.join('\n'));
      const top = screen.vt.getViewport().findIndex((row) => row.includes('Creating worktree'));
      expect(highlighted(screen, top, 3)).toEqual(texts);
    }, { width: 100 });
    message.dispose();
  });

  it('update a worktree progress in place, keeping its elements and a selection across its steps', async () => {
    let render = (): void => {};
    const message = progress(RUNNING, () => {
      render();
    });
    await withMessages([message], async (screen) => {
      render = () => {
        screen.state.ui.requestRender();
      };
      const before = descendants(message);
      expect(rowsOf(screen, 'Creating worktree', 3)[2]).toBe(`  ${BRAILLE_SPINNER_FRAMES[0]!} Creating ${PATH}`);

      const rows = screen.vt.getViewport();
      const top = rows.findIndex((row) => row.includes('Creating worktree'));
      screen.vt.sendInput(`\u001B[<0;${String(rows[top]!.indexOf('Creating') + 1)};${String(top + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;1;${String(top + 4)}M`);
      await settle(screen);

      vi.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS);
      message.update({ ...RUNNING, rows: [...RUNNING.rows, { step: 'include', status: 'running', copiedFiles: [] }] });
      await settle(screen);
      expect(rowsOf(screen, 'Creating worktree', 4).slice(2)).toEqual([
        `  ${BRAILLE_SPINNER_FRAMES[1]!} Creating ${PATH}`,
        `  ${BRAILLE_SPINNER_FRAMES[1]!} Copying files from .worktreeinclude`,
      ]);
      expect(before.every((element) => descendants(message).includes(element))).toBe(true);

      screen.vt.sendInput(`\u001B[<0;1;${String(top + 4)}m`);
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies.at(-1)).toBe(`Creating worktree fix-login\nChecked ${SOURCE}\nCreating ${PATH}`);
    }, { width: 100 });
    message.dispose();
  });

  it('keep a selection in the progress title when entering the worktree removes the steps', async () => {
    const message = progress(RUNNING);
    await withMessages([message], async (screen) => {
      const rows = screen.vt.getViewport();
      const top = rows.findIndex((row) => row.includes('Creating worktree'));
      const end = `${String(rows[top]!.indexOf('fix-login') + 'fix-login'.length)};${String(top + 1)}`;
      screen.vt.sendInput(`\u001B[<0;${String(rows[top]!.indexOf('Creating') + 1)};${String(top + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;${end}M`);
      await settle(screen);
      expect(highlighted(screen, top, 3)).toEqual(['Creating worktree fix-login']);

      message.update({ phase: 'entered', name: 'fix-login', sourceDir: SOURCE, sourceDirty: false });
      screen.state.ui.requestRender();
      await settle(screen);
      expect(textRows(screen).filter((row) => row.includes(SOURCE) || row.includes(PATH))).toEqual([]);
      expect(highlighted(screen, top, 3)).toEqual(['Entered worktree fix-login']);

      screen.vt.sendInput(`\u001B[<0;${end}m`);
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual(['Entered worktree fix-login']);
    }, { width: 100 });
    message.dispose();
  });

  it('copy a failed worktree step with its error output', async () => {
    const message = progress({
      phase: 'stopped',
      name: 'fix-login',
      rows: [
        { step: 'check', status: 'done', sourceDir: SOURCE },
        {
          step: 'add',
          status: 'failed',
          path: PATH,
          head: HEAD,
          output: ["fatal: a branch named 'fix-login' already exists", 'hint: pick another name'],
        },
      ],
    });
    await withMessages([message], async (screen) => {
      expect(await copyRows(screen, copies, 'Creating worktree', 'hint: pick another name')).toBe(
        [
          'Creating worktree fix-login',
          `Checked ${SOURCE}`,
          `Couldn't create ${PATH}`,
          "fatal: a branch named 'fix-login' already exists",
          'hint: pick another name',
        ].join('\n'),
      );
    }, { width: 100 });
    message.dispose();
  });

  it('keep the element of a background status that moves to the end', async () => {
    const status = new BackgroundAgentStatusComponent({ phase: 'completed', headline: 'explore agent completed' });
    const element = status[DOM_ELEMENT]();
    await withMessages([status, new StatusMessageComponent('Later status.')], async (screen) => {
      screen.state.transcriptContainer.moveChildToEnd(status);
      screen.state.ui.requestRender();
      await settle(screen);
      expect(element.isConnected).toBe(true);
      expect(status[DOM_ELEMENT]()).toBe(element);
      const rows = textRows(screen);
      expect(rows.findIndex((row) => row.includes('Later status.'))).toBeLessThan(
        rows.findIndex((row) => row.includes('explore agent completed')),
      );
    });
  });
});
