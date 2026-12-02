// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import {
  DaemonApiError,
  type AppCronTask,
  type AppImportCandidatesResult,
  type AppImportSessionsReport,
  type AppOperationRecord,
  type AppSession,
  type ManagedQuotaResult,
} from '@moonshot-ai/app-core/api';
import OperationLogDialog from '../src/dialogs/OperationLogDialog.vue';
import CronDialog from '../src/dialogs/CronDialog.vue';
import ImportSessionsDialog from '../src/dialogs/ImportSessionsDialog.vue';
import UsageDialog from '../src/dialogs/UsageDialog.vue';
import HelpDialog from '../src/dialogs/HelpDialog.vue';

const apiMocks = vi.hoisted(() => ({
  listSessionOperations: vi.fn<(sid: string, limit?: number) => Promise<AppOperationRecord[]>>(),
  undoSessionOperation: vi.fn<(sid: string) => Promise<AppOperationRecord>>(),
  redoSessionOperation: vi.fn<(sid: string) => Promise<AppOperationRecord>>(),
  restoreSessionOperation: vi.fn<(sid: string, id: string) => Promise<AppOperationRecord>>(),
  listCronTasks: vi.fn<(sid: string) => Promise<AppCronTask[]>>(),
  createCronTask: vi.fn<(sid: string, input: { cron: string; prompt: string; recurring?: boolean }) => Promise<AppCronTask>>(),
  deleteCronTask: vi.fn<(sid: string, id: string) => Promise<{ deleted: boolean }>>(),
  listImportCandidates: vi.fn<() => Promise<AppImportCandidatesResult>>(),
  importSessions: vi.fn<(input?: { sessionIds?: string[] }) => Promise<AppImportSessionsReport>>(),
  getUsage: vi.fn<() => Promise<ManagedQuotaResult>>(),
  getSession: vi.fn<(sid: string) => Promise<AppSession>>(),
  pluginCommands: null as null | { value: Array<{ pluginId: string; name: string; description: string }> },
}));

vi.mock('@moonshot-ai/app-client/client', () => ({
  getKimiWebApi: () => ({
    listSessionOperations: apiMocks.listSessionOperations,
    undoSessionOperation: apiMocks.undoSessionOperation,
    redoSessionOperation: apiMocks.redoSessionOperation,
    restoreSessionOperation: apiMocks.restoreSessionOperation,
    listCronTasks: apiMocks.listCronTasks,
    createCronTask: apiMocks.createCronTask,
    deleteCronTask: apiMocks.deleteCronTask,
    listImportCandidates: apiMocks.listImportCandidates,
    importSessions: apiMocks.importSessions,
    getSession: apiMocks.getSession,
  }),
  useKimiWebClient: () => ({
    getUsage: apiMocks.getUsage,
  }),
}));

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    usePlugins: () => ({
      pluginCommands: apiMocks.pluginCommands ?? ref([]),
    }),
  };
});

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flushUi(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function mountDialog(render: () => ReturnType<typeof h>): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
}

beforeEach(() => {
  apiMocks.pluginCommands = ref([{ pluginId: 'demo', name: 'check', description: 'Run demo check' }]);
  vi.clearAllMocks();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

describe('OperationLogDialog', () => {
  it('renders operations and triggers undo and restore', async () => {
    const op: AppOperationRecord = {
      version: 1,
      id: 'op-1',
      parents: [],
      viewId: 'v1',
      kind: 'capture',
      at: '2026-12-01T00:00:00Z',
      description: 'Edit file a.ts',
      nonce: 'n1',
    };
    apiMocks.listSessionOperations.mockResolvedValue([op]);
    apiMocks.undoSessionOperation.mockResolvedValue({ ...op, id: 'op-2', kind: 'undo' });
    apiMocks.restoreSessionOperation.mockResolvedValue({ ...op, id: 'op-3', kind: 'restore' });

    mountDialog(() => h(OperationLogDialog, { open: true, sessionId: 'ses-1', onClose: () => {} }));
    await flushUi();

    expect(document.body.textContent).toContain('Edit file a.ts');
    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('Undo latest'))
      ?.click();
    await flushUi();
    expect(apiMocks.undoSessionOperation).toHaveBeenCalledWith('ses-1');

    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Restore')
      ?.click();
    await flushUi();
    expect(apiMocks.restoreSessionOperation).toHaveBeenCalledWith('ses-1', 'op-1');
  });

  it('shows disabled banner when daemon returns 40951 disabled error', async () => {
    apiMocks.listSessionOperations.mockRejectedValue(
      new DaemonApiError({ code: 40951, msg: 'operation_log is disabled', requestId: 'req-1' }),
    );
    mountDialog(() => h(OperationLogDialog, { open: true, sessionId: 'ses-1', onClose: () => {} }));
    await flushUi();
    expect(document.body.textContent).toContain('Operation log experimental flag is disabled.');
  });
});

describe('CronDialog', () => {
  it('lists cron tasks, creates a task, and deletes a task', async () => {
    apiMocks.listCronTasks
      .mockResolvedValueOnce([
        { id: 'c1', cron: '*/5 * * * *', prompt: 'Check status', createdAt: 1, recurring: true },
      ])
      .mockResolvedValueOnce([
        { id: 'c1', cron: '*/5 * * * *', prompt: 'Check status', createdAt: 1, recurring: true },
        { id: 'c2', cron: '0 * * * *', prompt: 'Hourly summary', createdAt: 2, recurring: true },
      ])
      .mockResolvedValueOnce([]);
    apiMocks.createCronTask.mockResolvedValue({
      id: 'c2',
      cron: '0 * * * *',
      prompt: 'Hourly summary',
      createdAt: 2,
      recurring: true,
    });
    apiMocks.deleteCronTask.mockResolvedValue({ deleted: true });

    mountDialog(() => h(CronDialog, { open: true, sessionId: 'ses-1', onClose: () => {} }));
    await flushUi();

    expect(document.body.textContent).toContain('Check status');
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('.cron-dialog input:not([type="checkbox"])'));
    expect(inputs.length).toBeGreaterThanOrEqual(2);
    inputs[0]!.value = '0 * * * *';
    inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    inputs[1]!.value = 'Hourly summary';
    inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();

    const createBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add schedule'),
    );
    createBtn?.click();
    await flushUi();
    expect(apiMocks.createCronTask).toHaveBeenCalledWith('ses-1', {
      cron: '0 * * * *',
      prompt: 'Hourly summary',
      recurring: true,
    });

    const deleteBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Delete'),
    );
    deleteBtn?.click();
    await flushUi();
    expect(apiMocks.deleteCronTask).toHaveBeenCalledWith('ses-1', 'c1');
  });
});

