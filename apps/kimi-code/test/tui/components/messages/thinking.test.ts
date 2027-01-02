import { ANIMATION_FRAME_INTERVAL_MS, AnimationFrameScheduler, visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';

const defaultChalkLevel = chalk.level;

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

function glyphColors(line: string): string[] {
  return [...line.matchAll(/\u001B\[38;2;(\d+);(\d+);(\d+)m([^\u001B]*)/g)].flatMap(([, red, green, blue, text = '']) => {
    const color = `#${[red, green, blue].map((channel) => Number(channel).toString(16).padStart(2, '0')).join('')}`;
    return Array.from(text, () => color);
  });
}

const longThinking = ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7'].join('\n');

function frameUi() {
  const frames = new AnimationFrameScheduler();
  const requestRender = vi.fn();
  const ui = {
    requestRender,
    requestAnimationFrame: (callback: (time: number) => void) => frames.requestAnimationFrame(callback),
    cancelAnimationFrame: (handle: number) => {
      frames.cancelAnimationFrame(handle);
    },
  } as unknown as TUI;
  return { ui, requestRender };
}

describe('ThinkingComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
    chalk.level = defaultChalkLevel;
  });

  it('shows a Thinking title above the indented live preview', () => {
    const component = new ThinkingComponent('working it out', true, 'live');
    const lines = component.render(80).map(strip);

    expect(lines[1]).toBe('● Thinking');
    expect(lines.join('\n')).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
    expect(lines[2]?.trimEnd()).toBe('  working it out');
  });

  it('keeps live thinking height-limited to the tail', () => {
    const component = new ThinkingComponent(longThinking, true, 'live');
    const out = strip(component.render(80).join('\n'));

    expect(out).not.toContain('line1');
    expect(out).not.toContain('line4');
    expect(out).not.toContain('line5');
    expect(out).toContain('line6');
    expect(out).toContain('line7');
    expect(out).not.toContain('ctrl+o to expand');
  });

  it('leaves trailing blank lines out of the live preview', () => {
    const component = new ThinkingComponent('line1\nline2\nline3\n\n', true, 'live');
    const lines = component.render(80).map((line) => strip(line).trimEnd());

    expect(lines).toEqual(['', '● Thinking', '  line2', '  line3']);
  });

  it.each([
    ['Windows line ends', 'line1\r\nline2\r\n\r\n'],
    ['blank lines made of spaces', 'line1\nline2\n   \n\t \n'],
  ])('leaves trailing %s out of the live preview', (_case, text) => {
    const component = new ThinkingComponent(text, true, 'live');
    const lines = component.render(80).map((line) => strip(line).trimEnd());

    expect(lines).toEqual(['', '● Thinking', '  line1', '  line2']);
  });

  it('shows only the title while a live thought has no visible text yet', () => {
    const component = new ThinkingComponent(' \r\n\n  ', true, 'live');
    expect(component.render(80).map((line) => strip(line).trimEnd())).toEqual(['', '● Thinking']);

    component.setText(' \r\n\n  Start');
    expect(strip(component.render(80).at(-1)!).trimEnd()).toBe('    Start');
  });

  it('takes a bare carriage return as a line break when it leaves out trailing blank lines', () => {
    const component = new ThinkingComponent('line1\nline2\r', true, 'live');
    const lines = component.render(80).map((line) => strip(line).trimEnd());

    expect(lines).toEqual(['', '● Thinking', '  line1', '  line2']);
  });

  it('shows elapsed seconds after two seconds of thinking', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const component = new ThinkingComponent('step', true, 'live');

    vi.setSystemTime(101_999);
    expect(strip(component.render(80)[1] ?? '')).toBe('● Thinking');

    vi.setSystemTime(102_000);
    component.setText('step two');
    expect(strip(component.render(80)[1] ?? '')).toBe('● Thinking · 2s');
  });

  it('sweeps the live title only on animation frames and stops requesting frames on finalize', () => {
    chalk.level = 3;
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const { ui, requestRender } = frameUi();
    const component = new ThinkingComponent('step', true, 'live', ui);
    const initial = component.render(80)[1];
    expect(new Set(glyphColors(initial ?? ''))).toEqual(new Set([darkColors.textDim.toLowerCase()]));

    vi.advanceTimersByTime(600);
    expect(component.render(80)[1]).toBe(initial);
    vi.advanceTimersByTime(ANIMATION_FRAME_INTERVAL_MS * 5 - ANIMATION_FRAME_INTERVAL_MS / 2);
    const between = component.render(80)[1];
    vi.advanceTimersByTime(ANIMATION_FRAME_INTERVAL_MS / 4);
    expect(component.render(80)[1]).toBe(between);
    requestRender.mockClear();
    vi.advanceTimersByTime(ANIMATION_FRAME_INTERVAL_MS / 4);
    expect(requestRender).toHaveBeenCalledTimes(1);
    const swept = component.render(80)[1];
    expect(swept).not.toBe(initial);
    expect(glyphColors(swept ?? '')).toContain(darkColors.text.toLowerCase());
    expect(strip(swept ?? '')).toBe('● Thinking');

    vi.advanceTimersByTime(2_400 - 1_200);
    expect(glyphColors(component.render(80)[1] ?? '')).toEqual(glyphColors(initial ?? ''));
    requestRender.mockClear();
    vi.advanceTimersByTime(ANIMATION_FRAME_INTERVAL_MS * 4);
    expect(requestRender).not.toHaveBeenCalled();

    component.finalize({ known: true, ms: 1_000 });
    expect(vi.getTimerCount()).toBe(0);
    requestRender.mockClear();
    vi.advanceTimersByTime(ANIMATION_FRAME_INTERVAL_MS * 4);
    expect(requestRender).not.toHaveBeenCalled();
    const finalizedOnly = new ThinkingComponent('step', true, 'finalized');
    finalizedOnly.finalize({ known: true, ms: 1_000 });
    expect(component.render(80)).toEqual(finalizedOnly.render(80));
    expect(component.render(80).map((line) => strip(line).trimEnd())).toEqual(['', '● step']);
  });

  it('runs the light live title on the running gray between the background and text', () => {
    chalk.level = 3;
    vi.useFakeTimers();
    const previousPalette = currentTheme.palette;
    currentTheme.setPalette(lightColors);
    currentTheme.setTerminalBackground('#FFFFFF');
    try {
      const component = new ThinkingComponent('step', true, 'live', frameUi().ui);
      expect(new Set(glyphColors(component.render(80)[1] ?? ''))).toEqual(new Set(['#767676']));
      component.dispose();
    } finally {
      currentTheme.setPalette(previousPalette);
      currentTheme.setTerminalBackground(undefined);
    }
  });

  it('stops requesting animation frames on dispose', () => {
    vi.useFakeTimers();
    const component = new ThinkingComponent('step', true, 'live', frameUi().ui);
    expect(vi.getTimerCount()).toBe(1);

    component.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('finalizes in place into a collapsed preview', () => {
    const component = new ThinkingComponent(longThinking, true, 'live');

    component.finalize({ known: false });

    const out = strip(component.render(80).join('\n'));
    expect(out).toContain('line1');
    expect(out).toContain('line2');
    expect(out).not.toContain('line3');
    expect(out).not.toContain('line4');
    expect(out).toContain('… (5 more lines, ctrl+o to expand)');
  });

  it('keeps every line in place under the given title when an opened thought finishes', () => {
    const component = new ThinkingComponent(`${longThinking}\n\n`, true, 'live');
    component.setExpanded(true);
    const live = component.render(80);
    component.setFinishedForm({ kind: 'opened', title: 'Thought for 5s' });
    expect(component.render(80)).toEqual(live);

    component.finalize({ known: true, ms: 5_000 });
    const finished = component.render(80);
    expect(finished.map((line) => strip(line).trimEnd())).toEqual([
      '',
      '  Thought for 5s',
      '  line1',
      '  line2',
      '  line3',
      '  line4',
      '  line5',
      '  line6',
      '  line7',
    ]);
    expect(finished.slice(2)).toEqual(live.slice(2));
    component.setFinishedForm({ kind: 'opened', title: 'Thought for 5s' });
    expect(component.render(80)).toBe(finished);

    component.setFinishedForm({ kind: 'standalone' });
    component.setExpanded(false);
    expect(strip(component.render(80).join('\n'))).toContain('● line1');
    expect(strip(component.render(80).join('\n'))).toContain('ctrl+o to expand');
  });

  it('expands and collapses after finalization', () => {
    const component = new ThinkingComponent(longThinking, true, 'live');
    component.finalize({ known: false });

    component.setExpanded(true);
    const expanded = strip(component.render(80).join('\n'));
    expect(expanded).toContain('line7');
    expect(expanded).not.toContain('ctrl+o to expand');

    component.setExpanded(false);
    const collapsed = strip(component.render(80).join('\n'));
    expect(collapsed).not.toContain('line7');
    expect(collapsed).toContain('ctrl+o to expand');
  });

  it('keeps the finalized truncation footer within the requested render width', () => {
    const component = new ThinkingComponent(longThinking, true, 'live');
    component.finalize({ known: false });

    for (const line of component.render(37)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(37);
    }
  });

  it('shows a single overflow line instead of swapping it for a same-height hint', () => {
    const component = new ThinkingComponent(['line1', 'line2', 'line3'].join('\n'), true, 'live');
    component.finalize({ known: false });

    const out = strip(component.render(80).join('\n'));
    expect(out).toContain('line1');
    expect(out).toContain('line2');
    expect(out).toContain('line3');
    expect(out).not.toContain('more lines');
    expect(component.hasHiddenContent()).toBe(false);
  });

  it('shows a thought with only blank text like an empty one, with nothing to expand', () => {
    const empty = new ThinkingComponent('', true, 'finalized');
    for (const text of ['   ', '\n\n\n\n\n']) {
      const blank = new ThinkingComponent(text, true, 'finalized');
      expect(blank.render(80)).toEqual(empty.render(80));
      expect(blank.renderRowDetail(80)).toEqual(empty.renderRowDetail(80));
      expect(blank.hasHiddenContent()).toBe(false);

      const updated = new ThinkingComponent('step', true, 'finalized');
      updated.setText(text);
      expect(updated.render(80)).toEqual(empty.render(80));
    }
  });

  it('collapses once folding saves at least one row', () => {
    const component = new ThinkingComponent(
      ['line1', 'line2', 'line3', 'line4'].join('\n'),
      true,
      'live',
    );
    component.finalize({ known: false });

    const out = strip(component.render(80).join('\n'));
    expect(out).toContain('line1');
    expect(out).toContain('line2');
    expect(out).not.toContain('line3');
    expect(out).toContain('… (2 more lines, ctrl+o to expand)');
    expect(component.hasHiddenContent()).toBe(true);
  });

  it('handles 350KB streaming setText and live folded preview without drawing the whole text while preserving exact finalized and expanded output', () => {
    const multiLineChunk = '检查节点布局与平仄韵脚 CJK 👨‍👩‍👧‍👦 alpha_beta_gamma_0123456789\n';
    const baseMultiLine = multiLineChunk.repeat(Math.ceil(350_000 / multiLineChunk.length));
    const noNewlineChunk = '单段极长无换行思考文本宽度判定测试 alpha_beta_gamma_delta_0123456789 ';
    const baseNoNewline = noNewlineChunk.repeat(Math.ceil(350_000 / noNewlineChunk.length));

    const groupedFolded = new ThinkingComponent(baseMultiLine, true, 'live');
    const singleLineFolded = new ThinkingComponent(baseNoNewline, true, 'live');

    const started = performance.now();
    for (let step = 0; step < 20; step++) {
      groupedFolded.setText(`${baseMultiLine}tail line A ${String(step)}\ntail line B ${String(step)}\n\n`);
      singleLineFolded.setText(`${baseNoNewline}suffix_${String(step)}`);
      expect(groupedFolded.hasHiddenContent()).toBe(true);
      expect(singleLineFolded.hasHiddenContent()).toBe(true);
      groupedFolded.render(80);
    }
    const liveLines = groupedFolded.render(80).map((line) => strip(line).trimEnd());
    const streamed = performance.now() - started;

    expect(liveLines).toEqual([
      '',
      '● Thinking',
      '  tail line A 19',
      '  tail line B 19',
    ]);

    groupedFolded.finalize({ known: true, ms: 4_000 });
    const finalizedOut = strip(groupedFolded.render(80).join('\n'));
    expect(finalizedOut).toContain('检查节点布局与平仄韵脚');
    expect(finalizedOut).toMatch(/… \(\d+ more lines, ctrl\+o to expand\)/);

    groupedFolded.setExpanded(true);
    groupedFolded.invalidate();
    const expanding = performance.now();
    const expandedLines = groupedFolded.render(80);
    const wholeText = performance.now() - expanding;
    const expandedOut = strip(expandedLines.join('\n'));
    expect(expandedOut).toContain('检查节点布局与平仄韵脚');
    expect(expandedOut).toContain('tail line B 19');
    // Compared with drawing the whole text once on the same machine: a fixed number of milliseconds fails on a busy one.
    expect(streamed, '40 updates of the live preview').toBeLessThan(wholeText * 4);
  });
});
