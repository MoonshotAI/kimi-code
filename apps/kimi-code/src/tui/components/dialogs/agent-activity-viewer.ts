import { Key, matchesKey, type Terminal } from '@moonshot-ai/pi-tui';
import type { BackgroundTaskInfo } from '@moonshot-ai/kimi-code-sdk';

import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import type {
  SubagentActivityRecord,
  SubToolCallActivity,
} from '#/tui/controllers/subagent-activity-store';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ToolCallBlockData } from '#/tui/types';

import { AssistantMessageComponent } from '../messages/assistant-message';
import { ThinkingComponent } from '../messages/thinking';
import { extractKeyArgument } from '../messages/tool-call';
import { pickChip } from '../messages/tool-renderers/chip';
import { parseReadMediaOutput } from '../messages/tool-renderers/media';
import { pickResultRenderer } from '../messages/tool-renderers/registry';
import {
  fitViewerLine,
  FramedScrollViewer,
  type ViewerFooterItem,
} from './framed-scroll-viewer';
import { STATUS_LABEL, statusColor } from './task-output-viewer';

export interface AgentActivityViewerProps {
  readonly taskId: string;
  readonly info: BackgroundTaskInfo | undefined;
  readonly record: SubagentActivityRecord | undefined;
  readonly onClose: () => void;
  readonly requestRender?: () => void;
}

export class AgentActivityViewer extends FramedScrollViewer {
  private props: AgentActivityViewerProps;
  private expanded = false;
  private lines: string[] = [];
  private lastCacheKey = '';

  constructor(props: AgentActivityViewerProps, terminal: Terminal) {
    super({
      terminal,
      follow: 'end',
      enableHalfPageCtrlKeys: true,
      requestRender: props.requestRender,
    });
    this.props = props;
  }

  setProps(next: AgentActivityViewerProps): void {
    this.props = next;
    this.setRequestRender(next.requestRender);
    this.invalidate();
  }

  override invalidate(): void {
    this.lastCacheKey = '';
    super.invalidate();
  }

  protected override handleExtraKey(data: string): boolean {
    if (matchesKey(data, Key.ctrl('o'))) {
      this.toggleExpanded();
      return true;
    }
    return false;
  }

  private toggleExpanded(): void {
    this.expanded = !this.expanded;
    this.lastCacheKey = '';
    this.invalidate();
    this.props.requestRender?.();
  }

  protected getBodyLines(innerWidth: number): readonly string[] {
    const key = this.cacheKey(innerWidth);
    if (key !== this.lastCacheKey) {
      this.lines = this.buildLines(innerWidth);
      this.lastCacheKey = key;
    }
    return this.lines;
  }

  protected renderHeaderLine(width: number): string {
    const title = currentTheme.boldFg('primary', t({ en: ' Agent activity ', zh: ' Agent 活动 ' }));
    const record = this.props.record;
    const info = this.props.info;
    const segments: string[] = [];

    if (record !== undefined) {
      const label =
        record.description !== undefined && record.description.length > 0
          ? `${record.agentName} › ${record.description}`
          : record.agentName;
      segments.push(currentTheme.boldFg('text', label));
    } else {
      segments.push(currentTheme.boldFg('text', this.props.taskId));
    }
    const status = info?.status ?? record?.status;
    if (status === 'cancelled') {
      segments.push(currentTheme.fg('error', t({ en: 'cancelled', zh: '已取消' })));
    } else if (status !== undefined) {
      segments.push(currentTheme.fg(statusColor(status), t(STATUS_LABEL[status])));
    }
    if (record !== undefined && record.steps.length > 0) {
      const from = record.steps[0]!.step;
      const to = record.steps.at(-1)!.step;
      let range = t({
        en: `step ${String(from)}–${String(to)} / ${String(record.totalSteps)}`,
        zh: `第 ${String(from)}–${String(to)} 步，共 ${String(record.totalSteps)} 步`,
      });
      if (record.totalSteps > record.steps.length)
        range += t({ en: ' · earlier steps discarded', zh: ' · 更早的步骤已省略' });
      segments.push(currentTheme.fg('textMuted', range));
    }

    const composed = title + segments.join('  ');
    return fitViewerLine(composed, width);
  }

