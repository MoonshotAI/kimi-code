import type { Component, Terminal } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import * as cliHighlight from 'cli-highlight';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import { ApprovalPreviewViewer } from '#/tui/components/dialogs/approval-preview';
import { clearHighlightCache } from '#/tui/components/media/code-highlight';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import {
  TranscriptGroupComponent,
  TranscriptRowComponent,
} from '#/tui/components/messages/transcript-group';
import { BtwPanelComponent } from '#/tui/components/panes/btw-panel';
import { setLocale } from '#/tui/i18n';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { currentTheme } from '#/tui/theme/theme';

vi.mock('cli-highlight', async () => {
  const actual = await vi.importActual<typeof import('cli-highlight')>('cli-highlight');
  return {
    ...actual,
    highlight: vi.fn(actual.highlight),
  };
});

function fakeTerminal(rows = 24, columns = 100): Terminal {
  return {
    start: () => {},
    stop: () => {},
    drainInput: () => Promise.resolve(),
    write: () => {},
    get columns() {
      return columns;
    },
    get rows() {
      return rows;
    },
    get kittyProtocolActive() {
      return false;
    },
    moveBy: () => {},
    hideCursor: () => {},
    showCursor: () => {},
    clearLine: () => {},
    clearFromCursor: () => {},
    clearScreen: () => {},
    setTitle: () => {},
    setProgress: () => {},
    setProgramStatus: () => {},
  };
}

function makeTsFile(lines: number): string {
  return Array.from(
    { length: lines },
    (_, i) => `export const value_${String(i)} = ${String(i)};`,
  ).join('\n');
}

