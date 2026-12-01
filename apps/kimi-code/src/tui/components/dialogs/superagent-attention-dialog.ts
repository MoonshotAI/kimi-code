import {
  Container,
  Input,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Focusable,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { currentTheme } from '#/tui/theme';
import { DialogMouse, inputPressAt, mouseDispatch, type InputFrame } from '#/tui/utils/mouse';

const ELLIPSIS = '…';
const MAX_QUESTION_LINES = 12;

function stripControlSequences(value: string): string {
  return value
    .replaceAll(/\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)?/g, '')
    .replaceAll(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replaceAll(/\u001B[@-Z\\-_]/g, '')
    .replaceAll(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
    .replaceAll('\t', ' ');
}

export interface SuperAgentAttentionDialogProps {
  readonly ticketTitle: string;
  readonly question: string;
  readonly onAnswer: (answer: string) => void;
  readonly onDismiss: () => void;
}

export class SuperAgentAttentionDialogComponent extends Container implements Focusable {
  focused = false;

  private readonly input = new Input();
  private readonly props: SuperAgentAttentionDialogProps;
  private readonly mouse = new DialogMouse(() => this.focused);
  private inputFrame: InputFrame = { row: -1, column: 0 };
  private done = false;

  constructor(props: SuperAgentAttentionDialogProps) {
    super();
    this.props = props;
    this.input.onSubmit = (value) => {
      this.submit(value);
    };
  }

  handleInput(data: string): void {
    if (this.done) return;
    if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl('c'))) {
      this.dismiss();
      return;
    }
    this.input.handleInput(data);
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    return mouseDispatch(this, event, this.mouseEvent(event));
  }

  private mouseEvent(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.done) return undefined;
    const handoff = this.mouse.handoff(event);
    if (handoff !== undefined) return handoff;
    return inputPressAt(this.input, event, this.inputFrame);
  }

  override invalidate(): void {
    super.invalidate();
    this.input.invalidate();
  }

  override render(width: number): string[] {
    this.input.focused = this.focused && !this.done;
    const safeWidth = Math.max(1, width);
    const border = currentTheme.fg('primary', '─'.repeat(safeWidth));
    const lines: string[] = [
      border,
      ` ${currentTheme.boldFg('primary', t('tui.superagent.attentionDialogTitle'))}`,
      ` ${currentTheme.fg('textMuted', truncateToWidth(stripControlSequences(this.props.ticketTitle), Math.max(1, safeWidth - 2), ELLIPSIS))}`,
      '',
    ];
    for (const line of wrapTextWithAnsi(
      stripControlSequences(this.props.question),
      Math.max(1, safeWidth - 4),
    ).slice(0, MAX_QUESTION_LINES)) {
      lines.push(currentTheme.fg('textStrong', ` ? ${line}`));
    }
    lines.push('');
    const inputLine = this.input.render(Math.max(4, safeWidth - 2))[0] ?? '> ';
    this.inputFrame = { row: lines.length, column: 1 };
    lines.push(` ${inputLine}`);
    lines.push('');
    lines.push(` ${currentTheme.fg('textDim', t('tui.superagent.attentionDialogHint'))}`);
    lines.push(border);
    return lines.map((line) =>
      visibleWidth(line) > safeWidth ? truncateToWidth(line, safeWidth, ELLIPSIS) : line,
    );
  }

  private submit(value: string): void {
    if (this.done) return;
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    this.done = true;
    this.props.onAnswer(trimmed);
  }

  private dismiss(): void {
    if (this.done) return;
    this.done = true;
    this.props.onDismiss();
  }
}
