import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IConfigService } from '#/app/config/config';
import { resolveSpecRunConfig } from '#/features/spec/configSection';
import { IGitService, type FsGitStatusResponse } from '#/app/git/git';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionSubagentService } from '#/session/subagent/subagent';

import {
  type ISpecVerifierService,
  type SpecVerificationCheck,
  type SpecVerificationItem,
  type SpecVerificationRequest,
  type SpecVerificationResult,
  type SpecVerificationStatus,
} from './specVerifier';
import { buildSpecVerificationPrompt } from './specVerificationPrompt';
import { attachTaskDataFlow } from './specVerifierDataFlow';

interface RawVerdict {
  readonly ok: boolean;
  readonly reason: string;
  readonly impossible?: boolean;
  readonly specDefect?: boolean;
  readonly requirements: readonly SpecVerificationItem[];
  readonly tasks: readonly SpecVerificationItem[];
  readonly checks: readonly SpecVerificationCheck[];
  readonly unverifiable: readonly string[];
}

export class SpecVerifierService extends Disposable implements ISpecVerifierService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ISessionSubagentService private readonly subagents: ISessionSubagentService,
    @IAgentLifecycleService private readonly lifecycle: IAgentLifecycleService,
    @IAgentScopeContext private readonly scope: IAgentScopeContext,
    @IConfigService private readonly config: IConfigService,
    @IGitService private readonly git: IGitService,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
    @ILogService private readonly log: ILogService,
  ) {
    super();
  }

  async verify(request: SpecVerificationRequest): Promise<SpecVerificationResult> {
    const callerAgentId = this.scope.agentId;
    const plan = await this.subagents.planSpawn({
      callerAgentId,
      profileName: 'spec-verifier',
    });
    const prompt = buildSpecVerificationPrompt({
      spec: request.spec,
      round: request.round,
      acceptanceReport: request.acceptanceReport,
      requirementIds: idsFromMarkdown(request.spec.files['requirements.md'] ?? '', 'R'),
      taskIds: idsFromMarkdown(request.spec.files['tasks.md'] ?? '', 'T'),
    });
    const spawned = await this.subagents.spawn({
      callerAgentId,
      plan,
      prompt,
      labels: { spec_verifier: request.spec.id },
    });
    const handle = this.lifecycle.handleOf(spawned.agentId);
    if (handle === undefined) {
      throw new Error(`Spec verifier agent "${spawned.agentId}" was not created`);
    }
    handle.accessor.get(IAgentPermissionModeService).setMode('auto');
    const controller = new AbortController();
    const timeoutMs = resolveSpecRunConfig(this.config).verifierTimeoutMs;
    const timer = setTimeout(() => {
      controller.abort(new Error('spec verification timed out'));
    }, timeoutMs);
    const signal = request.signal;
    const onExternalAbort = (): void => {
      controller.abort(signal?.reason);
    };
    if (signal !== undefined) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const before = await this.git.status(this.workspace.workDir).catch(() => null);
    try {
      this.log.debug('spec.verify.start', {
        specId: request.spec.id,
        round: request.round,
        agentId: spawned.agentId,
      });
      const run = await this.subagents.run(
        handle.accessor.get(IAgentScopeContext).agentContext,
        { kind: 'prompt', prompt: spawned.promptText },
        { signal: controller.signal },
      );
      const completion = await run.completion;
      const after = await this.git.status(this.workspace.workDir).catch(() => null);
      if (before !== null && after !== null && !sameTrackedWorkspace(before, after)) {
        throw new Error('verifier modified tracked workspace files');
      }
      let verdict: RawVerdict;
      try {
        verdict = parseVerdict(completion.summary);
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
          verdict = parseVerdict(repaired.summary);
        } catch {
          throw error;
        }
      }
      verdict = withCoverage(verdict, request.spec);
      verdict = {
        ...verdict,
        tasks: attachTaskDataFlow(verdict.tasks, request.spec.files['tasks.md'] ?? ''),
      };
      const result = toResult(verdict, request);
      this.log.debug('spec.verify.result', {
        specId: request.spec.id,
        round: request.round,
        status: result.status,
      });
      return result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
      try {
        if (this.lifecycle.removeById !== undefined) {
          await this.lifecycle.removeById(spawned.agentId);
        } else {
          const target = this.lifecycle.get?.(spawned.agentId);
          if (target !== undefined) await this.lifecycle.remove?.(target);
        }
      } catch (error) {
        void error;
      }
    }
  }
}

function sameTrackedWorkspace(before: FsGitStatusResponse, after: FsGitStatusResponse): boolean {
  return trackedSignature(before) === trackedSignature(after);
}

function trackedSignature(status: FsGitStatusResponse): string {
  return Object.entries(status.entries)
    .filter(([, value]) => value !== 'ignored')
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([path, value]) => `${path}:${value}`)
    .join('\n');
}

function withCoverage(verdict: RawVerdict, spec: SpecVerificationRequest['spec']): RawVerdict {
  const missing = [
    ...missingIds(spec.files['requirements.md'] ?? '', 'R', verdict.requirements),
    ...missingIds(spec.files['tasks.md'] ?? '', 'T', verdict.tasks),
  ];
  if (missing.length === 0) return verdict;
  return {
    ...verdict,
    ok: false,
    unverifiable: [...verdict.unverifiable, ...missing.map((id) => `verifier did not report ${id}`)],
  };
}

export function idsFromMarkdown(markdown: string, prefix: 'R' | 'T'): readonly string[] {
  const pattern = new RegExp(`^#{2,4}\\s+(${prefix}[0-9][\\w.-]*)\\b`, 'gm');
  return [...markdown.matchAll(pattern)]
    .map((match) => match[1])
    .filter((id): id is string => id !== undefined);
}

