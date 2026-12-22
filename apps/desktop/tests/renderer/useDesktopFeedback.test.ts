import { effectScope, shallowRef } from 'vue';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissToastByKey, onToast, type ToastEvent } from '../../src/renderer/client/client';
import { DaemonApiError, DaemonNetworkError } from '@moonshot-ai/app-core/api';
import { FEEDBACK_FORM_STALE_MS, useDesktopFeedback, type FeedbackForm, type TurnFeedbackTarget } from '../../src/renderer/composables/useDesktopFeedback';
import { i18n } from '../../src/renderer/i18n/instance';
import { rendererTrackEventSchema } from '../../src/shared/track-events';

const { api, getClientConfig, track } = vi.hoisted(() => ({
  api: {
    createFeedback: vi.fn(), updateFeedback: vi.fn(), uploadFeedbackSession: vi.fn(), uploadFeedbackAttachment: vi.fn(), getUserInfo: vi.fn(),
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

let scope = effectScope();
const events: ToastEvent[] = [];
const shown = () => events.filter(event => event.type === 'show');
let unsubscribe: () => void;
beforeEach(() => {
  scope = effectScope();
  vi.resetAllMocks();
  i18n.global.locale.value = 'en';
  events.length = 0;
  unsubscribe = onToast(event => events.push(event));
  let nextId = 0;
  api.createFeedback.mockImplementation(async () => ({ feedback_id: ++nextId }));
  api.uploadFeedbackSession.mockImplementation((_id: number, _session: string, signal: AbortSignal) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Upload cancelled', 'AbortError')), { once: true })));
});
afterEach(() => {
  scope.stop();
  unsubscribe();
});

function setup(localId: string | null = 'user', initialSignedIn = true) {
  const signedIn = shallowRef(initialSignedIn);
  const hosts = shallowRef<Record<string, { status: 'signedIn' | 'signedOut' }>>({});
  const accountId = shallowRef(localId);
  const userIds: Record<string, string> = { first: 'user', second: 'user' };
  const hostUserId = vi.fn(async (hostId: string) => userIds[hostId]);
  const feedback = scope.run(() => useDesktopFeedback({
    signedIn: () => signedIn.value, accountId: () => accountId.value ?? undefined, openLogin: vi.fn(),
    sessionHost: sessionId => sessionId === 'local' ? undefined : sessionId,
    hostAccounts: () => hosts.value, hostUserId, openHostLogin: vi.fn(),
  }))!;
  return { signedIn, hosts, userIds, hostUserId, feedback, accountId };
}

const target = (sessionId: string): TurnFeedbackTarget => ({ sessionId, turnId: 'turn', replyId: 'reply' });
const details = { reasons: ['incorrect'], content: '', includeSession: true };

function trackedEvents(name: string): Array<Record<string, unknown>> {
  return track.mock.calls.filter(([event]) => event === name).map(([, properties]) => {
    const parsed = rendererTrackEventSchema.safeParse({ event: name, properties });
    expect(parsed.success, JSON.stringify(properties)).toBe(true);
    return properties as Record<string, unknown>;
  });
}

describe('feedback account ownership', () => {
  it('clears an SSH account on sign-out while other hosts keep their ratings and uploads', async () => {
    const { feedback, hosts, hostUserId } = setup();
    const local = target('local');
    const first = target('first');
    const second = target('second');
    await feedback.chooseRating(local, 'up');
    for (const reply of [first, second]) {
      await feedback.chooseRating(reply, 'down');
      await feedback.submitDetails(reply, details);
    }
    await vi.waitFor(() => expect(api.uploadFeedbackSession).toHaveBeenCalledTimes(2));
    const [firstUpload, secondUpload] = api.uploadFeedbackSession.mock.calls.map(call => call[2] as AbortSignal);
    const profileCalls = hostUserId.mock.calls.length;
    hosts.value = { first: { status: 'signedIn' }, second: { status: 'signedIn' } };
    expect(feedback.state(first)?.kind).toBe('recorded');
    hosts.value = { ...hosts.value, first: { status: 'signedOut' } };
    expect(hostUserId).toHaveBeenCalledTimes(profileCalls);
    expect(firstUpload?.aborted).toBe(true);
    expect(secondUpload?.aborted).toBe(false);
    expect(feedback.state(first)).toBeUndefined();
    expect(feedback.state(second)?.kind).toBe('recorded');
    expect(feedback.state(local)?.kind).toBe('recorded');
    expect(feedback.accountEpoch.value).toBe(0);
  });

  it('checks the owner before updating an existing remote rating after an account switch', async () => {
    const { feedback, userIds } = setup();
    const reply = target('first');
    await feedback.chooseRating(reply, 'up');
    userIds['first'] = 'other-user';
    await feedback.chooseRating(reply, 'up');
    expect(api.updateFeedback).not.toHaveBeenCalled();
    expect(feedback.state(reply)).toBeUndefined();
    await feedback.chooseRating(reply, 'up');
    expect(feedback.state(reply)).toMatchObject({ record: { feedbackId: 2 } });
  });

  it('ignores a late rating response after its host has signed out', async () => {
    const { feedback, hosts } = setup();
    let finish = () => {};
    api.createFeedback.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ feedback_id: 12 });
    }));
    const reply = target('first');
    const pending = feedback.chooseRating(reply, 'down');
    expect(feedback.isPopoverOpen(reply)).toBe(true);
    hosts.value = { first: { status: 'signedOut' } };
    expect(feedback.isPopoverOpen(reply)).toBe(false);
    finish();
    await pending;
    expect(feedback.state(reply)).toBeUndefined();
    expect(api.updateFeedback).not.toHaveBeenCalled();
  });

  it('keeps local media uploading and reports a remote archive belonging to a different account', async () => {
    const { feedback, userIds } = setup();
    userIds['first'] = 'other-user';
    const file = new File(['image'], 'example.png', { type: 'image/png' });
    await feedback.submitGlobal({ kind: 'global', source: 'sidebar', category: 'other', content: 'Example', session_id: 'first' }, [
      { kind: 'media', file }, { kind: 'session', sessionId: 'first' },
    ]);
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    expect(api.uploadFeedbackAttachment).toHaveBeenCalledOnce();
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
    expect(shown().map(event => event.options)).toMatchObject([
      { variant: 'success', title: 'Feedback submitted · ID 1', copyLink: { label: 'Copy ID', copiedLabel: 'Copied', url: '1' } },
      { variant: 'danger', title: 'Couldn’t submit conversation history', actions: [{ label: 'Retry submission' }] },
    ]);
    expect(track).toHaveBeenCalledWith('feedback_attachment_upload', expect.objectContaining({
      emitter: 'client', attachment_kind: 'session', stage: 'authorize', outcome: 'skipped',
      attempt: 'initial', feedback_id: 1, session_id: 'first', host_kind: 'ssh', error_class: 'ownership_unverified',
    }));
    userIds['first'] = 'user';
    void shown()[1]?.options?.actions?.[0]?.onClick({ dismiss: vi.fn() });
    await vi.waitFor(() => expect(api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(1, 'first', expect.any(AbortSignal), { hostId: 'first' }));
    expect(api.uploadFeedbackAttachment).toHaveBeenCalledOnce();
    feedback.clearHostAccount('first');
    expect(api.uploadFeedbackSession.mock.calls[0]?.[2]).toHaveProperty('aborted', true);
    expect(api.uploadFeedbackAttachment.mock.calls[0]?.[2]).toHaveProperty('aborted', false);
    await vi.waitFor(() => expect(track).toHaveBeenCalledWith('feedback_attachment_upload', expect.objectContaining({
      emitter: 'client', attachment_kind: 'session', stage: 'upload', outcome: 'aborted',
      attempt: 'retry', feedback_id: 1, session_id: 'first', host_kind: 'ssh', error_class: 'aborted',
    })));
  });

  it('reports mixed failures together in submission order and does not send a session with unverified ownership', async () => {
    const { feedback } = setup(null);
    api.uploadFeedbackAttachment.mockRejectedValueOnce(new Error('Offline'));
    api.getUserInfo.mockResolvedValue({ kind: 'error', message: 'Unavailable' });
    const file = new File(['image'], 'example.png', { type: 'image/png' });
    await feedback.submitGlobal({ kind: 'global', source: 'sidebar', category: 'other', content: 'Example', session_id: 'first' }, [
      { kind: 'media', file }, { kind: 'session', sessionId: 'first' },
    ]);
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
    expect(shown()[1]?.options).toMatchObject({
      variant: 'danger', title: 'Couldn’t submit example.png and conversation history', actions: [{ label: 'Retry submission' }],
    });
    api.getUserInfo.mockResolvedValue({ kind: 'ok', userInfo: { userId: 'user' } });
    void shown()[1]?.options?.actions?.[0]?.onClick({ dismiss: vi.fn() });
    await vi.waitFor(() => expect(api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(1, 'first', expect.any(AbortSignal), { hostId: 'first' }));
    expect(api.uploadFeedbackAttachment).toHaveBeenCalledTimes(2);
    expect(api.createFeedback).toHaveBeenCalledOnce();
  });

  it('keeps a dismissed retry closed and removes the original receipt on account switch', async () => {
    const { feedback, accountId } = setup();
    let finishUpload!: () => void;
    api.uploadFeedbackAttachment.mockRejectedValueOnce(new Error('Offline')).mockImplementationOnce(
      () => new Promise<void>(resolve => { finishUpload = resolve; }),
    );
    const file = new File(['image'], 'example.png', { type: 'image/png' });
    await feedback.submitGlobal({ kind: 'global', source: 'sidebar', category: 'bug', content: 'Example' }, [{ kind: 'media', file }]);
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    const [receipt, failure] = shown();
    const retry = failure?.options?.actions?.[0];
    expect(retry?.label).toBe('Retry submission');
    const pending = retry?.onClick({ dismiss: vi.fn() });
    await retry?.onClick({ dismiss: vi.fn() });
    expect(api.uploadFeedbackAttachment).toHaveBeenCalledTimes(2);
    const progress = shown()[2];
    expect(progress?.options).toMatchObject({ layout: 'bar', title: 'Submitting…', running: true, duration: 0 });
    assert.isDefined(progress?.key);
    dismissToastByKey(progress.key);
    finishUpload();
    await pending;
    expect(shown()).toHaveLength(3);
    expect(events).not.toContainEqual({ type: 'dismiss', key: receipt?.key });
    accountId.value = 'other-user';
    expect(events).toContainEqual({ type: 'dismiss', key: receipt?.key });
  });

  it('retries only the remaining attachments and announces completion for the saved feedback', async () => {
    const { feedback } = setup();
    const offline = new Error('Offline');
    api.uploadFeedbackAttachment.mockRejectedValueOnce(offline).mockRejectedValueOnce(offline)
      .mockResolvedValueOnce({ upload_id: 1 }).mockRejectedValueOnce(offline).mockResolvedValueOnce({ upload_id: 2 });
    const first = new File(['image'], 'first.png', { type: 'image/png' });
    const second = new File(['image'], 'second.png', { type: 'image/png' });
    await feedback.submitGlobal({ kind: 'global', source: 'sidebar', category: 'other', content: 'Example' }, [
      { kind: 'media', file: first }, { kind: 'media', file: second },
    ]);
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    expect(shown()[1]?.options?.title).toBe('Couldn’t submit first.png and second.png');
    await shown()[1]?.options?.actions?.[0]?.onClick({ dismiss: vi.fn() });
    expect(shown()[3]?.options?.title).toBe('Couldn’t submit second.png');
    await shown()[3]?.options?.actions?.[0]?.onClick({ dismiss: vi.fn() });
    expect(shown()[5]?.options).toMatchObject({ variant: 'success', title: 'Submitted second.png' });
    expect(api.uploadFeedbackAttachment).toHaveBeenCalledTimes(5);
    expect(api.uploadFeedbackAttachment).toHaveBeenLastCalledWith(1, { kind: 'media', file: second, fileName: second.name }, expect.any(AbortSignal));
    expect(api.createFeedback).toHaveBeenCalledOnce();
  });

  it('retries failed diagnostics without resubmitting feedback or successful media and keeps the original receipt', async () => {
    const collect = vi.fn(async () => ({ fileName: 'diagnostics.zip', bytes: new Uint8Array([80, 75, 3, 4]).buffer }));
    vi.stubGlobal('window', { kimiDesktop: { collectFeedbackDiagnostics: collect } });
    try {
      const { feedback } = setup();
      let finishRetry!: (value: { upload_id: number }) => void;
      api.uploadFeedbackAttachment
        .mockResolvedValueOnce({ upload_id: 11 })
        .mockRejectedValueOnce(new Error('Offline'))
        .mockImplementationOnce(() => new Promise(resolve => { finishRetry = resolve; }));
      const media = new File(['image-bytes'], 'screen.png', { type: 'image/png' });
      await expect(feedback.submitGlobal({
        kind: 'global', source: 'user_menu', category: 'bug', content: 'Issue with an attachment',
      }, [{ kind: 'media', file: media }, { kind: 'diagnostics' }])).resolves.toBe(1);
      await vi.waitFor(() => expect(shown()).toHaveLength(2));
      const [receipt, failure] = shown();
      expect(receipt?.options).toMatchObject({
        title: 'Feedback submitted · ID 1', copyLink: { url: '1', label: 'Copy ID' },
      });
      expect(failure?.options?.title).toBe('Couldn’t submit diagnostic logs');
      expect(api.uploadFeedbackAttachment).toHaveBeenNthCalledWith(1, 1, {
        kind: 'media', file: media, fileName: 'screen.png',
      }, expect.any(AbortSignal));
      const archive = api.uploadFeedbackAttachment.mock.calls[1]?.[1].file as File;
      expect(archive.name).toBe('diagnostics.zip');
      expect(new Uint8Array(await archive.arrayBuffer())).toEqual(new Uint8Array([80, 75, 3, 4]));
      const retry = failure?.options?.actions?.[0];
      expect(retry?.label).toBe('Retry submission');
      const pending = retry!.onClick({ dismiss: vi.fn() });
      await vi.waitFor(() => expect(api.uploadFeedbackAttachment).toHaveBeenCalledTimes(3));
      expect(events).toContainEqual({ type: 'dismiss', key: failure?.key });
      const progress = shown()[2];
      expect(progress?.options).toMatchObject({ title: 'Submitting…', running: true });
      expect(events).not.toContainEqual({ type: 'dismiss', key: progress?.key });
      expect(api.uploadFeedbackAttachment).toHaveBeenNthCalledWith(3, 1, {
        kind: 'diagnostics', file: archive, fileName: 'diagnostics.zip',
      }, expect.any(AbortSignal));
      expect(events).not.toContainEqual({ type: 'dismiss', key: receipt?.key });
      finishRetry({ upload_id: 12 });
      await pending;
      expect(events).toContainEqual({ type: 'dismiss', key: progress?.key });
      expect(shown()[3]?.options).toMatchObject({ variant: 'success', title: 'Submitted diagnostic logs' });
      expect(api.createFeedback).toHaveBeenCalledExactlyOnceWith({
        kind: 'global', source: 'user_menu', category: 'bug', content: 'Issue with an attachment',
        client: 'web', upload_session: false, upload_logs: true,
      });
      expect(api.uploadFeedbackAttachment.mock.calls.map(call => call[1].kind)).toEqual(['media', 'diagnostics', 'diagnostics']);
      expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
      expect(collect).toHaveBeenCalledOnce();
      expect(events).not.toContainEqual({ type: 'dismiss', key: receipt?.key });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('feedback submission and upload telemetry', () => {
  it('tracks successful global submission and session upload with joinable feedback and session ids', async () => {
    const { feedback } = setup();
    api.uploadFeedbackSession.mockResolvedValueOnce({ upload_id: 9 });
    const id = await feedback.submitGlobal({ kind: 'global', source: 'menu', category: 'bug', content: 'Broken', session_id: 'local' }, [
      { kind: 'session', sessionId: 'local' },
    ]);
    expect(id).toBe(1);
    await vi.waitFor(() => expect(trackedEvents('feedback_attachment_upload')).toHaveLength(1));
    expect(trackedEvents('feedback_submit_result')).toEqual([expect.objectContaining({
      kind: 'global', outcome: 'succeeded', feedback_id: 1, upload_session: true, upload_logs: false, media_count: 0,
      session_id: 'local', host_kind: 'local',
    })]);
    expect(trackedEvents('feedback_attachment_upload')).toEqual([expect.objectContaining({
      emitter: 'client', attachment_kind: 'session', stage: 'upload', outcome: 'succeeded', attempt: 'initial',
      feedback_id: 1, upload_id: 9, session_id: 'local', host_kind: 'local',
    })]);
  });

  it('tracks submission API failure and post-submit account switch abort', async () => {
    const { feedback, accountId } = setup();
    api.createFeedback.mockRejectedValueOnce(new DaemonApiError({ code: 40112, msg: 'Denied /Users/alice', requestId: 'req' }));
    await expect(feedback.submitGlobal({ kind: 'global', source: 'sidebar', category: 'bug', content: 'Broken' }, [
      { kind: 'session', sessionId: 'local' },
    ])).rejects.toBeInstanceOf(DaemonApiError);
    expect(trackedEvents('feedback_submit_result')[0]).toMatchObject({
      kind: 'global', outcome: 'failed', upload_session: true, error_class: 'access_denied', error_code: '40112',
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain('/Users/alice');

    let finish!: (value: { feedback_id: number }) => void;
    api.createFeedback.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = feedback.submitGlobal({ kind: 'global', source: 'sidebar', category: 'bug', content: 'Broken' }, [
      { kind: 'session', sessionId: 'local' },
    ]);
    accountId.value = 'other-user';
    finish({ feedback_id: 7 });
    await expect(pending).resolves.toBeUndefined();
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
    expect(trackedEvents('feedback_submit_result')[1]).toMatchObject({
      kind: 'global', outcome: 'aborted', feedback_id: 7, upload_session: true, error_class: 'aborted',
    });
  });

  it('tracks session upload failure stage and manual retry recovery', async () => {
    const { feedback } = setup();
    api.uploadFeedbackSession
      .mockRejectedValueOnce(new DaemonApiError({ code: 41301, msg: 'Archive /Users/alice/session.zip too large', requestId: 'req' }))
      .mockResolvedValueOnce({ upload_id: 11 });
    await feedback.submitGlobal({ kind: 'global', source: 'sidebar', category: 'bug', content: 'Large session' }, [
      { kind: 'session', sessionId: 'local' },
    ]);
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    await shown()[1]?.options?.actions?.[0]?.onClick({ dismiss: vi.fn() });
    await vi.waitFor(() => expect(trackedEvents('feedback_attachment_upload')).toHaveLength(2));
    expect(trackedEvents('feedback_attachment_upload')).toEqual([
      expect.objectContaining({
        stage: 'upload', outcome: 'failed', attempt: 'initial', feedback_id: 1,
        error_class: 'file_too_large', error_code: '41301',
      }),
      expect.objectContaining({
        stage: 'upload', outcome: 'succeeded', attempt: 'retry', feedback_id: 1, upload_id: 11,
      }),
    ]);
    expect(JSON.stringify(track.mock.calls)).not.toContain('/Users/alice');
  });

  it('tracks turn details update failure and success with the existing feedback id', async () => {
    const { feedback } = setup();
    const reply = target('local');
    await feedback.chooseRating(reply, 'down');
    api.updateFeedback.mockRejectedValueOnce(new DaemonApiError({ code: 50001, msg: 'Offline', requestId: 'req' }));
    await expect(feedback.submitDetails(reply, details)).resolves.toBe('feedback.submitFailed');
    api.uploadFeedbackSession.mockResolvedValueOnce({ upload_id: 5 });
    await expect(feedback.submitDetails(reply, details)).resolves.toBeUndefined();
    await vi.waitFor(() => expect(trackedEvents('feedback_attachment_upload')).toHaveLength(1));
    expect(trackedEvents('feedback_submit_result')).toEqual([
      expect.objectContaining({ kind: 'turn_details', outcome: 'failed', feedback_id: 1, upload_session: true, error_class: 'api', error_code: '50001' }),
      expect.objectContaining({ kind: 'turn_details', outcome: 'succeeded', feedback_id: 1, upload_session: true, session_id: 'local' }),
    ]);
  });

  it('tracks SSH turn-details session upload with ssh host kind while keeping host routing', async () => {
    const { feedback } = setup();
    const reply = target('first');
    api.uploadFeedbackSession.mockResolvedValueOnce({ upload_id: 21 });
    await feedback.chooseRating(reply, 'down');
    await expect(feedback.submitDetails(reply, details)).resolves.toBeUndefined();
    await vi.waitFor(() => expect(trackedEvents('feedback_attachment_upload')).toHaveLength(1));
    expect(api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(1, 'first', expect.any(AbortSignal), undefined);
    expect(trackedEvents('feedback_submit_result')).toEqual([
      expect.objectContaining({ kind: 'turn_details', outcome: 'succeeded', feedback_id: 1, upload_session: true, session_id: 'first', host_kind: 'ssh' }),
    ]);
    expect(trackedEvents('feedback_attachment_upload')).toEqual([
      expect.objectContaining({
        emitter: 'client', attachment_kind: 'session', stage: 'upload', outcome: 'succeeded', attempt: 'initial',
        feedback_id: 1, upload_id: 21, session_id: 'first', host_kind: 'ssh',
      }),
    ]);
  });

  it('aborts an SSH turn-details session upload when the host account changes after saving details', async () => {
    const { feedback, userIds } = setup();
    const reply = target('first');
    await feedback.chooseRating(reply, 'down');
    let finishUpdate!: () => void;
    api.updateFeedback.mockImplementationOnce(() => new Promise<void>(resolve => { finishUpdate = resolve; }));
    const pending = feedback.submitDetails(reply, details);
    await vi.waitFor(() => expect(api.updateFeedback).toHaveBeenCalledOnce());
    userIds['first'] = 'other-user';
    finishUpdate();
    await expect(pending).resolves.toBeUndefined();
    await vi.waitFor(() => expect(trackedEvents('feedback_attachment_upload')).toHaveLength(1));
    expect(api.uploadFeedbackSession).not.toHaveBeenCalled();
    expect(feedback.state(reply)).toBeUndefined();
    expect(trackedEvents('feedback_attachment_upload')).toEqual([
      expect.objectContaining({
        emitter: 'client', attachment_kind: 'session', stage: 'authorize', outcome: 'aborted',
        attempt: 'initial', feedback_id: 1, session_id: 'first', host_kind: 'ssh', error_class: 'aborted',
      }),
    ]);
  });

  it('re-checks SSH host ownership before retrying a failed turn-details session upload', async () => {
    const { feedback, userIds } = setup();
    const reply = target('first');
    await feedback.chooseRating(reply, 'down');
    api.uploadFeedbackSession.mockRejectedValueOnce(new Error('Offline'));
    await feedback.submitDetails(reply, details);
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    expect(api.uploadFeedbackSession).toHaveBeenCalledExactlyOnceWith(1, 'first', expect.any(AbortSignal), undefined);
    userIds['first'] = 'other-user';
    await shown()[1]?.options?.actions?.[0]?.onClick({ dismiss: vi.fn() });
    await vi.waitFor(() => expect(trackedEvents('feedback_attachment_upload')).toHaveLength(2));
    expect(api.uploadFeedbackSession).toHaveBeenCalledOnce();
    expect(feedback.state(reply)).toBeUndefined();
    expect(trackedEvents('feedback_attachment_upload')[1]).toMatchObject({
      emitter: 'client', attachment_kind: 'session', stage: 'authorize', outcome: 'aborted',
      attempt: 'retry', feedback_id: 1, session_id: 'first', host_kind: 'ssh', error_class: 'aborted',
    });
  });
});

describe('reply_feedback_action telemetry', () => {
  it('tracks thumbs-up, thumbs-down, and cancellation with joinable ids and host kinds', async () => {
    const { feedback } = setup();
    const local = target('local');
    await feedback.chooseRating(local, 'up');
    await feedback.chooseRating(local, 'up');

    const remote = target('first');
    const pending = feedback.chooseRating(remote, 'down');
    expect(feedback.isPopoverOpen(remote)).toBe(true);
    await pending;
    expect(feedback.isPopoverOpen(remote)).toBe(true);
    feedback.closePopover(remote);
    expect(feedback.consumePopoverClose(remote)).toEqual({ reason: 'dismissed', feedbackId: 2 });

    expect(trackedEvents('reply_feedback_action')).toEqual([
      expect.objectContaining({ action: 'up', outcome: 'succeeded', feedback_id: 1, session_id: 'local', turn_id: 'turn', reply_id: 'reply', host_kind: 'local', duration_ms: expect.any(Number) }),
      expect.objectContaining({ action: 'cancel', outcome: 'succeeded', feedback_id: 1, session_id: 'local', host_kind: 'local' }),
      expect.objectContaining({ action: 'down', outcome: 'succeeded', feedback_id: 2, session_id: 'first', host_kind: 'ssh' }),
    ]);
  });

  it('tracks rating and undo failures with sanitized error classes and HTTP status', async () => {
    const { feedback } = setup();
    const reply = target('local');
    api.createFeedback.mockRejectedValueOnce(new DaemonNetworkError({
      message: 'POST /feedback failed for /Users/alice with Bearer sk-secret',
      cause: new TypeError('fetch failed'),
      method: 'POST',
      path: '/feedback',
      url: 'http://127.0.0.1:1234/api/v1/feedback',
      requestId: 'req',
      phase: 'fetch',
      timeoutMs: 1000,
      status: 429,
    }));
    await feedback.chooseRating(reply, 'down');
    expect(feedback.isPopoverOpen(reply)).toBe(false);
    expect(feedback.consumePopoverClose(reply)).toEqual({ reason: 'error' });

    await feedback.chooseRating(reply, 'up');
    api.updateFeedback.mockRejectedValueOnce(new DaemonApiError({ code: 50001, msg: 'Private /Users/alice detail', requestId: 'req' }));
    await feedback.chooseRating(reply, 'up');
    expect(feedback.state(reply)).toMatchObject({ kind: 'recorded', record: { feedbackId: 1, rating: 'up' } });

    expect(trackedEvents('reply_feedback_action')).toEqual([
      expect.objectContaining({ action: 'down', outcome: 'failed', error_class: 'network', http_status: 429 }),
      expect.objectContaining({ action: 'up', outcome: 'succeeded', feedback_id: 1 }),
      expect.objectContaining({ action: 'cancel', outcome: 'failed', feedback_id: 1, error_class: 'api', error_code: '50001' }),
    ]);
    const serialized = JSON.stringify(track.mock.calls);
    expect(serialized).not.toContain('/Users/alice');
    expect(serialized).not.toContain('sk-secret');
  });

  it('tracks blocked ratings when signed out without calling the API or opening the popover', async () => {
    const { feedback } = setup(null, false);
    const reply = target('local');
    await feedback.chooseRating(reply, 'down');
    await feedback.chooseRating(reply, 'up');
    expect(api.createFeedback).not.toHaveBeenCalled();
    expect(api.updateFeedback).not.toHaveBeenCalled();
    expect(feedback.isPopoverOpen(reply)).toBe(false);
    expect(trackedEvents('reply_feedback_action')).toEqual([
      expect.objectContaining({ action: 'down', outcome: 'blocked', session_id: 'local', host_kind: 'local' }),
      expect.objectContaining({ action: 'up', outcome: 'blocked', session_id: 'local', host_kind: 'local' }),
    ]);
  });

  it('tracks an aborted rating when the SSH host signs out while the request is in flight', async () => {
    const { feedback, hosts } = setup();
    let finish!: (value: { feedback_id: number }) => void;
    api.createFeedback.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const reply = target('first');
    const pending = feedback.chooseRating(reply, 'down');
    expect(feedback.isPopoverOpen(reply)).toBe(true);
    hosts.value = { first: { status: 'signedOut' } };
    expect(feedback.isPopoverOpen(reply)).toBe(false);
    expect(feedback.consumePopoverClose(reply)).toEqual({ reason: 'account_switched' });
    finish({ feedback_id: 9 });
    await pending;
    expect(trackedEvents('reply_feedback_action')).toEqual([
      expect.objectContaining({ action: 'down', outcome: 'aborted', feedback_id: 9, error_class: 'aborted', host_kind: 'ssh' }),
    ]);
  });
});

function formConfig(id: string): FeedbackForm {
  return {
    version: 1,
    reply_reasons: {
      negative: [{ id, label: { en: `Reason ${id}`, zh: `原因 ${id}` } }],
      positive: [{ id: 'helpful', label: { en: 'Helpful', zh: '有帮助' } }],
    },
    learn_more_url: { en: `https://example.com/${id}/en`, zh: `https://example.com/${id}/zh` },
  };
}

describe('feedback form caching by host', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('deduplicates in-flight prefetch and caches parsed forms per host within the stale window', async () => {
    vi.useFakeTimers();
    const { feedback } = setup();
    let resolveFirst!: (value: unknown) => void;
    const localForm = formConfig('local');
    const firstForm = formConfig('first');
    const secondForm = formConfig('second');
    getClientConfig.mockImplementation((hostId?: string) => {
      if (hostId === 'first') return new Promise(resolve => { resolveFirst = resolve; });
      if (hostId === 'second') return Promise.resolve(secondForm);
      return Promise.resolve(localForm);
    });

    feedback.prefetchForm('first');
    const joined = feedback.loadForm('first');
    feedback.prefetchForm('first');
    expect(getClientConfig).toHaveBeenCalledTimes(1);
    expect(getClientConfig).toHaveBeenCalledWith('first', 'feedback_form');
    expect(feedback.peekForm('first')).toBeUndefined();

    resolveFirst(firstForm);
    await expect(joined).resolves.toEqual(firstForm);
    expect(feedback.peekForm('first')).toEqual(firstForm);
    expect(feedback.peekForm('local')).toBeUndefined();

    await expect(feedback.loadForm('first')).resolves.toEqual(firstForm);
    feedback.prefetchForm('first');
    expect(getClientConfig).toHaveBeenCalledTimes(1);

    await expect(feedback.loadForm('local')).resolves.toEqual(localForm);
    await expect(feedback.loadForm()).resolves.toEqual(localForm);
    await expect(feedback.loadForm('second')).resolves.toEqual(secondForm);
    expect(feedback.peekForm('local')).toEqual(localForm);
    expect(feedback.peekForm('first')).toEqual(firstForm);
    expect(feedback.peekForm('second')).toEqual(secondForm);
    expect(getClientConfig).toHaveBeenCalledTimes(3);
  });

  it('does not cache failed or invalid form responses and retries on the next load', async () => {
    const { feedback } = setup();
    const valid = formConfig('recovered');
    getClientConfig
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce({ version: 99 })
      .mockResolvedValueOnce(valid);

    await expect(feedback.loadForm('first')).resolves.toBeNull();
    expect(feedback.peekForm('first')).toBeUndefined();
    await expect(feedback.loadForm('first')).resolves.toBeNull();
    expect(feedback.peekForm('first')).toBeUndefined();
    await expect(feedback.loadForm('first')).resolves.toEqual(valid);
    expect(feedback.peekForm('first')).toEqual(valid);
    expect(getClientConfig).toHaveBeenCalledTimes(3);
  });

  it('serves stale cached forms immediately while revalidating in the background after 6 hours', async () => {
    vi.useFakeTimers();
    const { feedback } = setup();
    const initial = formConfig('v1');
    const updated = formConfig('v2');
    let rejectRefresh!: (error: Error) => void;
    let resolveRefresh!: (value: unknown) => void;
    getClientConfig
      .mockResolvedValueOnce(initial)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRefresh = reject; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve; }));

    expect(FEEDBACK_FORM_STALE_MS).toBe(6 * 60 * 60 * 1000);
    await expect(feedback.loadForm('first')).resolves.toEqual(initial);
    vi.advanceTimersByTime(FEEDBACK_FORM_STALE_MS - 1);
    await expect(feedback.loadForm('first')).resolves.toEqual(initial);
    expect(getClientConfig).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(feedback.peekForm('first')).toEqual(initial);
    await expect(feedback.loadForm('first')).resolves.toEqual(initial);
    feedback.prefetchForm('first');
    await expect(feedback.loadForm('first')).resolves.toEqual(initial);
    expect(getClientConfig).toHaveBeenCalledTimes(2);

    rejectRefresh(new Error('Offline'));
    await Promise.resolve();
    await Promise.resolve();
    expect(feedback.peekForm('first')).toEqual(initial);

    await expect(feedback.loadForm('first')).resolves.toEqual(initial);
    expect(getClientConfig).toHaveBeenCalledTimes(3);

    resolveRefresh(updated);
    await Promise.resolve();
    await Promise.resolve();
    expect(feedback.peekForm('first')).toEqual(updated);
    await expect(feedback.loadForm('first')).resolves.toEqual(updated);
    expect(getClientConfig).toHaveBeenCalledTimes(3);
  });

  it('clears a host form cache on sign-out and ignores in-flight responses from before the clear', async () => {
    const { feedback, hosts, accountId } = setup();
    let resolveStale!: (value: unknown) => void;
    const stale = formConfig('stale');
    const fresh = formConfig('fresh');
    const localForm = formConfig('local');
    getClientConfig
      .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }))
      .mockResolvedValueOnce(localForm)
      .mockResolvedValueOnce(fresh);

    const pending = feedback.loadForm('first');
    await expect(feedback.loadForm('local')).resolves.toEqual(localForm);
    hosts.value = { first: { status: 'signedOut' } };
    resolveStale(stale);
    await pending;

    expect(feedback.peekForm('first')).toBeUndefined();
    expect(feedback.peekForm('local')).toEqual(localForm);

    await expect(feedback.loadForm('first')).resolves.toEqual(fresh);
    expect(feedback.peekForm('first')).toEqual(fresh);

    accountId.value = 'other-user';
    expect(feedback.peekForm('local')).toBeUndefined();
    expect(feedback.peekForm('first')).toEqual(fresh);
  });

  it('catches synchronous device API failures without poisoning the cache', async () => {
    const { feedback } = setup();
    const recovered = formConfig('recovered');
    getClientConfig
      .mockImplementationOnce(() => { throw new Error('SSH host is unavailable'); })
      .mockResolvedValueOnce(recovered);

    await expect(feedback.loadForm('first')).resolves.toBeNull();
    expect(feedback.peekForm('first')).toBeUndefined();
    await expect(feedback.loadForm('first')).resolves.toEqual(recovered);
    expect(feedback.peekForm('first')).toEqual(recovered);
  });

  it('skips prefetch while signed out and clears any pre-login local form cache on sign-in', async () => {
    const { feedback, signedIn, hosts } = setup(null, false);
    const preLogin = formConfig('default-region');
    const postLogin = formConfig('signed-in-region');
    getClientConfig.mockResolvedValueOnce(preLogin).mockResolvedValueOnce(postLogin);

    feedback.prefetchForm('local');
    hosts.value = { first: { status: 'signedOut' } };
    feedback.prefetchForm('first');
    expect(getClientConfig).not.toHaveBeenCalled();

    await expect(feedback.loadForm('local')).resolves.toEqual(preLogin);
    expect(feedback.peekForm('local')).toEqual(preLogin);

    signedIn.value = true;
    expect(feedback.peekForm('local')).toBeUndefined();
    await expect(feedback.loadForm('local')).resolves.toEqual(postLogin);
    expect(feedback.peekForm('local')).toEqual(postLogin);
  });

  it('forwards trimmed contact on submitDetails and omits contact when blank', async () => {
    const { feedback } = setup();
    const first = target('local');
    await feedback.chooseRating(first, 'down');
    await expect(feedback.submitDetails(first, {
      reasons: ['incorrect'],
      content: 'Missed edge case',
      contact: '  user@example.com  ',
      includeSession: false,
    })).resolves.toBeUndefined();
    expect(api.updateFeedback).toHaveBeenLastCalledWith(1, {
      kind: 'details',
      reasons: ['incorrect'],
      content: 'Missed edge case',
      contact: 'user@example.com',
      upload_session: false,
    }, 'local');

    const second = { sessionId: 'local', turnId: 'turn-2', replyId: 'reply-2' };
    await feedback.chooseRating(second, 'down');
    await expect(feedback.submitDetails(second, {
      reasons: ['slow'],
      content: '',
      contact: '   ',
      includeSession: false,
    })).resolves.toBeUndefined();
    const secondPayload = api.updateFeedback.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(secondPayload).not.toHaveProperty('contact');
  });

  it('remembers contact per account after successful submission, clears on blank submit, and isolates across accounts', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
    });
    try {
      const { feedback, accountId, signedIn } = setup('user-a');
      expect(feedback.savedContact()).toBe('');

      api.createFeedback.mockRejectedValueOnce(new DaemonApiError({ code: 50001, msg: 'Temporary error', requestId: 'req' }));
      await expect(feedback.submitGlobal({
        kind: 'global', source: 'user_menu', category: 'bug', content: 'Failed', contact: 'fail@example.com',
      }, [])).rejects.toThrow();
      expect(feedback.savedContact()).toBe('');

      await feedback.submitGlobal({
        kind: 'global', source: 'user_menu', category: 'bug', content: 'Works', contact: '  alice@example.com  ',
      }, []);
      expect(feedback.savedContact()).toBe('alice@example.com');

      accountId.value = 'user-b';
      expect(feedback.savedContact()).toBe('');

      const replyB = target('local');
      await feedback.chooseRating(replyB, 'down');
      await feedback.submitDetails(replyB, {
        reasons: ['incorrect'], content: '', contact: 'bob@moonshot.ai', includeSession: false,
      });
      expect(feedback.savedContact()).toBe('bob@moonshot.ai');

      signedIn.value = false;
      expect(feedback.savedContact()).toBe('');

      signedIn.value = true;
      accountId.value = 'user-a';
      expect(feedback.savedContact()).toBe('alice@example.com');

      await feedback.submitGlobal({
        kind: 'global', source: 'user_menu', category: 'bug', content: 'Clear email',
      }, []);
      expect(feedback.savedContact()).toBe('');

      accountId.value = 'user-b';
      expect(feedback.savedContact()).toBe('bob@moonshot.ai');

      accountId.value = null;
      expect(feedback.savedContact()).toBe('');
      await feedback.submitGlobal({
        kind: 'global', source: 'user_menu', category: 'bug', content: 'No account id', contact: 'anon@example.com',
      }, []);
      expect(feedback.savedContact()).toBe('');

      store.set('kimi-web.feedback-contact-by-account', JSON.stringify({ 'user-a': 'not-an-email' }));
      accountId.value = 'user-a';
      expect(feedback.savedContact()).toBe('');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keys turn feedback contact by the SSH host account instead of the local app account', async () => {
    const store = new Map<string, string>([
      ['kimi-web.feedback-contact-by-account', JSON.stringify({ 'user-a': 'alice@example.com', 'user-b': 'bob@example.com' })],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
    });
    try {
      const { feedback, userIds } = setup('user-a');
      userIds['first'] = 'user-b';
      const remote = target('first');

      await feedback.chooseRating(remote, 'down');
      await vi.waitFor(() => expect(feedback.savedContact('first')).toBe('bob@example.com'));
      expect(feedback.savedContact()).toBe('alice@example.com');

      await feedback.submitDetails(remote, {
        reasons: ['incorrect'], content: '', contact: 'bob-new@example.com', includeSession: false,
      });
      expect(JSON.parse(store.get('kimi-web.feedback-contact-by-account')!)).toEqual({
        'user-a': 'alice@example.com',
        'user-b': 'bob-new@example.com',
      });

      const secondRemote = { sessionId: 'first', turnId: 'turn-2', replyId: 'reply-2' };
      await feedback.chooseRating(secondRemote, 'down');
      await feedback.submitDetails(secondRemote, {
        reasons: ['incorrect'], content: '', contact: '', includeSession: false,
      });
      expect(JSON.parse(store.get('kimi-web.feedback-contact-by-account')!)).toEqual({
        'user-a': 'alice@example.com',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
