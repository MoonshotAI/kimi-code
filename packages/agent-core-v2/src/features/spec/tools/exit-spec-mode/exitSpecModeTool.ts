import { createHash } from 'node:crypto';

import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { SpecSubmittedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IDraftReviewService, type DraftReviewVerdict } from '#/features/draftReview/draftReview';
import {
  IAgentSpecService,
  SPEC_REQUIREMENTS_FILE,
  SPEC_REQUIRED_FILES,
  SPEC_TASKS_FILE,
  type SpecData,
} from '#/features/spec/spec';
import { validateSpecAcceptance, type SpecAcceptanceIssue } from '#/features/spec/run/specAcceptanceLint';
import { specRevisionBytes } from '#/features/spec/specRevision';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  RepoMutations,
  ToolSideEffects,
  type ExecutableToolResult,
  type ToolExecution,
  type ToolResolveContext,
} from '#/tool/toolContract';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import type { IExitSpecModeTool } from './exit-spec-mode';
import { ExitSpecModeInputSchema, type ExitSpecModeInput } from './exit-spec-mode';
import DESCRIPTION from './exit-spec-mode.md?raw';

export class ExitSpecModeTool implements IExitSpecModeTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ExitSpecMode' as const;
  readonly sideEffect = ToolSideEffects.read;
  readonly repoMutation = RepoMutations.none;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ExitSpecModeInputSchema);

  private acceptanceIssues: readonly SpecAcceptanceIssue[] = [];
  private preflight: DraftReviewVerdict | undefined;
  private preflightError: string | undefined;
  private preparationError: string | undefined;
  private preflightCache:
    | { readonly draftSha256: string; readonly verdict: DraftReviewVerdict }
    | undefined;

  constructor(
    @IAgentSpecService private readonly spec: IAgentSpecService,
    @IAgentPermissionModeService private readonly permissionMode: IAgentPermissionModeService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IDraftReviewService private readonly draftReview: IDraftReviewService,
  ) {}

  async resolveExecution(
    args: ExitSpecModeInput,
    context?: ToolResolveContext,
  ): Promise<ToolExecution> {
    return {
      description: 'Presenting spec and exiting spec mode',
      display: await this.resolveSpecReviewDisplay(args, context),
      approvalRule: this.name,
      execute: (_ctx) => this.execution(args),
    };
  }

  private async resolveSpecReviewDisplay(
    args: ExitSpecModeInput,
    context?: ToolResolveContext,
  ): Promise<ToolInputDisplay | undefined> {
    this.acceptanceIssues = [];
    this.preflight = undefined;
    this.preflightError = undefined;
    this.preparationError = undefined;

    let data: SpecData | null;
    try {
      data = await this.spec.status();
    } catch {
      return undefined;
    }
    if (data === null || !data.complete) return undefined;

    this.acceptanceIssues = validateSpecAcceptance(
      data.files[SPEC_TASKS_FILE] ?? '',
      data.files[SPEC_REQUIREMENTS_FILE] ?? '',
    );
    if (this.acceptanceIssues.length > 0) return undefined;

    const draftSha256 = createHash('sha256').update(specRevisionBytes(data.files)).digest('hex');
    try {
      if (this.preflightCache?.draftSha256 !== draftSha256) {
        const verdict = await this.draftReview.review({
          kind: 'spec',
          draft: specRevisionBytes(data.files).toString('utf8'),
          draftSha256,
          signal: context?.signal,
        });
        await this.spec.recordPreflight({
          id: data.id,
          draftSha256,
          ok: verdict.ok,
          summary: verdict.summary,
          report: formatPreflightReport(draftSha256, verdict),
        });
        this.preflightCache = { draftSha256, verdict };
      }
      this.preflight = this.preflightCache?.verdict;
    } catch (error) {
      this.preflightError = error instanceof Error ? error.message : String(error);
    }

    if (this.preflight?.ok === true) {
      try {
        await this.spec.prepareApproval(data.id);
      } catch (error) {
        this.preparationError = error instanceof Error ? error.message : String(error);
        this.preflightError = this.preparationError;
        this.preflight = undefined;
      }
    }

    const preflight =
      this.preflight === undefined
        ? {
            ok: false,
            summary: this.preflightError ?? 'preflight review is unavailable',
            findings: [],
          }
        : {
            ok: this.preflight.ok,
            summary: this.preflight.summary,
            findings: this.preflight.findings.map((finding) => ({
              severity: finding.severity,
              area: finding.area,
              finding: finding.finding,
            })),
          };

    const display: ToolInputDisplay = {
      kind: 'spec_review',
      dir: data.dir,
      documents: SPEC_REQUIRED_FILES.map((name) => ({
        name,
        content: data.files[name] ?? '',
      })),
      preflight,
    };
    if (args.options !== undefined && args.options.length >= 2) {
      display.options = args.options;
    }
    return display;
  }

  private async execution(_args: ExitSpecModeInput): Promise<ExecutableToolResult> {
    const status = await this.spec.status();
    if (status === null) {
      return {
        isError: true,
        output:
          'ExitSpecMode can only be called while spec mode is active. Use EnterSpecMode (or /spec) first.',
      };
    }

    if (!status.complete) {
      return {
        isError: true,
        output: `The spec is incomplete. Write ${status.missing.join(', ')} in ${status.dir} before calling ExitSpecMode.`,
      };
    }

    if (this.acceptanceIssues.length > 0) {
      return {
        isError: true,
        output: formatAcceptanceIssues(this.acceptanceIssues),
      };
    }

    if (this.preflight === undefined) {
      return {
        isError: true,
        output: `Spec preflight review did not pass: ${this.preflightError ?? 'review unavailable'}. Fix the draft and call ExitSpecMode again.`,
      };
    }

    if (!this.preflight.ok) {
      return {
        isError: true,
        output: formatPreflightFailure(this.preflight),
      };
    }

    if (this.preparationError !== undefined) {
      return {
        isError: true,
        output: `The spec cannot be approved: ${this.preparationError}`,
      };
    }

    this.telemetry.track2('spec_submitted', {
      file_count: SPEC_REQUIRED_FILES.filter((name) => (status.files[name] ?? '').trim().length > 0)
        .length,
    } as SpecSubmittedEvent);

    const failed = this.approveSpec();
    if (failed !== undefined) return failed;

    if (this.permissionMode.mode === 'auto') {
      this.telemetry.track2('spec_resolved', { outcome: 'approved_without_review' });
      return {
        isError: false,
        output: `Spec approved without user review. The spec-goal run started at ${status.dir} and continues automatically until independent verification passes.\nNote: the user has NOT explicitly approved this spec. Follow the user's original instructions on whether to proceed; if they asked you to stop, wait, or only summarize, do not start executing.`,
      };
    }

    this.telemetry.track2('spec_resolved', { outcome: 'approved' });
    return {
      isError: false,
      output: `Spec approved. The spec-goal run started at ${status.dir} and continues automatically until independent verification passes.`,
    };
  }

  private approveSpec(): ExecutableToolResult | undefined {
    try {
      this.spec.approve();
      return undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to start the spec-goal run.';
      return { isError: true, output: `Failed to start the spec-goal run: ${message}` };
    }
  }
}

