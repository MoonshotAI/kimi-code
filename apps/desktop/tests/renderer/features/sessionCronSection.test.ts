// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { AppCronJob, KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useConfirmDialog } from '../../../src/renderer/client/composables';
import { clientPinia } from '../../../src/renderer/client/stores/pinia';
import { cronStore } from '../../../src/renderer/client/stores/cron';
import ConfirmDialogHost from '../../../src/renderer/features/dialogs/ConfirmDialogHost.vue';
import SessionCronSection from '../../../src/renderer/features/panel/SessionCronSection.vue';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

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

const deleteCronJob = vi.fn<KimiWebApi['deleteCronJob']>();

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  deleteCronJob.mockReset().mockResolvedValue(undefined);
  useConfirmDialog().settle(false);
  cronStore().resetCron();
  initClientApi({ deleteCronJob } as never);
  setKimiClientDeps({ t: (key: string) => key });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  useConfirmDialog().settle(false);
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  resetClientApi();
  resetKimiClientDeps();
  cronStore().resetCron();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await nextTick();
}

function mountSection(sessionId = 's1', locale: 'zh' | 'en' = 'zh') {
  const sid = ref(sessionId);
  app = createApp({
    render: () => [h(SessionCronSection, { sessionId: sid.value }), h(ConfirmDialogHost)],
  });
  app.use(createKimiI18n({ locale }));
  app.use(clientPinia);
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg', { class: 'kw-icon' }) }));
  app.mount(host);
  return sid;
}

