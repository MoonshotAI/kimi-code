// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, effectScope, h, nextTick, provide, shallowRef, watch, type App, type EffectScope } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { DaemonApiError } from '../../src/renderer/core/api';

import GlobalFeedbackDialog from '../../src/renderer/components/feedback/GlobalFeedbackDialog.vue';
import appSource from '../../src/renderer/App.vue?raw';
import { DesktopFeedbackKey, FEEDBACK_DESCRIPTION_LIMIT, useDesktopFeedback, type GlobalFeedbackTarget } from '../../src/renderer/composables/useDesktopFeedback';
import { rendererTrackEventSchema } from '../../src/shared/track-events';

const globalFeedbackSource = readFileSync(resolve(__dirname, '../../src/renderer/composables/useGlobalFeedback.ts'), 'utf8');
const appMenuSource = readFileSync(resolve(__dirname, '../../src/renderer/composables/useAppMenu.ts'), 'utf8');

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
vi.mock('../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/client')>();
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
  localStorage.clear();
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

function feedbackDialog(): HTMLElement {
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Send feedback"]');
  expect(dialog).not.toBeNull();
  return dialog!;
}

function checkbox(label: string): HTMLInputElement | undefined {
  return [...feedbackDialog().querySelectorAll('label')]
    .find(item => item.textContent?.trim() === label)?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? undefined;
}

async function selectMedia(...files: File[]): Promise<void> {
  const picker = feedbackDialog().querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: files });
  picker.dispatchEvent(new Event('change', { bubbles: true }));
  await nextTick();
}