function formatAcceptanceIssues(issues: readonly SpecAcceptanceIssue[]): string {
  const lines = [
    'The spec cannot be approved: tasks.md does not meet the acceptance format.',
    'Every task needs a Covers: line and Verify:, Pass:, Evidence:, Report: fields.',
  ];
  for (const issue of issues) lines.push(`- ${issue.taskId}: ${issue.message}`);
  return lines.join('\n');
}

function formatPreflightFailure(verdict: DraftReviewVerdict): string {
  const lines = ['Spec preflight review did not pass. Fix the blocking findings and try again.'];
  for (const finding of verdict.findings) {
    if (finding.severity !== 'blocking') continue;
    lines.push(`- [${finding.area}] ${finding.finding}`);
    lines.push(`  Required fix: ${finding.requiredFix}`);
  }
  if (lines.length === 1) lines.push(`- ${verdict.summary}`);
  return lines.join('\n');
}

function formatPreflightReport(draftSha256: string, verdict: DraftReviewVerdict): string {
  const lines = [
    '# Spec Preflight Review',
    '',
    `- draft sha256: ${draftSha256}`,
    `- verdict: ${verdict.ok ? 'passed' : 'blocked'}`,
    `- summary: ${verdict.summary}`,
    '',
    '## Findings',
    '',
  ];
  if (verdict.findings.length === 0) {
    lines.push('(none)');
  } else {
    for (const finding of verdict.findings) {
      lines.push(
        `- [${finding.severity}] ${finding.area}: ${finding.finding} (required fix: ${finding.requiredFix})`,
      );
    }
  }
  lines.push('', '## Checked', '');
  if (verdict.checked.length === 0) lines.push('(none)');
  else for (const item of verdict.checked) lines.push(`- ${item}`);
  return `${lines.join('\n')}\n`;
}