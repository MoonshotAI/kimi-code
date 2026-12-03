// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import type { AppImportCandidatesResult, AppImportSessionsReport } from '@moonshot-ai/app-core/api';
import ImportSessionsDialog from '../src/dialogs/ImportSessionsDialog.vue';

const fakes = vi.hoisted(() => ({
  listImportCandidates: vi.fn<() => Promise<AppImportCandidatesResult>>(),
  importSessions: vi.fn<
    (input?: { sessionIds?: string[]; days?: number }) => Promise<AppImportSessionsReport>
  >(),
}));

vi.mock('@moonshot-ai/app-client/client', () => ({
  getKimiWebApi: () => ({
    listImportCandidates: fakes.listImportCandidates,
    importSessions: fakes.importSessions,
  }),
}));

const scan: AppImportCandidatesResult = {
  candidates: [
    {
      sessionId: 'ses_1',
      source: 'claude-code',
      sourceId: 'alpha',
      path: '/tmp/alpha.jsonl',
      cwd: '/tmp/alpha',
      modifiedAt: 1,
    },
    {
      sessionId: 'ses_2',
      source: 'codex',
      sourceId: 'beta',
      path: '/tmp/beta.jsonl',
      cwd: '/tmp/beta',
      modifiedAt: 2,
    },
  ],
  alreadyImported: 0,
  missingFolder: 0,
};

const report: AppImportSessionsReport = {
  imported: ['ses_1', 'ses_2'],
  alreadyImported: 0,
  missingFolder: 0,
  inUse: 0,
  empty: 0,
  unsupported: 0,
  failed: [],
};

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  fakes.listImportCandidates.mockReset();
  fakes.importSessions.mockReset().mockResolvedValue(report);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
});

function mountDialog(): void {
  app = createApp({
    render: () => h(ImportSessionsDialog, { open: true, onClose: () => {} }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
}

async function settled(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick();
}

function bannerTexts(): string[] {
  return [...document.querySelectorAll('.ui-banner__text')].map((el) => el.textContent?.trim() ?? '');
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.imp-dialog__row')];
}

describe('ImportSessionsDialog candidate refresh after an import', () => {
  it('reports a failed refresh instead of silently keeping the stale candidate list', async () => {
    fakes.listImportCandidates
      .mockResolvedValueOnce(scan)
      .mockRejectedValueOnce(new Error('refresh failed'));
    mountDialog();
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
    });
    await settled();

    document.querySelector<HTMLButtonElement>('.ui-button--primary')!.click();
    await vi.waitFor(() => {
      expect(fakes.importSessions).toHaveBeenCalledTimes(1);
    });
    expect(fakes.importSessions).toHaveBeenCalledWith({ sessionIds: ['ses_1', 'ses_2'] });
    await settled();
    await settled();

    expect(fakes.listImportCandidates).toHaveBeenCalledTimes(2);
    expect(bannerTexts()).toContain('refresh failed');
    expect(document.querySelectorAll('.ui-banner')).toHaveLength(2);
    expect(document.querySelectorAll('.ui-banner--info')).toHaveLength(1);
    expect(document.querySelectorAll('.ui-banner--danger')).toHaveLength(1);
    expect(rows()).toHaveLength(2);
  });
});