  protected getFooterItems(): readonly ViewerFooterItem[] {
    return [
      { keys: '↑↓', label: t({ en: 'line', zh: '逐行' }) },
      { keys: 'PgUp/PgDn', label: t({ en: 'page', zh: '翻页' }) },
      { keys: 'g/G', label: t({ en: 'top/bot', zh: '顶部/底部' }) },
      {
        keys: 'Ctrl+O',
        label: this.expanded ? t({ en: 'collapse', zh: '收起' }) : t({ en: 'expand', zh: '展开' }),
        onClick: () => this.toggleExpanded(),
      },
      {
        keys: 'Q/Esc',
        label: t({ en: 'cancel', zh: '关闭' }),
        onClick: () => this.props.onClose(),
      },
    ];
  }

  protected onClose(): void {
    this.props.onClose();
  }

  private cacheKey(innerWidth: number): string {
    const record = this.props.record;
    return [
      String(innerWidth),
      this.expanded ? 'x' : 'c',
      record?.agentId ?? '',
      String(record?.version ?? -1),
    ].join('|');
  }

  private buildLines(innerWidth: number): string[] {
    const record = this.props.record;
    if (record === undefined) {
      const message =
        this.props.info?.detached === false
          ? t({ en: 'Waiting for activity…', zh: '正在等待 Agent 活动…' })
          : t({ en: '[no activity recorded]', zh: '[没有活动记录]' });
      return [currentTheme.dim(`${MESSAGE_INDENT}${message}`)];
    }

    const out: string[] = [];
    for (const step of record.steps) {
      out.push(
        currentTheme.dim(
          t({ en: `── step ${String(step.step)} ──`, zh: `── 第 ${String(step.step)} 步 ──` }),
        ),
      );
      if (step.retrying !== undefined) {
        out.push(currentTheme.fg('warning', `${MESSAGE_INDENT}↻ ${step.retrying}`));
      }
      if (step.thinkingTail !== undefined && step.thinkingTail.trim().length > 0) {
        const thinking = new ThinkingComponent(step.thinkingTail);
        out.push(
          currentTheme.dim(`${MESSAGE_INDENT}${t({ en: 'Thinking', zh: '思考' })}`),
          ...thinking.renderRowDetail(innerWidth),
        );
      }
      if (step.textTail.trim().length > 0) {
        const message = new AssistantMessageComponent();
        message.updateContent(step.textTail);
        out.push(...message.render(innerWidth));
      }
      for (const call of step.toolCalls) {
        out.push(this.buildToolCallHeader(call));
        out.push(...this.renderToolCallBody(call, innerWidth));
      }
      out.push('');
    }

    if (record.error !== undefined && record.error.length > 0) {
      out.push(currentTheme.fg('error', t({ en: 'Failed', zh: '失败' })));
      const message = new AssistantMessageComponent();
      message.updateContent(record.error);
      out.push(...message.render(innerWidth));
    } else if (record.resultSummary !== undefined && record.resultSummary.length > 0) {
      out.push(currentTheme.boldFg('primary', t({ en: 'Result', zh: '结果' })));
      const message = new AssistantMessageComponent();
      message.updateContent(record.resultSummary);
      out.push(...message.render(innerWidth));
    }

    if (out.length === 0 && record.status === 'running') {
      out.push(
        currentTheme.dim(
          `${MESSAGE_INDENT}${t({ en: 'Waiting for activity…', zh: '正在等待 Agent 活动…' })}`,
        ),
      );
    }
    return out;
  }

