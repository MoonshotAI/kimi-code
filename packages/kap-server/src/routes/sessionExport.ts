import { createReadStream, type ReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  agentContextOf,
  ErrorCodes,
  IAgentContextMemoryService,
  ILogService,
  ISessionContext,
  ISessionExportService,
  ISessionTokenCountingService,
  isError2,
  resumeSessionById,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import type { KimiHostIdentity } from '@moonshot-ai/kimi-code-oauth';

import { requestLog } from '../lib/requestLog';
import { defineRoute } from '../middleware/defineRoute';
import { errEnvelope, okEnvelope } from '../protocol/envelope';
import { ErrorCode } from '../protocol/error-codes';
import {
  exportSessionParamsSchema,
  exportSessionRequestSchema,
  sessionExportMarkdownResponseSchema,
} from '../protocol/rest-session';
import { ensureMainAgent } from '../transport/mainAgent';

interface SessionExportRouteHost {
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (req: unknown, reply: SessionExportReply) => unknown,
  ): unknown;
}

interface SessionExportReply {
  readonly raw: ServerResponse;
  type(mime: string): SessionExportReply;
  header(name: string, value: string | number): SessionExportReply;
  send(payload: unknown): unknown;
}

export function registerSessionExportRoute(
  app: SessionExportRouteHost,
  core: Scope,
  options: { readonly hostIdentity: KimiHostIdentity },
): void {
  const log = core.accessor.get(ILogService);
  const route = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/export',
      params: exportSessionParamsSchema,
      body: exportSessionRequestSchema,
      rawResponse: {
        200: { type: 'string', format: 'binary' },
      },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Export a session and diagnostic logs as a zip archive',
      tags: ['sessions'],
    },
    async (req, reply) => {
      const response = reply as unknown as SessionExportReply;
      let aborted = false;
      let responseStream: ReadStream | undefined;
      let streaming = false;
      let tempDir: string | undefined;
      let cleanupPromise: Promise<void> | undefined;
      const exportAbort = new AbortController();

      const onResponseClose = (): void => {
        if (response.raw.writableFinished) return;
        aborted = true;
        exportAbort.abort();
        responseStream?.destroy();
      };
      response.raw.once('close', onResponseClose);

      const cleanup = async (): Promise<void> => {
        if (tempDir === undefined) return;
        cleanupPromise ??= rm(tempDir, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 50,
        }).catch((error: unknown) => {
          log.warn('session export temporary directory cleanup failed', {
            error,
            requestId: req.id,
            tempDir,
          });
        });
        await cleanupPromise;
      };

      try {
        if (aborted) return;

        const safeSessionId = sanitizeSessionId(req.params.session_id);
        tempDir = await mkdtemp(join(tmpdir(), `kimi-session-export-${safeSessionId}-`));
        if (aborted) {
          await cleanup();
          return;
        }

        const outputPath = join(tempDir, 'session.zip');
        await core.accessor.get(ISessionExportService).export(
          {
            sessionId: req.params.session_id,
            outputPath,
            includeGlobalLog: true,
            includeDesktopLog: req.body.desktop === true,
            version: options.hostIdentity.version,
            desktopVersion: req.body.desktop === true ? options.hostIdentity.version : undefined,
          },
          {
            webLog: req.body.web_log,
            signal: exportAbort.signal,
          },
        );
        if (aborted) {
          await cleanup();
          return;
        }

        const archive = await stat(outputPath);
        if (aborted) {
          await cleanup();
          return;
        }

        responseStream = createReadStream(outputPath);
        responseStream.once('close', () => {
          response.raw.off('close', onResponseClose);
          void cleanup();
        });

        const sent = response
          .type('application/zip')
          .header('content-disposition', `attachment; filename="kimi-session-${safeSessionId}.zip"`)
          .header('content-length', archive.size)
          .header('cache-control', 'no-store')
          .send(responseStream);
        streaming = true;
        return sent as void;
      } catch (error) {
        const stream = responseStream;
        if (stream !== undefined && !stream.closed) {
          const closed = new Promise<void>((resolve) => {
            stream.once('close', resolve);
          });
          stream.destroy();
          await closed;
        } else {
          stream?.destroy();
        }
        await cleanup();
        if (!aborted) sendMappedError(response, req, error);
      } finally {
        if (!streaming) response.raw.off('close', onResponseClose);
      }
    },
  );

  app.post(
    route.path,
    route.options,
    route.handler as unknown as Parameters<SessionExportRouteHost['post']>[2],
  );

  const exportMarkdownRoute = defineRoute(
    {
      method: 'POST',
      path: '/sessions/{session_id}/export-md',
      params: exportSessionParamsSchema,
      success: { data: sessionExportMarkdownResponseSchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SESSION_NOT_FOUND]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Export a session conversation transcript as Markdown',
      tags: ['sessions'],
      operationId: 'exportSessionMarkdown',
    },
    async (req, reply) => {
      const response = reply as unknown as SessionExportReply;
      try {
        const session = await resumeSessionById(core.accessor, req.params.session_id);
        if (session === undefined) {
          response.send(
            errEnvelope(
              ErrorCode.SESSION_NOT_FOUND,
              `session ${req.params.session_id} does not exist`,
              req.id,
            ),
          );
          return;
        }
        const agent = await ensureMainAgent(session);
        const history = agent.accessor.get(IAgentContextMemoryService).get();
        const tokenCount = agent.accessor
          .get(ISessionTokenCountingService)
          .statusSize(agentContextOf(agent));
        const workDir = session.accessor.get(ISessionContext).cwd;
        const markdown = buildSessionMarkdown({
          sessionId: req.params.session_id,
          workDir,
          history,
          tokenCount,
          now: new Date(),
        });
        const filename = `kimi-session-${sanitizeSessionId(req.params.session_id)}.md`;
        response.send(okEnvelope({ markdown, filename }, req.id));
      } catch (error) {
        sendMappedError(response, req, error);
      }
    },
  );
  app.post(
    exportMarkdownRoute.path,
    exportMarkdownRoute.options,
    exportMarkdownRoute.handler as unknown as Parameters<SessionExportRouteHost['post']>[2],
  );
}

