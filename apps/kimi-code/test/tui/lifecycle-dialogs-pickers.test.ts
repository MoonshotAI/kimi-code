import type { MigrationPlan } from '@moonshot-ai/migration-legacy';
import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it, vi } from 'vitest';

import { MigrationScreenComponent } from '#/migration/migration-screen';
import type { ImportScan } from '#/session-import/run-import';
import { ImportSessionsScreenComponent } from '#/session-import/screen';
import { CompactionComponent } from '#/tui/components/dialogs/compaction';
import { SessionPickerComponent } from '#/tui/components/dialogs/session-picker';
import { StartPermissionPromptComponent } from '#/tui/components/dialogs/start-permission-prompt';
import {
  TranscriptPreview,
  TranscriptPreviewView,
} from '#/tui/components/dialogs/transcript-preview';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';

import { expectCleanComponentLifecycle } from '../helpers/component-lifecycle';
import {
  cacheHint,
  choicePicker,
  effortSelector,
  experiments,
  goalStart,
  helpPanel,
  mcpSelector,
  pluginsPanel,
  previewPicker,
  providerManager,
  sessionPicker,
  trustPrompt,
  undoSelector,
  workspaceSelector,
  worktreePanel,
} from '../helpers/panels';

const MIGRATION_PLAN: MigrationPlan = {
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
  totalSessions: 4,
  sessionScanFailures: [],
} as MigrationPlan;

function elementOf(component: object): Element {
  return (component as DomComponent)[DOM_ELEMENT]();
}

function spinningMigration(): MigrationScreenComponent {
  const screen = new MigrationScreenComponent({
    plan: MIGRATION_PLAN,
    sourceHome: '/x/.kimi',
    targetHome: '/y/.kimi-code',
    skipDecisionStep: true,
    runMigration: () => new Promise(() => {}),
    onComplete: vi.fn(),
  });
  screen.handleInput('\r');
  return screen;
}

function scanningImport(): ImportSessionsScreenComponent {
  return new ImportSessionsScreenComponent({
    now: Date.parse('2026-06-03T12:00:00.000Z'),
    scan: () => new Promise<ImportScan>(() => {}),
    run: () => new Promise(() => {}),
    onClose: vi.fn(),
  });
}

function resumingSessionPicker(): SessionPickerComponent {
  const picker = new SessionPickerComponent({
    sessions: [
      {
        id: 'ses_1',
        title: 'Resume me',
        last_prompt: 'hello',
        work_dir: '/tmp/project',
        updated_at: 0,
      },
    ],
    loading: false,
    currentSessionId: 'ses_0',
    showTabs: true,
    layout: { maxBodyRows: 8 },
    onSelect: () => new Promise(() => {}),
    onCancel: vi.fn(),
  });
  picker.handleInput('\r');
  return picker;
}

async function startScreen(): Promise<{
  readonly vt: VirtualTerminal;
  readonly screen: TuiDomScreen;
}> {
  const vt = new VirtualTerminal(80, 24);
  const screen = new TuiDomScreen(vt);
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.start();
  screen.renderNow();
  await vt.flush();
  return { vt, screen };
}

