// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { AppCronJob, KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useSessionCronActions } from '../../../src/renderer/client/composables/useSessionCronActions';
import { clientPinia } from '../../../src/renderer/client/stores/pinia';
import { cronStore } from '../../../src/renderer/client/stores/cron';
import SessionCronSection from '../../../src/renderer/features/panel/SessionCronSection.vue';

function makeJob(overrides: Partial<AppCronJob> = {}): AppCronJob {
  return {
    id: '01J00000000000000000000001',
    cron: '0 9 * * 1-5',
    prompt: 'Summarize yesterday commits\nsecond line',
    recurring: true,
    createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    lastFiredAt: null,
    nextFireAt: '2026-12-01T01:00:00.000Z',
    stale: false,
    ...overrides,
  };
}

const listCronJobs = vi.fn<KimiWebApi['listCronJobs']>();
const deleteCronJob = vi.fn<KimiWebApi['deleteCronJob']>();

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  listCronJobs.mockReset().mockResolvedValue([]);
  deleteCronJob.mockReset().mockResolvedValue(undefined);
  cronStore().resetCron();
  initClientApi({ listCronJobs, deleteCronJob } as never);
  setKimiClientDeps({ t: (key: string) => key });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  resetClientApi();
  resetKimiClientDeps();
  cronStore().resetCron();
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await nextTick();
}

function mountSection(sessionId = 's1', locale: 'zh' | 'en' = 'zh') {
  const sid = ref(sessionId);
  app = createApp({ render: () => h(SessionCronSection, { sessionId: sid.value }) });
  app.use(createKimiI18n({ locale }));
  app.use(clientPinia);
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg', { class: 'kw-icon' }) }));
  app.mount(host);
  return sid;
}

