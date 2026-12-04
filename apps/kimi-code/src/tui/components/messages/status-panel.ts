/**
 * Status report line builder for `/status`.
 *
 * It mirrors `/usage` visual language but keeps runtime status formatting
 * separate from the TUI orchestration layer.
 */

import {
  effectiveModelAlias,
  type ModelAlias,
  type PermissionMode,
  type SessionStatus,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk';
import { visibleWidth } from '@moonshot-ai/pi-tui';

import { PRODUCT_NAME } from '#/constant/app';
import { t } from '#/i18n';
import { currentTheme } from '#/tui/theme';
import type { ManagedWorkspaceSummary } from '#/tui/types';
import { permissionModeDisplayName } from '#/tui/utils/permission-mode';
import {
  formatTokenCount,
  ratioSeverity,
  renderProgressBar,
  safeUsageRatio,
  usagePercent,
} from '#/utils/usage/usage-format';

import {
  buildExtraUsageSection,
  buildManagedUsageReportLines,
  foldToSingleLine,
  severityColor,
  type ManagedUsageReport,
} from './usage-panel';

/** Pad `text` to `width` visible columns (CJK-safe, unlike `padEnd`). */
function padEndVisible(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - visibleWidth(text)));
}

interface FieldRow {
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
  readonly specMode: boolean;
  readonly swarmMode: boolean;
  readonly helloWorldMode: boolean;
  /** Whether the tower experiment is enabled on engine v2 — gates the Tower mode row. */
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

type Colorize = (text: string) => string;

function displayModelName(alias: string, models: Record<string, ModelAlias>): string {
  const model = models[alias];
  const effective = model === undefined ? undefined : effectiveModelAlias(model);
  return effective?.displayName ?? effective?.model ?? alias;
}

/** `on · <stage>` while a hello-world run reports a stage, plain `on`/`off` otherwise. */
function helloWorldStatusValue(enabled: boolean | undefined, stage: string | undefined): string {
  if (enabled !== true) return t('tui.messages.statusPanel.off');
  return stage === undefined
    ? t('tui.messages.statusPanel.on')
    : t('tui.messages.statusPanel.onWithStage', { stage });
}

function formatModelStatus(options: StatusReportOptions): string {
  const model = options.status?.model ?? options.model;
  if (model.trim().length === 0) return t('tui.messages.statusPanel.modelNotSet');

  const effort = options.status?.thinkingEffort ?? options.thinkingEffort;
  return `${displayModelName(model, options.availableModels)} (thinking ${effort})`;
}

function addFieldRows(
  lines: string[],
  rows: readonly FieldRow[],
  muted: Colorize,
  value: Colorize,
  errorStyle: Colorize,
): void {
  const labelWidth = Math.max(10, ...rows.map((row) => visibleWidth(row.label)));
  for (const row of rows) {
    const colorize = row.severity === 'error' ? errorStyle : value;
    lines.push(`  ${muted(padEndVisible(row.label, labelWidth))}  ${colorize(row.value)}`);
  }
}

function contextValues(options: StatusReportOptions): {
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

export function buildStatusReportLines(options: StatusReportOptions): string[] {
  const accent = (text: string) => currentTheme.boldFg('primary', text);
  const value = (text: string) => currentTheme.fg('text', text);
  const muted = (text: string) => currentTheme.fg('textDim', text);
  const errorStyle = (text: string) => currentTheme.fg('error', text);

  const permission = options.status?.permission ?? options.permissionMode;
  const planMode = options.status?.planMode ?? options.planMode;
  const towerMode = options.status?.towerMode ?? options.towerMode;
  const specMode = options.status?.specMode ?? options.specMode;
  const swarmMode = options.status?.swarmMode ?? options.swarmMode;
  const helloWorldMode = options.status?.helloWorldMode ?? options.helloWorldMode;
  const sessionId =
    options.sessionId.trim().length > 0
      ? options.sessionId
      : t('tui.messages.statusPanel.sessionNone');
  const onOff = (flag: boolean | undefined): string =>
    flag === true ? t('tui.messages.statusPanel.on') : t('tui.messages.statusPanel.off');
  const rows: FieldRow[] = [
    { label: t('tui.messages.statusPanel.modelLabel'), value: formatModelStatus(options) },
    { label: t('tui.messages.statusPanel.directoryLabel'), value: options.workDir },
  ];
  if (options.managedWorkspaceError !== undefined) {
    rows.push({
      label: t('tui.messages.statusPanel.workspaceLabel'),
      value: options.managedWorkspaceError,
      severity: 'error',
    });
  } else if (options.managedWorkspace?.hasBusinessWorkspace === true) {
    if (
      options.managedWorkspace.statusWorkspaceLine !== undefined &&
      options.managedWorkspace.statusWorkspaceLine.length > 0
    ) {
      rows.push({
        label: t('tui.messages.statusPanel.workspaceLabel'),
        value: options.managedWorkspace.statusWorkspaceLine,
      });
    }
    if (
      options.managedWorkspace.planLabel !== undefined &&
      options.managedWorkspace.planLabel.length > 0
    ) {
      rows.push({
        label: t('tui.messages.statusPanel.planLabel'),
        value: options.managedWorkspace.planLabel,
      });
    }
  }
  rows.push(
    {
      label: t('tui.messages.statusPanel.permissionsLabel'),
      value: permissionModeDisplayName(permission),
    },
    { label: t('tui.messages.statusPanel.planModeLabel'), value: onOff(planMode) },
    { label: t('tui.messages.statusPanel.specModeLabel'), value: onOff(specMode) },
    { label: t('tui.messages.statusPanel.swarmModeLabel'), value: onOff(swarmMode) },
    {
      label: t('tui.messages.statusPanel.helloWorldModeLabel'),
      value: helloWorldStatusValue(helloWorldMode, options.status?.helloWorldRun?.stage),
    },
  );
  if (options.towerAvailable) {
    rows.push({
      label: t('tui.dialogs.experimentsSelector.features.tower.title'),
      value: onOff(towerMode),
    });
  }
  rows.push({ label: t('tui.messages.statusPanel.sessionLabel'), value: sessionId });
  const title = options.sessionTitle?.trim();
  if (title !== undefined && title.length > 0) {
    rows.push({ label: t('tui.messages.statusPanel.titleLabel'), value: title });
  }
  if (options.statusError !== undefined) {
    rows.push({
      label: t('tui.messages.statusPanel.warningLabel'),
      value: foldToSingleLine(options.statusError),
      severity: 'error',
    });
  }

  const lines: string[] = [`${accent(`>_ ${PRODUCT_NAME}`)} ${muted(`(v${options.version})`)}`, ''];
  addFieldRows(lines, rows, muted, value, errorStyle);

  const { ratio, tokens, maxTokens } = contextValues(options);
  lines.push('');
  lines.push(accent(t('tui.messages.statusPanel.contextWindow')));
  if (maxTokens > 0) {
    const safeRatio = safeUsageRatio(ratio);
    const bar = renderProgressBar(safeRatio, 20);
    const barColoured = currentTheme.fg(severityColor(ratioSeverity(safeRatio)), bar);
    lines.push(
      `  ${barColoured}  ${value(`${String(usagePercent(tokens, maxTokens))}%`.padStart(6, ' '))}  ` +
        muted(`(${formatTokenCount(tokens)} / ${formatTokenCount(maxTokens)})`),
    );
  } else {
    lines.push(`  ${muted(t('tui.messages.statusPanel.noContextData'))}`);
  }

  const managedSection = buildManagedUsageReportLines({
    managedUsage: options.managedUsage,
    managedUsageError: options.managedUsageError,
  });
  if (managedSection.length > 0) {
    lines.push('');
    lines.push(...managedSection);
  }

  const extraSection = buildExtraUsageSection(
    options.managedUsage?.extraUsage,
    accent,
    value,
    muted,
  );
  if (extraSection.length > 0) {
    lines.push('');
    lines.push(...extraSection);
  }

  return lines;
}