async function typeDescription(text: string): Promise<void> {
  const textarea = document.body.querySelector<HTMLTextAreaElement>('.global-feedback-description textarea')!;
  textarea.value = text;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

describe('global feedback form', () => {
  it('keeps the description when the dialog is cancelled and opened again from another entry', async () => {
    const { target } = mountDialog();
    target.value = { source: 'user_menu', sessionId: 'session-a' };
    await nextTick();
    const description = '  A reproducible issue\nKeep this exact draft.  ';
    await typeDescription(description);
    buttonByText('Cancel').click();
    await nextTick();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(api.createFeedback).not.toHaveBeenCalled();

    target.value = { source: 'command', sessionId: 'session-a' };
    await nextTick();
    expect(feedbackDialog().querySelector('textarea')?.value).toBe(description);
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(target.value).toBeNull());
    expect(api.createFeedback).toHaveBeenCalledExactlyOnceWith({
      kind: 'global', source: 'command', category: 'bug', content: description.trim(),
      session_id: 'session-a', client: 'web', upload_session: false, upload_logs: false,
    });
  });

  it('keeps the category, text and original conversation when reopening a draft in another conversation', async () => {
    const { target } = mountDialog();
    target.value = { source: 'user_menu', sessionId: 'session-a' };
    await nextTick();
    buttonByText('Feature request').click();
    await typeDescription('Keep the original conversation');
    buttonByText('Cancel').click();
    await nextTick();
    target.value = { source: 'menu', sessionId: 'session-b' };
    await nextTick();
    expect(buttonByText('Feature request').getAttribute('aria-pressed')).toBe('true');
    expect(feedbackDialog().querySelector('textarea')?.value).toBe('Keep the original conversation');
    expect(checkbox('Submit this conversation')?.checked).toBe(false);
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(target.value).toBeNull());
    expect(api.createFeedback).toHaveBeenCalledExactlyOnceWith({
      kind: 'global', source: 'menu', category: 'suggestion', content: 'Keep the original conversation',
      session_id: 'session-a', client: 'web', upload_session: false, upload_logs: false,
    });
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
  });

  it('uploads the explicitly chosen conversation once and keeps its consent when reopened in that conversation', async () => {
    const { target } = mountDialog();
    target.value = { source: 'command', sessionId: 'session-a' };
    await nextTick();
    await typeDescription('Attach the conversation I choose');
    buttonByText('Cancel').click();
    await nextTick();
    target.value = { source: 'user_menu', sessionId: 'session-b' };
    await nextTick();
    checkbox('Submit this conversation')!.click();
    await nextTick();
    expect(checkbox('Submit this conversation')?.checked).toBe(true);
    buttonByText('Cancel').click();
    await nextTick();
    target.value = { source: 'user_menu', sessionId: 'session-b' };
    await nextTick();
    expect(checkbox('Submit this conversation')?.checked).toBe(true);
    expect(feedbackDialog().querySelector('textarea')?.value).toBe('Attach the conversation I choose');
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(target.value).toBeNull());
    expect(api.createFeedback).toHaveBeenCalledExactlyOnceWith({
      kind: 'global', source: 'user_menu', category: 'bug', content: 'Attach the conversation I choose',
      session_id: 'session-b', client: 'web', upload_session: true, upload_logs: false,
    });
    expect(api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(7, 'session-b', expect.any(AbortSignal), { hostId: undefined });
  });

  it.each([
    { destination: 'an empty conversation', sessionId: undefined },
    { destination: 'another conversation', sessionId: 'session-c' },
  ])('clears upload consent after visiting $destination while keeping the text and draft conversation', async ({ sessionId }) => {
    const { target } = mountDialog();
    target.value = { source: 'user_menu', sessionId: 'session-a' };
    await nextTick();
    await typeDescription('Keep the text across conversations');
    checkbox('Submit this conversation')!.click();
    await nextTick();
    expect(checkbox('Submit this conversation')?.checked).toBe(true);
    buttonByText('Cancel').click();
    await nextTick();
    target.value = { source: 'command', sessionId };
    await nextTick();
    expect(checkbox('Submit this conversation')?.checked).toBe(sessionId === undefined ? undefined : false);
    expect(feedbackDialog().querySelector('textarea')?.value).toBe('Keep the text across conversations');
    buttonByText('Cancel').click();
    await nextTick();
    target.value = { source: 'menu', sessionId: 'session-a' };
    await nextTick();
    expect(checkbox('Submit this conversation')?.checked).toBe(false);
    expect(feedbackDialog().querySelector('textarea')?.value).toBe('Keep the text across conversations');
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(target.value).toBeNull());
    expect(api.createFeedback).toHaveBeenCalledExactlyOnceWith({
      kind: 'global', source: 'menu', category: 'bug', content: 'Keep the text across conversations',
      session_id: 'session-a', client: 'web', upload_session: false, upload_logs: false,
    });
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
  });

  it.each([
    [50001, 'Couldn’t submit feedback, please try again'],
    [40112, 'The feedback service denied access'],
  ])('keeps the form and original draft after service error %s without opening login', async (code, message) => {
    const { target, openLogin } = mountDialog();
    api.createFeedback.mockRejectedValueOnce(new DaemonApiError({ code, msg: 'Service rejected feedback', requestId: 'req' }));
    target.value = { source: 'command', sessionId: 'session-a' };
    await nextTick();
    const description = '  Keep this draft\nwhen submission fails.  ';
    await typeDescription(description);
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(feedbackDialog().querySelector('[role="alert"]')?.textContent?.trim()).toBe(message));
    expect(feedbackDialog().querySelector('textarea')?.value).toBe(description);
    expect(buttonByText('Resubmit').disabled).toBe(false);
    expect(openLogin).not.toHaveBeenCalled();
    expect(api.createFeedback).toHaveBeenCalledExactlyOnceWith({
      kind: 'global', source: 'command', category: 'bug', content: description.trim(),
      session_id: 'session-a', client: 'web', upload_session: false, upload_logs: false,
    });
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
    expect(api.uploadFeedbackAttachment).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'image', type: 'image/png', name: 'empty.png' },
    { kind: 'video', type: 'video/mp4', name: 'empty.mp4' },
  ])('rejects an empty $kind and clears the error when a valid image is added and removed', async ({ type, name }) => {
    const { target } = mountDialog();
    target.value = { source: 'user_menu' };
    await nextTick();
    await typeDescription('Issue with an attachment');
    await selectMedia(new File([], name, { type }));
    expect(feedbackDialog().querySelector('[role="alert"]')?.textContent).toBe('Empty files can’t be attached');
    expect(feedbackDialog().querySelector('img, video')).toBeNull();
    expect(api.createFeedback).not.toHaveBeenCalled();
    await selectMedia(new File(['image-bytes'], 'screen.png', { type: 'image/png' }));
    expect(feedbackDialog().querySelector('[role="alert"]')).toBeNull();
    expect(feedbackDialog().querySelector('img[alt="screen.png"]')).not.toBeNull();
    feedbackDialog().querySelector<HTMLButtonElement>('button[aria-label="Remove screen.png"]')!.click();
    await nextTick();
    expect(feedbackDialog().querySelector('img[alt="screen.png"]')).toBeNull();
    expect(feedbackDialog().querySelector('[role="alert"]')).toBeNull();
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(target.value).toBeNull());
    expect(api.createFeedback).toHaveBeenCalledExactlyOnceWith({
      kind: 'global', source: 'user_menu', category: 'bug', content: 'Issue with an attachment',
      session_id: undefined, client: 'web', upload_session: false, upload_logs: false,
    });
    expect(api.uploadFeedbackAttachment).not.toHaveBeenCalled();
  });

  it('attaches only the valid file when empty ones are picked with it and clears the error once that file is removed', async () => {
    const { target } = mountDialog();
    target.value = { source: 'user_menu' };
    await nextTick();
    await typeDescription('Issue with attachments');
    await selectMedia(
      new File([], 'empty.png', { type: 'image/png' }),
      new File([], 'empty.mp4', { type: 'video/mp4' }),
      new File(['image-bytes'], 'screen.png', { type: 'image/png' }),
    );
    await vi.waitFor(() => expect(feedbackDialog().querySelector('img[alt="screen.png"]')).not.toBeNull());
    expect(feedbackDialog().querySelector('[role="alert"]')?.textContent).toBe('Empty files can’t be attached');
    expect([...feedbackDialog().querySelectorAll('button[aria-label^="Remove "]')].map((button) => button.getAttribute('aria-label'))).toEqual(['Remove screen.png']);
    feedbackDialog().querySelector<HTMLButtonElement>('button[aria-label="Remove screen.png"]')!.click();
    await nextTick();
    expect(feedbackDialog().querySelector('img, video')).toBeNull();
    expect(feedbackDialog().querySelector('[role="alert"]')).toBeNull();
  });

  it('defaults to Bug without diagnostic logs or a conversation upload and links to the feedback guide', async () => {
    const { target } = mountDialog();
    target.value = { source: 'menu' };
    await nextTick();
    expect(buttonByText('Bug').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('Feature request').getAttribute('aria-pressed')).toBe('false');
    expect(checkbox('Submit diagnostics (logs and crash reports)')?.checked).toBe(false);
    expect(checkbox('Submit this conversation')).toBeUndefined();
    const guide = [...feedbackDialog().querySelectorAll('a')].find(link => link.textContent === 'Learn more');
    expect(guide?.getAttribute('href')).toBe('https://www.kimi.com/code/docs/en/kimi-code/feedback.html');
    expect(guide?.parentElement?.textContent).toBe('The feedback content you select and submit will be used to identify issues and improve Kimi Code. Learn more');
    await typeDescription('Default options');
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(target.value).toBeNull());
    expect(api.createFeedback).toHaveBeenCalledExactlyOnceWith({
      kind: 'global', source: 'menu', category: 'bug', content: 'Default options',
      session_id: undefined, client: 'web', upload_session: false, upload_logs: false,
    });
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
    expect(api.uploadFeedbackAttachment).not.toHaveBeenCalled();
  });
});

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
    expect(appMenuSource).toContain(`track('action_invoked', { action: 'open-feedback', source: 'menu' });`);
    expect(appMenuSource).toContain(`openGlobalFeedback('menu');`);
    expect(globalFeedbackSource).toContain(`track('global_feedback_dialog', { action: 'blocked', source, host_kind: 'none' });`);
    expect(globalFeedbackSource).toContain(`desktopFeedback.closePopover(undefined, 'opened_dialog');`);
    expect(globalFeedbackSource).toContain(`anyOverlayOpen.value ? 'opened_dialog' : mainView.value !== 'chat' ? 'left_chat' : 'switched_session'`);
  });

  it('validates optional email contact, trims and forwards it, preserves draft, and never logs it in telemetry', async () => {
    const { target } = mountDialog();
    target.value = { source: 'user_menu', sessionId: 'local' };
    await nextTick();

    const contactField = feedbackDialog().querySelector<HTMLInputElement>('input[type="email"]');
    expect(contactField).not.toBeNull();
    expect(contactField!.value).toBe('');

    await typeDescription('Need follow-up');
    contactField!.value = 'not-an-email';
    contactField!.dispatchEvent(new Event('input', { bubbles: true }));
    contactField!.dispatchEvent(new Event('blur', { bubbles: true }));
    await nextTick();
    expect(feedbackDialog().textContent).toContain('Please enter a valid email address');
    expect(feedbackDialog().querySelector('.global-feedback-contact-field.has-error')).not.toBeNull();
    expect(feedbackDialog().querySelector('.global-feedback-field-error')?.getAttribute('role')).toBe('alert');

    buttonByText('Submit').click();
    await nextTick();
    expect(api.createFeedback).not.toHaveBeenCalled();

    contactField!.value = '  alice+code@example.com  ';
    contactField!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(feedbackDialog().textContent).not.toContain('Please enter a valid email address');
    expect(feedbackDialog().querySelector('.global-feedback-contact-field.has-error')).toBeNull();

    buttonByText('Cancel').click();
    await nextTick();
    expect(target.value).toBeNull();
    expect(JSON.stringify(track.mock.calls)).not.toContain('alice+code@example.com');

    target.value = { source: 'user_menu', sessionId: 'local' };
    await nextTick();
    const reopenedContact = feedbackDialog().querySelector<HTMLInputElement>('input[type="email"]')!;
    expect(reopenedContact.value).toBe('alice+code@example.com');

    buttonByText('Submit').click();
    await vi.waitFor(() => expect(api.createFeedback).toHaveBeenCalledOnce());
    expect(api.createFeedback).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'global',
      content: 'Need follow-up',
      contact: 'alice+code@example.com',
    }));
    await vi.waitFor(() => expect(target.value).toBeNull());
    expect(JSON.stringify(track.mock.calls)).not.toContain('alice+code@example.com');

    target.value = { source: 'user_menu', sessionId: 'local' };
    await nextTick();
    await nextTick();
    const prefetchedContact = feedbackDialog().querySelector<HTMLInputElement>('input[type="email"]')!;
    expect(prefetchedContact.value).toBe('alice+code@example.com');
    expect(dialogEvents('opened').at(-1)).toMatchObject({ restored_draft: false });

    const clearButton = feedbackDialog().querySelector<HTMLButtonElement>('button[aria-label="Clear email"]')!;
    expect(clearButton).not.toBeNull();
    clearButton.click();
    await nextTick();
    expect(prefetchedContact.value).toBe('');
    expect(document.activeElement).toBe(prefetchedContact);
    expect(feedbackDialog().querySelector('button[aria-label="Clear email"]')).toBeNull();

    await typeDescription('Follow-up without email');
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(api.createFeedback).toHaveBeenCalledTimes(2));
    expect(api.createFeedback.mock.calls[1]?.[0]).not.toHaveProperty('contact');
    await vi.waitFor(() => expect(target.value).toBeNull());

    target.value = { source: 'user_menu', sessionId: 'local' };
    await nextTick();
    expect(feedbackDialog().querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe('');
  });

  it('places the compact email input between media and upload options/note, keeps aria-label without a visible label, and isolates remembered email across accounts', async () => {
    const { target, accountId } = mountDialog();
    target.value = { source: 'user_menu', sessionId: 'local' };
    await nextTick();

    const mediaSection = feedbackDialog().querySelector('.global-feedback-media')!;
    const contactSection = feedbackDialog().querySelector('.global-feedback-contact')!;
    const optionsRow = feedbackDialog().querySelector('.global-feedback-options')!;
    const dataUseNote = feedbackDialog().querySelector('.global-feedback-note')!;
    const footer = feedbackDialog().querySelector('.global-feedback-footer')!;
    expect(mediaSection).not.toBeNull();
    expect(optionsRow).not.toBeNull();
    expect(contactSection.querySelector('label')).toBeNull();
    expect(mediaSection.compareDocumentPosition(contactSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(contactSection.compareDocumentPosition(optionsRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(optionsRow.compareDocumentPosition(dataUseNote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dataUseNote.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const contactField = contactSection.querySelector<HTMLInputElement>('input[type="email"]')!;
    expect(contactField.getAttribute('aria-label')).toBe('Contact');
    expect(contactField.getAttribute('placeholder')).toBe('(Optional) Email address for follow-up');
    expect(contactField.getAttribute('autocomplete')).toBe('email');

    await typeDescription('Account 1 issue');
    contactField.value = 'first@example.com';
    contactField.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    buttonByText('Submit').click();
    await vi.waitFor(() => expect(target.value).toBeNull());

    accountId.value = 'user-2';
    await nextTick();
    target.value = { source: 'user_menu', sessionId: 'local' };
    await nextTick();
    expect(feedbackDialog().querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe('');
  });

  it('omits contact when left empty or whitespace only', async () => {
    const { target } = mountDialog();
    target.value = { source: 'command' };
    await nextTick();

    await typeDescription('No contact needed');
    const contactField = feedbackDialog().querySelector<HTMLInputElement>('input[type="email"]')!;
    contactField.value = '   ';
    contactField.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    buttonByText('Submit').click();
    await vi.waitFor(() => expect(api.createFeedback).toHaveBeenCalledOnce());
    const payload = api.createFeedback.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('contact');
  });
});
