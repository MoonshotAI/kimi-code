import { Spacer, Text, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  type DomComponent,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import type { CronTranscriptData } from '#/tui/types';

export class CronMessageComponent extends Box implements DomComponent {
  private readonly spacer = new Spacer(1);
  private readonly tone: keyof ColorPalette;
  private readonly titleLine: TextBlock;
  private readonly detailLine: TextBlock;
  private readonly promptText: Text;
  private readonly prompt: string;

  constructor(
    prompt: string,
    private readonly data: CronTranscriptData,
  ) {
    super();
    const missed = data.missedCount !== undefined;
    this.tone = data.stale === true || missed ? 'warning' : 'accent';
    this.prompt = prompt;
    this.promptText = new Text(currentTheme.fg('text', prompt), 0, 0);
    const marker = new TextBlock(STATUS_BULLET);
    marker.style.textWrap = 'wrap';
    marker.style.width = MESSAGE_INDENT.length;
    marker.style.flexShrink = 0;
    marker.style.userSelect = 'none';
    marker.style.pointerEvents = 'none';
    marker.style.bold = true;
    marker.style.color = themeColor(this.tone);
    const body = new Box();
    body.style.flexGrow = 1;
    body.style.flexBasis = 0;
    const detail = cronDetail(data);
    this.titleLine = new TextBlock(cronTitle(data));
    this.titleLine.style.textWrap = 'wrap';
    this.titleLine.style.bold = true;
    this.titleLine.style.color = themeColor(this.tone);
    this.detailLine = new TextBlock(detail ?? '');
    this.detailLine.style.textWrap = 'wrap';
    this.detailLine.style.color = themeColor('textDim');
    body.append(this.titleLine);
    if (detail !== undefined) body.append(this.detailLine);
    const promptBlock = new TextBlock(prompt);
    promptBlock.style.textWrap = 'wrap';
    promptBlock.style.color = themeColor('text');
    body.append(promptBlock);
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    this.append(marker, body);
  }

  invalidate(): void {
    const nextTitle = cronTitle(this.data);
    if (this.titleLine.textContent !== nextTitle) this.titleLine.textContent = nextTitle;
    const nextDetail = cronDetail(this.data) ?? '';
    if (this.detailLine.textContent !== nextDetail) this.detailLine.textContent = nextDetail;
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

    const title = currentTheme.boldFg(this.tone, cronTitle(this.data));
    const titleLines = new Text(title, 0, 0).render(contentWidth);
    for (let i = 0; i < titleLines.length; i += 1) {
      lines.push(`${i === 0 ? bullet : continuationIndent}${titleLines[i]}`);
    }

    const detail = cronDetail(this.data);
    if (detail !== undefined) {
      const detailLines = new Text(currentTheme.fg('textDim', detail), 0, 0).render(contentWidth);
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

function cronTitle(data: CronTranscriptData): string {
  return data.missedCount !== undefined
    ? t({ en: 'Missed scheduled reminders', zh: '错过的定时提醒' })
    : t({ en: 'Scheduled reminder fired', zh: '定时提醒已触发' });
}

function cronDetail(data: CronTranscriptData): string | undefined {
  const parts: string[] = [];
  if (data.cron !== undefined && data.cron.length > 0) parts.push(data.cron);
  if (data.jobId !== undefined && data.jobId.length > 0) {
    parts.push(t({ en: `job ${data.jobId}`, zh: `任务 ${data.jobId}` }));
  }
  if (data.recurring === false) parts.push(t({ en: 'one-shot', zh: '单次' }));
  if (data.coalescedCount !== undefined && data.coalescedCount > 1) {
    parts.push(
      t({
        en: `${String(data.coalescedCount)} fires coalesced`,
        zh: `已合并 ${String(data.coalescedCount)} 次触发`,
      }),
    );
  }
  if (data.missedCount !== undefined) {
    parts.push(
      t({ en: `${String(data.missedCount)} missed`, zh: `错过 ${String(data.missedCount)} 次` }),
    );
  }
  if (data.stale === true) parts.push(t({ en: 'final delivery', zh: '最后一次提醒' }));
  return parts.length > 0 ? parts.join(' | ') : undefined;
}
