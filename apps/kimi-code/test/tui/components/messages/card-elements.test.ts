import { Text, TuiDomScreen, type Component, type Terminal } from '@moonshot-ai/pi-tui';
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal, type VirtualTerminalCell } from '@moonshot-ai/pi-tui/testing';
import type { GoalSnapshot, McpServerInfo, PluginInfo } from '@moonshot-ai/kimi-code-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { showMcpServers, showStatusReport, showUsage } from '#/tui/commands/info';
import { BannerComponent } from '#/tui/components/chrome/banner';
import { DeviceCodeBoxComponent } from '#/tui/components/chrome/device-code-box';
import { WelcomeComponent } from '#/tui/components/chrome/welcome';
import { CompactionComponent } from '#/tui/components/dialogs/compaction';
import { BlankLineComponent } from '#/tui/components/messages/blank-line';
import { buildGoalMarker, GoalMarkerComponent } from '#/tui/components/messages/goal-markers';
import {
  GoalCompletionMessageComponent,
  GoalSetMessageComponent,
  GoalStatusMessageComponent,
  UpcomingGoalAddedMessageComponent,
} from '#/tui/components/messages/goal-panel';
import { pluginsInfoParts, pluginsListParts } from '#/tui/components/messages/plugins-status-panel';
import { StatusMessageComponent } from '#/tui/components/messages/status-message';
import { UsagePanelComponent } from '#/tui/components/messages/usage-panel';
import { ReplayTurnBoundaryComponent } from '#/tui/components/messages/user-message';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { setRainbowDance } from '#/tui/easter-eggs/dance';
import { createTUIState } from '#/tui/kimi-tui';
import type { AppState } from '#/tui/types';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import { isTurnBoundaryComponent } from '#/tui/utils/transcript-turns';

