import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { toInputJsonSchema } from '#/tool/input-schema';

import { hasWrittenAnswer } from '../forwardedWords';
import { ISessionThreadsService } from '../sessionThreads';

export const WrapUpInputSchema = z.object({
  recap: z
    .string()
    .min(1)
    .max(500)
    .describe('Concise 2–3 sentence summary of what was accomplished this turn (used for the end-of-turn recap card and Overview preview).'),
  ask: z
    .string()
    .max(240)
    .optional()
    .describe('Optional concise next-step question or follow-up suggestion.'),
  status: z
    .enum(['idle', 'waiting_on_you', 'done'])
    .optional()
    .describe('Optional thread status transition when called by a Project Thread.'),
});

/** Only the coordinator can put options to the user, so a thread is not offered them and a call that has them is refused. */
export const CoordinatorWrapUpInputSchema = WrapUpInputSchema.extend({
  options: z
    .array(z.string().min(1).max(80))
    .min(2)
    .max(4)
    .optional()
    .describe(
      'Optional, only with `ask`: 2 to 4 answers to it, which the user sees as buttons. A click sends exactly this text as the user\'s own message, so write each as one short plain line of about 60 characters at most, in the user\'s language, that says what will be done. For an approval, name the exact action and its target.',
    ),
  items: z
    .array(z.string().min(1).max(80))
    .min(2)
    .max(10)
    .optional()
    .describe(
      'Optional, only with `ask` and `options`: 2 to 10 things that the answer is about, such as the names of finished sub-sessions. The user ticks the ones they mean, and a click sends "<option>: <item>, <item>".',
    ),
  recommended: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe(
      'Optional, only with `options`: the exact text of the one option you advise, which the user can also take with Command+Enter. Give it when one answer is clearly what you advise, and leave it out when the choice is open. Do not write "(Recommended)" into an option: a click sends its text.',
    ),
});

export type WrapUpInput = z.infer<typeof CoordinatorWrapUpInputSchema>;

export interface IWrapUpTool extends NativeAgentTool<WrapUpInput> {
  readonly _serviceBrand: undefined;
}

export const IWrapUpTool = createDecorator<IWrapUpTool>('projectWrapUpTool');

const DESCRIPTION =
  'Conclude a substantive turn with a concise 2–3 sentence recap, an optional next-step ask/suggestion, and (for Project Threads) an optional status update (idle, waiting_on_you, or done).';

const COORDINATOR_DESCRIPTION = [
  'Conclude a substantive turn with a concise 2–3 sentence recap and, if something is the user\'s to decide, one short question in `ask`.',
  'Write your answer first, or together with this call. With `options`, the question and a button for each option appear under your answer, and this call ends the turn: make it once the results of your other calls are in, and add no closing line. With `items` too, the user ticks what the answer is about.',
  'Nothing waits for it: the user can click an option, write something else or ignore it. The buttons stay when reports of threads come in, until the user writes or you put a newer question with options, so do not put the same question again.',
].join(' ');

/** Characters that show nothing or turn the text around, but for the joiners and selectors that some scripts and emoji need. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const NEEDED = /\u200C|\u200D|\uFE0E|\uFE0F/gu;

/** What is wrong with the options or items, or the texts as they are shown and sent. */
function checkedTexts(given: readonly string[], kind: 'option' | 'item'): string | readonly string[] {
  const texts = given.map((text) => text.trim().replace(/\s+/g, ' '));
  const shown = kind === 'option' ? 'A button' : 'The list';
  if (texts.some((text) => text.length === 0)) {
    return kind === 'option' ? 'An option is empty. Each option is the text of a button.' : 'An item is empty. Each item is one line of the list.';
  }
  if (new Set(texts).size !== texts.length) return `Two ${kind}s are the same. Each ${kind} must say something different.`;
  if (texts.some((text) => UNSEEN.test(text.replace(NEEDED, '')))) {
    return `An ${kind} has characters that the user cannot see. ${shown} shows exactly what it sends: use plain visible text.`;
  }
  if (texts.some((text) => text.includes(']('))) {
    return `An ${kind} has a link. ${shown} shows exactly what it sends: use plain text without links.`;
  }
  return texts;
}

function checkedOptions(options: readonly string[], ask: string | undefined): string | readonly string[] {
  if (ask === undefined || ask.length === 0) return 'Give `ask` together with `options`: the one question that they answer.';
  return checkedTexts(options, 'option');
}

/** What is wrong with the recommended option, or its text as one of the options. */
function checkedRecommended(recommended: string, options: readonly string[] | undefined): string | { readonly text: string } {
  if (options === undefined) return 'Give `ask` and `options` together with `recommended`: it names one of the options.';
  const text = recommended.trim().replace(/\s+/g, ' ');
  if (!options.includes(text)) return '`recommended` is not one of the options. Give the exact text of the option you advise.';
  return { text };
}

function checkedItems(items: readonly string[], options: readonly string[] | undefined): string | readonly string[] {
  if (options === undefined) return 'Give `ask` and `options` together with `items`: the list says what the answer is about.';
  return checkedTexts(items, 'item');
}

export class WrapUpTool implements IWrapUpTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'WrapUp' as const;
  readonly description: string;
  readonly parameters: Record<string, unknown>;

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
  ) {
    const isCoordinator = scopeContext.agentId === MAIN_AGENT_ID;
    this.description = isCoordinator ? COORDINATOR_DESCRIPTION : DESCRIPTION;
    this.parameters = toInputJsonSchema(isCoordinator ? CoordinatorWrapUpInputSchema : WrapUpInputSchema);
  }

  prepare(_ctx: ToolPrepareContext<WrapUpInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: 'Wrapping up turn',
        concurrencySafe: true,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<WrapUpInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    const recap = args.recap.trim();
    const ask = args.ask?.trim();
    const status = this.scopeContext.agentId !== MAIN_AGENT_ID ? args.status : undefined;
    const options = args.options === undefined ? undefined : checkedOptions(args.options, ask);
    if (typeof options === 'string') return failedToolReturn(options);
    const items = args.items === undefined ? undefined : checkedItems(args.items, options);
    if (typeof items === 'string') return failedToolReturn(items);
    const advised = args.recommended === undefined ? undefined : checkedRecommended(args.recommended, options);
    if (typeof advised === 'string') return failedToolReturn(advised);
    const recommended = advised?.text;

    if (this.scopeContext.agentId !== MAIN_AGENT_ID) {
      await this.threads.recordWrapUp(
        this.scopeContext.agentId,
        {
          recap,
          ...(ask !== undefined && ask.length > 0 ? { ask } : {}),
          updatedAt: Date.now(),
        },
        status,
      );
    }

    // Without an answer the user would find a question that nothing leads up to, so the turn goes on for it.
    const endsTurn = options !== undefined && hasWrittenAnswer(this.loop.history());
    return textToolReturn(
      JSON.stringify({
        ok: true,
        recap,
        ...(ask !== undefined && ask.length > 0 ? { ask } : {}),
        ...(options === undefined ? {} : { options }),
        ...(recommended === undefined ? {} : { recommended }),
        ...(items === undefined ? {} : { items }),
        ...(status === undefined ? {} : { status }),
        ...(options === undefined || endsTurn ? {} : { next: 'Write your answer to the user now. The question appears under it.' }),
      }),
      endsTurn ? { stopTurn: true, stopTurnReason: 'wrap_up_question' } : undefined,
    );
  }
}