describe('SessionCronSection', () => {
  it('loads jobs for the session and shows a single muted empty line without create or refresh buttons', async () => {
    mountSection('s1');
    await flush();
    expect(listCronJobs).toHaveBeenCalledExactlyOnceWith('s1');
    expect(document.querySelector('.sicron-title')?.textContent).toBe('定时任务');
    expect(document.querySelector('.sicron-empty')?.textContent).toBe('暂无定时任务');
    expect(document.querySelector('.sicron-head-actions')).toBeNull();
    expect(document.querySelector('[data-test="cron-open-create"]')).toBeNull();
    expect(document.querySelector('[data-test="cron-trigger"]')).toBeNull();
  });

  it('renders single-line rows matching SessionInfoPanel and shows task details in the standard tooltip', async () => {
    vi.useFakeTimers();
    try {
      cronStore().applyCronFrame('s1', [
        makeJob(),
        makeJob({ id: '01J00000000000000000000002', cron: '30 16 1 12 *', prompt: 'Join release review', recurring: false, nextFireAt: '2026-12-01T08:30:00.000Z' }),
      ]);
      mountSection('s1');
      await flush();

      expect(listCronJobs).not.toHaveBeenCalled();
      expect(document.querySelector('.sicron-count')?.textContent).toBe('2');
      const rows = document.querySelectorAll<HTMLElement>('.sicron-row');
      expect(rows).toHaveLength(2);
      expect(rows[0]!.querySelector('.sicron-schedule')?.textContent).toBe('工作日 09:00');
      expect(rows[0]!.querySelector('.sicron-prompt')?.textContent).toBe('· Summarize yesterday commits');
      expect(rows[0]!.querySelector('.sicron-meta')).toBeNull();
      expect(rows[0]!.hasAttribute('title')).toBe(false);
      expect(rows[1]!.querySelector('.sicron-schedule')?.textContent).toBe('12月1日 16:30');
      expect(rows[1]!.querySelector('.sicron-meta')?.textContent).toBe('单次');
      expect(document.querySelector('.ui-badge')).toBeNull();
      expect(document.querySelectorAll('[data-test="cron-delete"]')).toHaveLength(2);
      expect(document.querySelector('[data-test="cron-trigger"]')).toBeNull();

      document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      rows[0]!.querySelector('.sicron-prompt')!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 80, clientY: 20 }));
      await vi.advanceTimersByTimeAsync(200);
      await nextTick();
      const tip = document.querySelector('.ui-tip__bubble');
      expect(tip?.textContent).toContain('Summarize yesterday commits second line');
      expect(tip?.textContent).toContain('Cron 表达式：0 9 * * 1-5');
      expect(tip?.textContent).toContain('下次触发：');
      expect(tip?.textContent).toContain('将于');
      expect(tip?.textContent).toContain(' · ');

      rows[0]!.querySelector('.ui-tip')!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      await nextTick();
      expect(document.querySelector('.ui-tip__bubble')).toBeNull();

      const deleteBtn = rows[0]!.querySelector('[data-test="cron-delete"]')!;
      deleteBtn.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 240, clientY: 20 }));
      await vi.advanceTimersByTimeAsync(200);
      await nextTick();
      expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe('删除');
    } finally {
      vi.useRealTimers();
    }
  });

  it('confirms deletion inline without opening a modal dialog', async () => {
    cronStore().applyCronFrame('s1', [makeJob()]);
    mountSection('s1');
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="cron-delete"]')!.click();
    await flush();
    expect(document.querySelector('.sicron-confirm-label')?.textContent).toBe('确认删除');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(deleteCronJob).not.toHaveBeenCalled();

    document.querySelector<HTMLButtonElement>('[data-test="cron-cancel-delete"]')!.click();
    await flush();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(1);

    document.querySelector<HTMLButtonElement>('[data-test="cron-delete"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="cron-confirm-delete"]')!.click();
    await flush();
    expect(deleteCronJob).toHaveBeenCalledExactlyOnceWith('s1', '01J00000000000000000000001');
    expect(document.querySelector('.sicron-empty')?.textContent).toBe('暂无定时任务');
  });

  it('moves keyboard focus into inline confirmation and restores it on cancel or delete', async () => {
    const second = makeJob({ id: '01J00000000000000000000002', prompt: 'Second job' });
    cronStore().applyCronFrame('s1', [makeJob(), second]);
    mountSection('s1');
    await flush();

    const button = document.querySelector<HTMLButtonElement>('[data-test="cron-delete"]')!;
    expect(button.tabIndex).toBe(0);
    button.focus();
    await flush();
    expect(document.activeElement).toBe(button);
    expect(button.closest('.sicron-row')?.matches(':focus-within')).toBe(true);

    button.click();
    await flush();
    expect(document.querySelector('.sicron-confirm-label')?.textContent).toBe('确认删除');
    const cancel = document.querySelector<HTMLButtonElement>('[data-test="cron-cancel-delete"]')!;
    expect(document.activeElement).toBe(cancel);

    cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    const restored = document.querySelector<HTMLButtonElement>('[data-job-id="01J00000000000000000000001"] [data-test="cron-delete"]')!;
    expect(document.activeElement).toBe(restored);

    restored.click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="cron-cancel-delete"]')!.click();
    await flush();
    expect(document.activeElement).toBe(document.querySelector('[data-job-id="01J00000000000000000000001"] [data-test="cron-delete"]'));

    restored.click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="cron-confirm-delete"]')!.click();
    await flush();
    expect(deleteCronJob).toHaveBeenCalledExactlyOnceWith('s1', '01J00000000000000000000001');
    expect(document.activeElement).toBe(document.querySelector('[data-job-id="01J00000000000000000000002"] [data-test="cron-delete"]'));
  });

  it('ignores a pending delete failure after switching to another session', async () => {
    cronStore().applyCronFrame('s1', [makeJob()]);
    cronStore().applyCronFrame('s2', [makeJob({ id: '01J00000000000000000000002', prompt: 'Other session' })]);
    const sid = mountSection('s1');
    await flush();

    let rejectDelete!: (reason: Error) => void;
    deleteCronJob.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectDelete = reject; }));
    document.querySelector<HTMLButtonElement>('[data-test="cron-delete"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="cron-confirm-delete"]')!.click();
    await flush();
    expect(deleteCronJob).toHaveBeenCalledExactlyOnceWith('s1', '01J00000000000000000000001');

    sid.value = 's2';
    await flush();
    rejectDelete(new Error('stale failure'));
    await flush();

    expect(document.querySelector('.sicron-error')).toBeNull();
    expect(document.querySelector('.sicron-prompt')?.textContent).toBe('· Other session');
  });

  it('refetches recurring jobs once when they cross the stale boundary', async () => {
    vi.useFakeTimers();
    try {
      const base = Date.parse('2026-12-01T01:00:00.000Z');
      vi.setSystemTime(base);
      const job = makeJob({ createdAt: new Date(base).toISOString() });
      listCronJobs.mockImplementation(async () => [
        makeJob({ createdAt: job.createdAt, stale: Date.now() - base >= 7 * 24 * 60 * 60 * 1000 }),
      ]);
      mountSection('s1');
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(1);
      expect(document.querySelector('.sicron-meta')).toBeNull();

      await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000 - 100);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(101);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(2);
      expect(document.querySelector('.sicron-meta')?.textContent).toBe('最后一次投递');

      await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes cached recurring jobs already past the stale boundary when reopened', async () => {
    vi.useFakeTimers();
    try {
      const base = Date.parse('2026-12-01T01:00:00.000Z');
      const createdAt = new Date(base).toISOString();
      vi.setSystemTime(base + 7 * 24 * 60 * 60 * 1000 + 60_000);
      cronStore().applyCronFrame('s1', [makeJob({ createdAt })]);
      listCronJobs.mockImplementation(async () => [makeJob({ createdAt, stale: true })]);

      mountSection('s1');
      await flush();
      expect(listCronJobs).toHaveBeenCalledExactlyOnceWith('s1');
      expect(document.querySelector('.sicron-meta')?.textContent).toBe('最后一次投递');

      await vi.advanceTimersByTimeAsync(120_000);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed stale-boundary refresh until it succeeds', async () => {
    vi.useFakeTimers();
    try {
      const base = Date.parse('2026-12-01T01:00:00.000Z');
      vi.setSystemTime(base);
      const createdAt = new Date(base).toISOString();
      listCronJobs.mockImplementation(async () => [makeJob({ createdAt, stale: false })]);
      mountSection('s1');
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(1);

      listCronJobs.mockRejectedValueOnce(new Error('network down'));
      await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000 + 1);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(2);
      expect(document.querySelector('.sicron-meta')).toBeNull();

      await vi.advanceTimersByTimeAsync(29_999);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(2);

      listCronJobs.mockImplementation(async () => [makeJob({ createdAt, stale: true })]);
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(3);
      expect(document.querySelector('.sicron-meta')?.textContent).toBe('最后一次投递');

      await vi.advanceTimersByTimeAsync(120_000);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops retrying an overdue refresh after switching to another session', async () => {
    vi.useFakeTimers();
    try {
      const base = Date.parse('2026-12-01T01:00:00.000Z');
      vi.setSystemTime(base + 7 * 24 * 60 * 60 * 1000 + 1000);
      const createdAt = new Date(base).toISOString();
      cronStore().applyCronFrame('s1', [makeJob({ createdAt })]);
      cronStore().applyCronFrame('s2', [makeJob({ id: '01J00000000000000000000002', stale: true })]);
      listCronJobs.mockRejectedValueOnce(new Error('offline'));
      const sid = mountSection('s1');
      await flush();
      expect(listCronJobs).toHaveBeenCalledExactlyOnceWith('s1');

      sid.value = 's2';
      await flush();
      await vi.advanceTimersByTimeAsync(120_000);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders English copy', async () => {
    cronStore().applyCronFrame('s1', [makeJob({ recurring: false })]);
    mountSection('s1', 'en');
    await flush();
    expect(document.querySelector('.sicron-title')?.textContent).toBe('Scheduled tasks');
    expect(document.querySelector('.sicron-meta')?.textContent).toBe('One-shot');
  });

  it('revalidates cached REST jobs on mount and when switching back to the session', async () => {
    listCronJobs.mockResolvedValueOnce([makeJob()]);
    await useSessionCronActions().loadCronJobs('s1');
    listCronJobs.mockReset();

    let resolveRefresh!: (jobs: AppCronJob[]) => void;
    listCronJobs.mockReturnValueOnce(new Promise<AppCronJob[]>((resolve) => { resolveRefresh = resolve; }));
    const sid = mountSection('s1');
    await flush();

    expect(listCronJobs).toHaveBeenCalledExactlyOnceWith('s1');
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(1);

    resolveRefresh([]);
    await flush();
    expect(document.querySelector('.sicron-empty')?.textContent).toBe('暂无定时任务');

    listCronJobs.mockResolvedValueOnce([]);
    listCronJobs.mockResolvedValueOnce([]);
    sid.value = 's2';
    await flush();
    sid.value = 's1';
    await flush();
    expect(listCronJobs).toHaveBeenCalledTimes(3);
    expect(listCronJobs).toHaveBeenNthCalledWith(2, 's2');
    expect(listCronJobs).toHaveBeenNthCalledWith(3, 's1');
  });

  it('shows the empty state instead of a stale load error after deleting the last cached job', async () => {
    listCronJobs.mockResolvedValueOnce([makeJob()]);
    await useSessionCronActions().loadCronJobs('s1');
    listCronJobs.mockRejectedValueOnce(new Error('network down'));

    mountSection('s1');
    await flush();
    expect(cronStore().errorOf('s1')).toBe('network down');
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(1);

    document.querySelector<HTMLButtonElement>('[data-test="cron-delete"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="cron-confirm-delete"]')!.click();
    await flush();

    expect(deleteCronJob).toHaveBeenCalledExactlyOnceWith('s1', '01J00000000000000000000001');
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(0);
    expect(document.querySelector('.sicron-empty')?.textContent).toBe('暂无定时任务');
    expect(document.querySelector('.sicron-empty')?.getAttribute('role')).toBeNull();
  });

  it('refreshes an in-flight REST response that arrives after crossing the stale boundary', async () => {
    vi.useFakeTimers();
    try {
      const base = Date.parse('2026-12-01T01:00:00.000Z');
      const cutoff = base + 7 * 24 * 60 * 60 * 1000;
      const createdAt = new Date(base).toISOString();
      vi.setSystemTime(cutoff - 50);

      let resolveInitial!: (jobs: AppCronJob[]) => void;
      listCronJobs.mockReturnValueOnce(new Promise<AppCronJob[]>((resolve) => { resolveInitial = resolve; }));
      mountSection('s1');
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(1);

      vi.setSystemTime(cutoff + 20);
      listCronJobs.mockResolvedValueOnce([makeJob({ createdAt, stale: true })]);
      resolveInitial([makeJob({ createdAt, stale: false })]);
      await flush();
      expect(document.querySelector('.sicron-meta')).toBeNull();

      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(2);
      expect(document.querySelector('.sicron-meta')?.textContent).toBe('最后一次投递');

      await vi.advanceTimersByTimeAsync(120_000);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes an overdue non-stale WS frame with bounded retries when staleness stays disabled', async () => {
    vi.useFakeTimers();
    try {
      const base = Date.parse('2026-12-01T01:00:00.000Z');
      const cutoff = base + 7 * 24 * 60 * 60 * 1000;
      const createdAt = new Date(base).toISOString();
      vi.setSystemTime(base);

      cronStore().applyCronFrame('s1', []);
      mountSection('s1');
      await flush();
      expect(listCronJobs).not.toHaveBeenCalled();

      vi.setSystemTime(cutoff + 10);
      listCronJobs.mockResolvedValueOnce([makeJob({ createdAt, stale: true })]);
      cronStore().applyCronFrame('s1', [makeJob({ createdAt, stale: false })]);
      await flush();

      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(1);
      expect(document.querySelector('.sicron-meta')?.textContent).toBe('最后一次投递');

      const noStaleId = '01J00000000000000000000002';
      listCronJobs.mockResolvedValue([makeJob({ id: noStaleId, createdAt, stale: false })]);
      cronStore().applyCronFrame('s1', [makeJob({ id: noStaleId, createdAt, stale: false })]);
      await flush();

      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(2);

      for (const [index, delay] of [5_000, 15_000, 60_000, 5 * 60_000, 15 * 60_000].entries()) {
        await vi.advanceTimersByTimeAsync(delay + 1);
        await flush();
        expect(listCronJobs).toHaveBeenCalledTimes(3 + index);
      }

      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(7);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries overdue stale checks with backoff when host clock lags behind renderer', async () => {
    vi.useFakeTimers();
    try {
      const base = Date.parse('2026-12-01T01:00:00.000Z');
      const cutoff = base + 7 * 24 * 60 * 60 * 1000;
      const createdAt = new Date(base).toISOString();
      vi.setSystemTime(cutoff - 10);

      listCronJobs
        .mockResolvedValueOnce([makeJob({ createdAt, stale: false })])
        .mockResolvedValueOnce([makeJob({ createdAt, stale: false })])
        .mockResolvedValueOnce([makeJob({ createdAt, stale: false })])
        .mockResolvedValueOnce([makeJob({ createdAt, stale: true })]);

      mountSection('s1');
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(1);
      expect(document.querySelector('.sicron-meta')).toBeNull();

      await vi.advanceTimersByTimeAsync(11);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(2);
      expect(document.querySelector('.sicron-meta')).toBeNull();

      await vi.advanceTimersByTimeAsync(5_001);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(3);
      expect(document.querySelector('.sicron-meta')).toBeNull();

      await vi.advanceTimersByTimeAsync(15_001);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(4);
      expect(document.querySelector('.sicron-meta')?.textContent).toBe('最后一次投递');

      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
      await flush();
      expect(listCronJobs).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