describe('TUI syntax highlighting callsites', () => {
  beforeEach(() => {
    clearHighlightCache();
    vi.mocked(cliHighlight.highlight).mockClear();
  });

  it('skips highlighting during Write argument streaming and highlights finalized Write once across lifecycle updates', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    const fullCode = makeTsFile(30);
    const partialCode = makeTsFile(15);

    const streaming = new ToolCallComponent(
      {
        id: 'call_write_stream_perf',
        name: 'Write',
        args: {},
        streamingArguments: `{"file_path":"src/demo.ts","content":"${partialCode.replaceAll('\n', '\\n')}`,
      },
      undefined,
    );
    streaming.render(100);
    expect(highlightSpy).not.toHaveBeenCalled();

    streaming.updateToolCall({
      id: 'call_write_stream_perf',
      name: 'Write',
      args: { file_path: 'src/demo.ts', content: fullCode },
    });
    expect(highlightSpy).toHaveBeenCalledTimes(1);
    expect(streaming.hasHiddenContent()).toBe(true);
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    streaming.setResult(
      { tool_call_id: 'call_write_stream_perf', output: 'Wrote src/demo.ts', is_error: false },
      { known: true, ms: 5 },
    );
    streaming.setExpanded(true);
    streaming.render(100);
    streaming.setExpanded(false);
    streaming.render(100);
    streaming.invalidate();
    streaming.render(100);
    expect(highlightSpy).toHaveBeenCalledTimes(1);
  });

  it('reuses cached highlights across ApprovalPanelComponent rerenders and arrow navigation', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    const panel = new ApprovalPanelComponent(
      {
        data: {
          id: 'approval_file',
          tool_call_id: 'tool_write',
          tool_name: 'Write',
          action: 'write file',
          description: 'Write src/demo.ts',
          display: [{ type: 'file_content', path: 'src/demo.ts', content: makeTsFile(40) }],
          choices: [
            { label: 'Approve once', response: 'approved' },
            { label: 'Reject', response: 'rejected' },
          ],
        },
      },
      () => {},
    );
    panel.focused = true;

    panel.render(100);
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    panel.handleInput('\u001B[B');
    panel.render(100);
    panel.handleInput('\u001B[A');
    panel.render(100);
    expect(highlightSpy).toHaveBeenCalledTimes(1);
  });

  it('avoids re-highlighting on ApprovalPreviewViewer scroll and rebuilds after a theme switch', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    const previousPalette = currentTheme.palette;
    const previousLevel = chalk.level;
    try {
      chalk.level = 3;
      currentTheme.setPalette(darkColors);
      const viewer = new ApprovalPreviewViewer(
        {
          block: { type: 'file_content', path: 'src/demo.ts', content: makeTsFile(60) },
          onClose: () => {},
        },
        fakeTerminal(20, 100),
      );
      const darkRender = viewer.render(100);
      expect(highlightSpy).toHaveBeenCalledTimes(1);

      viewer.handleInput('j');
      viewer.render(100);
      viewer.handleInput('\u001B[6~');
      viewer.render(100);
      viewer.handleInput('G');
      viewer.render(100);
      viewer.handleInput('g');
      viewer.render(100);
      expect(highlightSpy).toHaveBeenCalledTimes(1);

      currentTheme.setPalette(lightColors);
      viewer.invalidate();
      const lightRender = viewer.render(100);
      expect(lightRender[0]).not.toBe(darkRender[0]);
      expect(highlightSpy).toHaveBeenCalledTimes(2);
    } finally {
      currentTheme.setPalette(previousPalette);
      chalk.level = previousLevel;
    }
  });

  it('skips syntax highlighting while /btw streams and reuses completed turn highlights on follow-up turns and resizes', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    const panel = new BtwPanelComponent({
      markdownTheme: createMarkdownTheme(),
      canUseScrollKeys: () => true,
      onPrompt: () => {},
      terminalRows: () => 40,
    });

    panel.submit('First question');
    panel.appendAnswer('```ts\nconst a = 1;\n');
    panel.render(100);
    panel.appendAnswer('const b = 2;\n```');
    panel.render(100);
    expect(highlightSpy).not.toHaveBeenCalled();

    panel.markDone();
    panel.render(100);
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    panel.submit('Second question');
    panel.appendAnswer('```ts\nconst c = 3;\n```');
    panel.render(100);
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    panel.markDone();
    panel.render(100);
    expect(highlightSpy).toHaveBeenCalledTimes(2);

    panel.render(80);
    panel.render(120);
    expect(highlightSpy).toHaveBeenCalledTimes(2);
  });

  it('invalidates each child in TranscriptContainer once per invalidate call', () => {
    const container = new TranscriptContainer(2, 2, {
      requestRender: () => {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
    });
    let invalidations = 0;
    const child: Component = {
      render: () => ['line'],
      invalidate: () => {
        invalidations += 1;
      },
    };
    container.addChild(child);
    container.render(80);

    container.invalidate();
    expect(invalidations).toBe(1);
  });

  it('normalizes CRLF and bare CR in Write streaming previews and keeps bare-CR Write fold checks consistent', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    const crlfLines = Array.from({ length: 15 }, (_, i) => `const line${String(i + 1)} = ${String(i + 1)};`);
    const escapedCrlf = crlfLines.join('\\r\\n') + '\\r\\n';
    const streaming = new ToolCallComponent(
      {
        id: 'call_write_stream_crlf',
        name: 'Write',
        args: {},
        streamingArguments: `{"file_path":"src/win.ts","content":"${escapedCrlf}`,
      },
      undefined,
    );
    const streamOut = streaming.render(100);
    expect(streamOut.every((line) => !line.includes('\r'))).toBe(true);
    expect(highlightSpy).not.toHaveBeenCalled();

    const twelveBareCr = Array.from({ length: 12 }, (_, i) => `row_${String(i + 1)}`).join('\r');
    for (const filePath of ['src/bare-cr.ts', 'notes.txt']) {
      const wrapped = new ToolCallComponent(
        {
          id: `call_bare_cr_${filePath}`,
          name: 'Write',
          args: { file_path: filePath, content: twelveBareCr },
        },
        undefined,
      );
      const rendered = wrapped.render(100);
      expect(rendered.every((line) => !line.includes('\r'))).toBe(true);
      expect(rendered.join('\n')).toContain('ctrl+o to expand');
      expect(wrapped.hasHiddenContent()).toBe(true);
    }

    const elevenBareCr = Array.from({ length: 11 }, (_, i) => `row_${String(i + 1)}`).join('\r');
    const fits = new ToolCallComponent(
      {
        id: 'call_bare_cr_fits',
        name: 'Write',
        args: { file_path: 'src/bare-cr.ts', content: elevenBareCr },
      },
      undefined,
    );
    expect(fits.render(100).join('\n')).not.toContain('ctrl+o to expand');
    expect(fits.hasHiddenContent()).toBe(false);
  });

  it('strips carriage returns while /btw streams CRLF code blocks', () => {
    const panel = new BtwPanelComponent({
      markdownTheme: createMarkdownTheme(),
      canUseScrollKeys: () => true,
      onPrompt: () => {},
      terminalRows: () => 40,
    });
    panel.submit('Show CRLF');
    panel.appendAnswer('```ts\r\nconst a = 1;\r\nconst b = 2;\r\n```');
    const lines = panel.render(100);
    expect(lines.every((line) => !line.includes('\r'))).toBe(true);
  });

  it('invalidates group, row, pending, transparent, and single TranscriptContainer children once each', () => {
    const container = new TranscriptContainer(2, 2, {
      requestRender: () => {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
    });
    container.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'balanced',
      thinking: 'grouped',
    });

    const thinking = new ThinkingComponent('Plan steps', true, 'finalized');
    const readTool = new ToolCallComponent(
      { id: 'tc_read', name: 'Read', args: { path: '/work/a.ts' } },
      { tool_call_id: 'tc_read', output: 'ok', is_error: false },
    );
    const pendingBash = new ToolCallComponent(
      {
        id: 'tc_pending_bash',
        name: 'Bash',
        args: {},
        streamingArguments: '{"command":"npm',
      },
      undefined,
    );
    const transparentMsg = new AssistantMessageComponent();
    const editRow = new ToolCallComponent(
      { id: 'tc_edit', name: 'Edit', args: { path: '/work/a.ts', old_string: 'a', new_string: 'b' } },
      { tool_call_id: 'tc_edit', output: 'ok', is_error: false },
    );
    const visibleMsg = new AssistantMessageComponent();
    visibleMsg.updateContent('Final answer');

    container.addChild(thinking);
    container.addChild(readTool);
    container.addChild(pendingBash);
    container.addChild(transparentMsg);
    container.addChild(editRow);
    container.addChild(visibleMsg);
    container.render(80);
    const projected = container.getRenderedLayout()?.children.map((entry) => entry.component) ?? [];
    expect(projected.some((entry) => entry instanceof TranscriptGroupComponent)).toBe(true);
    expect(projected.some((entry) => entry instanceof TranscriptRowComponent)).toBe(true);
    expect(projected).toContain(visibleMsg);
    expect(projected).not.toContain(pendingBash);
    expect(projected).not.toContain(transparentMsg);

    const spies = [
      vi.spyOn(thinking, 'invalidate'),
      vi.spyOn(readTool, 'invalidate'),
      vi.spyOn(pendingBash, 'invalidate'),
      vi.spyOn(transparentMsg, 'invalidate'),
      vi.spyOn(editRow, 'invalidate'),
      vi.spyOn(visibleMsg, 'invalidate'),
    ];

    container.invalidate();

    for (const spy of spies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it('rebuilds ApprovalPreviewViewer diff separators when locale changes before invalidate', () => {
    const unchanged = Array.from({ length: 12 }, (_, i) => `same_${String(i)}`);
    const oldText = ['before_a', ...unchanged, 'before_b'].join('\n');
    const newText = ['after_a', ...unchanged, 'after_b'].join('\n');
    try {
      setLocale('en');
      const viewer = new ApprovalPreviewViewer(
        {
          block: { type: 'diff', path: 'src/demo.ts', old_text: oldText, new_text: newText },
          onClose: () => {},
        },
        fakeTerminal(24, 100),
      );
      expect(viewer.render(100).join('\n')).toContain('unchanged lines');

      setLocale('zh');
      viewer.invalidate();
      expect(viewer.render(100).join('\n')).toContain('行未改动');
    } finally {
      setLocale('en');
    }
  });
});
