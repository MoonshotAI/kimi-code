import { Spacer, Text, visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, themeColor } from '@moonshot-ai/pi-tui/dom';

import { DECORATION, multiLine } from '#/tui/components/dialogs/dialog-elements';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import type { CronTranscriptData } from '#/tui/types';

export class CronMessageComponent extends Box implements DomComponent {
  private readonly spacer = new Spacer(1);
  private readonly tone: keyof ColorPalette;
  private readonly title: string;
  private readonly detail: string | undefined;
  private readonly promptText: Text;
  private readonly prompt: string;

  constructor(
    prompt: string,
    data: CronTranscriptData,
  ) {
    super();
    const missed = data.missedCount !== undefined;
    this.tone = data.stale === true || missed ? 'warning' : 'accent';
    this.title = missed ? 'Missed scheduled reminders' : 'Scheduled reminder fired';
    this.detail = cronDetail(data);
    this.prompt = prompt;
    this.promptText = new Text(currentTheme.fg('text', prompt), 0, 0);
    const marker = multiLine(STATUS_BULLET, {
      width: MESSAGE_INDENT.length,
      flexShrink: 0,
      ...DECORATION,
      bold: true,
      color: themeColor(this.tone),
    });
    const body = new Box();
    Object.assign(body.style, { flexGrow: 1, flexBasis: 0 });
    body.append(multiLine(this.title, { bold: true, color: themeColor(this.tone) }));
    if (this.detail !== undefined) body.append(multiLine(this.detail, { color: themeColor('textDim') }));
    body.append(multiLine(prompt, { color: themeColor('text') }));
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    this.append(marker, body);
  }

  invalidate(): void {
    this.promptText.setText(currentTheme.fg('text', this.prompt));
    this.promptText.invalidate();
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const bullet = currentTheme.boldFg(this.tone, STATUS_BULLET);
    const bulletWidth = visibleWidth(bullet);
    const contentWidth = Math.max(1, safeWidth - bulletWidth);
    const continuationIndent = ' '.repeat(bulletWidth);
    const lines: string[] = [];

    for (const line of this.spacer.render(safeWidth)) {
      lines.push(line);
    }

    const titleLines = new Text(currentTheme.boldFg(this.tone, this.title), 0, 0).render(contentWidth);
    for (let i = 0; i < titleLines.length; i += 1) {
      lines.push(`${i === 0 ? bullet : continuationIndent}${titleLines[i]}`);
    }

    if (this.detail !== undefined) {
      const detailLines = new Text(currentTheme.fg('textDim', this.detail), 0, 0).render(contentWidth);
      for (const line of detailLines) {
        lines.push(`${continuationIndent}${line}`);
      }
    }

    const promptLines = this.promptText.render(contentWidth);
    for (const line of promptLines) {
      lines.push(`${continuationIndent}${line}`);
    }

    return lines;
  }

  [DOM_ELEMENT](): Box {
    return this;
  }
}

function cronDetail(data: CronTranscriptData): string | undefined {
  const parts: string[] = [];
  if (data.cron !== undefined && data.cron.length > 0) parts.push(data.cron);
  if (data.jobId !== undefined && data.jobId.length > 0) parts.push(`job ${data.jobId}`);
  if (data.recurring === false) parts.push('one-shot');
  if (data.coalescedCount !== undefined && data.coalescedCount > 1) {
    parts.push(`${String(data.coalescedCount)} fires coalesced`);
  }
  if (data.missedCount !== undefined) {
    parts.push(`${String(data.missedCount)} missed`);
  }
  if (data.stale === true) parts.push('final delivery');
  return parts.length > 0 ? parts.join(' | ') : undefined;
}
