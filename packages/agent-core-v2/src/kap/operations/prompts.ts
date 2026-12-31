import type { ClientKind } from '#/app/clientKind/clientKind';
import { ErrorCodes, isError2 } from '#/errors';

import { asKapOperation } from '../errors/engineErrors';
import { KapError } from '../errors/kapError';
import { MAIN_AGENT_ID } from '../mainAgent';
import { ErrorCode } from '../protocol/error-codes';
import type {
  LegacyPromptSubmission,
  PromptAbortResponse,
  PromptItem,
  PromptListResponse,
  PromptSteerRequest,
  PromptSteerResult,
  PromptSubmission,
  PromptSubmitResult,
  QueueMoveRequest,
  SteerSubmission,
} from '../protocol/rest-prompt';
import { beginPromptAttempt } from '../prompts/promptAttempts';
import { promptIntake } from '../prompts/promptIntake';
import {
  projectAbortedSubmission,
  projectLegacyPromptItem,
  projectPromptList,
  projectSubmissionAck,
} from '../prompts/promptProjection';
import { performPromptSubmission, resolvePrompt } from '../prompts/promptSubmission';
import { waitForLegacyPromptStatus } from '../prompts/promptTracking';
import { withdrawHeldPrompt } from '../worktrees/heldPrompts';
import { holdSubmissionForWorktree } from '../worktrees/worktreeHold';
import type { KapOperationContext } from './context';

export interface PromptSubmitOptions {
  readonly clientKind?: ClientKind;
}

export interface LegacyPromptSubmitOptions extends PromptSubmitOptions {
  readonly signal?: AbortSignal;
}

interface SessionParams {
  readonly session_id: string;
}

interface PromptParams extends SessionParams {
  readonly prompt_id: string;
}

interface QueuedPromptParams extends PromptParams {
  readonly agent_id: string;
}

interface SubmitMode {
  readonly directSteer: boolean;
  readonly legacy: boolean;
}

export function listPrompts(
  { core }: KapOperationContext,
  { session_id }: SessionParams,
): Promise<PromptListResponse> {
  return asKapOperation(async () => projectPromptList((await resolvePrompt(core, session_id)).prompt));
}

export function submitPrompt(
  context: KapOperationContext,
  { session_id, prompt_id }: PromptParams,
  body: PromptSubmission,
  options: PromptSubmitOptions = {},
): Promise<PromptSubmitResult> {
  return asKapOperation(
    () => submit(context, session_id, prompt_id, body, { directSteer: false, legacy: false }, options),
  ) as Promise<PromptSubmitResult>;
}

export function submitLegacyPrompt(
  context: KapOperationContext,
  { session_id }: SessionParams,
  body: LegacyPromptSubmission,
  options: LegacyPromptSubmitOptions = {},
): Promise<PromptItem | undefined> {
  return asKapOperation(
    () => submit(context, session_id, body.prompt_id, body, { directSteer: false, legacy: true }, options),
  ) as Promise<PromptItem | undefined>;
}

export function steerPromptContent(
  context: KapOperationContext,
  { session_id }: SessionParams,
  body: SteerSubmission,
  options: LegacyPromptSubmitOptions = {},
): Promise<PromptItem | undefined> {
  return asKapOperation(
    () => submit(context, session_id, body.prompt_id, body, { directSteer: true, legacy: true }, options),
  ) as Promise<PromptItem | undefined>;
}

export function steerPrompts(
  { core }: KapOperationContext,
  { session_id }: SessionParams,
  body: PromptSteerRequest,
): Promise<PromptSteerResult> {
  return asKapOperation(async () => {
    const resolved = await resolvePrompt(core, session_id);
    await resolved.prompt.steer(body.prompt_ids);
    return { steered: true, prompt_ids: [...body.prompt_ids] };
  });
}

