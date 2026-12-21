import type { Component } from '@moonshot-ai/pi-tui';
import { Spacer, Text, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  DOM_ELEMENT,
  TextBlock,
  themeColor,
  type Box,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { CronTranscriptData } from '#/tui/types';
import { createMarkerContentDom } from './marker-row-dom';

export class CronMessageComponent implements Component, DomComponent {
  private readonly spacer = new Spacer(1);
  private readonly data: CronTranscriptData;
  private readonly title: string;
  private readonly detail: string | undefined;
  private readonly promptText: Text;
  private readonly prompt: string;
  private element: Box | undefined;

  constructor(prompt: string, data: CronTranscriptData) {
    const missed = data.missedCount !== undefined;
    this.data = data;
    this.title = missed ? 'Missed scheduled reminders' : 'Scheduled reminder fired';
    this.detail = cronDetail(data);
    this.prompt = prompt;
    this.promptText = new Text(currentTheme.fg('text', prompt), 0, 0);
  }

  private titleToken(): ColorToken {
    return this.data.stale === true || this.data.missedCount !== undefined ? 'warning' : 'accent';
  }

  invalidate(): void {
    this.promptText.setText(currentTheme.fg('text', this.prompt));
    this.promptText.invalidate();
  }

  [DOM_ELEMENT](): Box {
    if (this.element !== undefined) return this.element;
    const token = this.titleToken();
    const { root, markerBlock, content } = createMarkerContentDom();
    Object.assign(markerBlock.style, { color: themeColor(token), bold: true });
    markerBlock.textContent = STATUS_BULLET;

    const titleBlock = new TextBlock(this.title);
    Object.assign(titleBlock.style, { color: themeColor(token), bold: true });
    content.append(titleBlock);

    if (this.detail !== undefined) {
      const detailBlock = new TextBlock(this.detail);
      detailBlock.style.color = themeColor('textDim');
      content.append(detailBlock);
    }

    if (this.prompt.length > 0) {
      const promptBlock = new TextBlock(this.prompt);
      promptBlock.style.color = themeColor('text');
      content.append(promptBlock);
    }

    this.element = root;
    return root;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const titleToken = this.titleToken();
    const bullet = currentTheme.boldFg(titleToken, STATUS_BULLET);
    const bulletWidth = visibleWidth(bullet);
    const contentWidth = Math.max(1, safeWidth - bulletWidth);
    const continuationIndent = ' '.repeat(bulletWidth);
    const lines: string[] = [];

    for (const line of this.spacer.render(safeWidth)) {
      lines.push(line);
    }

    const titleLines = new Text(currentTheme.boldFg(titleToken, this.title), 0, 0).render(
      contentWidth,
    );
    for (let i = 0; i < titleLines.length; i += 1) {
      lines.push(`${i === 0 ? bullet : continuationIndent}${titleLines[i]}`);
    }

    if (this.detail !== undefined) {
      const detailLines = new Text(currentTheme.fg('textDim', this.detail), 0, 0).render(
        contentWidth,
      );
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