describe('SessionCronSection', () => {
  it('is collapsed by default when empty, shows 0 count, and displays loading and empty hint when expanded', async () => {
    mountSection('s1');
    await flush();
    expect(document.querySelector('.sic-usage')?.textContent).toBe('0');
    expect(document.querySelector('.sicron-empty')).toBeNull();

    document.querySelector<HTMLButtonElement>('.sic-heading')!.click();
    await flush();
    expect(document.querySelector('.sicron-empty')?.textContent).toBe('加载中…');

    cronStore().applyCronFrame('s1', []);
    await flush();
    expect(document.querySelector('.sicron-empty')?.textContent).toBe('可以通过对话创建定时任务');
  });

  it('auto-expands when tasks arrive and renders two-line rows with full-row click target', async () => {
    mountSection('s1');
    await flush();
    expect(document.querySelector('.sicron-list')).toBeNull();

    cronStore().applyCronFrame('s1', [
      makeJob({ prompt: '\n  Summarize yesterday commits  \nsecond line' }),
      makeJob({
        id: '01J00000000000000000000002',
        cron: '30 16 1 12 *',
        prompt: 'Join release review',
        recurring: false,
        nextFireAt: '2026-12-01T08:30:00.000Z',
      }),
    ]);
    await flush();

    expect(document.querySelector('.sic-usage')?.textContent).toBe('2');
    const rows = document.querySelectorAll<HTMLElement>('.sicron-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('.sicron-prompt')?.textContent).toBe('Summarize yesterday commits');
    expect(rows[0]!.querySelector('.sicron-schedule')?.textContent).toBe('工作日 09:00');
    expect(rows[0]!.querySelector('.sicron-meta')).toBeNull();
    expect(rows[1]!.querySelector('.sicron-prompt')?.textContent).toBe('Join release review');
    expect(rows[1]!.querySelector('.sicron-schedule')?.textContent).toBe('12月1日 16:30');
    expect(rows[1]!.querySelector('.sicron-meta')?.textContent).toBe('单次');
    expect(document.querySelectorAll('[data-test="cron-delete"]')).toHaveLength(0);
  });

  it('shows stale and one-shot metadata on the secondary line and hides raw cron expressions', async () => {
    cronStore().applyCronFrame('s1', [
      makeJob({ stale: true }),
      makeJob({ id: '01J0000000000000000000002', recurring: false }),
      makeJob({ id: '01J0000000000000000000003', cron: '0 */2 * * *', nextFireAt: null }),
    ]);
    mountSection('s1');
    await flush();
    const rows = document.querySelectorAll<HTMLElement>('.sicron-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.querySelector('.sicron-meta')?.textContent).toBe('最后一次投递');
    expect(rows[1]!.querySelector('.sicron-schedule')?.textContent).toContain('下次触发');
    expect(rows[1]!.querySelector('.sicron-schedule')?.textContent).not.toContain('0 9 * * 1-5');
    expect(rows[1]!.querySelector('.sicron-meta')?.textContent).toBe('单次');
    expect(rows[2]!.querySelector('.sicron-schedule')).toBeNull();
    expect(rows[2]!.querySelector('.sicron-sep')).toBeNull();
    expect(rows[2]!.querySelector('.sicron-meta')?.textContent).toBe('周期');
  });

  it('opens a structured detail dialog with read-only scrollable prompt on row click', async () => {
    const longPrompt = Array.from({ length: 40 }, (_, idx) => `Line ${idx + 1}: check deployment metrics`).join('\n');
    cronStore().applyCronFrame('s1', [
      makeJob({
        cron: '0 8 * * 2,4',
        prompt: longPrompt,
        stale: true,
      }),
    ]);
    mountSection('s1');
    await flush();

    expect(document.querySelector('.sicron-detail-dialog')).toBeNull();
    document.querySelector<HTMLButtonElement>('[data-test="cron-open-detail"]')!.click();
    await flush();

    const dialog = document.querySelector<HTMLElement>('.sicron-detail-dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('定时任务详情');
    expect(dialog?.textContent).toContain('每周二、周四 08:00');
    expect(dialog?.textContent).toContain('0 8 * * 2,4');
    expect(dialog?.textContent).toContain('周期');
    expect(dialog?.textContent).toContain('最后一次投递');
    expect(dialog?.textContent).toContain('尚未触发');
    expect(dialog?.textContent).not.toContain('01J00000000000000000000001');
    expect(dialog?.querySelector('[data-test="cron-detail-copy"]')).toBeNull();

    const textarea = dialog!.querySelector<HTMLTextAreaElement>('textarea.sicron-detail__prompt');
    expect(textarea?.readOnly).toBe(true);
    expect(textarea?.value).toBe(longPrompt);

    document.querySelector<HTMLButtonElement>('[data-test="cron-detail-close"]')!.click();
    await flush();
    expect(document.querySelector('.sicron-detail-dialog')).toBeNull();
  });

  it('confirms deletion via standard ConfirmDialog from the detail dialog', async () => {
    cronStore().applyCronFrame('s1', [
      makeJob(),
      makeJob({ id: '01J00000000000000000000002', prompt: 'Second task' }),
    ]);
    mountSection('s1');
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="cron-open-detail"]')!.click();
    await flush();
    expect(document.querySelector('.sicron-detail-dialog')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('[data-test="cron-detail-delete"]')!.click();
    await flush();
    expect(document.querySelector('.confirm-dialog__message')?.textContent).toContain('Summarize yesterday commits');
    expect(deleteCronJob).not.toHaveBeenCalled();

    document.querySelector<HTMLButtonElement>('.confirm-dialog__cancel')!.click();
    await flush();
    expect(document.querySelector('.confirm-dialog__message')).toBeNull();
    expect(document.querySelector('.sicron-detail-dialog')).not.toBeNull();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(2);

    document.querySelector<HTMLButtonElement>('[data-test="cron-detail-delete"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await flush();

    expect(deleteCronJob).toHaveBeenCalledExactlyOnceWith('s1', '01J00000000000000000000001');
    expect(document.querySelector('.sicron-detail-dialog')).toBeNull();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(1);
  });

  it('ignores a delete failure after switching to another session', async () => {
    cronStore().applyCronFrame('s1', [makeJob()]);
    cronStore().applyCronFrame('s2', [makeJob({ id: '01J00000000000000000000002', prompt: 'Other session' })]);
    const sid = mountSection('s1');
    await flush();

    let rejectDelete!: (reason: Error) => void;
    deleteCronJob.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectDelete = reject; }));
    document.querySelector<HTMLButtonElement>('[data-test="cron-open-detail"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="cron-detail-delete"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await flush();

    sid.value = 's2';
    await flush();
    rejectDelete(new Error('stale failure'));
    await flush();

    expect(document.querySelector('.sicron-error')).toBeNull();
    expect(document.querySelector('.sicron-prompt')?.textContent).toBe('Other session');
  });

  it('stays expanded after deleting the last task and collapses on remount when empty', async () => {
    cronStore().applyCronFrame('s1', [makeJob()]);
    mountSection('s1');
    await flush();

    expect(document.querySelectorAll('.sicron-row')).toHaveLength(1);

    document.querySelector<HTMLButtonElement>('[data-test="cron-open-detail"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="cron-detail-delete"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await flush();

    expect(document.querySelector('.sicron-empty')?.textContent).toBe('可以通过对话创建定时任务');

    app?.unmount();
    app = null;
    cronStore().resetCron();
    cronStore().applyCronFrame('s1', []);
    mountSection('s1');
    await flush();

    expect(document.querySelector('.sicron-empty')).toBeNull();
  });

  it('renders English copy', async () => {
    cronStore().applyCronFrame('s1', [makeJob({ recurring: false })]);
    mountSection('s1', 'en');
    await flush();
    expect(document.querySelector('.sic-title')?.textContent).toBe('Scheduled tasks');
    expect(document.querySelector('.sicron-meta')?.textContent).toBe('One-shot');
  });

  it('shares collapse state across non-empty sessions without syncing empty sessions', async () => {
    cronStore().applyCronFrame('s1', [makeJob()]);
    cronStore().applyCronFrame('s2', [makeJob({ id: '01J00000000000000000000002', prompt: 'Session 2 job' })]);
    cronStore().applyCronFrame('s-empty', []);

    const sid = mountSection('s1');
    await flush();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(1);

    document.querySelector<HTMLButtonElement>('.sic-heading')!.click();
    await flush();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(0);

    sid.value = 's2';
    await flush();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(0);

    sid.value = 's3';
    await flush();
    cronStore().applyCronFrame('s3', [makeJob({ id: '01J00000000000000000000003', prompt: 'Async job' })]);
    await flush();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(0);

    sid.value = 's-empty';
    await flush();
    expect(document.querySelector('.sicron-empty')).toBeNull();
    document.querySelector<HTMLButtonElement>('.sic-heading')!.click();
    await flush();
    expect(document.querySelector('.sicron-empty')?.textContent).toBe('可以通过对话创建定时任务');

    sid.value = 's2';
    await flush();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(0);

    document.querySelector<HTMLButtonElement>('.sic-heading')!.click();
    await flush();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(1);

    sid.value = 's-empty';
    await flush();
    expect(document.querySelector('.sicron-empty')).toBeNull();
    document.querySelector<HTMLButtonElement>('.sic-heading')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('.sic-heading')!.click();
    await flush();

    sid.value = 's1';
    await flush();
    expect(document.querySelectorAll('.sicron-row')).toHaveLength(1);
  });

  it('toggles top and bottom scroll fade classes when the task list overflows', async () => {
    cronStore().applyCronFrame(
      's1',
      Array.from({ length: 8 }, (_, idx) => makeJob({ id: `01J0000000000000000000000${idx}` })),
    );
    mountSection('s1');
    await flush();

    const scrollRoot = document.querySelector<HTMLElement>('.sicron-scroll')!;
    const viewport = document.querySelector<HTMLElement>('.ui-scroll-area__viewport')!;
    Object.defineProperty(viewport, 'clientHeight', { value: 224, configurable: true });
    Object.defineProperty(viewport, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', { value: 0, writable: true, configurable: true });

    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scrollRoot.classList.contains('can-scroll-up')).toBe(false);
    expect(scrollRoot.classList.contains('can-scroll-down')).toBe(true);

    viewport.scrollTop = 80;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scrollRoot.classList.contains('can-scroll-up')).toBe(true);
    expect(scrollRoot.classList.contains('can-scroll-down')).toBe(true);

    viewport.scrollTop = 176;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scrollRoot.classList.contains('can-scroll-up')).toBe(true);
    expect(scrollRoot.classList.contains('can-scroll-down')).toBe(false);
  });
});