import { copyRows, dragRows, parityAppState, screenCells, settle, type Screen } from '../../../helpers/element-parity';
import { asLines, expectMessagesDrawnAsLines, textRows, withLook, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const TRANSCRIPT_GUTTER = 1;
const NOTHING = { copied: undefined, highlighted: [] };
const USAGE_COPY = [
  'Session usage',
  'kimi  input 2k  output 250  total 2.2k',
  '',
  'Context window',
  '25%  (62.5k / 250k)',
  '',
  'Plan usage',
  '5h limit       85% used  resets in 1h',
  'Monthly limit  40% used  resets in 1h',
  'kimi 30% · code 10%',
  '',
  'Extra Usage',
  'Used this month  ¥ 240.99',
  'Monthly limit    ¥3000.00',
  'Balance          ¥ 159.01',
].join('\n');
const BLINK_MS = 500;
const OBJECTIVE =
  'Move the remaining transcript messages onto elements, keep the other screens unchanged, and measure the frame time before and after.';

const PLUGIN = {
  id: 'demo',
  displayName: 'Demo',
  version: '1.0.0',
  enabled: true,
  state: 'ok',
  skillCount: 2,
  mcpServerCount: 1,
  enabledMcpServerCount: 1,
  hookCount: 0,
  commandCount: 0,
  hasErrors: false,
  source: 'local-path',
  origin: 'custom',
  installedAt: '2026-01-01T00:00:00.000Z',
  root: '/plugins/demo',
  skills: [],
  commands: [],
  hooks: [],
  mcpServers: [{ name: 'search', runtimeName: 'plugin-demo:search', enabled: true, transport: 'stdio', command: 'node', cwd: '/srv' }],
  diagnostics: [],
} as unknown as PluginInfo;

const SERVERS: readonly McpServerInfo[] = [
  { name: 'search', transport: 'stdio', status: 'connected', toolCount: 3 },
  { name: 'ghidra', transport: 'stdio', status: 'failed', toolCount: 0, error: 'Connection closed' },
  { name: 'linear', transport: 'http', status: 'needs-auth', toolCount: 0 },
];

function goal(overrides: Partial<GoalSnapshot> = {}): GoalSnapshot {
  return {
    goalId: 'g1',
    objective: OBJECTIVE,
    status: 'active',
    turnsUsed: 7,
    tokensUsed: 128_400,
    wallClockMs: 252_000,
    budget: { turnBudget: 20, tokenBudget: null, wallClockBudgetMs: null },
    ...overrides,
  } as GoalSnapshot;
}

const welcomeStates = new WeakMap<WelcomeComponent, AppState>();

function welcome(overrides: Partial<AppState> = {}): WelcomeComponent {
  const state = { ...parityAppState(), ...overrides };
  const component = new WelcomeComponent(state);
  welcomeStates.set(component, state);
  return component;
}

function compaction(): CompactionComponent {
  return new CompactionComponent(undefined, 'keep the recent files', 'ctrl+s steers');
}

function messages(): Component[] {
  return [
    new GoalSetMessageComponent(),
    new UpcomingGoalAddedMessageComponent(),
    new GoalCompletionMessageComponent('✓ Goal complete.\nWorked 1 turn over 2m28s, using 766.9k tokens.'),
    new GoalStatusMessageComponent(goal()),
    new GoalStatusMessageComponent(goal({ status: 'paused', terminalReason: 'needs a review', completionCriterion: 'CI is green' })),
    buildGoalMarker({ kind: 'lifecycle', status: 'paused', reason: 'Paused after interruption' }, false, 'user')!,
    buildGoalMarker({ kind: 'lifecycle', status: 'active' }, false, 'model')!,
    new GoalMarkerComponent('Goal blocked', 'the model keeps failing the same test', 'warning'),
    compaction(),
    new CompactionComponent(),
    new BannerComponent({ key: 'k', tag: 'New', mainText: 'Goals can now run for hours.', subText: 'See /goal', display: 'once' }),
    new BannerComponent({ key: 'k', tag: 'Tip', mainText: null, subText: 'Press ctrl+o to expand', display: 'once' }),
    new BannerComponent({ key: 'k', tag: 'Note', mainText: '', subText: null, display: 'once' }),
    new ReplayTurnBoundaryComponent(),
    new BlankLineComponent(),
    new StatusMessageComponent('After the blank line.'),
  ];
}

function wideMessages(): Component[] {
  return [
    welcome(),
    welcome({
      model: 'k2',
      availableModels: { k2: { provider: 'kimi', model: 'kimi-k2', displayName: 'Kimi K2' } } as never,
      worktree: { name: 'fix-login', repoRoot: '/srv/project', root: '/srv/worktrees/fix-login' } as never,
      mcpServersSummary: '2 connected',
    }),
    new DeviceCodeBoxComponent({ title: 'Sign in to Kimi Code', url: 'https://example.test/device', code: 'ABCD-1234', hint: 'Press Ctrl-C to cancel' }),
    new UsagePanelComponent(() => pluginsListParts({ plugins: [PLUGIN] }), 'primary', ' Plugins (1) '),
    new UsagePanelComponent(() => pluginsInfoParts({ info: PLUGIN }), 'primary', ' demo '),
  ];
}

function refreshWelcomes(shown: readonly Component[], change: (state: AppState) => void = () => {}): void {
  for (const message of shown) {
    if (!(message instanceof WelcomeComponent)) continue;
    change(welcomeStates.get(message)!);
    message.refresh();
  }
}

async function reportCardsFromTheRegularScreen(): Promise<Component[]> {
  const state = createTUIState({
    initialAppState: {
      ...parityAppState(),
      tuiMode: 'regular',
      model: 'kimi',
      availableModels: { kimi: { provider: DEFAULT_OAUTH_PROVIDER_NAME, model: 'kimi', maxContextSize: 256_000 } },
      contextUsage: 0.25,
      contextTokens: 64_000,
      maxContextTokens: 256_000,
    },
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  (state.ui as { terminal: Terminal }).terminal = new VirtualTerminal(80, 40);
  expect(state.ui).not.toBeInstanceOf(TuiDomScreen);
  const resetAt = new Date(Date.now() + 3_600_000).toISOString();
  const host = {
    state,
    session: {
      getUsage: async () => ({ byModel: { kimi: { inputOther: 1000, inputCacheRead: 500, inputCacheCreation: 500, output: 250 } } }),
      getStatus: async () => ({}),
      listMcpServers: async () => SERVERS,
    },
    harness: {
      auth: {
        getManagedUsage: async () => ({
          kind: 'ok',
          quota: {
            usages: { limit5h: { usedRatio: 0.85, resetAt }, monthTotal: { usedRatio: 0.4, resetAt }, monthCode: { usedRatio: 0.1 } },
            extraUsage: {
              balanceCents: 15_901,
              totalCents: 300_000,
              monthlyChargeLimitEnabled: true,
              monthlyChargeLimitCents: 300_000,
              monthlyUsedCents: 24_099,
              currency: 'CNY',
            },
          },
        }),
      },
    },
    setAppState: (patch: Partial<AppState>) => Object.assign(state.appState, patch),
    showError: (message: string) => {
      throw new Error(message);
    },
  } as unknown as SlashCommandHost;
  await showUsage(host);
  await showStatusReport(host);
  await showMcpServers(host);
  return state.transcriptContainer.children.filter((child) => child instanceof UsagePanelComponent);
}

function dance(phase: number): void {
  setRainbowDance({ colored: true, phase, start: () => {}, stop: () => {}, dispose: () => {} });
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

function styleAt(screen: Screen, text: string, offset = 0): string {
  const cell = cellAt(screen, text, offset);
  return `${String(cell.fg)}/${String(cell.bg)}${cell.bold ? ' bold' : ''}${cell.dim ? ' dim' : ''}`;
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
  setRainbowDance(undefined);
  vi.useRealTimers();
  copies.length = 0;
});

describe('goal, report card, compaction and chrome messages as elements', () => {
  it('are drawn by their own elements', async () => {
    const shown = [...messages(), welcome(), new DeviceCodeBoxComponent({ title: 'Sign in', url: 'https://example.test/device', code: 'ABCD-1234' })];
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
      'after the compaction header blinks off': (shown) => {
        const compacting = shown.find((message) => message instanceof CompactionComponent)!;
        if (compacting.render(80).join('\n').includes(STATUS_BULLET)) vi.advanceTimersByTime(BLINK_MS);
      },
      'after one compaction finishes and the other is cancelled': (shown) => {
        const [finished, cancelled] = shown.filter((message) => message instanceof CompactionComponent);
        finished!.markDone(5000, 1000, 'Kept the plan.\nDropped the old logs.');
        cancelled!.markCanceled();
      },
      'after expanding': (shown) => {
        for (const message of shown) {
          if (message instanceof CompactionComponent || message instanceof GoalMarkerComponent) message.setExpanded(true);
        }
      },
    });
  });

  it('look like their rendered lines where no row is cut', async () => {
    await expectMessagesDrawnAsLines(wideMessages, {
      'after signing out': (shown) => {
        refreshWelcomes(shown, (state) => {
          state.model = '';
        });
      },
      'during the dance': (shown) => {
        dance(4);
        refreshWelcomes(shown);
      },
      'after a dance step': (shown) => {
        dance(5);
        refreshWelcomes(shown);
      },
      'after the dance': (shown) => {
        setRainbowDance(undefined);
        refreshWelcomes(shown);
      },
    }, 80);
  });

  it('keep the colors and bold of /usage, /status and /mcp cards made on the regular screen', async () => {
    await withLook({ theme: 'dark', trueColor: true }, async () => {
      const lines = await reportCardsFromTheRegularScreen();
      const elements = await reportCardsFromTheRegularScreen();
      expect(elements).toHaveLength(3);
      await withMessages(lines.map(asLines), (before) => withMessages(elements, (after) => {
        expect(styleAt(after, 'Session usage')).toContain('bold');
        expect(screenCells(after.vt)).toEqual(screenCells(before.vt));
      }, { width: 100, height: 120 }), { width: 100, height: 120 });
    });
  });

  it('hide what draws no lines', async () => {
    const boundary = new ReplayTurnBoundaryComponent();
    const empty = new GoalCompletionMessageComponent('  ');
    for (const message of [boundary, empty]) {
      expect(message.render(80)).toEqual([]);
      expect(message.hidden).toBe(true);
    }
    expect(new GoalCompletionMessageComponent('Done').hidden).toBe(false);
    await withMessages([new StatusMessageComponent('Before'), boundary, empty, new StatusMessageComponent('After')], (screen) => {
      expect(rowsOf(screen, 'Before', 2)).toEqual(['  Before', '  After']);
    });
  });

  it('count a replayed goal continuation as the start of a turn', () => {
    const boundary = new ReplayTurnBoundaryComponent();
    markTranscriptComponent(boundary, { id: 'replayed', kind: 'user', turnId: 'replay:3', renderMode: 'plain', content: '' });
    expect(isTurnBoundaryComponent(boundary)).toBe(true);
  });

  it('copy their text without bullets, bars, borders, labels, key hints or the logo', async () => {
    const marker = new GoalMarkerComponent('Goal blocked', 'the model keeps failing', 'warning');
    const shown = [
      new GoalSetMessageComponent(),
      new GoalCompletionMessageComponent('✓ Goal complete.\nWorked 1 turn over 2m28s, using 766.9k tokens.'),
      new GoalStatusMessageComponent(goal({ objective: 'Ship the goal card', completionCriterion: 'CI is green' })),
      marker,
      new UsagePanelComponent(() => pluginsListParts({ plugins: [PLUGIN] }), 'primary', ' Plugins (1) '),
      new BannerComponent({ key: 'k', tag: 'New', mainText: 'Goals can now run for hours.', subText: 'See /goal', display: 'once' }),
    ];
    await withMessages(shown, async (screen) => {
      marker.setExpanded(true);
      screen.state.ui.requestRender();
      await settle(screen);
      expect(await copyRows(screen, copies, 'Goal set', 'See /goal')).toBe(
        [
          'Goal set',
          '',
          '✓ Goal complete.',
          'Worked 1 turn over 2m28s, using 766.9k tokens.',
          '',
          'Ship the goal card',
          '✓ CI is green',
          '',
          'Running    4m 12s',
          'Turns      7',
          'Tokens     125k',
          'Stop       after 20 turns (7/20)',
          '',
          'the model keeps failing',
          'Demo (demo) 1.0.0 [local-path] [third-party] | enabled',
          'skills: 2 | 1/1 mcp',
          '',
          'New Goals can now run for hours.',
          'See /goal',
        ].join('\n'),
      );
    }, { width: 100, height: 80 });

    const block = compaction();
    block.markDone(5000, 1000, 'Kept the plan.');
    const chrome = [
      welcome(),
      new DeviceCodeBoxComponent({ title: 'Sign in to Kimi Code', url: 'https://example.test/device', code: 'ABCD-1234', hint: 'Press Ctrl-C to cancel' }),
      block,
    ];
    await withMessages(chrome, async (screen) => {
      block.setExpanded(true);
      screen.state.ui.requestRender();
      await settle(screen);
      expect(await copyRows(screen, copies, 'Welcome', 'Kept the plan')).toBe(
        [
          'Welcome to Kimi Code!',
          'Send /help for help information.',
          '',
          'Directory:\t/tmp/kimi-test',
          'Session:\tsess-1',
          'Model:\ttest-model',
          'Version:\t0.0.0-test',
          '',
          'Sign in to Kimi Code',
          '',
          'Visit the URL below in your browser to authorize:',
          'https://example.test/device',
          '',
          'Verification code:\tABCD-1234',
          '',
          'keep the recent files',
          'Kept the plan.',
        ].join('\n'),
      );
    }, { width: 100, height: 80 });
  });

  it('copy the reason a goal is blocked without its label or key, and select nothing from a drag that starts on them', async () => {
    const marker = new GoalMarkerComponent('Goal blocked', 'the model keeps failing the same test', 'warning');
    await withMessages([new Text('Before the goal.', 0, 0), marker], async (screen) => {
      for (const start of ['Goal blocked', '(ctrl+o)']) {
        expect(await dragRows(screen, copies, start, start), start).toEqual(NOTHING);
      }
      marker.setExpanded(true);
      screen.state.ui.requestRender();
      await settle(screen);
      expect(await dragRows(screen, copies, 'Before the goal.', 'the model keeps')).toEqual({
        copied: 'Before the goal.\nthe model keeps failing the same test',
        highlighted: ['Before the goal.', 'the model keeps failing the same test'],
      });
      expect(await dragRows(screen, copies, 'Goal blocked', 'the model keeps')).toEqual(NOTHING);
    });
  });

  it('copy the instruction and the summary of a compaction without its title line, and select nothing from a drag that starts on it', async () => {
    const block = compaction();
    block.markDone(14214, 23083, 'Kept the plan.\nDropped the old logs.');
    await withMessages([new Text('Before the compaction.', 0, 0), block], async (screen) => {
      for (const start of ['Compaction complete', '(14214 → 23083 tokens)', '(Ctrl-O to show']) {
        expect(await dragRows(screen, copies, start, 'keep the recent files'), start).toEqual(NOTHING);
      }
      block.setExpanded(true);
      screen.state.ui.requestRender();
      await settle(screen);
      expect(await dragRows(screen, copies, 'Before the compaction.', 'Dropped the old logs.')).toEqual({
        copied: 'Before the compaction.\n\nkeep the recent files\nKept the plan.\nDropped the old logs.',
        highlighted: ['Before the compaction.', 'keep the recent files', 'Kept the plan.', 'Dropped the old logs.'],
      });
      expect(await dragRows(screen, copies, '(Ctrl-O to hide', 'Dropped the old logs.')).toEqual(NOTHING);
    }, { width: 100 });
    block.dispose();
  });

  it('copy the numbers of a /usage card without its bars or the label on its border, and select nothing from a drag that starts on them', async () => {
    const [usage] = await reportCardsFromTheRegularScreen();
    await withMessages([usage!], async (screen) => {
      const across = await dragRows(screen, copies, 'Session usage', 'Balance');
      expect(across.copied).toBe(USAGE_COPY);
      expect(across.highlighted.join('\n')).not.toMatch(/[█░]/);
      for (const start of ['Usage', '█', '░']) {
        expect(await dragRows(screen, copies, start, 'Balance'), start).toEqual(NOTHING);
      }
    }, { width: 100, height: 60 });
  });

  it('cut a long row with one ellipsis colored like the text it cuts, and copy the whole row', async () => {
    const card = (): Component => new UsagePanelComponent(() => pluginsListParts({ plugins: [PLUGIN] }), 'primary', ' Plugins (1) ');
    await drawnBoth(card, 44, (lines, elements) => {
      expect(rowsOf(lines, 'Demo', 1)).toEqual(['  │ Demo (demo) 1.0.0 [local-path] [t... │']);
      expect(rowsOf(elements, 'Demo', 1)).toEqual(['  │ Demo (demo) 1.0.0 [local-path] [thi… │']);
    });
    await withMessages([card()], async (screen) => {
      expect(await copyRows(screen, copies, 'Demo', 'skills')).toBe(
        'Demo (demo) 1.0.0 [local-path] [third-party] | enabled\nskills: 2 | 1/1 mcp',
      );
    }, { width: 44 });
    const box = (): Component => new DeviceCodeBoxComponent({ title: 'Sign in to Kimi Code', url: 'https://example.test/device', code: 'ABCD-1234' });
    for (const [message, cut] of [[box, 'Visit'], [() => welcome(), 'Send /help']] as const) {
      await drawnBoth(message, 44, (lines, elements) => {
        expect(rowsOf(elements, cut, 1)).toEqual(rowsOf(lines, cut, 1));
        expect(rowsOf(elements, cut, 1)[0]).toContain('…');
        expect(styleAt(lines, '…')).not.toBe(styleAt(lines, cut));
        expect(styleAt(elements, '…')).toBe(styleAt(elements, cut));
      });
    }
  });

  it('switch the welcome to its short form below 24 columns and back', async () => {
    await drawnBoth(() => welcome(), 24, (lines, elements) => {
      expect(rowsOf(lines, 'Welcome', 3)).toEqual(['Welcome to Kimi Code!', 'Send /help for help i…', 'Model: test-model']);
      expect(rowsOf(elements, 'Welcome', 3)).toEqual(rowsOf(lines, 'Welcome', 3));
    });
    await withMessages([welcome()], async (screen) => {
      screen.vt.resize(24, 40);
      await settle(screen);
      expect(rowsOf(screen, 'Welcome', 3)).toEqual(['Welcome to Kimi Code!', 'Send /help for help i…', 'Model: test-model']);
      screen.vt.resize(80, 40);
      await settle(screen);
      const [title, prompt] = rowsOf(screen, 'Welcome', 2);
      expect(title).toMatch(/^│ {2}▐█▛█▛█▌ {2}Welcome to Kimi Code! +│$/);
      expect(prompt).toMatch(/^│ {2}▐█████▌ {2}Send \/help for help information\. +│$/);
    });
  });

  it('indent every row of a wrapped compaction instruction, where the lines indented only the first', async () => {
    const block = (): Component =>
      new CompactionComponent(undefined, 'keep the recent files and the plan, and drop the old build logs', undefined);
    await drawnBoth(block, 44, (lines, elements) => {
      expect(rowsOf(lines, 'keep the', 2)).toEqual(['  keep the recent files and the plan, and', 'drop the old build logs']);
      expect(rowsOf(elements, 'keep the', 2)).toEqual(['  keep the recent files and the plan, and', '  drop the old build logs']);
    });
  });

  it('update a compaction in place, keeping its elements and a selection over them', async () => {
    const block = compaction();
    await withMessages([new Text('Before the compaction.', 0, 0), block], async (screen) => {
      const before = descendants(block);
      const rows = screen.vt.getViewport();
      const top = rows.findIndex((row) => row.includes('Before the compaction.'));
      const instruction = rows.findIndex((row) => row.includes('keep the recent files'));
      const end = `${String(rows[instruction]!.indexOf('files') + 6)};${String(instruction + 1)}`;
      screen.vt.sendInput(`\u001B[<0;${String(rows[top]!.indexOf('Before') + 1)};${String(top + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;${end}M`);
      await settle(screen);

      vi.advanceTimersByTime(BLINK_MS);
      block.markDone(5000, 1000, 'Kept the plan.');
      block.setExpanded(true);
      screen.state.ui.requestRender();
      await settle(screen);
      expect(rowsOf(screen, 'Compaction complete', 3)).toEqual([
        '● Compaction complete (5000 → 1000 tokens) (Ctrl-O to hide compaction summary)',
        '  keep the recent files',
        '  Kept the plan.',
      ]);
      expect(before.every((element) => descendants(block).includes(element))).toBe(true);

      screen.vt.sendInput(`\u001B[<0;${end}m`);
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies.at(-1)).toBe('Before the compaction.\n\nkeep the recent files');
    }, { width: 100 });
    block.dispose();
  });
});
