import type { MigrationPlan, MigrationReport, RunMigrationInput } from '@moonshot-ai/migration-legacy';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MigrationScreenComponent,
  type MigrationScreenOptions,
  type MigrationScreenResult,
} from '#/migration/migration-screen';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent, setEditorSlot, type TUIState } from '#/tui/tui-state';

import {
  asLines,
  click,
  copyRows,
  expectElementsSameAsLines,
  key,
  pastClickGuard,
  pointer,
  showOnDomHost,
  type Shown,
  type Step,
} from '../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const ENTER = '\r';
const ESC = '\u001B';

function plan(over: Partial<MigrationPlan> = {}): MigrationPlan {
  return {
    sourceHome: '/x/.kimi',
    hasConfig: true,
    hasMcp: true,
    hasUserHistory: true,
    hasSkills: true,
    hasPlans: false,
    oauthCredentials: ['kimi-code'],
    workdirs: [],
    detectedPlugins: [],
    detectedMcpOauthServers: [],
    totalSessions: 1365,
    sessionScanFailures: ['a', 'b'],
    ...over,
  } as MigrationPlan;
}

function report(full: boolean): MigrationReport {
  return {
    startedAt: 's',
    completedAt: 'e',
    migratorVersion: '0.1.1',
    source: '/x/.kimi',
    target: '/y/.kimi-code',
    summary: {
      config: {
        migrated: full,
        tuiExtracted: false,
        droppedProviders: [],
        droppedModels: [],
        droppedKeys: [],
        configConflicts: full ? ['model', 'theme'] : [],
        wroteSiblingDueToConflict: full,
        wroteTuiSibling: full,
        migratedHooks: full ? 2 : 0,
        droppedHooks: full ? 1 : 0,
        sourceUnreadable: false,
        deviceIdCopied: false,
        siblingContents: { providers: full ? ['a'] : [], models: full ? ['m', 'n'] : [], hooks: full ? 3 : 0 },
      },
      mcp: {
        mergedServers: full ? ['s'] : [],
        keptNewForConflicts: [],
        droppedServers: [],
        wroteSiblingDueToConflict: full,
        sourceUnreadable: false,
      },
      userHistory: { copied: full ? 12 : 0, skippedExisting: 0 },
      skills: { copied: full ? 1 : 0, skippedExisting: 0 },
      plans: { copied: full ? 4 : 0, skippedExisting: 0 },
      sessions: {
        scope: 'all',
        bucketsScanned: 0,
        bucketsSkippedNonlocalKaos: 0,
        bucketsSkippedNoWorkdirFound: 0,
        sessionsAttempted: 50,
        sessionsMigrated: full ? 50 : 0,
        sessionsAlreadyMigrated: 0,
        sessionsSkippedPlaceholder: 0,
        sessionsSkippedEmpty: full ? 3 : 0,
        sessionsSkippedMalformed: 0,
        sessionsFailed: full ? [{ id: 'x' }] : [],
        sessionsConflicts: full ? [{ id: 'y' }] : [],
      },
    },
    notices: {
      mcpOauthServersRequiringReauth: full ? ['o'] : [],
      oauthLoginsRequiringRelogin: [],
      detectedPlugins: full ? ['p1', 'p2'] : [],
      configConflictNotice: null,
      tuiConflictNotice: null,
      plansCopiedNotice: full ? 'Plans were copied to ~/.kimi-code/plans.' : null,
    },
  } as unknown as MigrationReport;
}

function outcome(result: MigrationScreenResult): string {
  return [result.decision, result.migrated === undefined ? '' : ` migrated ${String(result.migrated)}`].join('');
}

const shownOn = new Map<TUIState, MigrationScreenComponent>();
let lastMade: MigrationScreenComponent | undefined;

