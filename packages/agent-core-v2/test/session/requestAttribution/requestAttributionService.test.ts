import { describe, expect, it } from 'vitest';

import { createAssistantMessage } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';
import { emptyUsage } from '@moonshot-ai/core/llm/usage';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import type { TurnReplyModel } from '#/agent/loop/turnOps';
import { EventBusService } from '#/app/event/eventBusService';
import { SessionRequestAttributionService } from '#/session/requestAttribution/requestAttributionService';

import { stubAgentContext } from '../../agent/agentContext/stubs';

const replyModel: TurnReplyModel = { provider: 'openai-responses', model: 'test-model' };

function setup() {
  const bus = new EventBusService();
  const main = stubAgentContext('main');
  const sub = stubAgentContext('sub');
  bus.activateAgent(main);
  bus.activateAgent(sub);
  const service = new SessionRequestAttributionService(bus);
  const emit = (event: LoopEmitted, agentId = 'main') => {
    const agent = agentId === 'main' ? main : sub;
    bus.publish(new CoreLoopEvent({ agentId, event }), agent);
  };
  return {
    bus,
    service,
    emit,
    dispose: () => {
      service.dispose();
      bus.dispose();
    },
  };
}

function llmMessage(model: TurnReplyModel | null = replyModel) {
  return createAssistantMessage([{ type: 'text', text: 'answer' }], [], {
    source: 'llm',
    ...(model === null ? {} : { model }),
  });
}

function doneOutcome(requestId?: string, steered = false): LlmOutcome {
  const message = llmMessage();
  return {
    type: 'done',
    message: { ...message, attributes: { ...message.attributes, usage: emptyUsage() } },
    usage: emptyUsage(),
    finish: { finishReason: 'completed', rawFinishReason: 'stop' },
    ...(requestId === undefined ? {} : { requestId }),
    ...(steered ? { cause: { by: 'loop' as const, reason: 'steered' as const } } : {}),
  };
}

