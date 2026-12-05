/* oxlint-disable eslint/require-await, typescript/consistent-type-imports, typescript/no-confusing-void-expression, typescript/no-unnecessary-type-arguments, typescript/no-unnecessary-type-assertion, vitest/require-mock-type-parameters -- ported upstream suite; the fork's frozen test rules differ. */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, effectScope, h, nextTick, provide, shallowRef, watch, type App, type EffectScope } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { DaemonApiError } from '@moonshot-ai/app-core/api';

import GlobalFeedbackDialog from '../../src/renderer/components/feedback/GlobalFeedbackDialog.vue';
import appSource from '../../src/renderer/App.vue?raw';
import { DesktopFeedbackKey, FEEDBACK_DESCRIPTION_LIMIT, useDesktopFeedback, type GlobalFeedbackTarget } from '../../src/renderer/composables/useDesktopFeedback';
import { rendererTrackEventSchema } from '../../src/shared/track-events';

const { api, getClientConfig, track } = vi.hoisted(() => ({
  api: {
    createFeedback: vi.fn(),
    updateFeedback: vi.fn(),
    uploadFeedbackSession: vi.fn(),
    uploadFeedbackAttachment: vi.fn(),
    getUserInfo: vi.fn(),
  },
  getClientConfig: vi.fn(),
  track: vi.fn(),
}));
vi.mock('../../src/renderer/api', () => ({ getKimiWebApi: () => api }));
vi.mock('../../src/renderer/lib/track', () => ({ track }));
vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    getDeviceApi: (hostId?: string) => ({
      getClientConfig: (name: string) => getClientConfig(hostId, name),
    }),
  };
});

let app: App | undefined;
let feedbackScope: EffectScope | undefined;
let container: HTMLDivElement;
const originalBridge = (window as { kimiDesktop?: unknown }).kimiDesktop;

