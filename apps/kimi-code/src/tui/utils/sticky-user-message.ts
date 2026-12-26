import type { Component } from '@moonshot-ai/pi-tui';

import type { GutterLayout, GutterRows } from '#/tui/components/chrome/gutter-container';
import {
  firstContentLineIndex,
  UserMessageComponent,
  userMessageLineHeights,
} from '#/tui/components/messages/user-message';
import { getTranscriptComponentEntry } from '#/tui/utils/transcript-component-metadata';

export interface StickyUserMessageJudgment {
  component: Component;
  summary: string;
  targetY: number;
}

interface UserText {
  content: string;
  offset: number;
  lines: string[];
}

interface UserAnchor {
  component: Component;
  index: number;
  text: UserText;
  bullet?: string;
}

interface MeasuredUser {
  component: Component;
  text: UserText;
  bullet: string | undefined;
  width: number;
  lineEnds: number[];
  summaryLineCount: number;
  summary: string;
}

export class StickyUserMessageIndex {
  private layout: GutterLayout | undefined;
  private layoutRows: GutterRows | undefined;
  private children: readonly Component[] | undefined;
  private anchors: UserAnchor[] = [];
  private readonly texts = new WeakMap<Component, UserText>();
  private measured: MeasuredUser | undefined;

  getJudgment(
    layout: GutterLayout | GutterRows,
    scrollTop: number,
    following: boolean,
  ): StickyUserMessageJudgment | null {
    const shown = 'rowsOf' in layout;
    const rows = shown ? layout : this.rowsOfRendered(layout);
    if (this.children !== rows.children) this.updateAnchors(rows);
    const firstContentRow = (anchor: UserAnchor): number => {
      const { top, height } = rows.rowsOf(anchor.index);
      return top + Math.min(anchor.text.offset, height);
    };
    const top = scrollTop - 1;
    let anchor: UserAnchor | undefined;
    if (following) {
      anchor = this.anchors.at(-1);
      if (!anchor || firstContentRow(anchor) >= top) return null;
    } else {
      let low = 0;
      let high = this.anchors.length;
      while (low < high) {
        const middle = low + Math.floor((high - low) / 2);
        if (firstContentRow(this.anchors[middle]!) < top) low = middle + 1;
        else high = middle;
      }
      const next = this.anchors[low];
      if (next !== undefined && firstContentRow(next) === top) return null;
      anchor = this.anchors[low - 1];
      if (!anchor) return null;
    }
    const anchorRow = firstContentRow(anchor);
    const layoutWidth = rows.contentWidth;

    let measured = this.measured;
    if (
      !measured ||
      measured.component !== anchor.component ||
      measured.text !== anchor.text ||
      measured.bullet !== anchor.bullet ||
      measured.width !== layoutWidth
    ) {
      measured = {
        component: anchor.component,
        text: anchor.text,
        bullet: anchor.bullet,
        width: layoutWidth,
        lineEnds: lineEndsOf(anchor, layoutWidth, shown),
        summaryLineCount: 0,
        summary: '',
      };
      this.measured = measured;
    }

    const rowsOut = scrollTop - anchorRow;
    let low = 0;
    let high = measured.lineEnds.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (measured.lineEnds[middle]! <= rowsOut) low = middle + 1;
      else high = middle;
    }
    const lineCount = Math.max(1, low);
    if (lineCount !== measured.summaryLineCount) {
      measured.summary = anchor.text.lines
        .slice(0, lineCount)
        .join(' ')
        .replaceAll(/\s+/g, ' ')
        .trim();
      measured.summaryLineCount = lineCount;
    }
    return {
      component: anchor.component,
      summary: measured.summary,
      targetY: anchorRow + 1,
    };
  }

  private rowsOfRendered(layout: GutterLayout): GutterRows {
    if (this.layout !== layout || this.layoutRows === undefined) {
      const tops: number[] = [];
      let y = 0;
      for (const { height } of layout.children) {
        tops.push(y);
        y += height;
      }
      this.layout = layout;
      this.layoutRows = {
        contentWidth: layout.contentWidth,
        children: layout.children.map(({ component }) => component),
        rowsOf: (index) => ({ top: tops[index]!, height: layout.children[index]!.height }),
      };
    }
    return this.layoutRows;
  }

  private updateAnchors(rows: GutterRows): void {
    this.children = rows.children;
    this.anchors = [];
    for (const [index, component] of rows.children.entries()) {
      const entry = getTranscriptComponentEntry(component);
      if (entry?.kind !== 'user' || entry.bullet === '') continue;
      if (rows.rowsOf(index).height === 0) continue;
      let text = this.texts.get(component);
      if (!text || text.content !== entry.content) {
        const lines = entry.content.split(/\r?\n/);
        const first = firstContentLineIndex(lines);
        text = { content: entry.content, offset: 1 + first, lines: lines.slice(first) };
        this.texts.set(component, text);
      }
      if (text.lines.length === 0) continue;
      this.anchors.push({ component, index, text, bullet: entry.bullet });
    }
  }
}

function lineEndsOf(anchor: UserAnchor, width: number, shown: boolean): number[] {
  const { component, text, bullet } = anchor;
  const ends = shown && component instanceof UserMessageComponent ? component.lineRowEnds() : undefined;
  if (ends !== undefined) return ends;
  let rows = 0;
  return userMessageLineHeights(text.content, width, bullet).map((height) => {
    rows += Math.max(1, height);
    return rows;
  });
}
