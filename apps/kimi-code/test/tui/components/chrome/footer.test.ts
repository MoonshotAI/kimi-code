import { afterEach, beforeEach, describe, expect, it, jest, onTestFinished } from 'bun:test';
import { stripVTControlCharacters } from 'node:util';

import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';
import type { TuiMouseEvent } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import { FooterComponent } from '#/tui/components/chrome/footer';
import {
  BRAILLE_SPINNER_FRAMES,
  BRAILLE_SPINNER_INTERVAL_MS,
} from '#/tui/constant/rendering';
import { getTranscriptGroupingTip } from '#/tui/constant/tips';
import { setRainbowDance, type RainbowDanceController } from '#/tui/easter-eggs/dance';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import type { AppState } from '#/tui/types';
import { SYSTEM_RENDER_CLOCK } from '#/utils/render-clock';
import { createEmptySessionStats } from '#/tui/utils/session-stats';
import * as actualGitStatus from '#/utils/git/git-status';
import { waitForAssertion } from '#test/helpers/waitFor';

function lineAt(lines: readonly string[], index: number): string {
  return lines[index] ?? '';
}

const gitStatusMocks = (() => ({
  createGitStatusCache: jest.fn(),
}))();

jest.mock('#/utils/git/git-status', () => ({
  ...actualGitStatus,
  createGitStatusCache: gitStatusMocks.createGitStatusCache,
}));

beforeEach(() => {
  gitStatusMocks.createGitStatusCache.mockClear();
  gitStatusMocks.createGitStatusCache.mockImplementation(() => ({
    getStatus: jest.fn(() => null),
    refresh: jest.fn(),
    dispose: jest.fn(),
  }));
});

