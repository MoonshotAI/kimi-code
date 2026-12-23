// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { createI18n } from 'vue-i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      props: ['text'],
      setup: (props) => () => vue.h('div', String(props.text ?? '')),
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
    tableSelectionContextText: () => '',
  };
});

vi.mock('../../../src/renderer/editor/transcript', async () => {
  const vue = await import('vue');
  return {
    ComposerText: vue.defineComponent({
      props: ['text'],
      setup: (props) => () => vue.h('span', String(props.text ?? '')),
    }),
    copyComposerSnapshot: vi.fn(),
    copyTextWithFlavor: vi.fn(),
  };
});

vi.mock('../../../src/renderer/features/chat/ToolCall.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/TranscriptList.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/ActivityRun.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/SessionRatingRow.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/NotificationCard.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/ThinkingBlock.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/SelectionActionBubble.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/TableSelectionContextMenu.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/MediaLightbox.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/MediaRail.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/TurnFailedCard.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/composer/BrowserReferenceDetails.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/TurnFilesSummary.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/SessionContextPrelude.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/chat/RequestDebugRow.vue', () => ({ default: { render: () => null } }));
vi.mock('../../../src/renderer/features/worktree/CreateProgressBlock.vue', () => ({ default: { render: () => null } }));

vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ experimentalFlags: vue.ref({}) }),
    warningsStore: () => vue.reactive({ pushWarning: vi.fn() }),
  };
});
vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useWorkspaceFiles: () => ({ resolveImageUrl: (src: string) => src }),
    useActiveSkills: () => ({ skills: vue.ref([]) }),
    usePromptPipeline: () => ({ unqueue: vi.fn(), cancelScheduledCompaction: vi.fn() }),
    useActiveSession: () => ({ activeSessionId: vue.ref('session-1') }),
  };
});
vi.mock('../../../src/renderer/client/client', async () => {
  return {
    getClientApi: () => ({}),
  };
});

import type { ChatTurn } from '../../../src/renderer/core/client/types';
import zhCommon from '../../../src/renderer/i18n/locales/zh/common';
import zhConversation from '../../../src/renderer/i18n/locales/zh/conversation';
import { useConfirmDialog } from '../../../src/renderer/client/composables';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import ConfirmDialogHost from '../../../src/renderer/features/dialogs/ConfirmDialogHost.vue';
import { IconResolverKey } from '../../../src/renderer/ui';

const turns: ChatTurn[] = [
  {
    id: 'u1',
    role: 'user',
    no: 1,
    text: '帮我排查为什么点击撤销后会丢草稿',
    undoTurnId: 'turn-1',
    createdAt: '2026-12-23T00:00:00.000Z',
  } as ChatTurn,
  {
    id: 'a1',
    role: 'assistant',
    no: 2,
    text: '好的，我来看看。',
    blocks: [{ kind: 'text', text: '好的，我来看看。', final: true }],
  } as ChatTurn,
];

let app: App | null = null;
let host: HTMLDivElement;

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

function mountChat(hasDraft: boolean, onEditMessage: (payload: unknown) => void): void {
  const i18n = createI18n({
    legacy: false,
    locale: 'zh',
    missingWarn: false,
    fallbackWarn: false,
    messages: { zh: { common: zhCommon, conversation: zhConversation } },
  });
  app = createApp({
    render: () =>
      h('div', [
        h(ChatPane, {
          turns,
          hasComposerDraft: () => hasDraft,
          onEditMessage,
        }),
        h(ConfirmDialogHost),
      ]),
  });
  app.use(i18n);
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
}

beforeEach(() => {
  useConfirmDialog().settle(false);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  useConfirmDialog().settle(false);
  app?.unmount();
  app = null;
  host.remove();
  vi.unstubAllGlobals();
});

describe('ChatPane undo confirmation with unsent composer draft', () => {
  it('shows the regular undo dialog without overwrite warning when the composer has no draft', async () => {
    const onEditMessage = vi.fn();
    mountChat(false, onEditMessage);
    await settle();

    const undoBtn = host.querySelector<HTMLButtonElement>(`button[aria-label="${zhConversation.undoTooltip}"]`);
    expect(undoBtn).not.toBeNull();
    undoBtn!.click();
    await settle();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain(zhConversation.undoConfirm);
    expect(dialog!.textContent).not.toContain(zhConversation.undoConfirmOverwriteDraft);

    const confirmBtn = dialog!.querySelector<HTMLButtonElement>('.confirm-dialog__confirm');
    expect(confirmBtn?.textContent?.trim()).toBe(zhCommon.confirm);
    expect(confirmBtn?.className).not.toContain('danger');

    dialog!.querySelector<HTMLButtonElement>('.confirm-dialog__cancel')!.click();
    await settle();
    expect(onEditMessage).not.toHaveBeenCalled();
  });

  it('shows the draft-overwrite warning when an unsent draft exists, cancelling preserves it and confirming emits editMessage', async () => {
    const onEditMessage = vi.fn();
    mountChat(true, onEditMessage);
    await settle();

    host.querySelector<HTMLButtonElement>(`button[aria-label="${zhConversation.undoTooltip}"]`)!.click();
    await settle();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain(zhConversation.undoConfirm);
    expect(dialog!.textContent).toContain(zhConversation.undoConfirmOverwriteDraft);

    const confirmBtn = dialog!.querySelector<HTMLButtonElement>('.confirm-dialog__confirm');
    expect(confirmBtn?.textContent?.trim()).toBe(zhConversation.undoOverwriteAction);
    expect(confirmBtn?.className).toContain('danger');

    dialog!.querySelector<HTMLButtonElement>('.confirm-dialog__cancel')!.click();
    await settle();
    expect(onEditMessage).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>(`button[aria-label="${zhConversation.undoTooltip}"]`)!.click();
    await settle();
    document.body.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await settle();

    expect(onEditMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        text: '帮我排查为什么点击撤销后会丢草稿',
        turnId: 'turn-1',
      }),
    );
  });
});
