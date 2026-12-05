import { abortable, createDeadlineAbortSignal } from '#/_base/utils/abort';
import { isProxyConfigured } from '#/_base/utils/proxy';
import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import { HttpFetchError } from '#/app/web/tools/fetch-url-types';
import { IWebFetchService } from '#/app/web/web';
import { toInputJsonSchema } from '#/tool/input-schema';
import { ToolOutputAccumulator } from '#/tool/output-accumulator';
import { literalRulePattern, matchesGlobRuleSubject } from '#/tool/rule-match';
import {
  RepoMutations,
  ToolAccesses,
  ToolSideEffects,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';

import { FetchURLInputSchema, IFetchURLTool, type FetchURLInput } from './fetch-url';
import DESCRIPTION from './fetch-url.md?raw';

const DEFAULT_TIMEOUT_MS = 30_000;

export class FetchURLTool implements IFetchURLTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'FetchURL' as const;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(FetchURLInputSchema);

  constructor(@IWebFetchService private readonly webFetch: IWebFetchService) {}

  resolveExecution(args: FetchURLInput): ToolExecution {
    const preview = args.url.length > 50 ? `${args.url.slice(0, 50)}…` : args.url;
    return {
      accesses: ToolAccesses.none(),
      description: `Fetching: ${preview}`,
      display: { kind: 'url_fetch', url: args.url },
      approvalRule: literalRulePattern(this.name, args.url),
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, args.url),
      execute: (ctx) => this.execution(args, ctx),
    };
  }

  private async execution(
    args: FetchURLInput,
    { toolCallId, signal }: ExecutableToolContext,
  ): Promise<ExecutableToolResult> {
    const deadline = createDeadlineAbortSignal(signal, DEFAULT_TIMEOUT_MS);
    try {
      const { content, kind } = await abortable(
        this.webFetch
          .getUrlFetcher()
          .fetch(args.url, {
            toolCallId,
            signal: deadline.signal,
            query: args.query,
            maxChars: args.maxChars,
            bypassCache: args.bypassCache,
          }),
        deadline.signal,
      );

      if (!content) {
        return {
          output: 'The response body is empty.',
          isError: false,
        };
      }

      const builder = new ToolOutputAccumulator();
      const note =
        kind === 'passthrough'
          ? 'The returned content is the full response body, returned verbatim.'
          : 'The returned content is the main text extracted from the page.';
      const citeReminder =
        'If you use it in your answer, cite this page as a markdown link, e.g. [title](url).';
      builder.write(`${note} ${citeReminder}\n\n${content}`);
      return builder.ok();
    } catch (error) {
      if (deadline.timedOut()) {
        return {
          isError: true,
          output: `Failed to fetch URL: request timed out after ${String(DEFAULT_TIMEOUT_MS / 1000)} seconds. ${args.url}`,
        };
      }
      if (signal.aborted) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      if (error instanceof HttpFetchError) {
        return {
          isError: true,
          output: `Failed to fetch URL. Status: ${String(error.status)}. ${msg}`,
        };
      }
      const causeText = describeErrorCause(error);
      const proxyHint = isProxyConfigured(process.env)
        ? ''
        : ' No HTTP(S)_PROXY is configured on this machine; if the site is unreachable by direct connection, set one and restart.';
      return {
        isError: true,
        output: `Failed to fetch URL due to network error: ${args.url}. ${msg}${causeText}${proxyHint}`,
      };
    } finally {
      deadline.clear();
    }
  }
}

function describeErrorCause(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (current === null || typeof current !== 'object') break;
    const candidate = current as { cause?: unknown };
    current = candidate.cause;
    if (current === undefined || current === null) break;
    if (current instanceof Error) {
      const code = (current as NodeJS.ErrnoException).code;
      parts.push(code === undefined ? current.message : `${current.message} (${String(code)})`);
    } else if (typeof current === 'string') {
      parts.push(current);
    } else {
      parts.push(JSON.stringify(current));
    }
  }
  return parts.length > 0 ? ` Cause: ${parts.join(' <- ')}.` : '';
}

registerAgentToolService(IFetchURLTool, FetchURLTool, {
  name: 'FetchURL',
  domain: 'web',
});