const INTERNAL_EXPORT_ORIGINS = new Set<string>([
  'injection',
  'system_trigger',
  'compaction_summary',
  'hook_result',
  'cron_job',
  'cron_missed',
]);

const HINT_KEYS = ['path', 'file_path', 'command', 'query', 'url', 'name', 'pattern'] as const;

interface ExportToolCallLike {
  readonly id: string;
  readonly name: string;
  readonly arguments?: string | null;
}

interface ExportMessageLike {
  readonly role: string;
  readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string; readonly think?: string; readonly hidden?: boolean }>;
  readonly toolCalls?: readonly ExportToolCallLike[];
  readonly toolCallId?: string;
  readonly origin?: { readonly kind: string };
}

function buildSessionMarkdown(input: {
  readonly sessionId: string;
  readonly workDir: string;
  readonly history: readonly ExportMessageLike[];
  readonly tokenCount: number;
  readonly now: Date;
}): string {
  const { sessionId, workDir, history, tokenCount, now } = input;
  const turns: ExportMessageLike[][] = [];
  let current: ExportMessageLike[] = [];
  for (const msg of history) {
    if (msg.origin !== undefined && INTERNAL_EXPORT_ORIGINS.has(msg.origin.kind)) continue;
    if (msg.role === 'user' && current.length > 0) {
      turns.push(current);
      current = [];
    }
    current.push(msg);
  }
  if (current.length > 0) turns.push(current);

  let topic = '';
  for (const msg of history) {
    if (msg.role === 'user' && !(msg.origin && INTERNAL_EXPORT_ORIGINS.has(msg.origin.kind))) {
      const joined = msg.content
        .map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : ''))
        .filter((s) => s.length > 0)
        .join(' ')
        .trim();
      if (joined.length > 0) {
        topic = joined.length <= 80 ? joined : `${joined.slice(0, 80)}…`;
        break;
      }
    }
  }
  const toolCallCount = history.reduce((sum, m) => sum + (m.toolCalls?.length ?? 0), 0);

  const lines: string[] = [
    '---',
    `session_id: ${sessionId}`,
    `exported_at: ${now.toISOString()}`,
    `work_dir: ${workDir}`,
    `message_count: ${String(history.length)}`,
    `token_count: ${String(tokenCount)}`,
    '---',
    '',
    '# Kimi Session Export',
    '',
    '## Overview',
    '',
    topic ? `- **Topic**: ${topic}` : '- **Topic**: (empty)',
    `- **Conversation**: ${String(turns.length)} turns | ${String(toolCallCount)} tool calls`,
    '',
    '---',
    '',
  ];

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (turn) lines.push(formatMarkdownTurn(turn, i + 1));
  }
  return lines.join('\n');
}