describe('dialogs, pickers and screens mount and unmount', () => {
  it.each<{ readonly name: string; readonly create: (screen: TuiDomScreen) => Element }>([
    { name: 'ChoicePickerComponent', create: () => elementOf(choicePicker()) },
    { name: 'PreviewChoicePickerComponent', create: () => elementOf(previewPicker()) },
    {
      name: 'AlignedChoiceDialogComponent (CacheHintDialogComponent)',
      create: () => elementOf(cacheHint()),
    },
    {
      name: 'CompactionComponent',
      create: (screen) => elementOf(new CompactionComponent(screen, 'keep summary', 'tip')),
    },
    { name: 'EffortSelectorComponent', create: () => elementOf(effortSelector()) },
    { name: 'ExperimentsSelectorComponent', create: () => elementOf(experiments()) },
    { name: 'HelpPanelComponent', create: () => elementOf(helpPanel()) },
    { name: 'PluginMcpSelectorComponent', create: () => elementOf(mcpSelector()) },
    { name: 'PluginsPanelComponent', create: (screen) => elementOf(pluginsPanel(screen)) },
    { name: 'ProviderManagerComponent', create: () => elementOf(providerManager()) },
    { name: 'SessionPickerComponent', create: () => elementOf(sessionPicker()) },
    {
      name: 'SessionPickerComponent while resuming',
      create: () => elementOf(resumingSessionPicker()),
    },
    {
      name: 'StartPermissionPromptComponent',
      create: () =>
        elementOf(
          new StartPermissionPromptComponent({
            title: 'Start with approvals?',
            noticeLines: ['Review permissions before continuing.'],
            options: [
              { value: 'auto', label: 'Switch to Never Ask', description: 'Run without asking.' },
              { value: 'cancel', label: 'Cancel', description: 'Return to editor.' },
            ],
            layout: { maxBodyRows: 8 },
            onSelect: vi.fn(),
            onCancel: vi.fn(),
          }),
        ),
    },
    { name: 'GoalStartPermissionPromptComponent', create: () => elementOf(goalStart()) },
    {
      name: 'TranscriptPreviewView',
      create: () => {
        const preview = new TranscriptPreview(
          new Map([['compact', { toolCallDensity: 'compact', thinking: 'grouped' }]]),
        );
        const view = new TranscriptPreviewView({ lines: preview.render('compact', 80) });
        preview.dispose();
        return view;
      },
    },
    {
      name: 'TranscriptPreview elements',
      create: () => {
        const preview = new TranscriptPreview(
          new Map([['compact', { toolCallDensity: 'compact', thinking: 'grouped' }]]),
        );
        const host = new Box();
        host.append(...preview.elements('compact', 80));
        preview.dispose();
        return host;
      },
    },
    { name: 'TrustPromptComponent', create: (screen) => elementOf(trustPrompt(screen)) },
    { name: 'UndoSelectorComponent', create: () => elementOf(undoSelector()) },
    { name: 'WorkspaceSelectorComponent', create: () => elementOf(workspaceSelector()) },
    { name: 'WorktreePanelComponent', create: () => elementOf(worktreePanel()) },
    {
      name: 'MigrationScreenComponent (ask)',
      create: () =>
        elementOf(
          new MigrationScreenComponent({
            plan: MIGRATION_PLAN,
            sourceHome: '/x/.kimi',
            targetHome: '/y/.kimi-code',
            onComplete: vi.fn(),
          }),
        ),
    },
    {
      name: 'MigrationScreenComponent (progress)',
      create: () => elementOf(spinningMigration()),
    },
    {
      name: 'ImportSessionsScreenComponent (scanning)',
      create: () => elementOf(scanningImport()),
    },
  ])('$name leaves no timer, animation frame or document listener behind', async ({ create }) => {
    await expectCleanComponentLifecycle(create);
  });

  it('restarts spinner and blink timers on second mount and stops them on unmount', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const intervals = vi.spyOn(globalThis, 'setInterval');
    try {
      const { vt, screen } = await startScreen();
      const compaction = new CompactionComponent(screen);
      const migration = spinningMigration();
      const importer = scanningImport();
      const migrationEl = elementOf(migration);
      const importerEl = elementOf(importer);
      const compactionEl = elementOf(compaction);

      const beforeFirstMount = intervals.mock.calls.length;
      screen.document.root.append(compactionEl, migrationEl, importerEl);
      expect(intervals.mock.calls.length - beforeFirstMount).toBe(2);

      migrationEl.remove();
      importerEl.remove();
      compactionEl.remove();

      const beforeSecondMount = intervals.mock.calls.length;
      screen.document.root.append(compactionEl, migrationEl, importerEl);
      expect(intervals.mock.calls.length - beforeSecondMount).toBe(3);

      screen.renderNow();
      await vt.flush();
      const beforeTick = vt.getViewport().join('\n');
      await vi.advanceTimersByTimeAsync(500);
      screen.renderNow();
      await vt.flush();
      expect(vt.getViewport().join('\n')).not.toBe(beforeTick);

      migrationEl.remove();
      importerEl.remove();
      compactionEl.remove();
      screen.stop();
      await vt.flush();
    } finally {
      intervals.mockRestore();
      vi.useRealTimers();
    }
  });
});
