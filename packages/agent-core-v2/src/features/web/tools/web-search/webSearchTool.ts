import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import { ToolAccesses } from '#/tool/toolContract';
import { ToolOutputAccumulator } from '#/tool/output-accumulator';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IWebSearchProviderService } from '#/features/web/app/webSearch/webSearch';

import {
  IWebSearchTool,
  WebSearchInputSchema,
  type WebSearchInput,
} from './web-search';
import DESCRIPTION from './web-search.md?raw';

export class WebSearchTool implements IWebSearchTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'WebSearch' as const;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(WebSearchInputSchema);

  constructor(
    @IWebSearchProviderService private readonly providerService: IWebSearchProviderService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
  ) {}

  prepare({ args }: ToolPrepareContext<WebSearchInput>): ToolPreparation<AgentToolPrepared> {
    const preview = args.query.length > 40 ? `${args.query.slice(0, 40)}…` : args.query;
    return {
      type: 'execute',
      prepared: {
        accesses: ToolAccesses.none(),
        description: `Searching: ${preview}`,
        display: { kind: 'search', query: args.query },
        approvalRule: literalRulePattern(this.name, args.query),
        matchesRule: (ruleArgs, decision) => matchesGlobRuleSubject(ruleArgs, args.query, decision),
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<WebSearchInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args, call, signal } = ctx;
    const provider = this.providerService.getWebSearchProvider(this.loop.getModel());
    if (provider === undefined) {
      return failedToolReturn(
        'Web search is no longer configured; the provider was removed after this session started.',
      );
    }
    try {
      const results = await provider.search(args.query, { toolCallId: call.id, signal });
      const builder = new ToolOutputAccumulator();

      if (results.length === 0) {
        builder.write('No search results found.');
        return builder.toToolReturn(ctx);
      }

      let first = true;
      for (const result of results) {
        if (!first) builder.write('---\n\n');
        first = false;

        builder.write(`Title: ${result.title}\n`);
        if (result.siteName) builder.write(`Site: ${result.siteName}\n`);
        if (result.date) builder.write(`Date: ${result.date}\n`);
        builder.write(`URL: ${result.url}\n`);
        builder.write(`Snippet: ${result.snippet}\n\n`);
      }

      builder.write(
        'When you rely on a result in your answer, cite it inline as a markdown link, e.g. [title](url).',
      );

      return builder.toToolReturn(ctx);
    } catch (error) {
      if (signal.aborted) throw error;
      return failedToolReturn(classifySearchError(error));
    }
  }
}

function classifySearchError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (name === 'AbortError' || lower.includes('abort')) {
    return `Search cancelled: ${message}`;
  }
  if (name === 'TimeoutError' || lower.includes('timed out') || lower.includes('timeout')) {
    return `Search timed out: ${message}`;
  }
  if (lower.includes('401') || lower.includes('unauthorized') || lower.includes('auth')) {
    return `Search failed (authentication): ${message}`;
  }
  if (
    lower.includes('http ') ||
    lower.includes('network') ||
    lower.includes('fetch') ||
    name === 'TypeError'
  ) {
    return `Search failed (network): ${message}`;
  }
  return `Search failed: ${message}`;
}