function formatMarkdownTurn(messages: readonly ExportMessageLike[], turnNumber: number): string {
  const lines: string[] = [`## Turn ${String(turnNumber)}`, ''];
  const toolInfo = new Map<string, { name: string; hint: string }>();
  let wroteAssistant = false;
  for (const msg of messages) {
    if (msg.role === 'user') {
      lines.push('### User', '');
      for (const part of msg.content) {
        const text = formatMarkdownPart(part);
        if (text.trim()) lines.push(text, '');
      }
    } else if (msg.role === 'assistant') {
      if (!wroteAssistant) {
        lines.push('### Assistant', '');
        wroteAssistant = true;
      }
      for (const part of msg.content) {
        const text = formatMarkdownPart(part);
        if (text.trim()) lines.push(text, '');
      }
      for (const tc of msg.toolCalls ?? []) {
        const rawArgs = tc.arguments ?? '{}';
        const hint = extractToolHint(rawArgs);
        toolInfo.set(tc.id, { name: tc.name, hint });
        let formatted = rawArgs;
        try {
          formatted = JSON.stringify(JSON.parse(rawArgs), null, 2);
        } catch {}
        const suffix = hint ? ` (\`${hint}\`)` : '';
        lines.push(
          `#### Tool Call: ${tc.name}${suffix}\n<!-- call_id: ${tc.id} -->\n\`\`\`json\n${formatted}\n\`\`\``,
          '',
        );
      }
    } else if (msg.role === 'tool') {
      const callId = msg.toolCallId ?? '';
      const info = toolInfo.get(callId) ?? { name: 'unknown', hint: '' };
      const body = msg.content
        .map(formatMarkdownPart)
        .filter((t) => t.trim().length > 0)
        .join('\n');
      const suffix = info.hint ? ` (\`${info.hint}\`)` : '';
      lines.push(
        `<details><summary>Tool Result: ${info.name}${suffix}</summary>\n\n<!-- call_id: ${callId || 'unknown'} -->\n${body}\n\n</details>`,
        '',
      );
    } else if (msg.role === 'system') {
      lines.push('### System', '');
      for (const part of msg.content) {
        const text = formatMarkdownPart(part);
        if (text.trim()) lines.push(text, '');
      }
    }
  }
  return lines.join('\n');
}

function formatMarkdownPart(part: { readonly type: string; readonly text?: string; readonly think?: string; readonly hidden?: boolean }): string {
  switch (part.type) {
    case 'text':
      return part.text ?? '';
    case 'think':
      if (part.hidden === true || !part.think?.trim()) return '';
      return `<details><summary>Thinking</summary>\n\n${part.think}\n\n</details>`;
    case 'image_url':
      return '[image]';
    case 'audio_url':
      return '[audio]';
    case 'video_url':
      return '[video]';
    case 'document_url':
      return '[document]';
    default:
      return `[${part.type}]`;
  }
}

function extractToolHint(argsJson: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argsJson);
  } catch {
    return '';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return '';
  const args = parsed as Record<string, unknown>;
  for (const key of HINT_KEYS) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.length <= 60 ? val : `${val.slice(0, 60)}…`;
    }
  }
  for (const val of Object.values(args)) {
    if (typeof val === 'string' && val.length > 0 && val.length <= 80) {
      return val.length <= 60 ? val : `${val.slice(0, 60)}…`;
    }
  }
  return '';
}

function sanitizeSessionId(sessionId: string): string {
  return sessionId.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'session';
}

function sendMappedError(reply: SessionExportReply, req: { id: string }, error: unknown): void {
  const requestId = req.id;
  if (isError2(error)) {
    if (error.code === ErrorCodes.SESSION_NOT_FOUND) {
      reply.send(errEnvelope(ErrorCode.SESSION_NOT_FOUND, error.message, requestId));
      return;
    }
  }
  requestLog(req)?.error({ err: error }, 'session export failed');
  reply.send(
    errEnvelope(
      ErrorCode.INTERNAL_ERROR,
      error instanceof Error ? error.message : 'internal error',
      requestId,
    ),
  );
}
