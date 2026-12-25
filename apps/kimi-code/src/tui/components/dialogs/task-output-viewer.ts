import type { Terminal } from '@moonshot-ai/pi-tui';
import type { BackgroundTaskInfo, BackgroundTaskStatus } from '@moonshot-ai/kimi-code-sdk';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { sanitizeShellOutput } from '#/tui/utils/shell-output';

import {
  fitViewerLine,
  FramedScrollViewer,
  type ViewerFooterItem,
} from './framed-scroll-viewer';

export interface TaskOutputViewerProps {
  readonly taskId: string;
  readonly info: BackgroundTaskInfo | undefined;
  readonly output: string;
  readonly onClose: () => void;
  readonly requestRender?: () => void;
}

export const STATUS_LABEL: Record<BackgroundTaskStatus, LocalizedText> = {
  running: { en: 'running', zh: '运行中' },
  completed: { en: 'completed', zh: '已完成' },
  failed: { en: 'failed', zh: '失败' },
  timed_out: { en: 'timed out', zh: '超时' },
  killed: { en: 'killed', zh: '已停止' },
  lost: { en: 'lost', zh: '已丢失' },
};

export function statusColor(status: BackgroundTaskStatus): 'success' | 'textMuted' | 'error' {
  switch (status) {
    case 'running':
      return 'success';
    case 'completed':
      return 'textMuted';
    case 'failed':
    case 'timed_out':
    case 'killed':
    case 'lost':
      return 'error';
  }
}

export class TaskOutputViewer extends FramedScrollViewer {
  private props: TaskOutputViewerProps;
  private rawLines: string[];
  private styledLines: readonly string[] | undefined;
  private styledPalette: unknown;

  constructor(props: TaskOutputViewerProps, terminal: Terminal) {
    super({
      terminal,
      enableHalfPageCtrlKeys: true,
      requestRender: props.requestRender,
    });
    this.props = props;
    this.rawLines = this.splitOutput(props.output);
  }

  setProps(next: TaskOutputViewerProps): void {
    const previousOutput = this.props.output;
    const wasAtBottom = this.isAtBottom();
    this.props = next;
    this.setRequestRender(next.requestRender);
    if (next.output !== previousOutput) {
      this.rawLines = this.splitOutput(next.output);
      this.styledLines = undefined;
      this.syncAfterContentUpdate(wasAtBottom, this.rawLines.length);
    }
    this.invalidate();
  }

  private splitOutput(output: string): string[] {
    return (
      output.length > 0
        ? sanitizeShellOutput(output)
        : t({ en: '[no output captured]', zh: '[没有输出]' })
    ).split('\n');
  }

  protected renderHeaderLine(width: number): string {
    const title = currentTheme.boldFg('primary', t({ en: ' Task output ', zh: ' 任务输出 ' }));
    const id = currentTheme.boldFg('text', this.props.taskId);
    const info = this.props.info;
    const segments: string[] = [];
    if (info !== undefined) {
      segments.push(currentTheme.fg(statusColor(info.status), t(STATUS_LABEL[info.status])));
      if (info.kind === 'process' && info.exitCode !== null) {
        segments.push(
          currentTheme.fg(
            'textMuted',
            t({ en: `exit ${String(info.exitCode)}`, zh: `退出码 ${String(info.exitCode)}` }),
          ),
        );
      }
      if (info.description && info.description.length > 0) {
        segments.push(currentTheme.fg('textMuted', info.description));
      }
    }
    const composed = title + id + (segments.length > 0 ? '  ' + segments.join('  ') : '');
    return fitViewerLine(composed, width);
  }

  protected getBodyLines(): readonly string[] {
    const palette = currentTheme.palette;
    if (this.styledLines === undefined || this.styledPalette !== palette) {
      this.styledPalette = palette;
      this.styledLines = this.rawLines.map((line) => currentTheme.fg('text', line));
    }
    return this.styledLines;
  }

  protected getFooterItems(): readonly ViewerFooterItem[] {
    return [
      { keys: '↑↓', label: t({ en: 'line', zh: '逐行' }) },
      { keys: 'PgUp/PgDn/Ctrl+U/D', label: t({ en: 'page', zh: '翻页' }) },
      { keys: 'g/G', label: t({ en: 'top/bot', zh: '顶部/底部' }) },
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
}