function migration(record: (picked: string) => void, options: Partial<MigrationScreenOptions> = {}) {
  const component: MigrationScreenComponent = new MigrationScreenComponent({
    plan: plan(),
    sourceHome: '/x/.kimi',
    targetHome: '/y/.kimi-code',
    onComplete: (result) => record(outcome(result)),
    requestRender: () => {
      for (const [state, shown] of shownOn) if (shown === component) state.ui.requestRender();
    },
    runMigration: async (input: RunMigrationInput) => {
      record(`run with sessions ${String(input.scope.sessions)}`);
      input.onProgress?.('config done');
      input.onSessionProgress?.(1, 2);
      return report(true);
    },
    ...options,
  });
  lastMade = component;
  return component;
}

const mount = (state: TUIState, shown: Shown): void => {
  shownOn.set(state, lastMade!);
  setEditorSlot(state, shown);
};

const act =
  (change: (component: MigrationScreenComponent) => void): Step =>
  (screen) => {
    change(shownOn.get(screen.state)!);
    screen.state.ui.requestRender();
  };

const switchTheme: Step = (screen) => {
  currentTheme.setPalette(lightColors);
  invalidateThemedContent(screen.state);
  screen.state.ui.requestRender(true);
};

function expectSameAsLines(
  steps: readonly Step[],
  options: Partial<MigrationScreenOptions> = {},
  width = 100,
): Promise<readonly string[]> {
  return expectElementsSameAsLines<string>((record) => migration(record, options), steps, {
    width,
    height: 40,
    mount,
  });
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  shownOn.clear();
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('MigrationScreenComponent on the new host', () => {
  it('asks, migrates and reports as the lines did', async () => {
    const picked = await expectSameAsLines([
      key(DOWN),
      key(DOWN),
      key(UP),
      key(UP),
      key(ENTER),
      key(DOWN),
      key(ENTER),
      key(ENTER),
    ]);
    expect(picked).toEqual(['run with sessions true', 'now migrated true']);
  });

  it('asks only for the scope when the decision is skipped, as the lines did', async () => {
    const picked = await expectSameAsLines([key(DOWN), key(ESC)], {
      plan: plan({ totalSessions: 0, sessionScanFailures: [] }),
      skipDecisionStep: true,
    });
    expect(picked).toEqual(['later']);
  });

  it('shows the progress of each step and of the sessions as the lines did', async () => {
    await expectSameAsLines([
      act((screen) => screen._testEnterProgress()),
      act((screen) => screen._testUpdateStep('config done')),
      act((screen) => screen._testUpdateSessionProgress(32, 50)),
      act((screen) => screen._testUpdateStep('mcp done')),
      act((screen) => screen._testUpdateStep('sessions done')),
    ]);
  });

  it('reports nothing to migrate and a failure with or without a reason, as the lines did', async () => {
    expect(await expectSameAsLines([act((screen) => screen._testShowResult(report(false))), key(ENTER)])).toEqual([
      'now migrated true',
    ]);
    expect(await expectSameAsLines([act((screen) => screen.showFailure(new Error('disk full'))), key(ENTER)])).toEqual(
      ['now migrated false'],
    );
    await expectSameAsLines([act((screen) => screen.showFailure())]);
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines([switchTheme, act((screen) => screen._testShowResult(report(true)))]);
  });

  it('selects the choice under the pointer and picks it on a click, where the lines did not react', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const picked: string[] = [];
        const screenComponent = migration((value) => picked.push(value));
        if (asElements) Object.assign(screenComponent, { handleMouse: () => undefined });
        const screen = await showOnDomHost(asElements ? screenComponent : asLines(screenComponent), {
          width: 100,
          height: 40,
          mount,
        });
        const pointed = (): string[] =>
          screen.vt.getViewport().filter((row) => row.includes('❯')).map((row) => row.trim());
        const settle = async (): Promise<void> => {
          for (let frame = 0; frame < 3; frame++) await screen.vt.waitForRender();
        };
        try {
          pointer(35, 'Never ask again')(screen);
          await settle();
          const hovered = pointed();
          pastClickGuard(screen);
          click('Migrate now')(screen);
          await settle();
          const asked = pointed();
          if (screen.vt.getViewport().some((row) => row.includes('Config only'))) click('Config only')(screen);
          await settle();
          const reported = screen.vt.getViewport().some((row) => row.includes('Migration complete'));
          return { hovered, asked, reported, picked };
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown[0]).toEqual({ hovered: ['❯ Migrate now'], asked: ['❯ Migrate now'], reported: false, picked: [] });
    expect(shown[1]).toEqual({
      hovered: ['❯ Never ask again'],
      asked: ['❯ Config only'],
      reported: true,
      picked: ['run with sessions false'],
    });
  });

  it('ends a cut row with one …, where the lines ended it with ...', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const screenComponent = migration(vi.fn());
        const screen = await showOnDomHost(asElements ? screenComponent : asLines(screenComponent), {
          width: 40,
          mount,
        });
        try {
          return screen.vt.getViewport().find((row) => row.includes('1365 sessions'))?.trimEnd();
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown).toEqual(['    1365 sessions · config · mcp.jso...', '    1365 sessions · config · mcp.json …']);
  });

  it('copies the question, the report and the progress without the pointer, the marks or the indentation', async () => {
    const screenComponent = migration(vi.fn());
    const screen = await showOnDomHost(screenComponent, { width: 100, height: 40, mount });
    try {
      expect(await copyRows(screen, copies, 'Migrate from kimi-cli', 'esc later')).toBe(
        [
          'Migrate from kimi-cli',
          '',
          'Found an existing kimi-cli installation:',
          '1365 sessions · config · mcp.json · REPL history · skills · 2 unreadable',
          '',
          'Migrate this data to kimi-code?',
          '',
          'Migrate now',
          'Ask me later',
          'Never ask again',
          '',
          '↑/↓ move · ⏎ select · esc later',
        ].join('\n'),
      );
      act((shown) => {
        shown._testEnterProgress();
        shown._testUpdateStep('config done');
        shown._testUpdateSessionProgress(32, 50);
      })(screen);
      for (let frame = 0; frame < 3; frame++) await screen.vt.waitForRender();
      expect(await copyRows(screen, copies, 'Migrating from kimi-cli', 'Sessions')).toBe(
        ['Migrating from kimi-cli', '', 'Translating sessions…  32 / 50', '', 'Config', 'MCP', 'REPL history', 'Sessions'].join(
          '\n',
        ),
      );
      act((shown) => shown._testShowResult(report(true)))(screen);
      for (let frame = 0; frame < 3; frame++) await screen.vt.waitForRender();
      expect(await copyRows(screen, copies, 'Migration complete', 'continue to kimi-code')).toBe(
        [
          'Migration complete',
          '',
          '✓ 50 sessions migrated',
          '✓ 4 plan files copied',
          '✓ config · hooks · MCP · REPL history · skills',
          '⚠ 2 kimi-cli plugins — not yet supported for migration',
          'ⓘ Plans were copied to ~/.kimi-code/plans.',
          '⚠ 1 hooks dropped (incompatible)',
          '⚠ 2 config conflicts kept yours: model · theme',
          '⚠ config.toml could not be parsed — review config.migrated-from-kimi-cli.toml',
          'contains: 1 provider, 2 models, 3 hooks',
          '⚠ tui.toml conflicted — review tui.migrated-from-kimi-cli.toml',
          '⚠ mcp.json unreadable — review mcp.migrated-from-kimi-cli.json',
          '⚠ 1 MCP servers need re-authentication',
          '⚠ 1 sessions failed to migrate',
          '⚠ 1 sessions skipped (target already occupied)',
          '3 empty sessions skipped',
          '',
          'Old data kept at /x/.kimi — kimi-cli still works.',
          '',
          '⏎ continue to kimi-code',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });
});
