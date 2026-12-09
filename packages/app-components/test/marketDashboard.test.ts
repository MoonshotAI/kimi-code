// @vitest-environment jsdom
import { createApp, createSSRApp, h, nextTick } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, it, vi } from 'vitest';
import type { AppMarketCard } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps } from '@moonshot-ai/app-client/client';
import { useAppDialogs } from '@moonshot-ai/app-client/composables';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { openDialogCount } from '@moonshot-ai/app-ui';
import MarketCardDetail from '../src/market-cards/MarketCardDetail.vue';
import WorkspaceDashboard from '../src/market-cards/WorkspaceDashboard.vue';

it('shows each card independently, keeping the successful quote through an empty attempt', async () => {
  const cards = [
    { cardId: 'one', workspaceId: 'ws', lastSuccess: { quote: { close: '128.40', tradeDate: '2026-12-07' }, refreshedAt: '2026-12-07' }, lastAttempt: { state: 'empty', requestedDate: '2026-12-08' } },
    { cardId: 'two', workspaceId: 'ws', lastAttempt: { state: 'empty', requestedDate: '2026-12-08' } },
    { cardId: 'three', workspaceId: 'ws', integrityError: 'damaged card' },
  ] as AppMarketCard[];
  const rows = cards.map(card => ({
    key: JSON.stringify([card.workspaceId, card.cardId]), workspaceId: card.workspaceId,
    workspaceName: 'Example project', card, refreshing: false, error: undefined,
  }));
  const html = await renderToString(createSSRApp({ render: () => h(WorkspaceDashboard, { cards: rows, projects: [], loading: false }) }));
  expect(html).toContain('128.40');
  expect(html).toContain('2026-12-07');
  expect(html).toContain('2026-12-08');
  expect(html).toContain('damaged card');
  expect(html).toContain('Example project');
  expect(html.match(/<article/g)).toHaveLength(3);
});

vi.mock('../src/FilePreview.vue', () => ({
  default: { props: ['file', 'documentBlob'], render(this: { file: { content: string } | null; documentBlob: Blob | undefined }) {
    return h('div', { 'data-blob-size': this.documentBlob?.size }, this.file?.content);
  } },
}));

it('keeps the table and price evidence on the successful run and opens the latest empty attempt separately', async () => {
  initClientApi(createFakeKimiWebApi());
  setKimiClientDeps({ t: key => key });
  const { anyOverlayOpen, showOnboarding } = useAppDialogs();
  showOnboarding.value = false;
  const card = { cardId: 'card', workspaceId: 'workspace', lastAttempt: { runId: 'empty', state: 'empty', requestedDate: '2026-12-08' },
    lastSuccess: { runId: 'success', quote: { close: '84.60', tradeDate: '2026-12-07' }, refreshedAt: '2026-12-07' } } as AppMarketCard;
  const getRun = vi.fn(async (_id: string, runId: string) => ({ runId, requestedDate: '2026-12-07', state: runId === 'success' ? 'success' : 'empty', queryParameters: {} }));
  const csv = 'code,close\nEXAMPLE-B,84.60';
  const readArtifact = vi.fn(async () => ({ size: csv.length, text: async () => csv }));
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(MarketCardDetail, { card, busy: false, reads: { getRun, readArtifact } as never }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  async function click(label: string) {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
    button.focus();
    button.click();
    await nextTick();
    await Promise.resolve();
    await nextTick();
    return button;
  }
  try {
    expect(anyOverlayOpen.value).toBe(false);
    const trigger = await click('Price evidence');
    expect(anyOverlayOpen.value).toBe(true);
    expect(openDialogCount.value).toBe(1);
    expect(getRun).toHaveBeenLastCalledWith('card', 'success', expect.any(AbortSignal));
    document.querySelector('.ui-dialog__overlay')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(anyOverlayOpen.value).toBe(true);
    await click('Close');
    expect(anyOverlayOpen.value).toBe(false);
    expect(document.activeElement).toBe(trigger);
    const attemptTrigger = await click('Latest attempt');
    expect(openDialogCount.value).toBe(1);
    expect(getRun).toHaveBeenLastCalledWith('card', 'empty', expect.any(AbortSignal));
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();
    expect(anyOverlayOpen.value).toBe(false);
    expect(document.activeElement).toBe(attemptTrigger);
    await click('Linked table');
    expect(readArtifact).toHaveBeenLastCalledWith('card', 'success', 'table', expect.any(AbortSignal));
    expect(document.querySelector('[data-blob-size]')?.textContent).toBe(csv);
    expect(anyOverlayOpen.value).toBe(true);
  } finally {
    app.unmount();
    host.remove();
    resetClientApi();
    resetKimiClientDeps();
  }
  expect(anyOverlayOpen.value).toBe(false);
  expect(openDialogCount.value).toBe(0);
});
