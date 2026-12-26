import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { abortable, createDeadlineAbortSignal } from '#/_base/utils/abort';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, okTextToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import { ToolAccesses } from '#/tool/toolContract';
import { ToolOutputAccumulator } from '#/tool/output-accumulator';

import { IWebFetchService } from '#/features/web/app/web';
import { HttpFetchError } from '#/features/web/app/tools/fetch-url-types';
import { FetchURLInputSchema, IFetchURLTool, type FetchURLInput } from './fetch-url';
import DESCRIPTION from './fetch-url.md?raw';

const DEFAULT_TIMEOUT_MS = 30_000;

export class FetchURLTool implements IFetchURLTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'FetchURL' as const;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(FetchURLInputSchema);

  constructor(@IWebFetchService private readonly webFetch: IWebFetchService) {}

  prepare({ args }: ToolPrepareContext<FetchURLInput>): ToolPreparation<AgentToolPrepared> {
    const preview = args.url.length > 50 ? `${args.url.slice(0, 50)}…` : args.url;
    return {
      type: 'execute',
      prepared: {
        accesses: ToolAccesses.none(),
        description: `Fetching: ${preview}`,
        display: { kind: 'url_fetch', url: args.url },
        approvalRule: literalRulePattern(this.name, args.url),
        matchesRule: (ruleArgs, decision) => matchesGlobRuleSubject(ruleArgs, args.url, decision),
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<FetchURLInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args, call, signal } = ctx;
    const deadline = createDeadlineAbortSignal(signal, DEFAULT_TIMEOUT_MS);
    try {
      const { content, kind } = await abortable(
        this.webFetch
          .getUrlFetcher()
          .fetch(args.url, { toolCallId: call.id, signal: deadline.signal }),
        deadline.signal,
      );

      if (!content) {
        return okTextToolReturn(ctx, 'The response body is empty.');
      }

      const builder = new ToolOutputAccumulator();
      const note =
        kind === 'passthrough'
          ? 'The returned content is the full response body, returned verbatim.'
          : 'The returned content is the main text extracted from the page.';
      const citeReminder =
        'If you use it in your answer, cite this page as a markdown link, e.g. [title](url).';
      builder.write(`${note} ${citeReminder}\n\n${content}`);
      return builder.toToolReturn(ctx);
    } catch (error) {
      if (deadline.timedOut()) {
        return failedToolReturn(
          `Failed to fetch URL: request timed out after ${String(DEFAULT_TIMEOUT_MS / 1000)} seconds. ${args.url}`,
        );
      }
      if (signal.aborted) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      if (error instanceof HttpFetchError) {
        return failedToolReturn(`Failed to fetch URL. Status: ${String(error.status)}. ${msg}`);
      }
      return failedToolReturn(`Failed to fetch URL due to network error: ${args.url}. ${msg}`);
    } finally {
      deadline.clear();
    }
  }
}
