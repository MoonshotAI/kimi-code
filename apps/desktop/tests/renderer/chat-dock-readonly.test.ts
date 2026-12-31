// @vitest-environment jsdom
import { ref } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@chenglou/pretext', () => ({
  prepareWithSegments: (text: string) => ({ text }),
  measureNaturalWidth: (text: string) => ({ width: text.length * 8 }),
}));

import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import { resetSessionOccupancyState, takeOverReadOnlySession } from '../../src/renderer/client/client/sessionOccupancy';
import { useConfirmDialog, usePromptSubmission } from '../../src/renderer/client/composables';
import { registerSendFlowHost } from '../../src/renderer/client/composables/sendFlowHost';
import { DaemonApiError, type PromptSubmission } from '../../src/renderer/core/api';
import { draftStorageKey } from '../../src/renderer/core/lib';
import { appSession } from '../../src/renderer/client/testing';
import { reachableText, settle, useLiveUi } from './support/liveUi';

const idleDock = {
  dockPanel: null,
  bashTasks: [],
  subagentTasks: [],
  bashRunning: 0,
  subagentRunning: 0,
  todoDoneCount: 0,
  hasDockWork: false,
  todos: [],
};

const holder = {
  pid: 77,
  hostname: 'host-a',
  clientIdentity: 'kimi_code_cli',
  clientDisplayName: 'Kimi Code CLI',
  startedAt: 1,
};

const session = appSession({ id: 'session-1', title: 'Trip' });
let writable = false;
let rejectNextSend = false;
let deferNextSend = false;
let pendingSendReject: ((err: unknown) => void) | undefined;
const sentRequests: PromptSubmission[] = [];

const ui = useLiveUi({
  sessions: [session, { id: 'session-2', title: 'Other' }],
  server: {
    getSession: async () => ({
      ...session,
      sessionAccess: writable ? { writable: true } : { writable: false, holder },
    }),
    submitPrompt: (_sid: string, req: PromptSubmission) => {
      sentRequests.push(req);
      if (deferNextSend) {
        deferNextSend = false;
        return new Promise<never>((_, reject) => { pendingSendReject = reject; });
      }
      if (rejectNextSend) {
        rejectNextSend = false;
        return Promise.reject(new DaemonApiError({ code: 40931, msg: 'session occupied', requestId: 'occ-1', details: { holder } }));
      }
      return Promise.resolve({ promptId: req.promptId!, userMessageId: req.promptId!, acceptedAs: 'turn' as const });
    },
    takeoverSessionLock: async (_id: string, options?: { mode?: string }) => {
      if (options?.mode === 'inspect') {
        return {
          takenOver: false,
          status: 'inspected' as const,
          available: true,
          activity: 'busy' as const,
          backgroundTasks: [{ taskId: 't1' }, { taskId: 't2' }],
        };
      }
      writable = true;
      return { takenOver: true, status: 'accepted' as const };
    },
    reloadSession: async () => ({ ...session, sessionAccess: { writable: true } }),
  },
});

function composerHidden(host: HTMLElement): boolean {
  const input = host.querySelector('[role="combobox"][aria-label="Message input"]');
  if (input === null) return false;
  if ((input as HTMLElement).style.display === 'none') return true;
  return input.closest('[style*="display: none"]') !== null;
}

function stubComposerDraftHost(initial = ''): { text: () => string; set: (value: string) => void; clear: ReturnType<typeof vi.fn> } {
  const composerText = ref(initial);
  const clear = vi.fn(() => { composerText.value = ''; });
  registerSendFlowHost({
    composer: () => ({
      loadComposerForEdit: (text: string) => { composerText.value = text; return true; },
      isComposerEmpty: () => composerText.value === '',
      draftText: () => composerText.value,
      clearComposerAfterDispatch: clear,
      notifyUndone: () => {},
    }),
    openLogin: () => {},
    openModelPicker: () => {},
    openProviderSettings: () => {},
    openWorkspaceDialog: () => {},
    holdSubmitForWorkspace: () => {},
    dropHeldSubmit: () => {},
    openFeedback: () => {},
    startNewSession: () => {},
    toggleSideChat: () => {},
    armSideChatFocus: () => ({ focusWhenReady: () => {} }),
    openSideChat: async () => ({ sessionId: null, sent: false }),
  });
  return { text: () => composerText.value, set: (value: string) => { composerText.value = value; }, clear };
}

