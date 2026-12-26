import {
  effectiveModelAlias,
  type ModelAlias,
  type PermissionMode,
  type SessionStatus,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { PRODUCT_NAME } from '#/constant/app';
import type { ManagedWorkspaceSummary } from '#/tui/types';
import { PERMISSION_MODE_DISPLAY_NAMES } from '#/tui/utils/permission-mode';
import { formatTokenCount, safeUsageRatio, usagePercent } from '#/utils/usage/usage-format';

import { managedAndExtraUsageParts, usageBar, type ManagedUsageReport, type PanelPart } from './usage-panel';

export interface FieldRow {
  readonly label: string;
  readonly value: string;
  readonly severity?: 'error';
}

export interface StatusReportOptions {
  readonly version: string;
  readonly model: string;
  readonly workDir: string;
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly thinkingEffort: ThinkingEffort;
  readonly permissionMode: PermissionMode;
  readonly planMode: boolean;
  readonly towerMode: boolean;
  readonly towerAvailable: boolean;
  readonly contextUsage: number;
  readonly contextTokens: number;
  readonly maxContextTokens: number;
  readonly availableModels: Record<string, ModelAlias>;
  readonly status?: SessionStatus;
  readonly statusError?: string;
  readonly managedUsage?: ManagedUsageReport;
  readonly managedUsageError?: string;
  readonly managedWorkspace?: ManagedWorkspaceSummary | null;
  readonly managedWorkspaceError?: string;
}

const accent = (text: string): PanelPart => ({ text, tone: 'primary', bold: true });
const value = (text: string): PanelPart => ({ text, tone: 'text' });
const muted = (text: string): PanelPart => ({ text, tone: 'textDim' });
const errorStyle = (text: string): PanelPart => ({ text, tone: 'error' });

function displayModelName(alias: string, models: Record<string, ModelAlias>): string {
  const model = models[alias];
  const effective = model === undefined ? undefined : effectiveModelAlias(model);
  return effective?.displayName ?? effective?.model ?? alias;
}

function formatModelStatus(options: StatusReportOptions): string {
  const model = options.status?.model ?? options.model;
  if (model.trim().length === 0) return 'not set';

  const effort = options.status?.thinkingEffort ?? options.thinkingEffort;
  return `${displayModelName(model, options.availableModels)} (thinking ${effort})`;
}

function addFieldRows(lines: PanelPart[][], rows: readonly FieldRow[]): void {
  const labelWidth = Math.max(10, ...rows.map((row) => row.label.length));
  for (const row of rows) {
    const colorize = row.severity === 'error' ? errorStyle : value;
    lines.push(['  ', muted(row.label.padEnd(labelWidth, ' ')), '  ', colorize(row.value)]);
  }
}

export function statusContextValues(options: StatusReportOptions): {
  ratio: number;
  tokens: number;
  maxTokens: number;
} {
  return {
    ratio: options.status?.contextUsage ?? options.contextUsage,
    tokens: options.status?.contextTokens ?? options.contextTokens,
    maxTokens: options.status?.maxContextTokens ?? options.maxContextTokens,
  };
}

function formatHandoverStatus(handover: SessionStatus['towerHandover']): string {
  if (handover === undefined) return 'off';
  if (handover.phase === 'closing') {
    return `closing (winding down, deadline ${handover.deadlineAt}; any message exits)`;
  }
  return `on (running, ~${String(handover.remainingMinutes)}m left, deadline ${handover.deadlineAt}; any message exits)`;
}

export function statusFieldRows(options: StatusReportOptions): FieldRow[] {
  const permission = options.status?.permission ?? options.permissionMode;
  const planMode = options.status?.planMode ?? options.planMode;
  const towerMode = options.status?.towerMode ?? options.towerMode;
  const sessionId = options.sessionId.trim().length > 0 ? options.sessionId : 'none';
  const rows: FieldRow[] = [
    { label: 'Model', value: formatModelStatus(options) },
    { label: 'Directory', value: options.workDir },
  ];
  if (options.managedWorkspaceError !== undefined) {
    rows.push({ label: 'Workspace', value: options.managedWorkspaceError, severity: 'error' });
  } else if (options.managedWorkspace?.hasBusinessWorkspace === true) {
    if (
      options.managedWorkspace.statusWorkspaceLine !== undefined &&
      options.managedWorkspace.statusWorkspaceLine.length > 0
    ) {
      rows.push({ label: 'Workspace', value: options.managedWorkspace.statusWorkspaceLine });
    }
    if (
      options.managedWorkspace.planLabel !== undefined &&
      options.managedWorkspace.planLabel.length > 0
    ) {
      rows.push({ label: 'Plan', value: options.managedWorkspace.planLabel });
    }
  }
  rows.push(
    { label: 'Permissions', value: PERMISSION_MODE_DISPLAY_NAMES[permission] },
    { label: 'Plan mode', value: planMode ? 'on' : 'off' },
  );
  if (options.towerAvailable) {
    rows.push({ label: 'Tower mode', value: towerMode ? 'on' : 'off' });
    rows.push({ label: 'Handover', value: formatHandoverStatus(options.status?.towerHandover) });
  }
  rows.push({ label: 'Session', value: sessionId });
  const title = options.sessionTitle?.trim();
  if (title !== undefined && title.length > 0) rows.push({ label: 'Title', value: title });
  if (options.statusError !== undefined) {
    rows.push({ label: 'Warning', value: options.statusError, severity: 'error' });
  }
  return rows;
}

export function statusReportParts(options: StatusReportOptions): PanelPart[][] {
  const lines: PanelPart[][] = [[accent(`>_ ${PRODUCT_NAME}`), ' ', muted(`(v${options.version})`)], []];
  addFieldRows(lines, statusFieldRows(options));

  const { ratio, tokens, maxTokens } = statusContextValues(options);
  lines.push([]);
  lines.push([accent('Context window')]);
  if (maxTokens > 0) {
    lines.push([
      '  ',
      usageBar(safeUsageRatio(ratio)),
      '  ',
      value(`${String(usagePercent(tokens, maxTokens))}%`.padStart(6, ' ')),
      '  ',
      muted(`(${formatTokenCount(tokens)} / ${formatTokenCount(maxTokens)})`),
    ]);
  } else {
    lines.push(['  ', muted('No context window data available.')]);
  }

  lines.push(...managedAndExtraUsageParts(options));
  return lines;
}