export function missingIds(
  markdown: string,
  prefix: 'R' | 'T',
  reported: readonly { readonly id: string }[],
): readonly string[] {
  const expected = idsFromMarkdown(markdown, prefix);
  const seen = new Set(reported.map((item) => normalizeId(item.id)));
  return expected.filter((id) => !seen.has(normalizeId(id)));
}

function normalizeId(id: string): string {
  return id.trim().replace(/[:\s]+$/, '').toLowerCase();
}

function toResult(verdict: RawVerdict, request: SpecVerificationRequest): SpecVerificationResult {
  const items = [...verdict.requirements, ...verdict.tasks];
  const allItemsOk = items.every((item) => item.ok);
  const status: SpecVerificationStatus =
    verdict.specDefect === true
      ? 'spec_defect'
      : verdict.impossible === true
        ? 'impossible'
        : verdict.ok && allItemsOk && verdict.unverifiable.length === 0
          ? 'passed'
          : 'failed';
  const missing = [
    ...items.filter((item) => !item.ok).map((item) => `${item.id}: ${item.missing ?? item.evidence}`),
    ...verdict.unverifiable,
  ];
  return {
    status,
    ok: status === 'passed',
    reason: verdict.reason,
    items,
    checks: verdict.checks,
    unverifiable: verdict.unverifiable,
    report: buildVerificationReport(verdict, request, status, missing),
  };
}

function buildVerificationReport(
  verdict: RawVerdict,
  request: SpecVerificationRequest,
  status: SpecVerificationStatus,
  missing: readonly string[],
): string {
  const lines = [
    `# Spec Verification — Round ${String(request.round)}`,
    '',
    `- spec: ${request.spec.id}`,
    `- status: ${status}`,
    `- reason: ${verdict.reason}`,
    '',
    '## Requirements',
    '',
    '| id | ok | evidence |',
    '| --- | --- | --- |',
  ];
  for (const item of verdict.requirements) {
    lines.push(`| ${item.id} | ${item.ok ? 'yes' : 'no'} | ${escapeCell(item.evidence)} |`);
  }
  lines.push('', '## Tasks', '', '| id | ok | evidence |', '| --- | --- | --- |');
  for (const item of verdict.tasks) {
    lines.push(`| ${item.id} | ${item.ok ? 'yes' : 'no'} | ${escapeCell(item.evidence)} |`);
  }
  lines.push('', '## Commands', '', '| command | exit | summary |', '| --- | --- | --- |');
  for (const check of verdict.checks) {
    lines.push(`| ${escapeCell(check.command)} | ${String(check.exitCode)} | ${escapeCell(check.summary)} |`);
  }
  lines.push('', '## Missing', '');
  if (missing.length === 0) lines.push('(none)');
  else for (const item of missing) lines.push(`- ${item}`);
  lines.push('', '## Implementer report', '', '<untrusted_acceptance_report>', request.acceptanceReport, '</untrusted_acceptance_report>');
  return `${lines.join('\n')}\n`;
}

function escapeCell(text: string): string {
  return text.replaceAll('|', '\\|').replaceAll('\n', ' ');
}

function parseVerdict(text: string): RawVerdict {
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
  throw new Error(`Spec verifier returned no valid JSON verdict: ${trimmed.slice(0, 200)}`);
}

function normalizeVerdict(value: unknown): RawVerdict | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record['ok'] !== 'boolean' || typeof record['reason'] !== 'string') return undefined;
  const requirements = normalizeItems(record['requirements'], 'requirement');
  const tasks = normalizeItems(record['tasks'], 'task');
  const checks = normalizeChecks(record['checks']);
  const unverifiable = normalizeStrings(record['unverifiable']);
  if (requirements === undefined || tasks === undefined || checks === undefined || unverifiable === undefined) {
    return undefined;
  }
  return {
    ok: record['ok'],
    reason: record['reason'],
    impossible: record['impossible'] === true,
    specDefect: record['specDefect'] === true,
    requirements,
    tasks,
    checks,
    unverifiable,
  };
}

function normalizeItems(value: unknown, kind: 'requirement' | 'task'): readonly SpecVerificationItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: SpecVerificationItem[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') return undefined;
    const record = entry as Record<string, unknown>;
    if (
      typeof record['id'] !== 'string' ||
      record['id'].trim().length === 0 ||
      typeof record['ok'] !== 'boolean' ||
      typeof record['evidence'] !== 'string' ||
      record['evidence'].trim().length === 0
    ) {
      return undefined;
    }
    items.push({
      id: record['id'],
      kind,
      ok: record['ok'],
      evidence: record['evidence'],
      missing: typeof record['missing'] === 'string' ? record['missing'] : undefined,
      dataFlow: typeof record['dataFlow'] === 'string' ? record['dataFlow'] : undefined,
      trace: record['trace'],
      command: typeof record['command'] === 'string' ? record['command'] : undefined,
      exitCode: typeof record['exitCode'] === 'number' && Number.isInteger(record['exitCode'])
        ? record['exitCode']
        : undefined,
      fileLine: typeof record['fileLine'] === 'string' ? record['fileLine'] : undefined,
    });
  }
  return items;
}

function normalizeChecks(value: unknown): readonly SpecVerificationCheck[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const checks: SpecVerificationCheck[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') return undefined;
    const record = entry as Record<string, unknown>;
    if (
      typeof record['command'] !== 'string' ||
      typeof record['exitCode'] !== 'number' ||
      typeof record['summary'] !== 'string'
    ) {
      return undefined;
    }
    checks.push({
      command: record['command'],
      exitCode: record['exitCode'],
      summary: record['summary'],
      taskId: typeof record['taskId'] === 'string' ? record['taskId'] : undefined,
    });
  }
  return checks;
}

function normalizeStrings(value: unknown): readonly string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}