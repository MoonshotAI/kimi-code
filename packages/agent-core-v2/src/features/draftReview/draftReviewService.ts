import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionSubagentService } from '#/session/subagent/subagent';

import {
  IDraftReviewService,
  type DraftReviewArea,
  type DraftReviewFinding,
  type DraftReviewRequest,
  type DraftReviewSeverity,
  type DraftReviewVerdict,
} from './draftReview';
import { buildDraftReviewPrompt } from './draftReviewPrompt';

const REVIEW_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_USER_REQUEST_CHARS = 4000;

const SEVERITIES = new Set<DraftReviewSeverity>(['blocking', 'suggestion']);
const AREAS = new Set<DraftReviewArea>([
  'scope',
  'requirements',
  'design',
  'tasks',
  'risk',
  'verification',
  'investigation',
]);

export class DraftReviewService extends Disposable implements IDraftReviewService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ISessionSubagentService private readonly subagents: ISessionSubagentService,
    @IAgentLifecycleService private readonly lifecycle: IAgentLifecycleService,
    @IAgentScopeContext private readonly scope: IAgentScopeContext,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
  }

  async review(request: DraftReviewRequest): Promise<DraftReviewVerdict> {
    const callerAgentId = this.scope.agentId;
    const plan = await this.subagents.planSpawn({
      callerAgentId,
      profileName: 'draft-reviewer',
    });
    const prompt = buildDraftReviewPrompt({
      kind: request.kind,
      draft: request.draft,
      draftSha256: request.draftSha256,
      userRequest: request.userRequest ?? this.recentUserRequest(),
    });
    const spawned = await this.subagents.spawn({
      callerAgentId,
      plan,
      prompt,
      labels: { draft_review: request.kind },
    });
    const handle = this.lifecycle.handleOf(spawned.agentId);
    if (handle === undefined) {
      throw new Error(`Draft reviewer agent "${spawned.agentId}" was not created`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error('draft review timed out'));
    }, REVIEW_TIMEOUT_MS);
    if (request.signal !== undefined) {
      if (request.signal.aborted) controller.abort(request.signal.reason);
      else request.signal.addEventListener('abort', () => controller.abort(request.signal?.reason), { once: true });
    }
    try {
      this.log.debug('draft.review.start', {
        kind: request.kind,
        agentId: spawned.agentId,
        draftSha256: request.draftSha256,
      });
      const run = await this.subagents.run(
        handle.accessor.get(IAgentScopeContext).agentContext,
        { kind: 'prompt', prompt: spawned.promptText },
        { signal: controller.signal },
      );
      const completion = await run.completion;
      let verdict: DraftReviewVerdict;
      try {
        verdict = parseDraftVerdict(completion.summary);
      } catch (error) {
        const repair = await this.subagents.run(
          handle.accessor.get(IAgentScopeContext).agentContext,
          {
            kind: 'prompt',
            prompt: [
              'Your previous answer was not valid JSON. Return ONLY the JSON object specified earlier, with no prose and no markdown fence.',
              'Previous answer:',
              completion.summary.slice(0, 4000),
            ].join('\n'),
          },
          { signal: controller.signal },
        );
        const repaired = await repair.completion;
        try {
          verdict = parseDraftVerdict(repaired.summary);
        } catch {
          throw error;
        }
      }
      this.log.debug('draft.review.result', {
        kind: request.kind,
        ok: verdict.ok,
        findings: verdict.findings.length,
      });
      return verdict;
    } finally {
      clearTimeout(timer);
    }
  }

  private recentUserRequest(): string {
    const messages = this.context
      .get()
      .filter((message) => message.role === 'user' && message.origin?.kind !== 'injection');
    const texts = messages
      .slice(-2)
      .map((message) =>
        message.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join(' '),
      )
      .filter((text) => text.length > 0);
    const joined = texts.join('\n\n');
    return joined.length <= MAX_USER_REQUEST_CHARS
      ? joined
      : joined.slice(joined.length - MAX_USER_REQUEST_CHARS);
  }
}

function parseDraftVerdict(text: string): DraftReviewVerdict {
  const trimmed = text.trim();
  const fence = /```(?:json)?\s*\n?([\s\S]*?)\n?```/.exec(trimmed);
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  const candidates = [
    trimmed,
    fence?.[1]?.trim(),
    start >= 0 && end > start ? trimmed.slice(start, end + 1) : undefined,
  ].filter((candidate): candidate is string => candidate !== undefined && candidate.length > 0);
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      const verdict = normalizeVerdict(parsed);
      if (verdict !== undefined) return verdict;
    } catch {}
  }
  throw new Error(`Draft reviewer returned no valid JSON verdict: ${trimmed.slice(0, 200)}`);
}

function normalizeVerdict(value: unknown): DraftReviewVerdict | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record['ok'] !== 'boolean' || typeof record['summary'] !== 'string') return undefined;
  const findings = normalizeFindings(record['findings']);
  const checked = normalizeChecked(record['checked']);
  if (findings === undefined || checked === undefined) return undefined;
  return {
    ok: record['ok'] && findings.every((finding) => finding.severity !== 'blocking'),
    summary: record['summary'],
    findings,
    checked,
  };
}

function normalizeFindings(value: unknown): readonly DraftReviewFinding[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const findings: DraftReviewFinding[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object') return undefined;
    const record = item as Record<string, unknown>;
    const severity = record['severity'];
    const area = record['area'];
    const finding = record['finding'];
    const requiredFix = record['requiredFix'];
    if (
      typeof severity !== 'string' ||
      !SEVERITIES.has(severity as DraftReviewSeverity) ||
      typeof area !== 'string' ||
      area.trim().length === 0 ||
      typeof finding !== 'string' ||
      finding.trim().length === 0
    ) {
      return undefined;
    }
    findings.push({
      severity: severity as DraftReviewSeverity,
      area: (AREAS.has(area as DraftReviewArea) ? area : 'scope') as DraftReviewArea,
      finding,
      requiredFix:
        typeof requiredFix === 'string' && requiredFix.trim().length > 0
          ? requiredFix
          : 'Address this finding before approval.',
    });
  }
  return findings;
}

function normalizeChecked(value: unknown): readonly string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

