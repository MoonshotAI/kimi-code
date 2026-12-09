import { Text, type Component } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { currentTheme } from '#/tui/theme';

import { renderTruncated } from './truncated';
import type { ResultRenderer } from './types';

export type PreflightFailureKind = 'blocked' | 'timedOut' | 'unavailable';

export interface PreflightFinding {
  readonly area: string;
  readonly finding: string;
  readonly requiredFix?: string;
}

export interface PreflightFailure {
  readonly kind: PreflightFailureKind;
  readonly summary?: string;
  readonly findings: readonly PreflightFinding[];
}

const PREFLIGHT_HEADER = /^(Spec|Plan) preflight review did not pass/;
const FINDING_LINE = /^- \[([^\]]+)\]\s+(.+)$/;
const REQUIRED_FIX_LINE = /^\s+Required fix:\s*(.+)$/;
const SUMMARY_LINE = /^- (.+)$/;
const TIMED_OUT = /timed out|timed-out/i;
const UNAVAILABLE =
  /unavailable|not available|reviewer down|no valid json|not created|failed|error|aborted/i;

const AREA_KEYS: Readonly<Record<string, string>> = {
  scope: 'tui.messages.toolCall.preflightAreas.scope',
  requirements: 'tui.messages.toolCall.preflightAreas.requirements',
  design: 'tui.messages.toolCall.preflightAreas.design',
  tasks: 'tui.messages.toolCall.preflightAreas.tasks',
  risk: 'tui.messages.toolCall.preflightAreas.risk',
  verification: 'tui.messages.toolCall.preflightAreas.verification',
  investigation: 'tui.messages.toolCall.preflightAreas.investigation',
};

export function isPreflightFailureOutput(toolName: string, output: string | undefined): boolean {
  if (toolName !== 'ExitSpecMode' && toolName !== 'ExitPlanMode') return false;
  return output !== undefined && PREFLIGHT_HEADER.test(output);
}

export function preflightTitle(kind: PreflightFailureKind): string {
  switch (kind) {
    case 'blocked':
      return t('tui.messages.toolCall.preflightBlockedTitle');
    case 'timedOut':
      return t('tui.messages.toolCall.preflightTimedOutTitle');
    case 'unavailable':
      return t('tui.messages.toolCall.preflightUnavailableTitle');
  }
}

export function classifyPreflightFailure(
  toolName: string,
  output: string | undefined,
): PreflightFailure | undefined {
  if (!isPreflightFailureOutput(toolName, output) || output === undefined) return undefined;
  const lines = output.split('\n');
  const findings: PreflightFinding[] = [];
  let summary: string | undefined;
  for (const line of lines.slice(1)) {
    const findingMatch = FINDING_LINE.exec(line);
    if (findingMatch !== null) {
      const area = findingMatch[1] ?? '';
      const finding = findingMatch[2] ?? '';
      if (area.length > 0 && finding.length > 0) {
        findings.push({ area, finding });
        continue;
      }
    }
    const fixMatch = REQUIRED_FIX_LINE.exec(line);
    if (fixMatch !== null) {
      const last = findings.at(-1);
      const requiredFix = fixMatch[1]?.trim();
      if (last !== undefined && requiredFix !== undefined && requiredFix.length > 0) {
        findings[findings.length - 1] = { ...last, requiredFix };
      }
      continue;
    }
    const summaryMatch = SUMMARY_LINE.exec(line);
    if (summaryMatch !== null && findings.length === 0) {
      summary = summaryMatch[1]?.trim();
    }
  }
  if (findings.length > 0) return { kind: 'blocked', summary, findings };
  const firstLine = lines[0] ?? '';
  const headerSummary = /did not pass:\s*(.+?)(?:\.\s*Fix\b|$)/.exec(firstLine)?.[1]?.trim();
  const reason = summary ?? headerSummary;
  if (reason === undefined || reason.length === 0) {
    return { kind: 'blocked', findings };
  }
  return {
    kind: TIMED_OUT.test(reason) ? 'timedOut' : UNAVAILABLE.test(reason) ? 'unavailable' : 'blocked',
    summary: reason,
    findings,
  };
}

function areaLabel(area: string): string {
  const key = AREA_KEYS[area];
  return key === undefined ? area : t(key);
}

export const preflightResultRenderer: ResultRenderer = (toolCall, result, ctx) => {
  if (!isPreflightFailureOutput(toolCall.name, result.output)) {
    return renderTruncated(toolCall, result, ctx);
  }
  const failure = classifyPreflightFailure(toolCall.name, result.output);
  if (failure === undefined) return renderTruncated(toolCall, result, ctx);
  const components: Component[] = [];
  if (failure.kind === 'blocked' && failure.findings.length > 0) {
    components.push(
      new Text(
        currentTheme.fg(
          'warning',
          t(
            failure.findings.length === 1
              ? 'tui.messages.toolCall.preflightBlockingCount_one'
              : 'tui.messages.toolCall.preflightBlockingCount_other',
            { count: String(failure.findings.length) },
          ),
        ),
        2,
        0,
      ),
    );
    for (const finding of failure.findings) {
      components.push(
        new Text(
          `  ${currentTheme.fg('warning', `[${areaLabel(finding.area)}]`)} ${finding.finding}`,
          2,
          0,
        ),
      );
      if (finding.requiredFix !== undefined) {
        components.push(
          new Text(
            currentTheme.dim(
              t('tui.messages.toolCall.preflightRequiredFix', { fix: finding.requiredFix }),
            ),
            6,
            0,
          ),
        );
      }
    }
  } else if (failure.summary !== undefined) {
    components.push(new Text(currentTheme.dim(failure.summary), 2, 0));
  }
  components.push(
    new Text(currentTheme.dim(t(retryHintKey(failure.kind), { tool: toolCall.name })), 2, 0),
  );
  return components;
};

function retryHintKey(kind: PreflightFailureKind): string {
  switch (kind) {
    case 'blocked':
      return 'tui.messages.toolCall.preflightRetryBlocked';
    case 'timedOut':
      return 'tui.messages.toolCall.preflightRetryTimedOut';
    case 'unavailable':
      return 'tui.messages.toolCall.preflightRetryUnavailable';
  }
}
