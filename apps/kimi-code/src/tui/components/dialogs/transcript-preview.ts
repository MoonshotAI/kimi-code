import { stripVTControlCharacters } from 'node:util';

import type { Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  Span,
  spansFromAnsi,
  TextBlock,
  type Element,
  type SpanStyle,
} from '@moonshot-ai/pi-tui/dom';

import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import type { TranscriptConfig } from '#/tui/config';
import { t } from '#/tui/i18n';
import { currentTheme, type ColorPalette } from '#/tui/theme';
import { hasDispose } from '#/tui/utils/component-capabilities';

import { DECORATION } from './dialog-elements';

const SAMPLE_FILE = 'src/app.ts';
const sampleThinking = (): string => [
  t({
    en: 'Check how the app starts before changing it.',
    zh: '先看看应用是怎么启动的，再动手改。',
  }),
  t({
    en: `start() in ${SAMPLE_FILE} takes no arguments, so the port is fixed.`,
    zh: `${SAMPLE_FILE} 里的 start() 没有参数，端口是写死的。`,
  }),
  t({ en: 'Add a port parameter that defaults to 3000.', zh: '加一个 port 参数，默认 3000。' }),
  t({
    en: 'Then run the tests to catch any caller that breaks.',
    zh: '然后跑测试，看有没有调用方受影响。',
  }),
].join('\n');

const DECORATION_PREFIX = /^(?:[▸●⎿]\s+|\d+\s+(?:[+-]\s| {2}))/;
const HINT_LINE = /^….*$/;

function sampleTranscript(): Component[] {
  const thinking = new ThinkingComponent(sampleThinking());
  thinking.finalize({ known: true, ms: 3_000 });
  const call = (id: string, name: string, args: Record<string, unknown>, output: string): ToolCallComponent =>
    new ToolCallComponent({ id, name, args }, { tool_call_id: id, output, is_error: false });
  return [
    thinking,
    call('preview-read', 'Read', { path: SAMPLE_FILE }, 'export function start() {}'),
    call('preview-edit', 'Edit', { path: SAMPLE_FILE, old_string: 'start()', new_string: 'start(port = 3000)' }, ''),
    call('preview-bash', 'Bash', { command: 'npm test' }, '12 tests passed'),
  ];
}

export function cleanAnsiPreviewElement(line: string): Element {
  const plain = stripVTControlCharacters(line);
  const trimmed = plain.trimStart();
  if (trimmed.length === 0) {
    const empty = new Box();
    empty.style.height = 1;
    return empty;
  }
  const indent = plain.length - trimmed.length;
  const decoration = DECORATION_PREFIX.exec(trimmed)?.[0];
  const hint = HINT_LINE.exec(trimmed)?.[0];
  const unselectable: SpanStyle = decoration === undefined ? { userSelect: 'none' } : DECORATION;
  const block = new TextBlock('');
  block.style.textWrap = 'nowrap';
  block.style.textOverflow = 'ellipsis';
  let remainingIndent = indent;
  let remainingDecoration = (decoration ?? hint ?? '').length;
  for (const part of spansFromAnsi(line)) {
    const rawText = typeof part === 'string' ? part : part.textContent;
    if (rawText.length === 0) continue;
    let sliceFrom = 0;
    if (remainingIndent > 0) {
      const skip = Math.min(remainingIndent, rawText.length);
      remainingIndent -= skip;
      sliceFrom = skip;
    }
    const rest = rawText.slice(sliceFrom);
    if (rest.length === 0) continue;
    if (remainingDecoration > 0) {
      const take = Math.min(remainingDecoration, rest.length);
      remainingDecoration -= take;
      block.append(cloneWithStyle(part, rest.slice(0, take), unselectable));
      const after = rest.slice(take);
      if (after.length > 0) block.append(cloneWithStyle(part, after));
    } else {
      block.append(cloneWithStyle(part, rest));
    }
  }
  if (indent <= 0) return block;
  const row = new Box();
  row.style.paddingLeft = indent;
  row.append(block);
  return row;
}

function cloneWithStyle(source: Span | string, text: string, unselectable?: SpanStyle): Span | string {
  if (typeof source === 'string') {
    if (unselectable === undefined) return text;
    const node = new Span(text);
    node.style.userSelect = unselectable.userSelect;
    node.style.pointerEvents = unselectable.pointerEvents;
    return node;
  }
  const copy = new (source.constructor as typeof Span)(text);
  Object.assign(copy.style, source.style);
  if (unselectable !== undefined) {
    copy.style.userSelect = unselectable.userSelect;
    copy.style.pointerEvents = unselectable.pointerEvents;
  }
  if (source.href !== undefined) copy.href = source.href;
  return copy;
}

export interface TranscriptPreviewViewOptions {
  lines?: readonly string[];
}

export class TranscriptPreviewView extends Box {
  #lines: readonly string[] = [];

  constructor(options: TranscriptPreviewViewOptions = {}) {
    super();
    this.lines = options.lines ?? [];
  }

  get lines(): readonly string[] {
    return this.#lines;
  }

  set lines(value: readonly string[]) {
    this.#lines = value;
    this.replaceChildren(...value.map(cleanAnsiPreviewElement));
  }
}

class SampleTranscript {
  private readonly children = sampleTranscript();
  private readonly container = new TranscriptContainer(1, 1, {
    requestRender() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  });
  private rendered: { readonly width: number; readonly palette: ColorPalette; readonly lines: readonly string[] } | undefined;

  constructor(transcript: TranscriptConfig) {
    this.container.setPresentationOptions({ ...transcript, fullscreen: true });
    for (const child of this.children) this.container.addChild(child);
  }

  render(width: number): readonly string[] {
    const { palette } = currentTheme;
    if (this.rendered?.palette !== palette) this.invalidate();
    if (this.rendered?.width !== width) {
      const lines = this.container.render(width);
      this.rendered = { width, palette, lines: lines[0]?.trim() === '' ? lines.slice(1) : lines };
    }
    return this.rendered.lines;
  }

  elements(width: number): readonly Element[] {
    return this.render(width).map(cleanAnsiPreviewElement);
  }

  invalidate(): void {
    this.rendered = undefined;
    this.container.invalidate();
  }

  dispose(): void {
    for (const child of this.children) if (hasDispose(child)) child.dispose();
    this.container.dispose();
  }
}

export class TranscriptPreview {
  private readonly samples: ReadonlyMap<string, SampleTranscript>;

  constructor(transcripts: ReadonlyMap<string, TranscriptConfig>) {
    this.samples = new Map(
      [...transcripts].map(([value, transcript]) => [value, new SampleTranscript(transcript)]),
    );
  }

  render(value: string, width: number): readonly string[] {
    return this.samples.get(value)?.render(width) ?? [];
  }

  elements(value: string, width: number): readonly Element[] {
    return this.samples.get(value)?.elements(width) ?? [];
  }

  invalidate(): void {
    for (const sample of this.samples.values()) sample.invalidate();
  }

  dispose(): void {
    for (const sample of this.samples.values()) sample.dispose();
  }
}
