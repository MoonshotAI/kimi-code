import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import { ToolAccesses } from '#/tool/toolContract';
import { ToolOutputAccumulator } from '#/tool/output-accumulator';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ErrorCodes, isError2 } from '#/errors';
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
        concurrencySafe: true,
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
    try {
      const provider = this.providerService.getWebSearchProvider(this.loop.getModel());
      if (provider === undefined) {
        return failedToolReturn(
          'Web search is no longer configured; the provider was removed after this session started.',
        );
      }
      const results = await provider.search(args.query, { toolCallId: call.id, signal });
      const builder = new ToolOutputAccumulator();

      if (results.length === 0) {
        builder.write('No search results found.');
        return builder.toToolReturn(ctx);
      }

      const singleLine = (value: string): string => value.replace(/\s+/g, ' ').trim();
      let first = true;
      for (const result of results) {
        if (!first) builder.write('---\n\n');
        first = false;

        builder.write(`Title: ${singleLine(result.title)}\n`);
        if (result.siteName) builder.write(`Site: ${singleLine(result.siteName)}\n`);
        if (result.date) builder.write(`Date: ${singleLine(result.date)}\n`);
        builder.write(`URL: ${singleLine(result.url)}\n`);
        builder.write(`Snippet: ${singleLine(result.snippet)}\n\n`);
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

  if (name === 'AbortError') return `Search cancelled: ${message}`;
  if (name === 'TimeoutError') return `Search timed out: ${message}`;
  if (isError2(error)) {
    if (error.code === ErrorCodes.CONFIG_INVALID) return `Search failed (configuration): ${message}`;
    if (error.code.startsWith('auth.')) return `Search failed (authentication): ${message}`;
    const errorType = error.details?.['errorType'];
    if (errorType === 'websearch_audit_failed') return `Search failed (safety review): ${message}`;
    if (errorType === 'permission_denied_error') return `Search failed (plan permission): ${message}`;
    if (errorType === 'exceeded_current_quota_error') return `Search failed (quota exhausted): ${message}`;
    if (errorType === 'rate_limit_reached_error') return `Search failed (rate limit): ${message}`;
    if (errorType === 'websearch_invalid_argument' || errorType === 'invalid_request_error') {
      return `Search failed (invalid request): ${message}`;
    }
    if (errorType === 'invalid_authentication_error') return `Search failed (authentication): ${message}`;
    const status = error.details?.['status'];
    if (status === 401 || status === 403) return `Search failed (authentication): ${message}`;
    if (status === 429) return `Search failed (rate limit): ${message}`;
    if (typeof status === 'number' && status >= 500) return `Search failed (server): ${message}`;
    if (typeof status === 'number') return `Search failed (HTTP): ${message}`;
  }
  if (/\b(?:fetch failed|failed to fetch|network error|ECONNREFUSED|ENOTFOUND)\b/i.test(message)) {
    return `Search failed (network): ${message}`;
  }
  return `Search failed: ${message}`;
}