describe('SessionRequestAttributionService turn settlement', () => {
  it('settles requestId, replyModel, and modelSteps from CoreLoopEvent and disposes its subscription', () => {
    const { service, emit, dispose } = setup();
    try {
      service.noteModel('main', 0, 1, { model: 'test-model', provider: 'openai_responses', isKfc: false });
      emit({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
      emit({ type: 'step.started', turnId: 0, step: 1, stepId: 's1' });
      emit({ type: 'llm.ended', turnId: 0, step: 1, outcome: doneOutcome('req-1') });
      emit({ type: 'message.appended', turnId: 0, step: 1, source: 'llm', message: llmMessage() });

      expect(service.finishTurn('main', 0, 'req-1')).toEqual({
        requestId: 'req-1',
        replyModel,
        modelSteps: [{ step: 1, role: 'step', model: 'test-model', provider: 'openai_responses', isKfc: false }],
      });
      expect(service.finishTurn('main', 0, 'req-1')).toEqual({ requestId: 'req-1', modelSteps: undefined });

      service.dispose();
      service.noteModel('main', 1, 1, { model: 'test-model', provider: 'openai_responses', isKfc: false });
      emit({ type: 'step.started', turnId: 1, step: 1, stepId: 's2' });
      emit({ type: 'message.appended', turnId: 1, step: 1, source: 'llm', message: llmMessage() });
      expect(service.finishTurn('main', 1, undefined).replyModel).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it('drops a traced replyModel when the turn is cancelled in the ending window', () => {
    const { service, emit, dispose } = setup();
    try {
      service.noteModel('main', 3, 1, { model: 'test-model', provider: 'openai_responses', isKfc: false });
      service.noteActiveRequest('main', 'req-ending', true, { turnId: 3, step: 1 });
      emit({ type: 'step.started', turnId: 3, step: 1, stepId: 's1' });
      emit({ type: 'llm.ended', turnId: 3, step: 1, outcome: doneOutcome('req-ending') });
      emit({ type: 'message.appended', turnId: 3, step: 1, source: 'llm', message: llmMessage() });

      expect(service.finishTurn('main', 3, undefined)).toEqual({
        requestId: undefined,
        replyModel: undefined,
        modelSteps: [{ step: 1, role: 'step', model: 'test-model', provider: 'openai_responses', isKfc: false, requestId: 'req-ending' }],
      });
    } finally {
      dispose();
    }
  });

  it('retains an untraced replyModel when the turn is cancelled in the ending window', () => {
    const { service, emit, dispose } = setup();
    try {
      service.noteModel('main', 4, 1, { model: 'test-model', provider: 'openai_responses', isKfc: false });
      emit({ type: 'step.started', turnId: 4, step: 1, stepId: 's1' });
      emit({ type: 'llm.ended', turnId: 4, step: 1, outcome: doneOutcome() });
      emit({ type: 'message.appended', turnId: 4, step: 1, source: 'llm', message: llmMessage() });

      expect(service.finishTurn('main', 4, undefined)).toEqual({
        requestId: undefined,
        replyModel,
        modelSteps: [{ step: 1, role: 'step', model: 'test-model', provider: 'openai_responses', isKfc: false }],
      });
    } finally {
      dispose();
    }
  });

  it('records a steered llm reply, ignores partial appends, and clears replyModel when a later llm message has no model', () => {
    const { service, emit, dispose } = setup();
    try {
      service.noteModel('main', 5, 1, { model: 'test-model', provider: 'openai_responses', isKfc: false });
      emit({ type: 'step.started', turnId: 5, step: 1, stepId: 's1' });
      emit({ type: 'llm.ended', turnId: 5, step: 1, outcome: doneOutcome('req-steer', true) });
      emit({ type: 'message.appended', turnId: 5, step: 1, source: 'llm', message: llmMessage() });
      expect(service.finishTurn('main', 5, 'req-steer').replyModel).toEqual(replyModel);

      service.noteModel('main', 6, 1, { model: 'test-model', provider: 'openai_responses', isKfc: false });
      emit({ type: 'step.started', turnId: 6, step: 1, stepId: 's1' });
      emit({ type: 'message.appended', turnId: 6, step: 1, source: 'llm', message: llmMessage() });
      emit({ type: 'message.appended', turnId: 6, step: 1, source: 'partial', message: llmMessage(null) });
      expect(service.finishTurn('main', 6, undefined).replyModel).toEqual(replyModel);

      service.noteModel('main', 7, 1, { model: 'test-model', provider: 'openai_responses', isKfc: false });
      emit({ type: 'step.started', turnId: 7, step: 1, stepId: 's1' });
      emit({ type: 'message.appended', turnId: 7, step: 1, source: 'llm', message: llmMessage() });
      emit({ type: 'message.appended', turnId: 7, step: 1, source: 'llm', message: llmMessage(null) });
      expect(service.finishTurn('main', 7, undefined).replyModel).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it('omits replyModel without modelSteps and isolates concurrent agents by envelope agentId', () => {
    const { service, emit, dispose } = setup();
    try {
      emit({ type: 'step.started', turnId: 0, step: 1, stepId: 'sub-1' }, 'sub');
      emit({ type: 'message.appended', turnId: 0, step: 1, source: 'llm', message: llmMessage() }, 'sub');
      expect(service.finishTurn('main', 0, undefined)).toEqual({ requestId: undefined, replyModel: undefined, modelSteps: undefined });
      expect(service.finishTurn('sub', 0, undefined).replyModel).toBeUndefined();

      service.noteModel('sub', 1, 1, { model: 'sub-model', provider: 'openai_responses', isKfc: false });
      emit({ type: 'step.started', turnId: 1, step: 1, stepId: 'sub-2' }, 'sub');
      emit({ type: 'message.appended', turnId: 1, step: 1, source: 'llm', message: llmMessage() }, 'sub');
      expect(service.finishTurn('sub', 1, undefined).replyModel).toEqual(replyModel);
    } finally {
      dispose();
    }
  });
});
