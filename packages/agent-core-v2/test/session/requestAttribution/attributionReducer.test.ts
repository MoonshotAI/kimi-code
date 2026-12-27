import { createAssistantMessage } from '@moonshot-ai/core/llm/message';
import { emptyUsage } from '@moonshot-ai/core/llm/usage';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { describe, expect, it } from 'vitest';

import type { PromptOrigin } from '#/agent/contextMemory/types';
import { apiRequestId, normalizeRequestId } from '#/session/requestAttribution/attributionFacts';
import { SessionRequestAttributionService } from '#/session/requestAttribution/requestAttributionService';
import { decode1xRecords } from '#/wire/v1x/index';

const MODEL = { provider: 'openai', model: 'test-model' };

function observeAll(service: SessionRequestAttributionService, events: readonly LoopEmitted[]): void {
  for (const event of events) service.observe('main', event);
}

function stepModel(service: SessionRequestAttributionService, turnId: number, step: number): void {
  service.noteModel('main', turnId, step, { model: MODEL.model, provider: MODEL.provider, isKfc: false });
}

describe('attributionReducer terminal and replay invariants', () => {
  it('preserves settled attribution emitted before turn.ended during decode1x restore', () => {
    const decoded = decode1xRecords([
      { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 1 },
      {
        type: 'turn.prompt',
        agentId: 'main',
        turnId: 0,
        promptId: 'p0',
        trigger: 'normal',
        origin: { kind: 'user' },
        input: [{ type: 'text', text: 'hi' }],
        time: 2,
      },
      {
        type: 'turn.ended',
        agentId: 'main',
        turnId: 0,
        reason: 'completed',
        requestId: 'req-restored',
        replyModel: MODEL,
        modelSteps: [{ step: 1, role: 'step', model: MODEL.model, provider: MODEL.provider, isKfc: false, requestId: 'req-restored' }],
        time: 3,
      },
    ]);
    const service = new SessionRequestAttributionService();
    service.restoreAgent('main', decoded.frames.map((frame) => frame.event), 'main');
    expect(service.turnSummary('main', 0)).toEqual({
      requestId: 'req-restored',
      replyModel: MODEL,
      modelSteps: [{ step: 1, role: 'step', model: MODEL.model, provider: MODEL.provider, isKfc: false, requestId: 'req-restored' }],
    });
    expect(service.of('main').lastRequestId).toBe('req-restored');
  });

  it('ignores non-string request ids in diagnostics without throwing', () => {
    expect(normalizeRequestId(42)).toBeUndefined();
    expect(normalizeRequestId(null)).toBeUndefined();
    expect(normalizeRequestId('  req-1 ')).toBe('req-1');
    const error = Object.assign(new Error('bad request'), { diagnostics: { requestId: 9001 } });
    expect(() => apiRequestId(error)).not.toThrow();
    expect(apiRequestId(error)).toBeUndefined();
  });

  it('does not leak an earlier step requestId or replyModel when a later step is blocked at step.starting', () => {
    const service = new SessionRequestAttributionService();
    stepModel(service, 0, 1);
    observeAll(service, [
      { type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: ['p0'] },
      { type: 'step.started', turnId: 0, step: 1, stepId: 's1' },
      { type: 'llm.ended', turnId: 0, step: 1, outcome: { type: 'done', usage: emptyUsage(), requestId: 'req-1' } },
      {
        type: 'message.appended',
        turnId: 0,
        step: 1,
        source: 'llm',
        message: {
          ...createAssistantMessage([{ type: 'text', text: 'calling tool' }]),
          toolCalls: [{ type: 'function', id: 'c1', name: 'Bash', arguments: '{}' }],
          attributes: { model: MODEL },
        },
      },
      { type: 'step.ended', turnId: 0, step: 1, outcome: { type: 'continue' } },
      { type: 'step.started', turnId: 0, step: 2, stepId: 's2' },
      {
        type: 'turn.ended',
        turnId: 0,
        outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'guard', reason: 'blocked' } },
        promptIds: ['p0'],
      },
    ]);
    const summary = service.turnSummary('main', 0);
    expect(summary?.requestId).toBeUndefined();
    expect(summary?.replyModel).toBeUndefined();
    expect(summary?.modelSteps).toEqual([
      { step: 1, role: 'step', model: MODEL.model, provider: MODEL.provider, isKfc: false, requestId: 'req-1' },
    ]);
  });

  it('matches 1.x replyModel parity on aborted turns with and without a requestId', () => {
    const withRequestId = new SessionRequestAttributionService();
    stepModel(withRequestId, 0, 1);
    observeAll(withRequestId, [
      { type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: ['p0'] },
      { type: 'step.started', turnId: 0, step: 1, stepId: 's1' },
      { type: 'llm.delta.request_id', turnId: 0, step: 1, requestId: 'req-live' },
      {
        type: 'message.appended',
        turnId: 0,
        step: 1,
        source: 'llm',
        message: { ...createAssistantMessage([{ type: 'text', text: 'partial' }]), attributes: { model: MODEL } },
      },
      { type: 'turn.ended', turnId: 0, outcome: { type: 'aborted', reason: new Error('cancelled') }, promptIds: ['p0'] },
    ]);
    expect(withRequestId.turnSummary('main', 0)?.requestId).toBeUndefined();
    expect(withRequestId.turnSummary('main', 0)?.replyModel).toBeUndefined();

    const withoutRequestId = new SessionRequestAttributionService();
    withoutRequestId.noteModel('main', 0, 1, { model: MODEL.model, provider: MODEL.provider, isKfc: false });
    observeAll(withoutRequestId, [
      { type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: ['p0'] },
      { type: 'step.started', turnId: 0, step: 1, stepId: 's1' },
      {
        type: 'message.appended',
        turnId: 0,
        step: 1,
        source: 'llm',
        message: { ...createAssistantMessage([{ type: 'text', text: 'partial' }]), attributes: { model: MODEL } },
      },
      { type: 'turn.ended', turnId: 0, outcome: { type: 'aborted', reason: new Error('cancelled') }, promptIds: ['p0'] },
    ]);
    expect(withoutRequestId.turnSummary('main', 0)?.requestId).toBeUndefined();
    expect(withoutRequestId.turnSummary('main', 0)?.replyModel).toEqual(MODEL);
  });

  it('records a background subagent model that settles after the parent turn has ended', () => {
    const service = new SessionRequestAttributionService();
    stepModel(service, 0, 1);
    observeAll(service, [
      { type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: ['p0'] },
      { type: 'step.started', turnId: 0, step: 1, stepId: 's1' },
      { type: 'llm.ended', turnId: 0, step: 1, outcome: { type: 'done', usage: emptyUsage(), requestId: 'req-main' } },
      { type: 'turn.ended', turnId: 0, outcome: { type: 'done' }, promptIds: ['p0'] },
    ]);

    for (const event of [
      { type: 'turn.started', turnId: 0, trigger: 'normal', promptIds: ['child-prompt'] },
      {
        type: 'message.appended',
        turnId: 0,
        source: 'normal',
        promptId: 'child-prompt',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'background task' }],
          attributes: { promptId: 'child-prompt', origin: { kind: 'system_trigger', name: 'subagent' } as PromptOrigin },
        },
      },
    ] as const satisfies readonly LoopEmitted[]) {
      service.observe('child', event, { parentAgentId: 'main' });
    }
    service.noteModel('child', 0, 1, { model: 'helper-model', provider: 'openai', isKfc: true });

    expect(service.turnSummary('main', 0)?.modelSteps).toEqual([
      { step: 1, role: 'step', model: MODEL.model, provider: MODEL.provider, isKfc: false, requestId: 'req-main' },
      { step: 1, role: 'subagent', model: 'helper-model', provider: 'openai', isKfc: true },
    ]);
    expect(service.turnSummary('main', 0)?.requestId).toBe('req-main');
  });
});