beforeEach(() => {
  vi.resetAllMocks();
  api.createFeedback.mockImplementation(async () => ({ feedback_id: 7 }));
  api.uploadFeedbackSession.mockResolvedValue({ upload_id: 1 });
  getClientConfig.mockResolvedValue(null);
  (window as { kimiDesktop?: unknown }).kimiDesktop = { collectFeedbackDiagnostics: vi.fn() };
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, media: '', addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  URL.createObjectURL = vi.fn(() => 'blob:mock');
  URL.revokeObjectURL = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  feedbackScope?.stop();
  feedbackScope = undefined;
  container.remove();
  document.body.innerHTML = '';
  if (originalBridge === undefined) delete (window as { kimiDesktop?: unknown }).kimiDesktop;
  else (window as { kimiDesktop?: unknown }).kimiDesktop = originalBridge;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function dialogEvents(action?: 'blocked' | 'opened' | 'closed'): Array<Record<string, unknown>> {
  return track.mock.calls
    .filter(([event, properties]) => event === 'global_feedback_dialog' && (action === undefined || (properties as { action: string }).action === action))
    .map(([event, properties]) => {
      const parsed = rendererTrackEventSchema.safeParse({ event, properties });
      expect(parsed.success, JSON.stringify(properties)).toBe(true);
      return properties as Record<string, unknown>;
    });
}

function mountDialog(initialSignedIn = true) {
  feedbackScope = effectScope();
  const signedIn = shallowRef(initialSignedIn);
  const accountId = shallowRef<string | undefined>(initialSignedIn ? 'user-1' : undefined);
  const openLogin = vi.fn();
  const feedback = feedbackScope.run(() => useDesktopFeedback({
    signedIn: () => signedIn.value,
    accountId: () => accountId.value,
    openLogin,
    sessionHost: (sessionId) => sessionId.startsWith('ssh-') ? sessionId : undefined,
    hostAccounts: () => ({}),
    hostUserId: async () => 'user-1',
    openHostLogin: vi.fn(),
  }))!;
  const target = shallowRef<GlobalFeedbackTarget | null>(null);
  watch(feedback.accountEpoch, () => { target.value = null; }, { flush: 'sync' });
  app = createApp(defineComponent({
    setup() {
      provide(DesktopFeedbackKey, feedback);
      return () => h(GlobalFeedbackDialog, {
        key: feedback.accountEpoch.value,
        target: target.value,
        supportsSessionUpload: true,
        onClose: () => { target.value = null; },
      });
    },
  }));
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(container);
  return { feedback, target, signedIn, accountId, openLogin };
}

function buttonByText(text: string): HTMLButtonElement {
  const found = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
    .find(button => button.textContent?.trim() === text && !button.disabled);
  expect(found, `enabled button "${text}"`).toBeDefined();
  return found!;
}

async function typeDescription(text: string): Promise<void> {
  const textarea = document.body.querySelector<HTMLTextAreaElement>('.global-feedback-description textarea')!;
  textarea.value = text;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

describe('global_feedback_dialog telemetry', () => {
  it('distinguishes user_menu, command, menu, and legacy sidebar sources across opened and closed', async () => {
    const { target } = mountDialog();
    for (const source of ['user_menu', 'command', 'menu', 'sidebar'] as const) {
      target.value = { source, sessionId: 'local' };
      await nextTick();
      expect(dialogEvents('opened').at(-1)).toEqual({
        action: 'opened', source, restored_draft: false, session_id: 'local', host_kind: 'local',
      });
      buttonByText('Cancel').click();
      await nextTick();
      expect(target.value).toBeNull();
      expect(dialogEvents('closed').at(-1)).toEqual({
        action: 'closed', source, outcome: 'abandoned', category: 'bug', has_text: false,
        over_limit: false, media_count: 0, upload_session: false, upload_logs: false,
        session_id: 'local', host_kind: 'local',
      });
    }
    expect(dialogEvents('opened')).toHaveLength(4);
    expect(dialogEvents('closed')).toHaveLength(4);
  });

  it('captures draft flags without leaking text or filenames, and reports restored_draft when reopened', async () => {
    const { target } = mountDialog();
    target.value = { source: 'user_menu', sessionId: 'ssh-dev' };
    await nextTick();

    buttonByText('Feature request').click();
    await typeDescription(`Secret /Users/alice ${'x'.repeat(FEEDBACK_DESCRIPTION_LIMIT)}`);
    const checkboxes = Array.from(document.body.querySelectorAll<HTMLInputElement>('.global-feedback-options input[type="checkbox"]'));
    expect(checkboxes).toHaveLength(2);
    checkboxes[0]!.click();
    checkboxes[1]!.click();

    const file = new File(['image-bytes'], 'private-screenshot.png', { type: 'image/png' });
    const picker = document.body.querySelector<HTMLInputElement>('.global-feedback-media input[type="file"]')!;
    Object.defineProperty(picker, 'files', {
      configurable: true,
      value: { 0: file, length: 1, item: () => file, [Symbol.iterator]: [file][Symbol.iterator] },
    });
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();

    buttonByText('Cancel').click();
    await nextTick();

    expect(dialogEvents('closed')).toEqual([{
      action: 'closed', source: 'user_menu', outcome: 'abandoned', category: 'suggestion',
      has_text: true, over_limit: true, media_count: 1, upload_session: true, upload_logs: true,
      session_id: 'ssh-dev', host_kind: 'ssh',
    }]);
    const serialized = JSON.stringify(track.mock.calls);
    expect(serialized).not.toContain('Secret');
    expect(serialized).not.toContain('/Users/alice');
    expect(serialized).not.toContain('private-screenshot.png');

    target.value = { source: 'menu', sessionId: 'local' };
    await nextTick();
    expect(dialogEvents('opened').at(-1)).toEqual({
      action: 'opened', source: 'menu', restored_draft: true, session_id: 'local', host_kind: 'local',
    });
  });

  it('does not record closed on submission API failure and records submitted once on retry success', async () => {
    const { target } = mountDialog();
    api.createFeedback.mockRejectedValueOnce(new DaemonApiError({ code: 50001, msg: 'Offline /Users/alice', requestId: 'req' }));
    target.value = { source: 'command', sessionId: 'local' };
    await nextTick();
    await typeDescription('Broken build');

    buttonByText('Submit').click();
    await vi.waitFor(() => expect(buttonByText('Resubmit')).toBeDefined());
    expect(target.value).not.toBeNull();
    expect(dialogEvents('closed')).toHaveLength(0);

    buttonByText('Resubmit').click();
    await vi.waitFor(() => expect(target.value).toBeNull());
    await nextTick();

    expect(dialogEvents('closed')).toEqual([{
      action: 'closed', source: 'command', outcome: 'submitted', category: 'bug',
      has_text: true, over_limit: false, media_count: 0, upload_session: false, upload_logs: false,
      feedback_id: 7, session_id: 'local', host_kind: 'local',
    }]);
    app!.unmount();
    app = undefined;
    expect(dialogEvents('closed')).toHaveLength(1);
  });

  it('records an abandoned close once when an account switch remounts an open dialog', async () => {
    const { target, accountId } = mountDialog();
    target.value = { source: 'menu', sessionId: 'local' };
    await nextTick();
    await typeDescription('Half-written private draft');

    accountId.value = 'user-2';
    await nextTick();

    expect(target.value).toBeNull();
    expect(dialogEvents('opened')).toHaveLength(1);
    expect(dialogEvents('closed')).toEqual([expect.objectContaining({
      action: 'closed', source: 'menu', outcome: 'abandoned', has_text: true,
    })]);
    expect(JSON.stringify(track.mock.calls)).not.toContain('Half-written');
  });

  it('records blocked when login is required before submitting', async () => {
    const { feedback, target } = mountDialog();
    target.value = { source: 'command' };
    await nextTick();
    await typeDescription('Needs login');

    const requireLogin = vi.spyOn(feedback, 'requireLogin').mockReturnValue(false);
    buttonByText('Submit').click();
    await nextTick();

    expect(requireLogin).toHaveBeenCalled();
    expect(api.createFeedback).not.toHaveBeenCalled();
    expect(dialogEvents('blocked')).toEqual([
      { action: 'blocked', source: 'command', host_kind: 'none' },
    ]);
  });

  it('wires all three App.vue entries to distinct sources and closes the reply popover with explicit reasons', () => {
    expect(appSource).toContain(`@open-feedback="openGlobalFeedback('user_menu')"`);
    expect(appSource).not.toContain(`openGlobalFeedback('sidebar')`);
    expect(appSource).toContain(`openGlobalFeedback('command')`);
    expect(appSource).toContain(`track('action_invoked', { action: 'open-feedback', source: 'menu' });`);
    expect(appSource).toContain(`openGlobalFeedback('menu');`);
    expect(appSource).toContain(`track('global_feedback_dialog', { action: 'blocked', source, host_kind: 'none' });`);
    expect(appSource).toContain(`desktopFeedback.closePopover(undefined, 'opened_dialog');`);
    expect(appSource).toContain(`anyOverlayOpen.value ? 'opened_dialog' : mainView.value !== 'chat' ? 'left_chat' : 'switched_session'`);
  });
});
