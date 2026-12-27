import type { Component, Terminal } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import * as cliHighlight from 'cli-highlight';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import { ApprovalPreviewViewer } from '#/tui/components/dialogs/approval-preview';
import { clearHighlightCache } from '#/tui/components/media/code-highlight';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { BtwPanelComponent } from '#/tui/components/panes/btw-panel';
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
});