describe('ImportSessionsDialog', () => {
  it('scans candidates, imports selected sessions, and surfaces candidate refresh failure', async () => {
    apiMocks.listImportCandidates
      .mockResolvedValueOnce({
        candidates: [
          {
            sessionId: 'ses_abc',
            source: 'claude-code',
            sourceId: 'abc',
            path: '/tmp/abc.jsonl',
            cwd: '/work/app',
            modifiedAt: 1000,
          },
        ],
        alreadyImported: 1,
        missingFolder: 0,
      })
      .mockRejectedValueOnce(new Error('rescan failed'));
    apiMocks.importSessions.mockResolvedValue({
      imported: ['ses_abc'],
      alreadyImported: 0,
      missingFolder: 0,
      inUse: 0,
      empty: 0,
      unsupported: 0,
      failed: [],
    });

    const onImported = vi.fn<() => void>();
    mountDialog(() =>
      h(ImportSessionsDialog, { open: true, onClose: () => {}, onImported }),
    );
    await flushUi();

    expect(document.body.textContent).toContain('ses_abc');
    const importBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Import selected (1)'),
    );
    importBtn?.click();
    await flushUi();

    expect(apiMocks.importSessions).toHaveBeenCalledWith({ sessionIds: ['ses_abc'] });
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('rescan failed');
  });
});

describe('UsageDialog', () => {
  it('renders session context metrics and managed account quota', async () => {
    apiMocks.getSession.mockResolvedValue({
      id: 'ses-1',
      title: 'Session 1',
      workspaceId: 'ws-1',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      model: 'kimi-k2',
      messageCount: 4,
      usage: {
        contextTokens: 4200,
        contextLimit: 128000,
        inputTokens: 3000,
        outputTokens: 1200,
        turnCount: 2,
      },
    } as AppSession);
    apiMocks.getUsage.mockResolvedValue({
      kind: 'ok',
      quota: {
        usages: {
          limit5h: { usedRatio: 0.25 },
          limit7d: { usedRatio: 0.5 },
        },
      },
    } as ManagedQuotaResult);

    mountDialog(() => h(UsageDialog, { open: true, sessionId: 'ses-1', onClose: () => {} }));
    await flushUi();

    expect(document.body.textContent).toContain('25%');
    expect(document.body.textContent).toContain('50%');
  });
});

describe('HelpDialog', () => {
  it('lists builtin and plugin commands, filters by query, and emits selectCommand', async () => {
    const onSelectCommand = vi.fn<(cmd: string) => void>();
    const onClose = vi.fn<() => void>();
    mountDialog(() =>
      h(HelpDialog, { open: true, onSelectCommand, onClose }),
    );
    await flushUi();

    expect(document.body.textContent).toContain('/sessions');
    expect(document.body.textContent).toContain('/demo:check');

    const searchInput = document.querySelector<HTMLInputElement>('.help-dialog input')!;
    searchInput.value = 'demo:check';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();

    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.help-dialog__row'));
    expect(rows).toHaveLength(1);
    rows[0]!.click();
    await flushUi();
    expect(onSelectCommand).toHaveBeenCalledWith('/demo:check');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
