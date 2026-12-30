import { visibleWidth } from '@moonshot-ai/pi-tui';
import {
  effectiveModelAlias,
  type ModelAlias,
  type PermissionMode,
  type SessionStatus,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { PRODUCT_NAME } from '#/constant/app';
import { t } from '#/tui/i18n';
import type { ManagedWorkspaceSummary } from '#/tui/types';
import { PERMISSION_MODE_DISPLAY_NAMES } from '#/tui/utils/permission-mode';
import { padEndToWidth } from '#/tui/utils/text-width';
import { formatTokenCount, safeUsageRatio, usagePercent } from '#/utils/usage/usage-format';

import { managedAndExtraUsageParts, usageBar, type ManagedUsageReport, type PanelPart } from './usage-panel';

export interface FieldRow {
  readonly key?: 'directory';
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
  if (model.trim().length === 0) return t({ en: 'not set', zh: '未设置' });

  const effort = options.status?.thinkingEffort ?? options.thinkingEffort;
  return t({
    en: `${displayModelName(model, options.availableModels)} (thinking ${effort})`,
    zh: `${displayModelName(model, options.availableModels)}（思考：${thinkingEffortText(effort)}）`,
  });
}

function switchLabel(enabled: boolean): string {
  return enabled ? t({ en: 'on', zh: '开启' }) : t({ en: 'off', zh: '关闭' });
}

export function thinkingEffortText(effort: ThinkingEffort): string {
  return effort === 'on' || effort === 'off' ? switchLabel(effort === 'on') : effort;
}

function addFieldRows(lines: PanelPart[][], rows: readonly FieldRow[]): void {
  const labelWidth = Math.max(10, ...rows.map((row) => visibleWidth(row.label)));
  for (const row of rows) {
    const colorize = row.severity === 'error' ? errorStyle : value;
    lines.push(['  ', muted(padEndToWidth(row.label, labelWidth)), '  ', colorize(row.value)]);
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
  const sessionId =
    options.sessionId.trim().length > 0 ? options.sessionId : t({ en: 'none', zh: '无' });
  const rows: FieldRow[] = [
    { label: t({ en: 'Model', zh: '模型' }), value: formatModelStatus(options) },
    { key: 'directory', label: t({ en: 'Directory', zh: '工作目录' }), value: options.workDir },
  ];
  if (options.managedWorkspaceError !== undefined) {
    rows.push({
      label: t({ en: 'Workspace', zh: '工作空间' }),
      value: options.managedWorkspaceError,
      severity: 'error',
    });
  } else if (options.managedWorkspace?.hasBusinessWorkspace === true) {
    if (
      options.managedWorkspace.statusWorkspaceLine !== undefined &&
      options.managedWorkspace.statusWorkspaceLine.length > 0
    ) {
      rows.push({
        label: t({ en: 'Workspace', zh: '工作空间' }),
        value: options.managedWorkspace.statusWorkspaceLine,
      });
    }
    if (
      options.managedWorkspace.planLabel !== undefined &&
      options.managedWorkspace.planLabel.length > 0
    ) {
      rows.push({
        label: t({ en: 'Plan', zh: '套餐' }),
        value: options.managedWorkspace.planLabel,
      });
    }
  }
  rows.push(
    {
      label: t({ en: 'Permissions', zh: '权限' }),
      value: t(PERMISSION_MODE_DISPLAY_NAMES[permission]),
    },
    { label: t({ en: 'Plan mode', zh: '计划模式' }), value: switchLabel(planMode) },
  );
  if (options.towerAvailable) {
    rows.push({ label: t({ en: 'Tower mode', zh: 'Tower 模式' }), value: switchLabel(towerMode) });
    rows.push({ label: t({ en: 'Handover', zh: 'Handover' }), value: formatHandoverStatus(options.status?.towerHandover) });
  }
  rows.push({ label: t({ en: 'Session', zh: '会话' }), value: sessionId });
  const title = options.sessionTitle?.trim();
  if (title !== undefined && title.length > 0) {
    rows.push({ label: t({ en: 'Title', zh: '标题' }), value: title });
  }
  if (options.statusError !== undefined) {
    rows.push({
      label: t({ en: 'Warning', zh: '警告' }),
      value: options.statusError,
      severity: 'error',
    });
  }
  return rows;
}

export function statusReportParts(options: StatusReportOptions): PanelPart[][] {
  const lines: PanelPart[][] = [[accent(`>_ ${PRODUCT_NAME}`), ' ', muted(`(v${options.version})`)], []];
  addFieldRows(lines, statusFieldRows(options));

  const { ratio, tokens, maxTokens } = statusContextValues(options);
  lines.push([]);
  lines.push([accent(t({ en: 'Context window', zh: '上下文窗口' }))]);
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
    lines.push([
      '  ',
      muted(t({ en: 'No context window data available.', zh: '没有上下文窗口数据。' })),
    ]);
  }

  lines.push(...managedAndExtraUsageParts(options));
  return lines;
}
