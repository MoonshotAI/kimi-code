import type { z } from 'zod';

import type { ApprovalResponse } from '#/features/permission/agent/permissionPolicy/types';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { getLiveSessionById, resumeSessionById } from '#/app/sessionManager/sessionLookup';
import type { QuestionAnswers, QuestionResult } from '#/features/interaction/question';
import { interactions } from '#/human/interaction/facade';
import { INTERACTION_TAG_SESSION_ID } from '#/human/interaction/interaction';

import { KapError } from '../errors/kapError';
import { listPendingInteractions } from '../events/interactionWire';
import { toWireQuestion } from '../events/questionWire';
import { ErrorCode } from '../protocol/error-codes';
import type {
  InteractionOutcome,
  InteractionRespondRequest,
  InteractionRespondResult,
  ListInteractionsResponse,
  interactionRespondParamsSchema,
  listInteractionsParamsSchema,
} from '../protocol/interaction';
import type { QuestionItem } from '../protocol/question';
import type { KapOperationContext } from './context';

type ListInteractionsParams = z.infer<typeof listInteractionsParamsSchema>;
type InteractionRespondParams = z.infer<typeof interactionRespondParamsSchema>;
type QuestionRespondRequest = Extract<InteractionRespondRequest, { kind: 'question' }>;

export async function listSessionInteractions(
  { core }: KapOperationContext,
  { session_id }: ListInteractionsParams,
): Promise<ListInteractionsResponse> {
  const exists =
    getLiveSessionById(core.accessor, session_id) !== undefined ||
    (await core.accessor.get(ISessionIndex).get(session_id)) !== undefined;
  if (!exists) {
    throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`);
  }
  return { items: listPendingInteractions(session_id) };
}

export async function respondToInteraction(
  { core }: KapOperationContext,
  { session_id, interaction_id }: InteractionRespondParams,
  body: InteractionRespondRequest,
): Promise<InteractionRespondResult> {
  const handle = await resumeSessionById(core.accessor, session_id);
  if (handle === undefined) {
    throw new KapError(ErrorCode.SESSION_NOT_FOUND, `session ${session_id} does not exist`);
  }
  const tags = { [INTERACTION_TAG_SESSION_ID]: session_id };
  const pending = interactions.findOne({ id: interaction_id, resolved: false, tags });
  if (pending === undefined) {
    const ended = interactions.findOne({ id: interaction_id, resolved: true, tags });
    throw ended === undefined
      ? new KapError(ErrorCode.INTERACTION_NOT_FOUND, `interaction ${interaction_id} not found`)
      : new KapError(ErrorCode.INTERACTION_ENDED, `interaction ${interaction_id} has ended`);
  }
  if (pending.kind !== body.kind) {
    throw new KapError(
      ErrorCode.VALIDATION_FAILED,
      `interaction ${interaction_id} is a ${pending.kind}, not a ${body.kind}`,
    );
  }

  let outcome: InteractionOutcome;
  if (body.kind === 'approval') {
    const response: ApprovalResponse = {
      decision: body.decision,
      scope: body.scope,
      feedback: body.feedback,
      selectedLabel: body.selected_label,
    };
    interactions.respond(interaction_id, response);
    outcome = body.decision;
  } else if (body.dismissed === true) {
    interactions.respond(interaction_id, null);
    outcome = 'dismissed';
  } else {
    const { questions } = toWireQuestion(pending, session_id);
    interactions.respond(interaction_id, toQuestionResult(body, questions));
    outcome = 'answered';
  }
  return { outcome, ended_at: new Date().toISOString() };
}

function toQuestionResult(
  body: QuestionRespondRequest,
  questions: readonly QuestionItem[],
): QuestionResult {
  const itemsById = new Map(questions.map((item) => [item.id, item]));
  const flattened: QuestionAnswers = {};
  for (const [qid, ans] of Object.entries(body.answers ?? {})) {
    const item = itemsById.get(qid);
    const key = item?.question ?? qid;
    const optionText = (id: string): string =>
      item?.options.find((o) => o.id === id)?.label ?? id;
    switch (ans.kind) {
      case 'single':
        flattened[key] = optionText(ans.option_id);
        break;
      case 'multi':
        flattened[key] = ans.option_ids.map(optionText).join(', ');
        break;
      case 'other':
        flattened[key] = ans.text;
        break;
      case 'multi_with_other':
        flattened[key] = [...ans.option_ids.map(optionText), ans.other_text].join(', ');
        break;
      case 'skipped':
        break;
    }
  }
  if (body.method === undefined || body.method === 'click') return { answers: flattened };
  return { answers: flattened, method: body.method };
}