describe('ChatDock read-only session access', () => {
  beforeEach(() => {
    writable = false;
    rejectNextSend = false;
    deferNextSend = false;
    pendingSendReject = undefined;
    sentRequests.length = 0;
    localStorage.clear();
    resetSessionOccupancyState();
  });

  it('syncs access when opening an already-listed session, hides the composer, and takes over from the banner without a dialog', async () => {
    const { host, screen } = await ui.mount(ChatDock, idleDock);

    await ui.openSession('session-1');
    await settle();

    expect(composerHidden(host), `expected hidden composer, reachable=${reachableText(host)}`).toBe(true);
    const banner = screen.getByRole('status');
    expect(reachableText(banner)).toContain('In use by Kimi Code CLI (PID 77)');
    expect(reachableText(banner)).toContain('replying');
    expect(reachableText(banner)).toContain('2 background task(s)');

    screen.getByRole('button', { name: /^Force take over$/ }).click();
    await settle();

    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
    expect(ui.sent('takeoverSessionLock')).toEqual([
      ['session-1', { mode: 'inspect' }],
      ['session-1', { mode: 'graceful' }],
    ]);
    expect(host.querySelector('.session-access-banner')).toBeNull();
    expect(composerHidden(host)).toBe(false);
  });

  it('hides the composer and offers Force take over when another client takes the session over', async () => {
    writable = true;
    const { host, screen } = await ui.mount(ChatDock, idleDock);
    await ui.openSession('session-1');

    expect(composerHidden(host)).toBe(false);

    ui.server.onEvent(
      {
        type: 'sessionAccessChanged',
        sessionId: 'session-1',
        writable: false,
        reason: 'takeover',
        holder,
      },
      { sessionId: 'session-1' },
    );
    await settle();

    expect(composerHidden(host)).toBe(true);
    expect(reachableText(screen.getByRole('status'))).toContain('Taken over by Kimi Code CLI (PID 77)');
    expect(screen.getByRole('button', { name: /^Force take over$/ })).toBeTruthy();
  });

  it('restores the composer from the banner Reload button once the holder releases the session', async () => {
    const { host, screen } = await ui.mount(ChatDock, idleDock);
    await ui.openSession('session-1');
    await settle();

    expect(composerHidden(host)).toBe(true);

    writable = true;
    screen.getByRole('button', { name: /^Reload$/ }).click();
    await settle();

    expect(ui.sent('reloadSession')).toEqual([['session-1']]);
    expect(host.querySelector('.session-access-banner')).toBeNull();
    expect(composerHidden(host)).toBe(false);
  });

  it('keeps the read-only banner visible instead of letting a pending approval card cover it', async () => {
    const { host, screen } = await ui.mount(ChatDock, {
      ...idleDock,
      pendingApproval: {
        approvalId: 'ap-1',
        block: { toolName: 'Bash', action: 'run', display: null },
      },
    });

    await ui.openSession('session-1');
    await settle();

    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /approve/i })).toBeNull();
    expect(composerHidden(host)).toBe(true);
  });

  it('restores the draft on conflict with zero dialogs and auto-resends exactly once with the same promptId on takeover', async () => {
    writable = true;
    const draft = stubComposerDraftHost('please continue');
    const { host, screen } = await ui.mount(ChatDock, idleDock);
    await ui.openSession('session-1');
    expect(composerHidden(host)).toBe(false);

    rejectNextSend = true;
    await usePromptSubmission().submit({ text: 'please continue', attachments: [] });
    await settle();

    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
    expect(draft.text()).toBe('please continue');
    expect(composerHidden(host)).toBe(true);
    expect(host.querySelector('.session-access-banner__draft')?.textContent).toBe('please continue');
    expect(screen.getByRole('button', { name: /^Force take over$/ }).getAttribute('title')).toBe('Your draft will be sent after takeover');
    expect(sentRequests).toHaveLength(1);

    screen.getByRole('button', { name: /^Force take over$/ }).click();
    await settle();
    await vi.waitFor(() => expect(sentRequests).toHaveLength(2));

    expect(sentRequests[1]?.promptId).toBe(sentRequests[0]?.promptId);
    expect(sentRequests[1]?.content).toEqual(sentRequests[0]?.content);
    expect(composerHidden(host)).toBe(false);
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
  });

  it('saves the conflicted draft to its origin session after switching away, and Reload abandons auto-resume', async () => {
    writable = true;
    const draft = stubComposerDraftHost();
    const { host, screen } = await ui.mount(ChatDock, idleDock);
    await ui.openSession('session-1');

    deferNextSend = true;
    const send = usePromptSubmission().submit({ text: 'deferred draft', attachments: [] });
    await vi.waitFor(() => expect(sentRequests).toHaveLength(1));
    expect(pendingSendReject).toBeTypeOf('function');

    await ui.openSession('session-2');
    writable = false;
    pendingSendReject!(new DaemonApiError({ code: 40931, msg: 'occupied', requestId: 'occ-2', details: { holder } }));
    await send;
    await settle();

    expect(localStorage.getItem(draftStorageKey('session-1'))).toBe('deferred draft');
    expect(localStorage.getItem(draftStorageKey('session-2'))).toBeNull();
    expect(draft.text()).toBe('');

    await ui.openSession('session-1');
    await settle();
    expect(host.querySelector('.session-access-banner')).toBeTruthy();

    writable = true;
    screen.getByRole('button', { name: /^Reload$/ }).click();
    await settle();
    expect(host.querySelector('.session-access-banner')).toBeNull();
    expect(sentRequests).toHaveLength(1);

    await expect(takeOverReadOnlySession('session-1')).resolves.toBe(true);
    await settle();
    expect(sentRequests).toHaveLength(1);
  });
});
