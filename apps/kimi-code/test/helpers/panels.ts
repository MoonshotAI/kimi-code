import type { ExperimentalFeatureState, ProviderConfig } from '@moonshot-ai/kimi-code-sdk';
import type { PluginInfo, PluginSummary } from '@moonshot-ai/kimi-code-sdk/lite';
import type { TUI } from '@moonshot-ai/pi-tui';
import { vi } from 'vitest';

import { ApiKeyInputDialogComponent } from '#/tui/components/dialogs/api-key-input-dialog';
import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import { CacheHintDialogComponent } from '#/tui/components/dialogs/cache-hint-dialog';
import { ChoicePickerComponent, PreviewChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { CustomRegistryImportDialogComponent } from '#/tui/components/dialogs/custom-registry-import';
import { EffortSelectorComponent } from '#/tui/components/dialogs/effort-selector';
import { ExperimentsSelectorComponent } from '#/tui/components/dialogs/experiments-selector';
import { FeedbackInputDialogComponent } from '#/tui/components/dialogs/feedback-input-dialog';
import { GoalQueueEditDialogComponent, GoalQueueManagerComponent } from '#/tui/components/dialogs/goal-queue-manager';
import { GoalStartPermissionPromptComponent } from '#/tui/components/dialogs/goal-start-permission-prompt';
import { HelpPanelComponent } from '#/tui/components/dialogs/help-panel';
import { PluginMcpSelectorComponent, PluginsPanelComponent } from '#/tui/components/dialogs/plugins-selector';
import { ProviderManagerComponent } from '#/tui/components/dialogs/provider-manager';
import { QuestionDialogComponent } from '#/tui/components/dialogs/question-dialog';
import { SessionPickerComponent } from '#/tui/components/dialogs/session-picker';
import { TrustPromptComponent } from '#/tui/components/dialogs/trust-prompt';
import { UndoSelectorComponent } from '#/tui/components/dialogs/undo-selector';
import { WorkspaceSelectorComponent } from '#/tui/components/dialogs/workspace-selector';
import { WorktreeFormComponent } from '#/tui/components/dialogs/worktree-form';
import { WorktreePanelComponent } from '#/tui/components/dialogs/worktree-panel';
import { QueuePaneComponent } from '#/tui/components/panes/queue-pane';
import { DOCK_QUEUE_ROWS } from '#/tui/constant/rendering';

import type { Shown } from './element-parity';

const PLUGIN: PluginSummary = {
  id: 'alpha',
  displayName: 'Alpha Plugin',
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
  installedAt: '2026-06-01T00:00:00.000Z',
};

export const pluginsPanel = (ui: TUI): Shown =>
  new PluginsPanelComponent({
    installed: [PLUGIN, { ...PLUGIN, id: 'beta', displayName: 'Beta Plugin' }],
    terminalRows: () => ui.terminal.rows,
    onSelect: vi.fn(),
    onCancel: vi.fn(),
  });

export const registryDialog = (): Shown => new CustomRegistryImportDialogComponent(vi.fn());

export const feedbackDialog = (ui: TUI): Shown => new FeedbackInputDialogComponent(ui, vi.fn());

export const approvalPanel = (): Shown =>
  new ApprovalPanelComponent(
    {
      data: {
        id: 'approval',
        tool_call_id: 'call',
        tool_name: 'Write',
        action: 'write',
        description: '',
        display: [
          {
            type: 'file_content',
            path: 'src/hello.ts',
            content: Array.from({ length: 20 }, (_, line) => `const v${String(line)} = 1;`).join('\n'),
          },
        ],
        choices: [
          { label: 'Approve once', response: 'approved' },
          { label: 'Reject', response: 'rejected' },
        ],
      },
    },
    vi.fn(),
    undefined,
    undefined,
    { layout: { maxBodyRows: 6 } },
  );

export const questionDialog = (): Shown =>
  new QuestionDialogComponent(
    {
      data: {
        id: 'question',
        tool_call_id: 'call',
        questions: [
          { header: 'Runtime', question: 'Which runtime?', multi_select: false, options: [{ label: 'Node' }] },
          { header: 'Linter', question: 'Which linter?', multi_select: false, options: [{ label: 'Oxlint' }] },
        ],
      },
    },
    vi.fn(),
  );

export const goalDialog = (): Shown =>
  new GoalQueueEditDialogComponent({
    goal: { id: 'g1', objective: 'Ship it', createdAt: '', updatedAt: '' },
    onDone: vi.fn(),
  });

export const worktreeForm = (): WorktreeFormComponent =>
  new WorktreeFormComponent({ canMoveSession: true, onSubmit: vi.fn(), onCancel: vi.fn() });

export const apiKeyDialog = (): Shown => new ApiKeyInputDialogComponent('Acme', ['Paste the key.'], vi.fn());

export const goalManager = (): Shown =>
  new GoalQueueManagerComponent({
    goals: Array.from({ length: 12 }, (_, index) => ({
      id: `g${String(index)}`,
      objective: `Queued goal ${String(index + 1)}`,
      createdAt: '',
      updatedAt: '',
    })),
    onAction: vi.fn(),
    onCancel: vi.fn(),
  });

const MCP_SERVERS = Array.from({ length: 6 }, (_, index) => ({
  name: `server-${String(index)}`,
  enabled: true,
  transport: 'stdio',
  command: 'node',
}));

export const mcpSelector = (): Shown =>
  new PluginMcpSelectorComponent({
    info: { ...PLUGIN, root: '/plugins/alpha', manifest: undefined, skills: [], mcpServers: MCP_SERVERS, diagnostics: [] } as unknown as PluginInfo,
    onSelect: vi.fn(),
    onCancel: vi.fn(),
  });

export const worktreePanel = (): WorktreePanelComponent =>
  new WorktreePanelComponent({
    repoName: 'repo',
    rows: Array.from({ length: 12 }, (_, index) => ({
      kind: 'worktree',
      worktree: {
        path: `/srv/worktrees/wt-${String(index)}`,
        name: `wt-${String(index)}`,
        head: 'abc1234567890',
        branch: undefined,
        missing: false,
        managed: true,
      },
      current: false,
    })),
    layout: { maxBodyRows: 8 },
    onOpen: vi.fn(),
    onNew: vi.fn(),
    onDelete: vi.fn(),
    onCancel: vi.fn(),
  });

export const workspaceSelector = (): Shown => new WorkspaceSelectorComponent({ workspaces: [], onSelect: vi.fn(), onCancel: vi.fn() });

export const trustPrompt = (ui: TUI): Shown =>
  new TrustPromptComponent({
    info: {
      trusted: false,
      projectRoot: '/tmp/example',
      gatedMcpServers: [],
      gatedAdditionalDirs: [],
      additionalDirSources: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
      warnings: Array.from({ length: 40 }, (_, index) => `Warning ${String(index)}`),
    },
    getAvailableRows: () => ui.terminal.rows - 1,
    onSelect: vi.fn(),
  });

export const goalStart = (): Shown =>
  new GoalStartPermissionPromptComponent({
    mode: 'manual',
    onSelect: vi.fn(),
    onCancel: vi.fn(),
    layout: { maxBodyRows: 20 },
  });

export const cacheHint = (): Shown =>
  new CacheHintDialogComponent({ idleSeconds: 3900, totalTokens: 182_000, onSelect: vi.fn(), onCancel: vi.fn() });

export const providerManager = (): Shown =>
  new ProviderManagerComponent({
    providers: Object.fromEntries(
      Array.from({ length: 6 }, (_, index) => [`team-${String(index)}`, { baseUrl: `https://team-${String(index)}.test` }]),
    ) as unknown as Record<string, ProviderConfig>,
    activeProviderId: undefined,
    onAdd: vi.fn(),
    onDeleteSource: vi.fn(),
    onClose: vi.fn(),
  });

export const undoSelector = (): Shown =>
  new UndoSelectorComponent({
    choices: [{ id: 't1', count: 1, input: 'hello', label: 'hello' }],
    layout: { maxBodyRows: 5, follow: 'end' },
    onSelect: vi.fn(),
    onCancel: vi.fn(),
  });

const CHOICES = Array.from({ length: 9 }, (_, index) => ({ value: String(index), label: `Choice ${String(index)}` }));

export const choicePicker = (): Shown =>
  new ChoicePickerComponent({ title: 'Pick one', options: CHOICES, onSelect: vi.fn(), onCancel: vi.fn() });

export const previewPicker = (): Shown =>
  new PreviewChoicePickerComponent({
    title: 'Pick one',
    options: CHOICES.slice(0, 2),
    preview: { render: () => ['preview'], invalidate: () => {}, dispose: () => {} },
    layout: { maxBodyRows: 6 },
    onPreviewScroll: vi.fn(),
    onSelect: vi.fn(),
    onCancel: vi.fn(),
  });

export const experiments = (): Shown => {
  const features = ['tower', 'preview', 'search'].map((id): ExperimentalFeatureState => ({
    id,
    title: `Feature ${id}`,
    description: 'Coordinate multiple agents.',
    stage: 'experimental',
    effectTiming: 'restart',
    env: 'KIMI_CODE_EXPERIMENTAL_TOWER',
    enabled: false,
    active: false,
    source: 'default',
  }));
  return new ExperimentsSelectorComponent({ features, onApply: vi.fn(), onCancel: vi.fn() });
};

export const sessionPicker = (): Shown =>
  new SessionPickerComponent({
    sessions: ['First', 'Second', 'Third'].map((title) => ({
      id: title,
      title,
      last_prompt: 'hello',
      work_dir: '/tmp/project',
      updated_at: 0,
    })),
    loading: false,
    currentSessionId: 'First',
    showTabs: true,
    layout: { maxBodyRows: 8 },
    onSelect: vi.fn(),
    onCancel: vi.fn(),
    onSelectScope: vi.fn(),
    onDeleteRequest: vi.fn(),
  });

export const effortSelector = (): Shown =>
  new EffortSelectorComponent({
    efforts: ['off', 'high'],
    currentValue: 'high',
    onSelect: vi.fn(),
    onSessionOnlySelect: vi.fn(),
    onCancel: vi.fn(),
  });

export const helpPanel = (): Shown =>
  new HelpPanelComponent({
    commands: Array.from({ length: 40 }, (_, index) => ({ name: `command-${String(index)}`, aliases: [], description: 'Does a thing.' })),
    onClose: vi.fn(),
  });

export const queuePane = (): Shown => {
  const pane = new QueuePaneComponent({ maxBodyRows: DOCK_QUEUE_ROWS });
  pane.setOptions({
    messages: Array.from({ length: 5 }, (_, index) => ({ agentId: 'main', text: `queued ${String(index)}` })),
    isCompacting: false,
    isStreaming: true,
    canSteerImmediately: true,
  });
  return Object.assign(pane, { focused: false });
};