export function abortPrompt(
  { core }: KapOperationContext,
  { session_id, prompt_id }: PromptParams,
): Promise<PromptAbortResponse> {
  return asKapOperation(async () => {
    const resolved = await resolvePrompt(core, session_id);
    const withdrawn = await withdrawHeldPrompt(core, session_id, prompt_id);
    if (!withdrawn) {
      try {
        resolved.prompt.cancel({ promptId: prompt_id });
      } catch (error) {
        if (
          !isError2(error) ||
          error.code !== ErrorCodes.PROMPT_NOT_FOUND ||
          !promptIntake.stopPrompt(session_id, prompt_id)
        ) {
          throw error;
        }
      }
    }
    return { aborted: true };
  });
}

export function moveQueuedPrompt(
  { core }: KapOperationContext,
  { session_id, agent_id, prompt_id }: QueuedPromptParams,
  body: QueueMoveRequest,
): Promise<Record<string, never>> {
  return asKapOperation(async () => {
    const resolved = await resolvePrompt(core, session_id, agent_id);
    if (!resolved.prompt.moveQueued(prompt_id, body.before_prompt_id)) {
      throw new KapError(ErrorCode.PROMPT_NOT_FOUND, `prompt ${prompt_id} is not queued`);
    }
    return {};
  });
}

export function abortQueuedPrompt(
  { core }: KapOperationContext,
  { session_id, agent_id, prompt_id }: QueuedPromptParams,
): Promise<PromptAbortResponse> {
  return asKapOperation(async () => {
    const resolved = await resolvePrompt(core, session_id, agent_id);
    if (!resolved.prompt.loop.cancel(prompt_id)?.canceled) {
      throw new KapError(ErrorCode.PROMPT_NOT_FOUND, `prompt ${prompt_id} is not queued`);
    }
    return { aborted: true };
  });
}

async function submit(
  context: KapOperationContext,
  session_id: string,
  promptId: string | undefined,
  body: PromptSubmission | SteerSubmission,
  { directSteer, legacy }: SubmitMode,
  options: LegacyPromptSubmitOptions,
): Promise<unknown> {
  const attempt = beginPromptAttempt(session_id, promptId, {
    route: directSteer ? 'steer' : 'prompts',
    body,
  });
  if (attempt.earlier !== undefined) return attempt.earlier;
  const { clientKind } = options;
  const intake = directSteer
    ? undefined
    : promptIntake.begin(session_id, body.agent_id ?? MAIN_AGENT_ID, attempt.id);
  try {
    const held = intake === undefined || context.worktrees === undefined
      ? undefined
      : await holdSubmissionForWorktree(
          context.core,
          session_id,
          attempt.id,
          body as PromptSubmission,
          clientKind,
          () => intake.signal.aborted,
        );
    let response: unknown;
    if (held !== undefined) {
      attempt.enqueued();
      response = legacy
        ? held
        : {
            prompt_id: held.prompt_id,
            user_message_id: held.user_message_id,
            content: held.content,
            created_at: held.created_at,
            ...(held.metadata !== undefined ? { metadata: held.metadata } : {}),
            status: 'queued' as const,
            accepted_as: 'queue' as const,
            submitted: true as const,
          };
    } else {
      const outcome = await performPromptSubmission(
        context,
        session_id,
        body as PromptSubmission,
        attempt.id,
        directSteer,
        { signal: intake?.signal, enqueued: () => attempt.enqueued() },
        clientKind,
      );
      if (legacy) {
        const statusPromise = waitForLegacyPromptStatus(
          outcome.prompt,
          outcome.events,
          outcome.promptId,
          outcome.acceptedAs,
        );
        void statusPromise.then((status) => {
          attempt.succeed(projectLegacyPromptItem(outcome, status));
        });
        const status = await unlessAborted(statusPromise, options.signal);
        return status === undefined ? undefined : projectLegacyPromptItem(outcome, status);
      }
      response = projectSubmissionAck(outcome);
    }
    attempt.succeed(response);
    return response;
  } catch (error) {
    if (intake?.signal.aborted === true) {
      const response = projectAbortedSubmission(attempt.id, body, legacy);
      attempt.succeed(response);
      return response;
    }
    attempt.fail(error);
    throw error;
  } finally {
    if (intake !== undefined) promptIntake.end(intake);
  }
}

function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
  if (signal === undefined) return promise;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      signal.addEventListener('abort', () => resolve(undefined), { once: true });
      if (signal.aborted) resolve(undefined);
    }),
  ]);
}