const TRUECOLOR_PATTERN = /\[38;2;(\d+);(\d+);(\d+)m/g;

function truecolorCodes(text: string): Set<string> {
  const codes = new Set<string>();
  for (const match of text.matchAll(TRUECOLOR_PATTERN)) {
    codes.add(`${match[1]},${match[2]},${match[3]}`);
  }
  return codes;
}

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

/** Line 2 of the footer at test width, where the transient hint renders. */
function footerLine2(footer: FooterComponent): string {
  const [, line = ''] = footer.render(140);
  return stripAnsi(line);
}

// Dark dance colors the footer never uses outside of /dance.
const RAINBOW_CYAN = '91,192,190';
const RAINBOW_GREEN = '78,200,126';

function setDanceView(colored: boolean, phase: number): void {
  const dance: RainbowDanceController = {
    colored,
    phase,
    start: () => {},
    stop: () => {},
    dispose: () => {},
  };
  setRainbowDance(dance);
}

const appState: AppState = {
  version: '1.2.3',
  workDir: '/tmp/project',
  additionalDirs: [],
  sessionId: 'ses-1',
  sessionTitle: null,
  model: 'kimi-k2',
  permissionMode: 'manual',
  thinkingEffort: 'off',
  contextUsage: 0,
  cacheReadTokens: 0,
  cacheMissTokens: 0,
  cacheOtherTokens: 0,
  tokenSpeed: 0,
  tokenSpeedAverage: 0,
  sessionStats: createEmptySessionStats(),
  contextTokens: 0,
  maxContextTokens: 0,
  isCompacting: false,
  isReplaying: false,
  streamingPhase: 'idle',
  streamingStartTime: 0,
  outputTokens: 0,
  locale: 'en',
  stepRetry: null,
  planMode: false,
  specMode: false,
  inputMode: 'prompt',
  swarmMode: false,
  helloWorldMode: false,
  towerMode: false,
  theme: 'dark',
  editorCommand: null,
  notifications: { enabled: true, condition: 'unfocused' },
  upgrade: { autoInstall: true },
  transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
  availableModels: {},
  availableProviders: {},
  mcpServersSummary: null,
};

describe('FooterComponent', () => {
  it('asks the git cache to refresh and disposes it with the footer', () => {
    const refresh = jest.fn();
    const dispose = jest.fn();
    gitStatusMocks.createGitStatusCache.mockImplementation(() => ({
      getStatus: () => null,
      refresh,
      dispose,
    }));
    const footer = new FooterComponent(appState);
    footer.setGitBinding((state) => ({
      key: state.workDir,
      source: { status: async () => null, pullRequest: async () => null },
    }));
    footer.refreshGitStatus();
    expect(refresh).toHaveBeenCalledTimes(1);
    footer.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('stops the environment spinner ticker when the footer is disposed', () => {
    const footer = new FooterComponent({
      ...appState,
      environment: {
        environmentId: 'dev-box',
        type: 'ssh',
        status: 'connecting',
        cwd: '/remote/proj',
      },
    });
    const ticker = (
      footer as unknown as {
        environmentSpinner: { dispose: () => void; start: () => void; stop: () => void };
      }
    ).environmentSpinner;
    const dispose = jest.spyOn(ticker, 'dispose');

    footer.dispose();

    expect(dispose).toHaveBeenCalledTimes(1);
    expect((ticker as unknown as { timer: unknown }).timer).toBeNull();
  });

  it('shows the remote git badge from the binding and keeps it through a disconnect', () => {
    const status = {
      branch: 'feat/remote-badge',
      dirty: false,
      ahead: 0,
      behind: 0,
      diffAdded: 0,
      diffDeleted: 0,
      pullRequest: null,
    };
    gitStatusMocks.createGitStatusCache.mockImplementation(() => ({
      getStatus: () => status,
      refresh: jest.fn(),
      dispose: jest.fn(),
    }));
    const remoteState: AppState = {
      ...appState,
      environment: { environmentId: 'dev-box', type: 'ssh', status: 'ready', cwd: '/remote/proj' },
    };
    const footer = new FooterComponent(remoteState);
    footer.setGitBinding((state) => ({
      key: [state.sessionId, state.workDir, 'remote'].join('\0'),
      source: { status: async () => null, pullRequest: async () => null },
    }));

    expect(footer.render(120).join('\n')).toContain('feat/remote-badge');
    expect(gitStatusMocks.createGitStatusCache).toHaveBeenCalledTimes(1);

    footer.setState({
      ...remoteState,
      environment: {
        environmentId: 'dev-box',
        type: 'ssh',
        status: 'connecting',
        cwd: '/remote/proj',
      },
    });
    expect(gitStatusMocks.createGitStatusCache).toHaveBeenCalledTimes(1);
    expect(footer.render(120).join('\n')).toContain('feat/remote-badge');
  });

  const previousChalkLevel = chalk.level;

  beforeEach(() => {
    chalk.level = 3;
  });

  afterEach(() => {
    chalk.level = previousChalkLevel;
    setRainbowDance(undefined);
  });

  it('paints the model name in rainbow while colored', () => {
    setDanceView(true, 0);
    const footer = new FooterComponent(appState);

    const codes = truecolorCodes(footer.render(120).join('\n'));

    // "kimi-k2" spreads across the palette, pulling in colors the footer
    // never renders on its own.
    expect(codes.has(RAINBOW_CYAN)).toBe(true);
    expect(codes.has(RAINBOW_GREEN)).toBe(true);
  });

  it('renders the model name in its normal color when not dancing', () => {
    const footer = new FooterComponent(appState);

    const codes = truecolorCodes(footer.render(120).join('\n'));

    expect(codes.has(RAINBOW_CYAN)).toBe(false);
    expect(codes.has(RAINBOW_GREEN)).toBe(false);
  });

  it('repaints from the active palette on the next render (no setColors needed)', () => {
    const footer = new FooterComponent(appState);
    const before = footer.render(120).join('\n');

    currentTheme.setPalette(lightColors, 'light');
    try {
      const after = footer.render(120).join('\n');
      // Reads currentTheme live, so a palette swap changes the emitted colours.
      expect(after).not.toBe(before);
    } finally {
      currentTheme.setPalette(darkColors, 'dark');
    }
  });

  it('shows the effort for an effort-capable model', () => {
    const effortModel: ModelAlias = {
      provider: 'managed:kimi-code',
      model: 'kimi-k2',
      maxContextSize: 262144,
      supportEfforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
    };
    const state: AppState = {
      ...appState,
      thinkingEffort: 'max',
      availableModels: { 'kimi-k2': effortModel },
    };
    const footer = new FooterComponent(state);

    expect(footer.render(120).join('\n')).toContain('thinking: max');
  });

  it('routes clicks on the model name and effort suffix separately', () => {
    const effortModel: ModelAlias = {
      provider: 'managed:kimi-code',
      model: 'kimi-k2',
      maxContextSize: 262144,
      supportEfforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
    };
    const state: AppState = {
      ...appState,
      thinkingEffort: 'max',
      availableModels: { 'kimi-k2': effortModel },
    };
    const footer = new FooterComponent(state);
    const onModel = jest.fn();
    const onThinking = jest.fn();
    footer.setModelSlotClickHandler(onModel);
    footer.setThinkingSlotClickHandler(onThinking);

    const line = stripAnsi(footer.render(120)[0]!);
    const modelX = line.indexOf('kimi-k2') + 1;
    const thinkingX = line.indexOf('thinking: max') + 1;
    expect(modelX).toBeGreaterThan(0);
    expect(thinkingX).toBeGreaterThan(0);

    expect(
      footer.handleMouse({ type: 'click', button: 'left', x: modelX } as TuiMouseEvent),
    ).toEqual({ handled: true });
    expect(onModel).toHaveBeenCalledTimes(1);
    expect(onThinking).not.toHaveBeenCalled();

    expect(
      footer.handleMouse({ type: 'click', button: 'left', x: thinkingX } as TuiMouseEvent),
    ).toEqual({ handled: true });
    expect(onThinking).toHaveBeenCalledTimes(1);
  });

  it('keeps the background badge clickable through the button row', () => {
    const footer = new FooterComponent(appState);
    footer.setBackgroundCounts({ bashTasks: 1, agentTasks: 0 });
    const onClick = jest.fn();
    footer.setBackgroundBadgeClickHandler(onClick);

    const line = stripAnsi(footer.render(120)[0]!);
    const x = line.indexOf('[') + 1;
    expect(x).toBeGreaterThan(0);
    expect(footer.handleMouse({ type: 'click', button: 'left', x } as TuiMouseEvent)).toEqual({
      handled: true,
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('does not show the effort for a legacy boolean model', () => {
    const plainModel: ModelAlias = {
      provider: 'managed:kimi-code',
      model: 'kimi-k2',
      maxContextSize: 262144,
      capabilities: ['thinking'],
    };
    const state: AppState = {
      ...appState,
      thinkingEffort: 'high',
      availableModels: { 'kimi-k2': plainModel },
    };
    const footer = new FooterComponent(state);
    const rendered = footer.render(120).join('\n');

    expect(rendered).toContain('thinking');
    expect(rendered).not.toContain('thinking:high');
  });

  it('shows the tower mode chip only when tower mode is on', () => {
    const on = new FooterComponent({ ...appState, towerMode: true });
    expect(on.render(120).join('\n')).toContain('tower');

    const off = new FooterComponent(appState);
    expect(off.render(120).join('\n')).not.toContain('tower');
  });

  it('shows the spec-goal phase instead of the authoring stage during a run', () => {
    const running = new FooterComponent({
      ...appState,
      specMode: true,
      specStage: 'implement',
      specGoal: { phase: 'verifying', round: 2 },
    });
    const runningLine = stripAnsi(lineAt(running.render(160), 0));
    expect(runningLine).toContain('spec-goal:verifying 2');
    expect(runningLine).not.toContain('spec:implement');

    const authoring = new FooterComponent({ ...appState, specMode: true, specStage: 'tasks' });
    expect(stripAnsi(lineAt(authoring.render(160), 0))).toContain('spec:tasks');
  });
});

describe('FooterComponent overrides', () => {
  it('shows the overridden effort list', () => {
    const effortModelWithOverride: ModelAlias = {
      provider: 'managed:kimi-code',
      model: 'kimi-k2',
      maxContextSize: 262144,
      supportEfforts: ['low', 'high', 'max'],
      defaultEffort: 'max',
      overrides: { supportEfforts: ['low', 'high'], defaultEffort: 'high' },
    };
    const state: AppState = {
      ...appState,
      thinkingEffort: 'high',
      availableModels: { 'kimi-k2': effortModelWithOverride },
    };
    const footer = new FooterComponent(state);

    expect(footer.render(120).join('\n')).toContain('thinking: high');
  });
});

describe('FooterComponent displayName override', () => {
  it('renders the overridden display name', () => {
    const state: AppState = {
      ...appState,
      model: 'kimi-k2',
      availableModels: {
        'kimi-k2': {
          provider: 'managed:kimi-code',
          model: 'kimi-k2',
          maxContextSize: 262144,
          displayName: 'Remote Name',
          overrides: { displayName: 'Custom Name' },
        },
      },
    };
    const footer = new FooterComponent(state);

    expect(footer.render(120).join('\n')).toContain('Custom Name');
    expect(footer.render(120).join('\n')).not.toContain('Remote Name');
  });
});

describe('FooterComponent line-2 hints', () => {
  function stripAnsi(text: string): string {
    return text.replaceAll(/\[[0-9;]*m/g, '');
  }

  it('shows the warning hint on line 2', () => {
    const footer = new FooterComponent(appState);
    footer.setWarningHint('Goal objective is too long');

    const line2 = stripAnsi(lineAt(footer.render(120), 1));

    expect(line2).toContain('Goal objective is too long');
  });

  it('gives the transient hint precedence, then restores the warning hint', () => {
    const footer = new FooterComponent(appState);
    footer.setWarningHint('Goal objective is too long');

    footer.setTransientHint('Press Ctrl+C again to exit');
    expect(stripAnsi(lineAt(footer.render(120), 1))).toContain('Press Ctrl+C again to exit');
    expect(stripAnsi(lineAt(footer.render(120), 1))).not.toContain('Goal objective is too long');

    footer.setTransientHint(null);
    expect(stripAnsi(lineAt(footer.render(120), 1))).toContain('Goal objective is too long');
  });

  it('clears the warning hint with null', () => {
    const footer = new FooterComponent(appState);
    footer.setWarningHint('Goal objective is too long');
    footer.setWarningHint(null);

    expect(stripAnsi(lineAt(footer.render(120), 1))).not.toContain('Goal objective is too long');
  });
});

describe('FooterComponent ctrl+o hint', () => {
  function plain(text: string): string {
    return text.replaceAll(/\[[0-9;]*m/g, '');
  }
  function line1(footer: FooterComponent, width = 160): string {
    return plain(footer.render(width)[0] ?? '');
  }

  it('shows no hint while there is no tool output to toggle', () => {
    const footer = new FooterComponent(appState);
    footer.setExpandHintProvider(() => null);
    expect(line1(footer)).not.toContain('ctrl+o');
    footer.dispose();
  });

  it('offers expand while collapsed output exists and collapse once it is shown', () => {
    const footer = new FooterComponent(appState);
    let hint: 'expand' | 'collapse' | null = 'expand';
    footer.setExpandHintProvider(() => hint);
    expect(line1(footer)).toContain('ctrl+o expand');
    hint = 'collapse';
    expect(line1(footer)).toContain('ctrl+o collapse');
    footer.dispose();
  });

  it('keeps the hint and drops the rotating tip when only one of them fits', () => {
    // Same left-hand slots without the tips: measures the space the hint competes for.
    const noTips = new FooterComponent({
      ...appState,
      statusLine: { items: ['mode', 'model', 'cwd'], command: null },
    });
    const leftWidth = plain(lineAt(noTips.render(200), 0)).trimEnd().length;
    noTips.dispose();

    const footer = new FooterComponent(appState);
    footer.setExpandHintProvider(() => 'expand');
    const narrow = line1(footer, leftWidth + 2 + 'ctrl+o expand'.length);
    expect(narrow.endsWith('ctrl+o expand')).toBe(true);
    expect(narrow).not.toContain(' | ');
    footer.dispose();
  });
});

describe('FooterComponent ctrl+o hint with a status_line command', () => {
  it('moves the hint to line 2 when a command owns line 1', async () => {
    const footer = new FooterComponent({
      ...appState,
      statusLine: { items: null, command: 'echo my-custom-status' },
    });
    footer.setExpandHintProvider(() => 'expand');
    footer.render(120);

    // The line only exists once the spawned command exits, and a run may take
    // the full 300ms ceiling on a loaded machine before the next render starts
    // another. Poll renders instead of sleeping: each render advances the
    // runner past its throttle, so the assertion observes the async result
    // rather than racing it with a fixed delay.
    await waitForAssertion(
      () => {
        expect(stripAnsi(lineAt(footer.render(120), 0))).toContain('my-custom-status');
      },
      { timeout: 2_000, interval: 25 },
    );

    const [line1, line2] = footer.render(120).map((line) => stripAnsi(line));
    expect(line1).toContain('my-custom-status');
    expect(line1).not.toContain('ctrl+o');
    expect(line2).toContain('ctrl+o expand');
    expect(line2).toContain('context:');
    footer.dispose();
  });
});

describe('transcript grouping tip', () => {
  function footerAt(state: AppState, fullscreen: boolean, step: number): FooterComponent {
    const clock = { ...SYSTEM_RENDER_CLOCK, now: () => step * 10_000 };
    return new FooterComponent(state, () => {}, clock, fullscreen);
  }

  function showsGroupingTip(state: AppState, fullscreen: boolean): boolean {
    const text = getTranscriptGroupingTip().text;
    for (let step = 0; step < 40; step += 1) {
      const footer = footerAt(state, fullscreen, step);
      const shown = footer.render(240)[0]?.includes(text) ?? false;
      footer.dispose();
      if (shown) return true;
    }
    return false;
  }

  it('appears only when the running fullscreen UI has settings that create groups', () => {
    const fullscreenState = { ...appState, tuiMode: 'fullscreen' as const };
    expect(showsGroupingTip(fullscreenState, true)).toBe(true);

    expect(showsGroupingTip({
      ...fullscreenState,
      transcript: { toolCallDensity: 'detailed', thinking: 'ungrouped' },
    }, true)).toBe(true);

    expect(showsGroupingTip({
      ...fullscreenState,
      transcript: { toolCallDensity: 'ungrouped', thinking: 'ungrouped' },
    }, true)).toBe(false);

    expect(showsGroupingTip({
      ...fullscreenState,
      transcript: { toolCallDensity: 'ungrouped', thinking: 'grouped' },
    }, true)).toBe(true);

    expect(showsGroupingTip({ ...appState, tuiMode: 'regular' }, false)).toBe(false);

    const tipText = getTranscriptGroupingTip().text;
    const showsAfterSwitch = (
      initial: AppState,
      fullscreen: boolean,
      next: AppState,
    ): boolean => {
      for (let step = 0; step < 40; step += 1) {
        const footer = footerAt(initial, fullscreen, step);
        footer.setState(next);
        const shown = footer.render(240)[0]?.includes(tipText) ?? false;
        footer.dispose();
        if (shown) return true;
      }
      return false;
    };
    expect(showsAfterSwitch(
      { ...appState, tuiMode: 'regular' },
      false,
      { ...appState, tuiMode: 'fullscreen' },
    )).toBe(false);
    expect(showsAfterSwitch(
      fullscreenState,
      true,
      { ...fullscreenState, tuiMode: 'regular' },
    )).toBe(true);
  });
});

describe('FooterComponent ctrl+o hint beside an inline tips slot', () => {
  function plain(text: string): string {
    return text.replaceAll(/\[[0-9;]*m/g, '');
  }

  it('drops the inline tip when the hint would not fit beside it', () => {
    const noTips = new FooterComponent({
      ...appState,
      statusLine: { items: ['mode', 'model', 'cwd'], command: null },
    });
    const leftWidth = plain(lineAt(noTips.render(200), 0)).trimEnd().length;
    noTips.dispose();

    const footer = new FooterComponent({
      ...appState,
      statusLine: { items: ['mode', 'tips', 'model', 'cwd'], command: null },
    });
    footer.setExpandHintProvider(() => 'expand');
    const width = leftWidth + 2 + 'ctrl+o expand'.length;
    const line1 = plain(footer.render(width)[0] ?? '');
    expect(line1.endsWith('ctrl+o expand')).toBe(true);
    expect(line1.length).toBeLessThanOrEqual(width);
    footer.dispose();
  });
});

describe('FooterComponent spinning transient hints', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('animates a spinning transient hint and stops ticking when cleared or replaced', () => {
    jest.useFakeTimers();
    const onRefresh = jest.fn();
    const footer = new FooterComponent(appState, onRefresh);
    onTestFinished(() => {
      footer.dispose();
    });

    footer.setTransientHint('Shutting down… (running shutdown hooks)', { spinning: true });
    expect(footer.getTransientHint()).toBe('Shutting down… (running shutdown hooks)');
    expect(footerLine2(footer)).toContain(
      `${BRAILLE_SPINNER_FRAMES[0]} Shutting down… (running shutdown hooks)`,
    );

    jest.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(footerLine2(footer)).toContain(
      `${BRAILLE_SPINNER_FRAMES[1]} Shutting down… (running shutdown hooks)`,
    );

    footer.setTransientHint('Closing session…', { spinning: true });
    expect(footerLine2(footer)).toContain(`${BRAILLE_SPINNER_FRAMES[1]} Closing session…`);

    footer.setTransientHint('Press Ctrl+C again to exit');
    onRefresh.mockClear();
    jest.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS * 3);
    expect(onRefresh).not.toHaveBeenCalled();
    const staticLine = footerLine2(footer);
    expect(staticLine).toContain('Press Ctrl+C again to exit');
    expect(staticLine).not.toContain(BRAILLE_SPINNER_FRAMES[0]);

    footer.setTransientHint('Shutting down…', { spinning: true });
    footer.setTransientHint(null);
    onRefresh.mockClear();
    jest.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS * 3);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(footer.getTransientHint()).toBeNull();
  });

  it('stops the transient hint spinner timer on dispose', () => {
    jest.useFakeTimers();
    const onRefresh = jest.fn();
    const footer = new FooterComponent(appState, onRefresh);
    footer.setTransientHint('Shutting down… (running shutdown hooks)', { spinning: true });
    footer.dispose();
    jest.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS * 5);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('FooterComponent worktree location', () => {
  const worktree = { root: '/tmp/wt/fix-login', name: 'fix-login', repoRoot: '/tmp/project' };
  const statusOn = (branch: string) => ({
    branch,
    dirty: true,
    ahead: 0,
    behind: 0,
    diffAdded: 3,
    diffDeleted: 1,
    pullRequest: null,
  });
  const gitSource = {
    status: () => Promise.resolve(null),
    pullRequest: () => Promise.resolve(null),
  };
  const previousChalkLevel = chalk.level;

  beforeEach(() => {
    chalk.level = 3;
    currentTheme.setPalette(darkColors, 'dark');
  });

  afterEach(() => {
    chalk.level = previousChalkLevel;
    setRainbowDance(undefined);
  });

  function firstLine(footer: FooterComponent): string {
    return lineAt(footer.render(160), 0);
  }

  function footerAt(
    state: Partial<AppState>,
    status: ReturnType<typeof statusOn> | null,
  ): FooterComponent {
    gitStatusMocks.createGitStatusCache.mockImplementation(() => ({
      getStatus: () => status,
      refresh: jest.fn(),
      dispose: jest.fn(),
    }));
    const footer = new FooterComponent({ ...appState, ...state });
    footer.setGitBinding((current) => ({ key: current.workDir, source: gitSource }));
    onTestFinished(() => {
      footer.dispose();
    });
    return footer;
  }

  it('names the worktree in the cwd slot and marks a detached HEAD', () => {
    const footer = footerAt({ workDir: worktree.root, worktree }, statusOn(''));
    const rendered = firstLine(footer);
    expect(stripVTControlCharacters(rendered)).toContain('worktree fix-login  detached [+3 -1]');
    expect(rendered).toContain(chalk.hex(darkColors.accent)('fix-login'));
    expect(stripVTControlCharacters(rendered)).not.toContain('/tmp/wt');
  });

  it('appends the path below the worktree root including dot-prefixed subdirectories', () => {
    const footer = footerAt({ workDir: `${worktree.root}/packages/foo`, worktree }, statusOn('feat/login'));
    expect(stripVTControlCharacters(firstLine(footer))).toContain(
      'worktree fix-login/packages/foo  feat/login [+3 -1]',
    );

    const dotdot = footerAt({ workDir: `${worktree.root}/..cache`, worktree }, statusOn('feat/login'));
    expect(stripVTControlCharacters(firstLine(dotdot))).toContain(
      'worktree fix-login/..cache  feat/login [+3 -1]',
    );
  });

  it('keeps the plain cwd and hides a detached HEAD outside a worktree', () => {
    const footer = footerAt({ workDir: '/tmp/project' }, statusOn(''));
    const rendered = stripVTControlCharacters(firstLine(footer));
    expect(rendered).toContain('/tmp/project');
    expect(rendered).not.toContain('worktree');
    expect(rendered).not.toContain('detached');
  });

  it('shows the remote cwd while a remote environment is bound', () => {
    const footer = footerAt(
      {
        workDir: worktree.root,
        worktree,
        environment: {
          environmentId: 'dev-box',
          type: 'ssh',
          status: 'ready',
          cwd: '/remote/work',
        },
      },
      statusOn('main'),
    );
    const rendered = stripVTControlCharacters(firstLine(footer));
    expect(rendered).toContain('/remote/work');
    expect(rendered).not.toContain('worktree fix-login');
  });
});
