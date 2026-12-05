/* oxlint-disable jest/no-conditional-in-test, vitest/require-mock-type-parameters -- ported upstream suite; the fork's frozen test rules differ. */
import { DaemonApiError, DaemonNetworkError } from '@moonshot-ai/app-core/api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rendererTrackEventSchema } from '../../src/shared/track-events';
import { classifyFeedbackClientError, trackFeedbackMediaValidation } from '../../src/renderer/lib/feedbackTelemetry';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../../src/renderer/lib/track', () => ({ track }));

afterEach(() => {
  vi.resetAllMocks();
});

function networkError(input: Partial<ConstructorParameters<typeof DaemonNetworkError>[0]> = {}): DaemonNetworkError {
  return new DaemonNetworkError({
    message: 'POST http://127.0.0.1:1234/api/v1/feedback/1/attachments/session failed',
    cause: new TypeError('fetch failed'),
    method: 'POST',
    path: '/feedback/1/attachments/session',
    url: 'http://127.0.0.1:1234/api/v1/feedback/1/attachments/session',
    requestId: 'req',
    phase: 'fetch',
    timeoutMs: Infinity,
    ...input,
  });
}

describe('feedback client telemetry classification', () => {
  it('classifies daemon API, network, timeout, and abort failures without raw messages', () => {
    const api = (code: number) => new DaemonApiError({ code, msg: 'Secret /Users/alice prompt', requestId: 'req' });
    expect(classifyFeedbackClientError(api(40111))).toEqual({ error_class: 'auth_required', error_code: '40111' });
    expect(classifyFeedbackClientError(api(40112))).toEqual({ error_class: 'access_denied', error_code: '40112' });
    expect(classifyFeedbackClientError(api(41301))).toEqual({ error_class: 'file_too_large', error_code: '41301' });
    expect(classifyFeedbackClientError(api(40401))).toEqual({ error_class: 'session_not_found', error_code: '40401' });
    expect(classifyFeedbackClientError(api(40936))).toEqual({ error_class: 'feedback_rejected', error_code: '40936' });
    expect(classifyFeedbackClientError(api(50001))).toEqual({ error_class: 'api', error_code: '50001' });
    expect(classifyFeedbackClientError(networkError({ status: 503 }))).toEqual({ error_class: 'network', http_status: 503 });
    expect(classifyFeedbackClientError(networkError({ cause: new DOMException('timed out', 'TimeoutError') }))).toEqual({ error_class: 'timeout' });
    expect(classifyFeedbackClientError(new DOMException('cancelled', 'AbortError'))).toEqual({ error_class: 'aborted' });
    const controller = new AbortController();
    controller.abort();
    expect(classifyFeedbackClientError(new Error('late failure'), controller.signal)).toEqual({ error_class: 'aborted' });
    const unknown = classifyFeedbackClientError(new Error('Bearer sk-secret /Users/alice/private'));
    expect(unknown).toEqual({ error_class: 'unknown' });
    expect(JSON.stringify(unknown)).not.toContain('sk-secret');
  });

  it('reports frontend media validation rejections using schema-valid events', () => {
    const size = 11 * 1024 * 1024;
    const file = new File([new Uint8Array(size)], 'private-name.png', { type: 'image/png' });
    const files = { 0: file, length: 1, item: () => file, [Symbol.iterator]: [file][Symbol.iterator] } as unknown as FileList;
    trackFeedbackMediaValidation(['feedback.imageSize', 'feedback.mediaType'], files, 'session-1');
    expect(track).toHaveBeenCalledTimes(2);
    for (const [event, properties] of track.mock.calls) {
      const parsed = rendererTrackEventSchema.safeParse({ event, properties });
      expect(parsed.success).toBe(true);
      expect(properties).toMatchObject({
        emitter: 'client', attachment_kind: 'media', stage: 'validation', outcome: 'validation_rejected',
        attempt: 'initial', session_id: 'session-1', media_kind: 'image', size_bytes: size,
      });
      expect(JSON.stringify(properties)).not.toContain('private-name.png');
    }
    expect(track.mock.calls.map(([, properties]) => properties.error_class)).toEqual(['file_too_large', 'invalid_type']);
  });

  it('accepts every global feedback dialog stage and entry source while rejecting unknown enum values', () => {
    for (const source of ['user_menu', 'sidebar', 'command', 'menu'] as const) {
      expect(rendererTrackEventSchema.safeParse({
        event: 'global_feedback_dialog',
        properties: { action: 'blocked', source, host_kind: 'none' },
      }).success).toBe(true);
      expect(rendererTrackEventSchema.safeParse({
        event: 'global_feedback_dialog',
        properties: { action: 'opened', source, restored_draft: true, host_kind: 'local', session_id: 's-1' },
      }).success).toBe(true);
      expect(rendererTrackEventSchema.safeParse({
        event: 'global_feedback_dialog',
        properties: {
          action: 'closed', source, outcome: 'submitted', category: 'bug', has_text: true, over_limit: false,
          media_count: 2, upload_session: true, upload_logs: false, feedback_id: 12, session_id: 's-1', host_kind: 'ssh',
        },
      }).success).toBe(true);
    }
    expect(rendererTrackEventSchema.safeParse({
      event: 'global_feedback_dialog',
      properties: { action: 'opened', source: 'sidebar_user_menu', restored_draft: false, host_kind: 'none' },
    }).success).toBe(false);
  });

  it('validates reply feedback action and popover close enums and drops malformed optional fields', () => {
    const action = rendererTrackEventSchema.safeParse({
      event: 'reply_feedback_action',
      properties: {
        action: 'cancel', outcome: 'failed', duration_ms: 42, feedback_id: 5,
        session_id: 's-1', turn_id: 't_1', reply_id: 't_1#0', host_kind: 'local',
        error_class: 'network', http_status: 503, message: 'Bearer sk-secret /Users/alice',
      },
    });
    expect(action.success).toBe(true);
    expect(JSON.stringify(action)).not.toContain('sk-secret');

    for (const close_reason of ['submitted', 'cancelled_rating', 'switched_session', 'left_chat', 'opened_dialog', 'dismissed', 'error', 'account_switched', 'unmounted'] as const) {
      for (const form_source of ['remote', 'builtin', 'loading'] as const) {
        const parsed = rendererTrackEventSchema.safeParse({
          event: 'reply_feedback_popover_closed',
          properties: {
            outcome: close_reason === 'submitted' ? 'submitted' : 'abandoned',
            close_reason, has_draft: true, reason_count: 3, has_text: true, over_limit: true,
            form_source, feedback_id: 9, session_id: 's-1', turn_id: 't_1', reply_id: 't_1#0', host_kind: 'ssh',
          },
        });
        expect(parsed.success, `${close_reason}/${form_source}`).toBe(true);
      }
    }
    expect(rendererTrackEventSchema.safeParse({
      event: 'reply_feedback_popover_closed',
      properties: {
        outcome: 'abandoned', close_reason: 'closedPopover', has_draft: false, reason_count: 0,
        has_text: false, over_limit: false, form_source: 'remote',
        session_id: 's-1', turn_id: 't_1', reply_id: 't_1#0', host_kind: 'local',
      },
    }).success).toBe(false);
  });
});