  private buildToolCallHeader(call: SubToolCallActivity): string {
    let bullet: string;
    if (call.status === 'error') {
      bullet = currentTheme.fg('error', '✗ ');
    } else if (call.status === 'done') {
      bullet = currentTheme.fg('success', STATUS_BULLET);
    } else {
      bullet = currentTheme.fg('text', STATUS_BULLET);
    }
    const verb =
      call.status === 'running'
        ? t({ en: 'Using', zh: '正在调用' })
        : t({ en: 'Used', zh: '已调用' });
    const name = currentTheme.boldFg('primary', call.name);
    const keyArg = extractKeyArgument(call.name, call.args);
    const argStr = keyArg === null || keyArg.length === 0 ? '' : currentTheme.dim(` (${keyArg})`);

    let chipStr = '';
    if (call.result !== undefined) {
      const provider = pickChip(call.name);
      const text = provider?.(this.toToolCallBlockData(call), call.result) ?? '';
      if (text.length > 0) {
        chipStr =
          call.result.is_error === true
            ? currentTheme.fg('error', ` · ${text}`)
            : currentTheme.dim(` · ${text}`);
      }
    }
    return `${bullet}${verb} ${name}${argStr}${chipStr}`;
  }

  private renderToolCallBody(call: SubToolCallActivity, innerWidth: number): string[] {
    if (call.result === undefined) {
      return call.liveOutputTail === undefined || call.liveOutputTail.length === 0
        ? []
        : [currentTheme.dim(`${MESSAGE_INDENT}│ ${call.liveOutputTail}`)];
    }
    if (
      call.result.is_error !== true &&
      (call.name === 'ReadMediaFile' || (call.name === 'Read' && parseReadMediaOutput(call.result.output) !== null))
    ) {
      return [
        currentTheme.dim(
          t({
            en: `${MESSAGE_INDENT}[media output omitted]`,
            zh: `${MESSAGE_INDENT}[已省略媒体输出]`,
          }),
        ),
      ];
    }
    const components = pickResultRenderer(call.name)(
      this.toToolCallBlockData(call),
      call.result,
      { expanded: this.expanded },
    );
    const out: string[] = [];
    for (const component of components) {
      out.push(...component.render(innerWidth));
    }
    return out;
  }

  private toToolCallBlockData(call: SubToolCallActivity): ToolCallBlockData {
    return { id: call.id, name: call.name, args: call.args };
  }
}

export function formatSubagentActivityPreview(record: SubagentActivityRecord): string {
  const lines: string[] = [];
  for (const step of record.steps) {
    lines.push(
      t({ en: `── step ${String(step.step)} ──`, zh: `── 第 ${String(step.step)} 步 ──` }),
    );
    if (step.retrying !== undefined) lines.push(`${MESSAGE_INDENT}↻ ${step.retrying}`);
    if (step.textTail.trim().length > 0) lines.push(...step.textTail.trimEnd().split('\n'));
    for (const call of step.toolCalls) {
      lines.push(formatPreviewToolCall(call));
      if (
        call.result === undefined &&
        call.liveOutputTail !== undefined &&
        call.liveOutputTail.length > 0
      ) {
        lines.push(`${MESSAGE_INDENT}│ ${call.liveOutputTail}`);
      }
    }
  }
  if (record.error !== undefined && record.error.length > 0) {
    lines.push(t({ en: 'Failed:', zh: '失败：' }), ...record.error.trimEnd().split('\n'));
  } else if (record.resultSummary !== undefined && record.resultSummary.length > 0) {
    lines.push(t({ en: 'Result:', zh: '结果：' }), ...record.resultSummary.trimEnd().split('\n'));
  }
  if (lines.length === 0) {
    return record.status === 'running'
      ? t({ en: 'Waiting for activity…', zh: '正在等待 Agent 活动…' })
      : '';
  }
  return lines.join('\n');
}

function formatPreviewToolCall(call: SubToolCallActivity): string {
  const mark = call.status === 'done' ? '✓' : call.status === 'error' ? '✗' : '●';
  const verb =
    call.status === 'running'
      ? t({ en: 'Using', zh: '正在调用' })
      : t({ en: 'Used', zh: '已调用' });
  const keyArg = extractKeyArgument(call.name, call.args);
  const argStr = keyArg === null || keyArg.length === 0 ? '' : ` (${keyArg})`;

  let chip = '';
  if (call.result !== undefined) {
    const callData: ToolCallBlockData = { id: call.id, name: call.name, args: call.args };
    const text = pickChip(call.name)?.(callData, call.result) ?? '';
    if (text.length > 0) chip = ` · ${text}`;
  }
  return `${mark} ${verb} ${call.name}${argStr}${chip}`;
}
