import { renderComponentLines, resetCapabilitiesCache, setCapabilities, Text, visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { flattenTranscriptRow } from '#/tui/components/messages/transcript-row-layout';
import { TruncatedHeaderLine } from '#/tui/components/messages/truncated-header-line';
import { NOTIFY_USER_MARK, STATUS_BULLET } from '#/tui/constant/symbols';
import { darkColors } from '#/tui/theme/colors';
import { setRenderCacheEnabled } from '#/tui/utils/render-cache';

import { captureProcessWrite } from '../../../helpers/process';

const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);

function strip(text: string): string {
  return text
    .replaceAll(/\u001B\[[0-9;]*m/g, '')
    .replaceAll(new RegExp(`${ESC}\\]8;;[^${BEL}]*${BEL}`, 'g'), '');
}

function stubTui(rows: number, mode: TUI['mode'] = 'regular'): TUI {
  return {
    mode,
    terminal: { rows },
    requestRender: () => {},
  } as unknown as TUI;
}

describe('ToolCallComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
    setExperimentalFeatures([]);
  });

  it('uses the shared non-emoji tool status bullet', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_read_marker',
        name: 'Read',
        args: { path: 'foo.ts' },
      },
      {
        tool_call_id: 'call_read_marker',
        output: 'content',
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain(`${STATUS_BULLET}Used Read`);
    expect(out).not.toContain(`\u23FA Used Read`);
    expect(out).not.toContain(`${String.fromCodePoint(0x23fa, 0xfe0e)} Used Read`);
  });

  describe('detach hint for long-running foreground Bash/Agent', () => {
    it('shows the Ctrl+B hint after 10s for a running Bash call', () => {
      vi.useFakeTimers();
      const component = new ToolCallComponent(
        { id: 'call_bash_long', name: 'Bash', args: { command: 'sleep 30' } },
        undefined,
        stubTui(30),
      );

      expect(strip(component.render(100).join('\n'))).not.toContain(
        'Press Ctrl+B to run in background',
      );

      vi.advanceTimersByTime(10_000);
      expect(strip(component.render(100).join('\n'))).toContain(
        'Press Ctrl+B to run in background',
      );

      component.dispose();
    });

    it('shows the hint immediately for a running Agent call', () => {
      vi.useFakeTimers();
      const component = new ToolCallComponent(
        { id: 'call_agent_long', name: 'Agent', args: { description: 'explore' } },
        undefined,
        stubTui(30),
      );

      expect(strip(component.render(100).join('\n'))).toContain(
        'Press Ctrl+B to run in background',
      );

      component.dispose();
    });

    it('does not show the hint for non-detachable tools', () => {
      vi.useFakeTimers();
      const component = new ToolCallComponent(
        { id: 'call_read_long', name: 'Read', args: { path: 'foo.ts' } },
        undefined,
        stubTui(30),
      );

      vi.advanceTimersByTime(15_000);
      expect(strip(component.render(100).join('\n'))).not.toContain(
        'Press Ctrl+B to run in background',
      );

      component.dispose();
    });

    it('does not show the hint when the result lands before 10s', () => {
      vi.useFakeTimers();
      const component = new ToolCallComponent(
        { id: 'call_bash_short', name: 'Bash', args: { command: 'echo hi' } },
        undefined,
        stubTui(30),
      );

      vi.advanceTimersByTime(5_000);
      component.setResult({ tool_call_id: 'call_bash_short', output: 'hi', is_error: false }, { known: false });
      vi.advanceTimersByTime(10_000);

      expect(strip(component.render(100).join('\n'))).not.toContain(
        'Press Ctrl+B to run in background',
      );

      component.dispose();
    });
  });

  it('keeps collapsed tool-call lines within very narrow widths', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_narrow_read',
        name: 'Read',
        args: { path: 'very/long/path/to/foo.ts' },
      },
      {
        tool_call_id: 'call_narrow_read',
        output: 'content',
        is_error: false,
      },
    );

    for (const width of [1, 2, 4, 10, 39]) {
      for (const line of component.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it('refreshes structured progress exclusions across width changes', () => {
    const component = new ToolCallComponent(
      { id: 'call_narrow_progress', name: 'Read', args: { path: 'x' } },
      undefined,
    );
    component.appendProgress('abcd');
    try {
      const exclusions = (width: number, text: string) => renderComponentLines(component, width)
        .find((line) => line.text.includes(text))?.selectionExclusions;
      expect(exclusions(4, 'ab')).toEqual([{ start: 0, end: 1 }]);
      expect(exclusions(20, 'abcd')).toEqual([{ start: 0, end: 2 }]);
      expect(exclusions(4, 'ab')).toEqual([{ start: 0, end: 1 }]);
      const cached = renderComponentLines(component, 4);
      expect(renderComponentLines(component, 4)).toBe(cached);
      expect(component.render(4)).toEqual(cached.map((line) => line.text));
    } finally {
      component.dispose();
    }
  });

  it('preserves ToolOutputMarkdown soft-wrap metadata while dimming', () => {
    setExperimentalFeatures([{ id: 'notify_user', enabled: true }]);
    const component = new ToolCallComponent(
      {
        id: 'call_notify_soft_wrap',
        name: 'NotifyUser',
        args: { title: 'Update', message: `START${'x'.repeat(40)}END` },
      },
      {
        tool_call_id: 'call_notify_soft_wrap',
        output: 'Update shown to the user.',
        is_error: false,
      },
    );
    component.setExpanded(true);
    try {
      const lines = renderComponentLines(component, 20).filter((line) =>
        line.text.includes('START') || line.text.includes('END')
      );
      expect(lines).toHaveLength(2);
      expect(lines[0]?.softWrap?.[0]?.logicalLineId).toBe(lines[1]?.softWrap?.[0]?.logicalLineId);
      expect(lines[1]?.softWrap?.[0]?.continuation).toBeDefined();
    } finally {
      component.dispose();
    }
  });

  describe('transcript row regions', () => {
    it('separates the status marker and raw tool output from content', () => {
      const component = new ToolCallComponent(
        { id: 'call_region_read', name: 'Read', args: { path: 'foo.ts' } },
        {
          tool_call_id: 'call_region_read',
          output: 'first\nsecond',
          is_error: false,
        },
      );
      component.setExpanded(true);

      const parts = component.renderTranscriptRow(40);
      const headerIndex = parts.contentLines.findIndex((line) => line.text.includes('Used Read'));
      const outputIndex = parts.contentLines.findIndex((line) => line.text.includes('first'));
      expect(strip(parts.gutterLines[headerIndex]?.text ?? '')).toBe(STATUS_BULLET);
      expect(strip(parts.contentLines[headerIndex]?.text ?? '')).toContain('Used Read');
      expect(strip(parts.contentLines[headerIndex]?.text ?? '')).not.toContain(STATUS_BULLET);
      expect(parts.gutterWidths?.[outputIndex]).toBe(4);
      expect(strip(parts.contentLines[outputIndex]?.text ?? '').trimEnd()).toBe('first');
      expect(strip(parts.contentLines[outputIndex + 1]?.text ?? '').trimEnd()).toBe('second');

      const flattened = flattenTranscriptRow(parts, 40);
      expect(flattened[outputIndex]?.selectionRegion).toEqual({
        content: parts.contentLines[outputIndex],
        column: 4,
        width: 36,
      });
      expect(flattened[headerIndex]?.text.startsWith(component.statusMarker())).toBe(true);
      expect(flattened.map((line) => strip(line.text))).toEqual(component.render(40).map(strip));

      const detail = component.renderTranscriptRowDetail(40).map((line) => strip(line.text).trimEnd());
      expect(detail).toEqual(['first', 'second']);
      expect(component.renderRowDetail(40).map((line) => strip(line.text).trimEnd())).toEqual([
        '    first',
        '    second',
      ]);
      component.dispose();
    });

    it('restores the child render width while caching detail by its content width', () => {
      const component = new ToolCallComponent(
        { id: 'call_region_detail_width', name: 'Bash', args: { command: 'printf output' } },
        {
          tool_call_id: 'call_region_detail_width',
          output: 'first\nsecond',
          is_error: false,
        },
      );
      component.setExpanded(true);

      const detail = component.renderTranscriptRowDetail(38);
      expect(component.renderTranscriptRowDetail(38)).toBe(detail);
      expect(detail.map((line) => strip(line.text))).toEqual(
        component.renderRowDetail(40).map((line) => strip(line.text).slice(2)),
      );
      expect(detail.map((line) => visibleWidth(line.text))).toEqual([38, 38]);

      expect(component.renderTranscriptRowDetail(40)).not.toBe(detail);
      const restored = component.renderTranscriptRowDetail(38);
      expect(restored.map((line) => line.text)).toEqual(detail.map((line) => line.text));
      expect(component.renderTranscriptRowDetail(38)).toBe(restored);
      component.dispose();
    });

    it('preserves trailing terminal sequences when removing detail gutters', () => {
      const previousLevel = chalk.level;
      chalk.level = 3;
      try {
        const component = new ToolCallComponent(
          {
            id: 'call_region_detail_ansi',
            name: 'Edit',
            args: { path: 'a.ts', old_string: 'one', new_string: 'two' },
          },
          {
            tool_call_id: 'call_region_detail_ansi',
            output: 'first\nsecond\nthird\nfourth',
            is_error: false,
          },
        );
        component.setExpanded(true);

        const detail = component.renderTranscriptRowDetail(78);
        const legacy = component.renderRowDetail(80);
        expect(detail.at(-1)?.text).toBe(legacy.at(-1)?.text.slice(2));
        expect(detail.at(-1)?.text.endsWith('\u001B[22m')).toBe(true);
        component.dispose();
      } finally {
        chalk.level = previousLevel;
      }
    });

    it('keeps soft-wrap identity in content and points regions at the wrapped text', () => {
      const output = `START${'x'.repeat(60)}END`;
      const component = new ToolCallComponent(
        { id: 'call_region_wrap', name: 'TaskOutput', args: {} },
        { tool_call_id: 'call_region_wrap', output, is_error: false },
      );
      component.setExpanded(true);

      const parts = component.renderTranscriptRow(20);
      const wrapped = parts.contentLines.filter((line) =>
        line.text.includes('START') || line.text.includes('END')
      );
      expect(wrapped.length).toBeGreaterThan(1);
      expect(wrapped.every((line) => !strip(line.text).startsWith('  '))).toBe(true);
      expect(wrapped[0]?.softWrap?.[0]?.logicalLineId).toBe(wrapped.at(-1)?.softWrap?.[0]?.logicalLineId);
      expect(wrapped.at(-1)?.softWrap?.[0]?.continuation).toBeDefined();

      const flattened = flattenTranscriptRow(parts, 20);
      const outputIndex = parts.contentLines.findIndex((line) => line.text.includes('START'));
      expect(flattened[outputIndex]?.selectionRegion).toEqual({
        content: parts.contentLines[outputIndex],
        column: 2,
        width: 18,
      });
      expect(flattened[outputIndex]?.softWrap?.[0]?.start).toBe(2);
      component.dispose();
    });

    it('reuses stable rows and refreshes them after result, expansion, and invalidation', () => {
      const call = { id: 'call_region_cache', name: 'Read', args: { path: 'foo.ts' } };
      const component = new ToolCallComponent(call, undefined);
      const pending = component.renderTranscriptRow(40);
      expect(component.renderTranscriptRow(40)).toBe(pending);

      component.setResult(
        { tool_call_id: call.id, output: 'first\nsecond', is_error: false },
        { known: false },
      );
      const collapsed = component.renderTranscriptRow(40);
      expect(collapsed).not.toBe(pending);
      expect(collapsed.contentLines.map((line) => strip(line.text))).not.toContain('first');

      component.setExpanded(true);
      const expanded = component.renderTranscriptRow(40);
      expect(expanded).not.toBe(collapsed);
      expect(expanded.contentLines.map((line) => strip(line.text).trimEnd())).toContain('second');

      component.invalidate();
      const invalidated = component.renderTranscriptRow(40);
      expect(invalidated).not.toBe(expanded);
      expect(invalidated.contentLines.map((line) => strip(line.text).trimEnd())).toContain('second');
      component.dispose();
    });
  });

  it('keeps collapsed tool results short and expands on demand', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_shell',
        name: 'Bash',
        args: { command: 'printf output' },
      },
      {
        tool_call_id: 'call_shell',
        output: ['line1', 'line2', 'line3', 'line4', 'line5'].join('\n'),
        is_error: false,
      },
    );

    const collapsedLines = component.render(100).map(strip).filter((line) => line.trim().length > 0);
    expect(collapsedLines).toHaveLength(2);
    expect(collapsedLines[0]).toContain('Ran a command');
    expect(collapsedLines[0]).toContain('$ printf output');
    expect(collapsedLines[0]).toContain('· 4 more lines');
    expect(collapsedLines[1]).toBe('  … line5');

    component.setExpanded(true);

    const expanded = strip(component.render(100).join('\n'));
    expect(expanded).toContain('line1');
    expect(expanded).toContain('line4');
    expect(expanded).toContain('line5');
    expect(expanded).not.toContain('ctrl+o to expand');
  });

  it('keeps a failing command\'s output visible while collapsed', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_shell_err',
        name: 'Bash',
        args: { command: 'false' },
      },
      {
        tool_call_id: 'call_shell_err',
        output: ['err1', 'err2', 'err3', 'err4', 'err5'].join('\n'),
        is_error: true,
      },
    );

    const collapsed = strip(component.render(100).join('\n'));
    expect(collapsed).toContain('err1');
    expect(collapsed).toContain('err3');
    expect(collapsed).not.toContain('err4');
    expect(collapsed).toContain('… (2 more lines, ctrl+o to expand)');
  });

  it('keeps a failing command fully visible when only one row would hide', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_shell_err_edge',
        name: 'Bash',
        args: { command: 'false' },
      },
      {
        tool_call_id: 'call_shell_err_edge',
        output: ['err1', 'err2', 'err3', 'err4'].join('\n'),
        is_error: true,
      },
    );

    const collapsed = strip(component.render(100).join('\n'));
    expect(collapsed).toContain('err1');
    expect(collapsed).toContain('err4');
    expect(collapsed).not.toContain('more lines');
    expect(component.hasHiddenContent()).toBe(false);
  });

  it('advertises ctrl+o for a failing command once folding saves a row', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_shell_err_fold',
        name: 'Bash',
        args: { command: 'false' },
      },
      {
        tool_call_id: 'call_shell_err_fold',
        output: ['err1', 'err2', 'err3', 'err4', 'err5'].join('\n'),
        is_error: true,
      },
    );

    component.render(100);
    expect(component.hasHiddenContent()).toBe(true);
  });

  it('counts error rows like the preview does, interior blanks included', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_shell_err_blank',
        name: 'Bash',
        args: { command: 'false' },
      },
      {
        tool_call_id: 'call_shell_err_blank',
        output: 'a\n\nb\nc\nd',
        is_error: true,
      },
    );

    component.render(100);
    expect(component.hasHiddenContent()).toBe(true);
  });

  it('does not count control-only rows the preview strips from Bash errors', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_shell_err_ansi',
        name: 'Bash',
        args: { command: 'false' },
      },
      {
        tool_call_id: 'call_shell_err_ansi',
        output: 'a\nb\nc\nd\n\u001B[0m',
        is_error: true,
      },
    );

    component.render(100);
    expect(component.hasHiddenContent()).toBe(false);
  });

  it('renders live Bash output while the command is running', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_shell_live',
        name: 'Bash',
        args: { command: 'printf output' },
      },
      undefined,
    );

    component.appendLiveOutput('line1\n');
    component.appendLiveOutput('line2\n');

    const rows = component.render(100).map(strip).filter((line) => line.trim().length > 0);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('Running a command');
    expect(rows[0]).toContain('$ printf output');
    expect(rows[1]).toBe('  … line2');

    component.setExpanded(true);
    const expanded = strip(component.render(100).join('\n'));
    expect(expanded).toContain('line1');
    expect(expanded).toContain('line2');
  });

  it('clears live Bash output when the final result arrives', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_shell_live_done',
        name: 'Bash',
        args: { command: 'printf output' },
      },
      undefined,
    );

    component.appendLiveOutput('streamed-only\n');
    component.setResult({
      tool_call_id: 'call_shell_live_done',
      output: 'final-only\n',
      is_error: false,
    }, { known: false });
    component.setExpanded(true);

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Ran a command');
    expect(out).toContain('final-only');
    expect(out).not.toContain('streamed-only');
  });

  describe('Bash command preview', () => {
    const longCommand = Array.from({ length: 15 }, (_, i) => `echo step${String(i + 1)}`).join(
      '\n',
    );

    it('keeps a running multi-line command to its first line until expanded', () => {
      const component = new ToolCallComponent(
        { id: 'call_bash_running', name: 'Bash', args: { command: longCommand } },
        undefined,
      );

      const collapsed = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(collapsed).toHaveLength(1);
      expect(collapsed[0]).toContain('Running a command');
      expect(collapsed[0]).toContain('$ echo step1…');
      expect(collapsed[0]).not.toContain('echo step2');

      component.setExpanded(true);

      const expanded = strip(component.render(100).join('\n'));
      expect(expanded).toContain('echo step11');
      expect(expanded).toContain('echo step15');
    });

    it('settles on header plus outcome row after the result lands and shows everything once expanded', () => {
      const component = new ToolCallComponent(
        { id: 'call_bash_done', name: 'Bash', args: { command: longCommand } },
        undefined,
      );

      component.setResult({
        tool_call_id: 'call_bash_done',
        output: 'step a\nstep b\nstep c\ndone',
        is_error: false,
      }, { known: false });

      const collapsed = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(collapsed).toHaveLength(2);
      expect(collapsed[0]).toContain('Ran a command');
      expect(collapsed[0]).toContain('$ echo step1…');
      expect(collapsed[0]).toContain('· 3 more lines');
      expect(collapsed[1]).toBe('  … done');

      component.setExpanded(true);
      const expanded = strip(component.render(100).join('\n'));
      expect(expanded).toContain('echo step11');
      expect(expanded).toContain('echo step15');
      expect(expanded).toContain('done');
      expect(expanded.match(/\$ echo step1(?!…)/g)).toHaveLength(1);
    });

    it('carries the command in the header when the command produces no output', () => {
      const component = new ToolCallComponent(
        { id: 'call_bash_empty', name: 'Bash', args: { command: 'mkdir -p a/b/c\necho done' } },
        { tool_call_id: 'call_bash_empty', output: '', is_error: false },
      );

      const collapsed = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(collapsed).toHaveLength(1);
      expect(collapsed[0]).toContain('Ran a command');
      expect(collapsed[0]).toContain('$ mkdir -p a/b/c…');

      component.setExpanded(true);
      const expanded = strip(component.render(100).join('\n'));
      expect(expanded).toContain('echo done');
    });
  });

  describe('NotifyUser card', () => {
    beforeEach(() => {
      setExperimentalFeatures([{ id: 'notify_user', enabled: true }]);
    });
    const message = 'Login module is clean.\n\nThe bug must be in **session expiry**.';

    it('collapses to the Update badge and title, then expands to the full message', () => {
      const component = new ToolCallComponent(
        { id: 'call_notify', name: 'NotifyUser', args: { message } },
        { tool_call_id: 'call_notify', output: 'Update shown to the user.', is_error: false },
      );

      const collapsed = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(collapsed).toHaveLength(1);
      expect(collapsed[0]).toBe(`${NOTIFY_USER_MARK} Login module is clean.`);
      expect(collapsed[0]).not.toContain('Sent you an update');
      expect(collapsed[0]).not.toContain('session expiry');
      expect(collapsed[0]).not.toContain('Update shown');
      expect(component.hasHiddenContent()).toBe(true);

      component.setExpanded(true);
      const expanded = strip(component.render(100).join('\n'));
      expect(expanded).toContain(`${NOTIFY_USER_MARK} Login module is clean.`);
      expect(expanded).toContain('  The bug must be in session expiry.');
      expect(expanded).not.toContain('Update shown');
      expect(component.hasHiddenContent()).toBe(true);
    });

    it('renders the Update badge with a primary background and white text in regular mode', () => {
      const component = new ToolCallComponent(
        { id: 'call_notify_brand', name: 'NotifyUser', args: { message } },
        { tool_call_id: 'call_notify_brand', output: 'Update shown to the user.', is_error: false },
        stubTui(24, 'regular'),
      );

      const output = component.render(100).join('\n');
      const expectedMark = chalk.bgHex(darkColors.primary)(chalk.hex('#FFFFFF')(NOTIFY_USER_MARK));
      expect(output).toContain(expectedMark);
    });

    it('replaces the Update badge with a primary bullet in fullscreen mode across collapsed and expanded states', () => {
      const title = 'x'.repeat(114);
      const component = new ToolCallComponent(
        { id: 'call_notify_fullscreen', name: 'NotifyUser', args: { title, message } },
        {
          tool_call_id: 'call_notify_fullscreen',
          output: 'Update shown to the user.',
          is_error: false,
        },
        stubTui(24, 'fullscreen'),
      );

      const collapsedRaw = component.render(100).join('\n');
      expect(collapsedRaw).toContain(chalk.hex(darkColors.primary)(STATUS_BULLET));
      expect(collapsedRaw).not.toContain(NOTIFY_USER_MARK);

      const collapsed = component.render(60).map(strip).filter((line) => line.trim().length > 0);
      expect(collapsed).toHaveLength(1);
      expect(collapsed[0]?.startsWith(STATUS_BULLET)).toBe(true);
      expect(collapsed[0]).toContain('…');
      expect(visibleWidth(collapsed[0]!)).toBeLessThanOrEqual(60);

      component.setExpanded(true);
      const expandedRaw = component.render(60).join('\n');
      expect(expandedRaw).toContain(chalk.hex(darkColors.primary)(STATUS_BULLET));
      expect(expandedRaw).not.toContain(NOTIFY_USER_MARK);

      const rows = component.render(60).map(strip).filter((line) => line.trim().length > 0);
      expect(rows[0]).toBe(`${STATUS_BULLET}${'x'.repeat(58)}`);
      expect(rows[1]).toBe(`  ${'x'.repeat(56)}`);
      expect(rows[2]).toBe('  Login module is clean.');
      expect(rows.at(-1)).toBe('  The bug must be in session expiry.');
      for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(60);
    });

    it('uses the title as the header and keeps the message behind ctrl+o', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_notify_titled',
          name: 'NotifyUser',
          args: { title: 'Root cause found', message },
        },
        { tool_call_id: 'call_notify_titled', output: 'Update shown to the user.', is_error: false },
      );

      const collapsed = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(collapsed).toHaveLength(1);
      expect(collapsed[0]).toBe(`${NOTIFY_USER_MARK} Root cause found`);
      expect(collapsed[0]).not.toContain('Sent you an update');
      expect(collapsed[0]).not.toContain('Login module is clean.');

      component.setExpanded(true);
      const expanded = strip(component.render(100).join('\n'));
      expect(expanded).toContain('Login module is clean.');
      expect(expanded).toContain('session expiry');
    });

    it('uses the first non-empty message line as a plain-text title fallback', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_notify_fallback',
          name: 'NotifyUser',
          args: { message: '\n- **Root cause found**\n\nDetails' },
        },
        {
          tool_call_id: 'call_notify_fallback',
          output: 'Update shown to the user.',
          is_error: false,
        },
      );

      const rows = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(rows).toEqual([`${NOTIFY_USER_MARK} Root cause found`]);
    });

    it('wraps an expanded title using each row\'s own available width', () => {
      const title = 'x'.repeat(114);
      const component = new ToolCallComponent(
        { id: 'call_notify_wrap', name: 'NotifyUser', args: { title, message: 'Body' } },
        {
          tool_call_id: 'call_notify_wrap',
          output: 'Update shown to the user.',
          is_error: false,
        },
      );

      const collapsed = component.render(60).map(strip).filter((line) => line.trim().length > 0);
      expect(collapsed).toHaveLength(1);
      expect(collapsed[0]).toContain('…');
      expect(visibleWidth(collapsed[0]!)).toBeLessThanOrEqual(60);

      component.setExpanded(true);
      const rows = component.render(60).map(strip).filter((line) => line.trim().length > 0);
      const titleRows = rows.filter((line) => line.includes('x'));
      expect(titleRows).toHaveLength(3);
      expect(titleRows[0]!.replace(`${NOTIFY_USER_MARK} `, '')).toHaveLength(51);
      expect(titleRows[1]).toBe(`  ${'x'.repeat(58)}`);
      expect(titleRows[2]).toBe(`  ${'x'.repeat(5)}`);
      expect(rows.at(-1)).toBe('  Body');
      for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(60);
    });

    it('aligns Chinese title continuations and the body with tool output', () => {
      const title = '找到登录状态在页面刷新后失效的根因，并确认 cookie 写回修复不会影响现有会话';
      const component = new ToolCallComponent(
        {
          id: 'call_notify_cjk',
          name: 'NotifyUser',
          args: { title, message: 'refreshSession() 写回 cookie。' },
        },
        {
          tool_call_id: 'call_notify_cjk',
          output: 'Update shown to the user.',
          is_error: false,
        },
      );
      component.setExpanded(true);

      const rows = component.render(60).map(strip).filter((line) => line.trim().length > 0);
      const titleStart = rows.findIndex((line) => line.includes('找到登录状态'));
      const bodyStart = rows.findIndex((line) => line.includes('refreshSession()'));
      expect(titleStart).toBeGreaterThanOrEqual(0);
      expect(bodyStart).toBeGreaterThan(titleStart + 1);
      for (const row of rows.slice(titleStart + 1, bodyStart + 1)) {
        expect(row.search(/\S/)).toBe(2);
      }
      expect(rows.join('').replaceAll(/\s/g, '')).toContain(title.replaceAll(/\s/g, ''));
      for (const width of [1, 2, 4, 10, 24, 48]) {
        for (const row of component.render(width)) {
          expect(visibleWidth(row)).toBeLessThanOrEqual(width);
        }
      }
    });

    it('renders the whole body in tool-output dim', () => {
      const previousLevel = chalk.level;
      chalk.level = 3;
      try {
        const component = new ToolCallComponent(
          {
            id: 'call_notify_color',
            name: 'NotifyUser',
            args: { title: 'Root cause found', message: '`refreshSession()` returns a new token.' },
          },
          {
            tool_call_id: 'call_notify_color',
            output: 'Update shown to the user.',
            is_error: false,
          },
        );

        component.setExpanded(true);
        const body = component
          .render(100)
          .find((line) => line.includes('refreshSession()'));
        expect(body).toBe(chalk.dim('  refreshSession() returns a new token.'));
      } finally {
        chalk.level = previousLevel;
      }
    });

    it('uses tool-output dim for the message while it streams', () => {
      const previousLevel = chalk.level;
      chalk.level = 3;
      try {
        const component = new ToolCallComponent(
          {
            id: 'call_notify_stream_color',
            name: 'NotifyUser',
            args: {},
            streamingArguments:
              '{"title":"Root cause found","message":"`refreshSession()` returns a new token.',
          },
          undefined,
        );
        component.setExpanded(true);

        const body = component
          .render(100)
          .find((line) => line.includes('refreshSession()'));
        expect(body).toBe(chalk.dim('  refreshSession() returns a new token.'));
      } finally {
        chalk.level = previousLevel;
      }
    });

    it.each([false, true])('preserves Markdown link targets while dimming, streaming: %s', (streaming) => {
      setCapabilities({ images: null, trueColor: true, hyperlinks: true });
      try {
        const component = new ToolCallComponent(
          streaming
            ? {
                id: 'call_notify_link_stream',
                name: 'NotifyUser',
                args: {},
                streamingArguments: '{"message":"[logs](https://example.test)"}',
              }
            : {
                id: 'call_notify_link',
                name: 'NotifyUser',
                args: { message: '[logs](https://example.test)' },
              },
          streaming
            ? undefined
            : {
                tool_call_id: 'call_notify_link',
                output: 'Update shown to the user.',
                is_error: false,
              },
        );
        component.setExpanded(true);

        const output = component.render(100).join('\n');
        expect(output).toContain(`${ESC}]8;;https://example.test${ESC}\\`);
        expect(output).toContain(`${ESC}]8;;${ESC}\\`);
      } finally {
        resetCapabilitiesCache();
      }
    });

    it('keeps a failed delivery on the existing error card', () => {
      const component = new ToolCallComponent(
        { id: 'call_notify_error', name: 'NotifyUser', args: { title: 'Failed', message } },
        { tool_call_id: 'call_notify_error', output: 'Delivery failed.', is_error: true },
      );

      const rendered = strip(component.render(100).join('\n'));
      expect(rendered).toContain('Could not send you an update');
      expect(rendered).toContain('Delivery failed.');
      expect(rendered).not.toContain(`${NOTIFY_USER_MARK} `);
    });

    it('streams the collapsed title and the expanded message before delivery', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_notify_transition',
          name: 'NotifyUser',
          args: {},
          streamingArguments: '{"title":"Root c',
        },
        undefined,
      );
      let rows = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(rows).toEqual([`${NOTIFY_USER_MARK} Root c`]);
      expect(component.hasHiddenContent()).toBe(false);

      component.updateToolCall({
        id: 'call_notify_transition',
        name: 'NotifyUser',
        args: { title: 'Root cause' },
        streamingArguments: '{"title":"Root cause","message":"Login module is cl',
      });
      rows = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(rows).toEqual([`${NOTIFY_USER_MARK} Root cause`]);
      expect(component.hasHiddenContent()).toBe(true);

      component.setExpanded(true);
      rows = component
        .render(100)
        .map(strip)
        .filter((line) => line.trim().length > 0)
        .map((line) => line.trimEnd());
      expect(rows).toEqual([`${NOTIFY_USER_MARK} Root cause`, '  Login module is cl']);
      expect(rows.join('\n')).not.toContain('sending');
      component.setExpanded(false);

      component.updateToolCall({
        id: 'call_notify_transition',
        name: 'NotifyUser',
        args: { title: 'Root cause', message },
        streamingArguments: undefined,
      });
      expect(component.hasHiddenContent()).toBe(true);
      component.setResult({
        tool_call_id: 'call_notify_transition',
        output: 'Update shown to the user.',
        is_error: false,
      }, { known: false });
      rows = component.render(100).map(strip).filter((line) => line.trim().length > 0);
      expect(rows).toEqual([`${NOTIFY_USER_MARK} Root cause`]);
      expect(component.hasHiddenContent()).toBe(true);
    });

    it('keeps the collapsed card to one row while a long title and message stream', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_notify_stream_narrow',
          name: 'NotifyUser',
          args: {},
          streamingArguments: `{"title":"${'x'.repeat(100)}","message":"Streaming body`,
        },
        undefined,
      );

      for (const width of [20, 40, 60]) {
        const rows = component.render(width).map(strip).filter((line) => line.trim().length > 0);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toContain(NOTIFY_USER_MARK);
        expect(visibleWidth(rows[0]!)).toBeLessThanOrEqual(width);
      }
    });

    it('renders historical calls as ordinary tool records when disabled', () => {
      setExperimentalFeatures([]);
      const component = new ToolCallComponent(
        { id: 'notify-old', name: 'NotifyUser', args: { message: 'Past progress' } },
        { tool_call_id: 'notify-old', output: 'Update shown to the user.', is_error: false },
      );
      const output = strip(component.render(100).join('\n'));
      expect(output).toContain('Used NotifyUser');
      expect(output).not.toContain(`${NOTIFY_USER_MARK} `);
      expect(output).not.toContain('Sent you an update');
      expect(output).toContain('Update shown to the user.');
    });

    it('shows only the Update badge before streamed content is available', () => {
      const component = new ToolCallComponent(
        { id: 'call_notify_live', name: 'NotifyUser', args: {}, streamingArguments: '{"mess' },
        undefined,
      );
      const rows = component
        .render(100)
        .map(strip)
        .filter((line) => line.trim().length > 0)
        .map((line) => line.trimEnd());
      expect(rows).toEqual([NOTIFY_USER_MARK.trimEnd()]);
      expect(component.hasHiddenContent()).toBe(false);
    });

    it.each([true, false])('preserves a suppressed result when rendering history, enabled: %s', (enabled) => {
      setExperimentalFeatures([{ id: 'notify_user', enabled }]);
      const output = 'Notifications are disabled; the update was not displayed.';
      const component = new ToolCallComponent(
        { id: 'suppressed', name: 'NotifyUser', args: { message } },
        { tool_call_id: 'suppressed', output, is_error: false },
      );
      for (const expanded of [false, true]) {
        component.setExpanded(expanded);
        const rendered = strip(component.render(150).join('\n'));
        expect(rendered).not.toContain('Sent you an update');
        expect(rendered).not.toContain(`${NOTIFY_USER_MARK} `);
        expect(rendered).toContain(output);
        if (enabled) expect(rendered).toContain('Update not displayed');
      }
    });

    it('does not claim an unknown successful result was displayed', () => {
      const component = new ToolCallComponent(
        { id: 'unknown-result', name: 'NotifyUser', args: { message } },
        { tool_call_id: 'unknown-result', output: 'An unrecognized result.', is_error: false },
      );
      const rendered = strip(component.render(150).join('\n'));
      expect(rendered).not.toContain('Sent you an update');
      expect(rendered).not.toContain(`${NOTIFY_USER_MARK} `);
      expect(rendered).toContain('An unrecognized result.');
    });

    it('marks a call whose arguments were cut off by max_tokens', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_notify_cut',
          name: 'NotifyUser',
          args: {},
          streamingArguments: '{"message": "half an upd',
          truncated: true,
        },
        undefined,
      );
      const out = strip(component.render(100).join('\n'));
      expect(out).toContain('Update cut off');
      expect(out).not.toContain('Sending you an update');
      expect(out).toContain('call never executed');
      expect(out).not.toContain(`${NOTIFY_USER_MARK} `);
      expect(component.hasHiddenContent()).toBe(false);
    });
  });

  describe('collapsed header width', () => {
    it('truncates a long Bash header to the terminal width instead of wrapping', () => {
      const command = `pnpm exec vitest run ${'test/very/long/path/'.repeat(6)}spec.test.ts --reporter=verbose`;
      const component = new ToolCallComponent(
        { id: 'call_bash_narrow', name: 'Bash', args: { command } },
        { tool_call_id: 'call_bash_narrow', output: 'ok', is_error: false },
      );
      for (const width of [40, 60, 80]) {
        const rows = component.render(width).map(strip).filter((line) => line.trim().length > 0);
        expect(rows).toHaveLength(2);
        expect(visibleWidth(rows[0]!)).toBeLessThanOrEqual(width);
        expect(rows[0]).toContain('Ran a command');
        expect(rows[0]).toContain('…');
      }
    });

    it('truncates a long NotifyUser preview the same way', () => {
      setExperimentalFeatures([{ id: 'notify_user', enabled: true }]);
      const component = new ToolCallComponent(
        {
          id: 'call_notify_narrow',
          name: 'NotifyUser',
          args: { message: `Plan: ${'inspect the parser, '.repeat(8)}then run the suite.` },
        },
        { tool_call_id: 'call_notify_narrow', output: 'Update shown to the user.', is_error: false },
      );
      const rows = component.render(50).map(strip).filter((line) => line.trim().length > 0);
      expect(rows).toHaveLength(1);
      expect(visibleWidth(rows[0]!)).toBeLessThanOrEqual(50);
      expect(rows[0]).toContain(NOTIFY_USER_MARK);
      expect(rows[0]).toContain('…');
      expect(component.hasHiddenContent()).toBe(true);
    });

    it('hands back the same header array while the header is unchanged', () => {
      const component = new ToolCallComponent(
        { id: 'call_bash_cached', name: 'Bash', args: { command: 'ls' } },
        undefined,
      );
      const header = component.children[1]!;
      const first = header.render(100);
      expect(header.render(100)).toBe(first);
      expect(header.render(80)).not.toBe(first);

      component.setResult({ tool_call_id: 'call_bash_cached', output: 'ok', is_error: false }, { known: false });
      const finished = header.render(100);
      expect(finished).not.toBe(first);
      expect(strip(finished[0]!)).toContain('Ran a command');
      expect(header.render(100)).toBe(finished);
    });

    it('lets a long Bash command fill a wide terminal and keeps the chip', () => {
      const command =
        'git log --oneline -5 origin/main -- apps/kimi-code/test/tui/kimi-tui-message-flow.test.ts';
      const component = new ToolCallComponent(
        { id: 'call_bash_wide', name: 'Bash', args: { command } },
        { tool_call_id: 'call_bash_wide', output: 'ok\nok\nok\nok', is_error: false },
      );
      const wide = component.render(160).map(strip).filter((line) => line.trim().length > 0);
      expect(wide).toHaveLength(2);
      expect(wide[0]).toContain(`$ ${command}`);
      expect(wide[0]).not.toContain('…');

      const narrow = component.render(70).map(strip).filter((line) => line.trim().length > 0);
      expect(narrow).toHaveLength(2);
      expect(visibleWidth(narrow[0]!)).toBeLessThanOrEqual(70);
      expect(narrow[0]).toMatch(/\$ git log .*… · 3 more lines$/);
    });

    it('keeps the file name of a long Read path on a narrow terminal', () => {
      const path =
        '/Users/someone/.kimi-code/sessions/session_5b2c/agents/main/tasks/bash-4g77gs5f/output.log';
      const component = new ToolCallComponent(
        { id: 'call_read_narrow', name: 'Read', args: { path } },
        { tool_call_id: 'call_read_narrow', output: '1\ta\n2\tb', is_error: false },
      );
      const rows = component.render(60).map(strip).filter((line) => line.trim().length > 0);
      expect(rows).toHaveLength(1);
      expect(visibleWidth(rows[0]!)).toBeLessThanOrEqual(60);
      expect(rows[0]).toContain('(…');
      expect(rows[0]).toContain('/output.log)');
      expect(rows[0]).toContain('2 lines');
    });
  });

  it('hides tool output bodies that start with a <system-reminder tag', () => {
    const reminderOutput =
      '<system-reminder>\nThe task tools have not been used recently.\n</system-reminder>';
    const component = new ToolCallComponent(
      {
        id: 'call_hidden',
        name: 'Bash',
        args: { command: 'echo hi' },
      },
      {
        tool_call_id: 'call_hidden',
        output: reminderOutput,
        is_error: false,
      },
    );

    const collapsed = strip(component.render(100).join('\n'));
    expect(collapsed).toContain(`${STATUS_BULLET}Ran a command`);
    expect(collapsed).not.toContain('system-reminder');
    expect(collapsed).not.toContain('task tools');

    component.setExpanded(true);
    const expanded = strip(component.render(100).join('\n'));
    expect(expanded).not.toContain('system-reminder');
    expect(expanded).not.toContain('task tools');
  });

  it('hides <system-reminder-prefixed output even when the tool result is an error', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_hidden_err',
        name: 'Bash',
        args: { command: 'false' },
      },
      {
        tool_call_id: 'call_hidden_err',
        output: '<system-reminder>do not show</system-reminder>',
        is_error: true,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).not.toContain('system-reminder');
    expect(out).not.toContain('do not show');
  });

  it('renders output that merely starts with a literal <system> tag', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_literal',
        name: 'Bash',
        args: { command: 'cat notes.txt' },
      },
      {
        tool_call_id: 'call_literal',
        output: '<system>literal text from a user file</system>\nsecond line',
        is_error: false,
      },
    );

    component.setExpanded(true);
    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('<system>literal text from a user file</system>');
    expect(out).toContain('second line');
  });

  it('renders AgentSwarm results as a one-line summary without raw XML', () => {
    const output = [
      '<agent_swarm_result>',
      '<summary>completed: 1, failed: 1, aborted: 1</summary>',
      '<subagent index="1" outcome="completed">Reviewed src/a.ts.</subagent>',
      '<subagent index="2" outcome="failed">Agent timed out.</subagent>',
      '<subagent index="3" outcome="aborted">User aborted.</subagent>',
      '</agent_swarm_result>',
    ].join('\n');
    const component = new ToolCallComponent(
      {
        id: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          items: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        },
      },
      {
        tool_call_id: 'call_swarm',
        output,
        is_error: false,
      },
    );

    const out = strip(component.render(120).join('\n'));

    expect(out).toContain('Agent swarm: ✓ 1 completed · ✗ 1 failed · ⊘ 1 aborted');
    expect(out).not.toContain('<agent_swarm_result>');
    expect(out).not.toContain('Reviewed src/a.ts.');
    expect(out).not.toContain('Agent timed out.');
  });

  it('renders an AgentSwarm fallback summary when the result is not structured', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_swarm_failed',
        name: 'AgentSwarm',
        args: { description: 'Review changed files' },
      },
      {
        tool_call_id: 'call_swarm_failed',
        output: 'provider request failed',
        is_error: true,
      },
    );

    const out = strip(component.render(120).join('\n'));

    expect(out).toContain('Agent swarm: ✗ Failed.');
    expect(out).not.toContain('provider request failed');
  });

  it('still renders tool output when the body merely contains <system later on', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_inline',
        name: 'Bash',
        args: { command: 'echo hi' },
      },
      {
        tool_call_id: 'call_inline',
        output: 'first line\n<system-reminder>nope</system-reminder>',
        is_error: false,
      },
    );

    component.setExpanded(true);
    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('first line');
  });

  it('renders ExitPlanMode plan from result output when args.plan is absent', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_exit',
        name: 'ExitPlanMode',
        args: {},
      },
      {
        tool_call_id: 'call_exit',
        output:
          'Exited plan mode. Plan mode deactivated. All tools are now available.\n' +
          'Plan saved to: /tmp/plan.md\n\n' +
          '## Approved Plan:\n# File Plan\n\n1. Do the focused fix.',
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Current plan');
    expect(out).toContain('File Plan');
    expect(out).toContain('1. Do the focused fix.');
    expect(out).not.toContain('Plan saved to: /tmp/plan.md');
  });

  it('setPlanInfo injects plan body when args.plan is empty (plan-file mode)', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_exit_async',
        name: 'ExitPlanMode',
        args: {},
      },
      undefined,
      undefined,
    );

    const before = strip(component.render(100).join('\n'));
    expect(before).toContain('Current plan');
    expect(before).not.toContain('Refactor session');

    component.setPlanInfo({ plan: '# Refactor session\n\n- step', path: '/tmp/refactor.md' });

    const after = strip(component.render(100).join('\n'));
    expect(after).toContain('Refactor session');
    expect(after).toContain('plan:');
    expect(after).toContain('refactor.md');
    expect(after).not.toContain('/tmp/refactor.md');
  });

  it('preserves fully excluded Plan frame rows in transcript layout', () => {
    const component = new ToolCallComponent(
      { id: 'call_exit_frame_rows', name: 'ExitPlanMode', args: { plan: '# Plan\n\nshort\n\nnext' } },
      undefined,
    );
    const lines = flattenTranscriptRow(component.renderTranscriptRow(60), 60).map((line) => strip(line.text));
    expect(lines).toHaveLength(9);
    const frames = [
      [2, '┐'],
      [4, '│'],
      [6, '│'],
      [8, '┘'],
    ] as const;
    for (const [index, suffix] of frames) {
      expect(visibleWidth(lines[index]!)).toBe(60);
      expect(lines[index]?.at(-1)).toBe(suffix);
    }
    component.dispose();
  });

  it('renders the full plan preview', () => {
    const longPlan = `# Refactor session\n\n${Array.from({ length: 40 }, (_, i) => `- step ${String(i + 1)}`).join('\n')}`;
    const component = new ToolCallComponent(
      {
        id: 'call_exit_long',
        name: 'ExitPlanMode',
        args: { plan: longPlan },
      },
      undefined,
      stubTui(24),
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('step 1');
    expect(out).toContain('step 40');
    expect(out).not.toContain('more lines');
  });

  it('plan preview controls are no-ops for non-ExitPlanMode tool calls', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_bash_plan',
        name: 'Bash',
        args: { command: 'echo hi' },
      },
      undefined,
      undefined,
    );

    component.setPlanInfo({ plan: 'should be ignored', path: '/etc/hosts' });

    const out = strip(component.render(100).join('\n'));
    expect(out).not.toContain('should be ignored');
    expect(out).not.toContain('plan:');
  });

  it('ctrl+o does not affect the full plan preview', () => {
    const longPlan = `# P\n\n${Array.from({ length: 40 }, (_, i) => `- step ${String(i + 1)}`).join('\n')}`;
    const component = new ToolCallComponent(
      {
        id: 'call_exit_isolation',
        name: 'ExitPlanMode',
        args: { plan: longPlan },
      },
      undefined,
      stubTui(24),
    );
    component.setExpanded(true);
    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('step 40');
    expect(out).not.toContain('more lines');
  });

  it('header chips an Approved status when ExitPlanMode result indicates approval', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_exit_approved',
        name: 'ExitPlanMode',
        args: {},
      },
      {
        tool_call_id: 'call_exit_approved',
        output:
          'Exited plan mode. Plan mode deactivated. All tools are now available.\n' +
          'Plan saved to: /tmp/plan.md\n\n' +
          '## Approved Plan:\n# Plan body',
        is_error: false,
      },
    );

    const header = strip(component.render(100).join('\n')).split('\n')[1] ?? '';
    expect(header).toMatch(/Current plan · Approved\s*$/);
  });

  it('header chips approved option label when the user picked one', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_exit_chosen',
        name: 'ExitPlanMode',
        args: {},
      },
      {
        tool_call_id: 'call_exit_chosen',
        output:
          'Exited plan mode. Selected approach: Pragmatic refactor\n' +
          'Execute ONLY the selected approach. Do not execute any unselected alternatives.\n\n' +
          'Plan mode deactivated. All tools are now available.\n' +
          'Plan saved to: /tmp/plan.md\n\n' +
          '## Approved Plan:\n# body',
        is_error: false,
      },
    );

    const header = strip(component.render(100).join('\n')).split('\n')[1] ?? '';
    expect(header).toContain('Current plan · Approved: Pragmatic refactor');
  });

  it('header chips Auto-approved when ExitPlanMode was auto-approved without user review', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_exit_auto',
        name: 'ExitPlanMode',
        args: {},
      },
      {
        tool_call_id: 'call_exit_auto',
        output:
          'Exited plan mode. Plan mode deactivated. All tools are now available.\n' +
          'Note: this plan was auto-approved without user review — the user has NOT explicitly approved it.\n' +
          'Plan saved to: /tmp/plan.md\n\n' +
          '## Plan (auto-approved, not user-reviewed):\n# Auto Plan\n\n1. Do the thing.',
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    const header = out.split('\n')[1] ?? '';
    expect(header).toMatch(/Current plan · Auto-approved\s*$/);
    expect(out).toContain('Auto Plan');
    expect(out).toContain('1. Do the thing.');
    expect(out).not.toContain('Note: this plan was auto-approved');
  });

  it('renders Rejected in the plan box title and keeps revise feedback visible', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_exit_reject_fb',
        name: 'ExitPlanMode',
        args: { plan: '# Rework Plan\n\n- step 1' },
      },
      {
        tool_call_id: 'call_exit_reject_fb',
        output: 'User rejected the plan. Feedback:\n\nplease rethink step 2',
        is_error: false,
      },
      undefined,
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('plan · Rejected');
    expect(out).toContain('↪ Suggestion');
    expect(out).toContain('please rethink step 2');
  });

  it('renders is_error ExitPlanMode reject in the plan box title without raw error text', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_exit_reject',
        name: 'ExitPlanMode',
        args: { plan: '# Rejected Plan\n\n- keep investigating' },
      },
      {
        tool_call_id: 'call_exit_reject',
        output: 'Plan rejected by user. Plan mode remains active.',
        is_error: true,
      },
      undefined,
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('plan · Rejected');
    expect(out).toContain('Rejected Plan');
    expect(out).not.toContain('Plan rejected by user.');
    expect(out).not.toContain('Plan mode remains active.');
  });

  it('suppresses EnterPlanMode success body so prompt scaffolding does not leak into the transcript', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_enter',
        name: 'EnterPlanMode',
        args: { reason: 'plan a refactor' },
      },
      {
        tool_call_id: 'call_enter',
        output:
          'Plan mode is now active. Your workflow:\n\n' +
          'Plan file: /tmp/plan.md\n\n' +
          '1. Use read-only tools (Read, Grep, Glob) to investigate the codebase.\n' +
          '2. Design a concrete, step-by-step plan.\n' +
          '3. Write the plan to the plan file with Write or Edit.\n' +
          '4. When the plan is ready, call ExitPlanMode for user approval.\n\n' +
          'Do NOT edit files other than the plan file while plan mode is active.',
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Used EnterPlanMode');
    expect(out).not.toContain('Plan mode is now active');
    expect(out).not.toContain('Plan file:');
    expect(out).not.toContain('read-only tools');
  });

  it('still surfaces EnterPlanMode error output', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_enter_err',
        name: 'EnterPlanMode',
        args: {},
      },
      {
        tool_call_id: 'call_enter_err',
        output: 'Plan mode is already active. Use ExitPlanMode when the plan is ready.',
        is_error: true,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Plan mode is already active');
  });

  it('renders AskUserQuestion with a friendly header instead of the raw tool name', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_question',
        name: 'AskUserQuestion',
        args: {},
      },
      {
        tool_call_id: 'call_question',
        output: JSON.stringify({
          answers: {
            'Favorite editor?': 'Vim',
          },
        }),
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Collected your answers');
    expect(out).toContain('Favorite editor?');
    expect(out).toContain('Vim');
    expect(out).not.toContain('AskUserQuestion');
  });

  it('renders background AskUserQuestion as a started task', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_background_question',
        name: 'AskUserQuestion',
        args: { background: true },
      },
      {
        tool_call_id: 'call_background_question',
        output: [
          'task_id: question-aaaaaaaa',
          'description: Which database?',
          'status: running',
        ].join('\n'),
        is_error: false,
      },
    );

    const collapsed = strip(component.render(100).join('\n'));
    expect(collapsed).toContain('Started background question');
    expect(collapsed).toContain('task_id: question-aaaaaaaa');
    expect(collapsed).toContain('description: Which database?');
    expect(collapsed).toContain('status: running');
    expect(collapsed).not.toContain('Collected your answers');

    component.setExpanded(true);
    const expanded = strip(component.render(100).join('\n'));
    expect(expanded).toContain('question-aaaaaaaa');
  });

  it('renders GetGoal as a goal check without raw JSON', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_get_goal',
        name: 'GetGoal',
        args: {},
      },
      {
        tool_call_id: 'call_get_goal',
        output: JSON.stringify({
          goal: {
            goalId: 'g1',
            objective: 'Ship feature X',
            status: 'active',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            startedBy: 'model',
            updatedBy: 'model',
            turnsUsed: 1,
            tokensUsed: 800,
            wallClockMs: 5000,
            budget: {
              tokenBudget: null,
              turnBudget: null,
              wallClockBudgetMs: null,
              remainingTokens: null,
              remainingTurns: null,
              remainingWallClockMs: null,
              tokenBudgetReached: false,
              turnBudgetReached: false,
              wallClockBudgetReached: false,
              overBudget: false,
            },
          },
        }),
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Checked goal');
    expect(out).toContain('Goal active: Ship feature X');
    expect(out).not.toContain('Used GetGoal');
    expect(out).not.toContain('"objective"');
  });

  it('renders SetGoalBudget with a readable budget argument', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_goal_budget',
        name: 'SetGoalBudget',
        args: { value: 10, unit: 'turns' },
      },
      {
        tool_call_id: 'call_goal_budget',
        output: 'Goal budget set: 10 turns.',
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Set goal budget (10 turns)');
    expect(out).not.toContain('Set goal budget (10 turns) · 10 turns');
    expect(out).not.toContain('Used SetGoalBudget (turns)');
    expect(out).not.toContain('Goal budget set: 10 turns.');
  });

  it('renders successful SetGoalBudget headers with the primary goal marker', () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      const component = new ToolCallComponent(
        {
          id: 'call_goal_budget',
          name: 'SetGoalBudget',
          args: { value: 10, unit: 'turns' },
        },
        {
          tool_call_id: 'call_goal_budget',
          output: 'Goal budget set: 10 turns.',
          is_error: false,
        },
      );

      const out = component.render(100).join('\n');
      expect(out).toContain(chalk.hex(darkColors.primary)(STATUS_BULLET));
      expect(out).not.toContain(chalk.hex(darkColors.success)(STATUS_BULLET));
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('renders UpdateGoal as a model-reported status, not a user lifecycle marker', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_update_goal',
        name: 'UpdateGoal',
        args: { status: 'blocked' },
      },
      {
        tool_call_id: 'call_update_goal',
        output: 'Goal marked blocked.',
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Reported goal blocked');
    expect(out).not.toContain('Updated goal (blocked)');
    expect(out).not.toContain('· blocked');
    expect(out).not.toContain('Goal marked blocked.');
    expect(out).not.toContain('● Goal blocked');
  });

  it('renders successful UpdateGoal report headers entirely in the primary goal color', () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      for (const status of ['complete', 'blocked']) {
        const component = new ToolCallComponent(
          {
            id: `call_update_goal_${status}`,
            name: 'UpdateGoal',
            args: { status },
          },
          {
            tool_call_id: `call_update_goal_${status}`,
            output: `Goal marked ${status}.`,
            is_error: false,
          },
        );

        const out = component.render(100).join('\n');
        expect(out).toContain(chalk.hex(darkColors.primary)(STATUS_BULLET));
        expect(out).not.toContain(chalk.hex(darkColors.success)(STATUS_BULLET));
      }
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('appends a chip to the header once a result arrives', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_read',
        name: 'Read',
        args: { path: 'foo.ts' },
      },
      {
        tool_call_id: 'call_read',
        output: '1\tfoo\n2\tbar\n3\tbaz',
        is_error: false,
      },
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Used Read');
    expect(out).toContain('· 3 lines');
  });

  it('truncates a long file path from the head so the filename stays visible', () => {
    const longPath =
      'apps/kimi-code/src/tui/components/messages/tool-renderers/long-path/example/final-file.ts';
    const component = new ToolCallComponent(
      {
        id: 'call_long_path',
        name: 'Read',
        args: { path: longPath },
      },
      undefined,
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('final-file.ts');
    expect(out).toContain('…');
    expect(out).not.toContain('apps/kimi-code/src/tui/components/messages/tool-renderers/long-pa…');
  });

  it('shows Read paths relative to the active workspace', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_workspace_read',
        name: 'Read',
        args: { path: '/tmp/proj-a/apps/kimi-code/src/main.ts' },
      },
      {
        tool_call_id: 'call_workspace_read',
        output: '1\tcontent',
        is_error: false,
      },
      undefined,
      '/tmp/proj-a',
    );

    const out = strip(component.render(100).join('\n'));
    const expectedReadPath =
      process.platform === 'win32' ? 'apps\\kimi-code\\src\\main.ts' : 'apps/kimi-code/src/main.ts';
    expect(out).toContain(`Used Read (${expectedReadPath})`);
    expect(out).not.toContain('/tmp/proj-a/apps');
    expect(component.getReadSnapshot().filePath).toBe(expectedReadPath);
  });

  it('keeps Read paths outside the active workspace absolute', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_external_read',
        name: 'Read',
        args: { path: '/tmp/proj-ab/src/main.ts' },
      },
      undefined,
      undefined,
      '/tmp/proj-a',
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Using Read (/tmp/proj-ab/src/main.ts)');
    expect(component.getReadSnapshot().filePath).toBe('/tmp/proj-ab/src/main.ts');
  });

  it('does not append a chip while a tool is still running', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_pending',
        name: 'Read',
        args: { path: 'foo.ts' },
      },
      undefined,
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Using Read');
    expect(out).not.toContain('lines');
  });

  it('renders a single foreground subagent without the generic Agent tool header', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const component = new ToolCallComponent(
      {
        id: 'call_agent',
        name: 'Agent',
        args: { description: 'explore project xxx' },
      },
      undefined,
    );

    component.onSubagentSpawned({
      agentId: 'sub_explore_123456',
      agentName: 'explore',
      runInBackground: false,
    });

    let out = strip(component.render(120).join('\n'));
    expect(out).toContain('Explore Agent Queued (explore project xxx) · 0 tools · 0s');
    expect(out).not.toContain('Using Agent');
    expect(out).not.toContain('Used Agent');

    vi.setSystemTime(20_000);
    component.appendSubagentText('think1\nthink2\nthink3', 'thinking');
    component.appendSubagentText('answer1\nanswer2\nanswer3', 'text');
    component.appendSubToolCall({
      id: 'sub_explore_123456:read',
      name: 'Read',
      args: { path: 'apps/kimi-code/src/tui/utils/background-agent-status.ts' },
    });

    out = strip(component.render(120).join('\n'));
    expect(out).toContain('Explore Agent Running (explore project xxx) · 1 tool · 10s');
    expect(out).toContain('Using Read (apps/kimi-code/src/tui/utils/background-agent-status.ts)');
    expect(out).not.toContain('think1');
    expect(out).not.toContain('think2');
    expect(out).not.toContain('think3');
    expect(out).not.toContain('answer1');
    expect(out).toContain('answer2');
    expect(out).toContain('answer3');
    expect(out).toContain('│ answer3');

    vi.setSystemTime(22_000);
    component.onSubagentCompleted({ resultSummary: 'summary fallback' });
    component.setResult({
      tool_call_id: 'call_agent',
      output: 'parent duplicate result',
      is_error: false,
    }, { known: false });
    vi.setSystemTime(30_000);

    out = strip(component.render(120).join('\n'));
    expect(out).toContain('Explore Agent Completed (explore project xxx) · 1 tool · 12s');
    expect(out).not.toContain('think3');
    expect(out).toContain('│ answer3');
    expect(out).not.toContain('Used Agent');
    expect(out).not.toContain('parent duplicate result');
    expect(out).not.toContain('summary fallback');
  });

  it('shows the bound model in the subagent header and group snapshot once reported', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_model',
        name: 'Agent',
        args: { description: 'explore project' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_model_1',
      agentName: 'explore',
      runInBackground: false,
    });

    let out = strip(component.render(120).join('\n'));
    expect(out).toContain('Explore Agent Queued (explore project) · 0 tools');
    expect(out).not.toContain('Kimi K2.5');

    component.updateSubagentMetrics({ modelDisplay: 'Kimi K2.5' });

    out = strip(component.render(120).join('\n'));
    expect(out).toContain('Explore Agent Queued (explore project) · Kimi K2.5 · 0 tools');
    expect(component.getSubagentSnapshot().model).toBe('Kimi K2.5');
  });

  it('shows Backgrounded after a foreground subagent is detached, even after setResult', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_detach',
        name: 'Agent',
        args: { description: 'long task' },
      },
      undefined,
      stubTui(30),
    );
    component.onSubagentSpawned({
      agentId: 'sub_detach_1',
      agentName: 'explore',
      runInBackground: false,
    });
    component.onSubagentStarted({
      agentId: 'sub_detach_1',
      agentName: 'explore',
      runInBackground: false,
    });

    expect(strip(component.render(120).join('\n'))).toContain('Running');

    component.markBackgrounded();
    let out = strip(component.render(120).join('\n'));
    expect(out).toContain('Backgrounded');
    expect(out).not.toContain('Completed');

    component.setResult({
      tool_call_id: 'call_agent_detach',
      output: 'agent_id: sub_detach_1\nactual_subagent_type: explore\n',
      is_error: false,
    }, { known: false });
    out = strip(component.render(120).join('\n'));
    expect(out).toContain('Backgrounded');
    expect(out).not.toContain('Completed');

    component.dispose();
  });

  it('summarizes subagent tools as a count plus the current tool', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_tools',
        name: 'Agent',
        args: { description: 'inspect tools' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_tools',
      agentName: 'explore',
      runInBackground: false,
    });

    for (let i = 1; i <= 4; i++) {
      const id = `sub_tools:read-${String(i)}`;
      component.appendSubToolCall({ id, name: 'Read', args: { path: `file${String(i)}.ts` } });
      component.finishSubToolCall({ tool_call_id: id, output: 'ok', is_error: false });
    }
    component.appendSubToolCall({
      id: 'sub_tools:grep',
      name: 'Grep',
      args: { pattern: 'auth' },
    });

    const out = strip(component.render(120).join('\n'));
    expect(out).toContain('Explore Agent Running (inspect tools) · 5 tools · 0s');
    expect(out).toContain('Using Grep (auth)');
    expect(out).not.toContain('file1.ts');
    expect(out).not.toContain('file2.ts');
    expect(out).not.toContain('file3.ts');
    expect(out).not.toContain('file4.ts');
    expect(out).not.toContain('Used Read');
  });

  it('keeps the subagent tool summary pinned to the most recent tool', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_stable_tools',
        name: 'Agent',
        args: { description: 'inspect tools' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_tools',
      agentName: 'explore',
      runInBackground: false,
    });

    for (let i = 1; i <= 5; i++) {
      component.appendSubToolCall({
        id: `sub_tools:read-${String(i)}`,
        name: 'Read',
        args: { path: `file${String(i)}.ts` },
      });
    }
    component.appendSubToolCallDelta({
      id: 'sub_tools:read-1',
      name: 'Read',
      argumentsPart: '{"path":"file1-updated.ts"}',
    });
    component.finishSubToolCall({
      tool_call_id: 'sub_tools:read-1',
      output: 'ok',
      is_error: false,
    });

    const out = strip(component.render(120).join('\n'));
    expect(out).not.toContain('file1-updated.ts');
    expect(out).not.toContain('file2.ts');
    expect(out).not.toContain('file3.ts');
    expect(out).not.toContain('file4.ts');
    expect(out).toContain('Using Read (file5.ts)');
  });

  it('wraps the single subagent active window with a hanging gutter', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_wrapped_text',
        name: 'Agent',
        args: { description: 'inspect wrapping' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_wrapped',
      agentName: 'explore',
      runInBackground: false,
    });
    component.appendSubagentText(
      'output words that should also wrap with a clean hanging indent',
      'text',
    );

    const joined = strip(component.render(34).join('\n'));
    expect(joined).not.toContain('output words that should');
    expect(joined).toContain('│ wrap with a clean hanging');
    expect(joined).toContain('│ indent');
  });

  it('scrolls single subagent thinking to the last two display rows', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_scroll',
        name: 'Agent',
        args: { description: 'long think' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_scroll',
      agentName: 'explore',
      runInBackground: false,
    });
    const segs = Array.from({ length: 30 }, (_, i) => `seg${String(i).padStart(2, '0')}`);
    component.appendSubagentText(segs.join(' '), 'thinking');

    const lines = strip(component.render(40).join('\n')).split('\n');
    const thinkingRows = lines.filter((l) => /seg\d\d/.test(l));
    expect(thinkingRows.length).toBe(2);
    expect(lines.join('\n')).toContain('seg29');
    expect(lines.join('\n')).not.toContain('seg00');
  });

  it('keeps a leading blank row when the subagent tail starts with a newline', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_leading_blank',
        name: 'Agent',
        args: { description: 'blank first row' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_blank',
      agentName: 'explore',
      runInBackground: false,
    });
    component.appendSubagentText('\nanswer', 'text');

    const rows = strip(component.render(60).join('\n'))
      .split('\n')
      .filter((line) => line.includes('│'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toContain('answer');
    expect(rows[1]).toContain('answer');
    component.dispose();
  });

  it('does not mutate text render results when padding a short subagent window', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_agent_render_ownership',
        name: 'Agent',
        args: { description: 'short output' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_render_ownership',
      agentName: 'explore',
      runInBackground: false,
    });
    component.appendSubagentText('short', 'text');
    const lines = ['short'];
    const textRender = vi.spyOn(Text.prototype, 'render').mockReturnValue(lines);
    try {
      component.render(60);
      expect(lines).toEqual(['short']);
    } finally {
      textRender.mockRestore();
      component.dispose();
    }
  });

  it('keeps the two-row window identical for multi-line text past the preview cap', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_long_multiline',
        name: 'Agent',
        args: { description: 'long multi-line output' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_long_multiline',
      agentName: 'explore',
      runInBackground: false,
    });
    const text = Array.from({ length: 900 }, (_, i) => `line ${String(i)} with a few words`).join('\n');
    component.appendSubagentText(text, 'text');

    const rows = strip(component.render(60).join('\n'))
      .split('\n')
      .filter((line) => line.includes('│'));
    const reference = new Text(text, 0, 0).render(56).slice(-2);
    expect(rows.map((line) => line.trimEnd())).toEqual(
      reference.map((line) => strip(`  │ ${line}`).trimEnd()),
    );
    component.dispose();
  });

  it('keeps the newest line visible when the tail is one long line then a short one', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_long_line_then_short',
        name: 'Agent',
        args: { description: 'long line then done' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_long_line_then_short',
      agentName: 'explore',
      runInBackground: false,
    });
    component.appendSubagentText(`${'x'.repeat(8001)}\ndone`, 'text');

    const rows = strip(component.render(60).join('\n'))
      .split('\n')
      .filter((line) => line.includes('│'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('x');
    expect(rows[1]).toContain('done');
    component.dispose();
  });

  it('strips control sequences from the retained tail past the preview cap', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_ansi_tail',
        name: 'Agent',
        args: { description: 'colored tail' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_ansi_tail',
      agentName: 'explore',
      runInBackground: false,
    });
    const text = `${'plain line\n'.repeat(900)}${ESC}[31mfinal answer${ESC}[0m`;
    component.appendSubagentText(text, 'text');

    const raw = component.render(60).join('\n');
    expect(raw).toContain('final answer');
    expect(raw).not.toContain(`${ESC}[31m`);
    component.dispose();
  });

  it('keeps the long line in the finished window when the tail ends with a blank', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_long_line_trailing_blank',
        name: 'Agent',
        args: { description: 'long line then done then blank' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_long_line_trailing_blank',
      agentName: 'explore',
      runInBackground: false,
    });
    component.appendSubagentText(`${'x'.repeat(8001)}\ndone\n`, 'text');
    component.onSubagentCompleted({ contextTokens: 0, resultSummary: '' } as never);

    const rows = strip(component.render(60).join('\n'))
      .split('\n')
      .filter((line) => line.includes('│'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('x');
    expect(rows[1]).toContain('done');
    component.dispose();
  });

  it('keeps the first error line for grouped failures', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_long_error',
        name: 'Agent',
        args: { description: 'fails with a long error' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_long_error',
      agentName: 'explore',
      runInBackground: false,
    });
    const error = `boom: request failed\n${'stack line\n'.repeat(2000)}`;
    component.onSubagentFailed({ error });

    expect(component.getSubagentSnapshot().errorText?.split('\n').at(0)).toBe(
      'boom: request failed',
    );
    component.dispose();
  });

  it('bounds a single logical line longer than the two-row window', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_long_line',
        name: 'Agent',
        args: { description: 'long single line' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_long_line',
      agentName: 'explore',
      runInBackground: false,
    });
    const tokens = Array.from({ length: 20_000 }, (_, i) => `tok${String(i).padStart(5, '0')}`);
    component.appendSubagentText(tokens.join(' '), 'text');

    const rows = strip(component.render(80).join('\n'))
      .split('\n')
      .filter((line) => line.includes('│'));
    expect(rows).toHaveLength(2);
    expect(rows.join('\n')).toContain('tok19999');
    expect(rows.join('\n')).not.toContain('tok00000');
    component.dispose();
  });

  it('shows a two-row tail of an ongoing subagent Bash output', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_bash_out',
        name: 'Agent',
        args: { description: 'run bash' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_bash',
      agentName: 'explore',
      runInBackground: false,
    });
    component.appendSubToolCall({
      id: 'sub_bash:cmd',
      name: 'Bash',
      args: { command: 'ls -la' },
    });
    const output = Array.from({ length: 10 }, (_, i) => `bash-line-${String(i)}`).join('\n');
    component.appendSubToolLiveOutput('sub_bash:cmd', output);

    let out = strip(component.render(120).join('\n'));
    expect(out).toContain('Using Bash (ls -la)');
    expect(out).toContain('bash-line-8');
    expect(out).toContain('bash-line-9');
    expect(out).not.toContain('bash-line-7');
    expect(out).not.toContain('ctrl+o');

    component.setExpanded(true);
    out = strip(component.render(120).join('\n'));
    expect(out).toContain('bash-line-9');
    expect(out).not.toContain('bash-line-7');
  });

  it('shows live output for generic subagent tools but not for recognized ones', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_mixed',
        name: 'Agent',
        args: { description: 'mixed tools' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_mixed',
      agentName: 'explore',
      runInBackground: false,
    });
    component.appendSubToolCall({
      id: 'sub_mixed:read',
      name: 'Read',
      args: { path: 'foo.ts' },
    });
    component.finishSubToolCall({
      tool_call_id: 'sub_mixed:read',
      output: 'recognized-read-body\nhidden-read-line',
      is_error: false,
    });
    component.appendSubToolCall({
      id: 'sub_mixed:mcp',
      name: 'mcp__server__do',
      args: {},
    });
    const mcpOut = Array.from({ length: 5 }, (_, i) => `mcp-line-${String(i)}`).join('\n');
    component.appendSubToolLiveOutput('sub_mixed:mcp', mcpOut);

    const out = strip(component.render(120).join('\n'));
    expect(out).not.toContain('recognized-read-body');
    expect(out).toContain('mcp-line-3');
    expect(out).toContain('mcp-line-4');
    expect(out).not.toContain('mcp-line-2');
    expect(out).not.toContain('ctrl+o');
  });

  it('renders failed single subagents with the dedicated header and error text', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_failed',
        name: 'Agent',
        args: { description: 'check failure' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_failed',
      agentName: 'explore',
      runInBackground: false,
    });

    vi.setSystemTime(4000);
    component.onSubagentFailed({ error: 'subagent exceeded max_steps' });

    const out = strip(component.render(120).join('\n'));
    expect(out).toContain('Explore Agent Failed (check failure) · 0 tools · 3s');
    expect(out).toContain('│ subagent exceeded max_steps');
    expect(out).not.toContain('Using Agent');
    expect(out).not.toContain('Used Agent');
  });

  it('keeps the same card height between running and done', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const component = new ToolCallComponent(
      {
        id: 'call_agent_height',
        name: 'Agent',
        args: { description: 'height stable' },
      },
      undefined,
    );
    component.onSubagentSpawned({
      agentId: 'sub_height',
      agentName: 'explore',
      runInBackground: false,
    });
    component.appendSubToolCall({ id: 'sub_height:read', name: 'Read', args: { path: 'a.ts' } });
    component.appendSubagentText('short answer', 'text');

    const runningLines = strip(component.render(120).join('\n')).split('\n').length;

    component.onSubagentCompleted({ resultSummary: 'short answer' });
    component.setResult({ tool_call_id: 'call_agent_height', output: 'done', is_error: false }, { known: false });

    const doneLines = strip(component.render(120).join('\n')).split('\n').length;

    expect(doneLines).toBe(runningLines);
  });

  describe('background agent terminal state vs spawn-success ToolResult', () => {
    const spawnSuccessResult = {
      tool_call_id: 'call_bg_agent',
      output: [
        'task_id: agent-deadbeef',
        'status: running',
        'agent_id: agent-0',
        'actual_subagent_type: coder',
        'automatic_notification: true',
      ].join('\n'),
      is_error: false,
    };

    function makeBackgroundAgentComponent(): ToolCallComponent {
      const component = new ToolCallComponent(
        {
          id: 'call_bg_agent',
          name: 'Agent',
          args: {
            description: 'background agent 1',
            run_in_background: true,
          },
        },
        spawnSuccessResult,
      );
      component.onSubagentSpawned({
        agentId: 'agent-0',
        agentName: 'coder',
        runInBackground: true,
      });
      return component;
    }

    it('reads as "done" by default after spawn — the existing behavior the fix replaces', () => {
      const component = makeBackgroundAgentComponent();
      expect(component.getSubagentSnapshot().phase).toBe('done');
    });

    it('setBackgroundTaskTerminalStatus("lost") flips the snapshot phase to "failed"', () => {
      const component = makeBackgroundAgentComponent();
      component.setBackgroundTaskTerminalStatus('lost');
      const snap = component.getSubagentSnapshot();
      expect(snap.phase).toBe('failed');
      expect(snap.errorText).toContain('lost');
      expect(snap.errorText).not.toContain('task_id:');
    });

    it('setBackgroundTaskTerminalStatus("killed") flips the snapshot phase to "failed"', () => {
      const component = makeBackgroundAgentComponent();
      component.setBackgroundTaskTerminalStatus('killed');
      const snap = component.getSubagentSnapshot();
      expect(snap.phase).toBe('failed');
      expect(snap.errorText).toContain('killed');
      expect(snap.errorText).not.toContain('task_id:');
    });

    it('setBackgroundTaskTerminalStatus("failed") flips the snapshot phase to "failed"', () => {
      const component = makeBackgroundAgentComponent();
      component.setBackgroundTaskTerminalStatus('failed');
      const snap = component.getSubagentSnapshot();
      expect(snap.phase).toBe('failed');
      expect(snap.errorText).toContain('failed');
      expect(snap.errorText).not.toContain('task_id:');
    });

    it('setBackgroundTaskTerminalStatus("completed") keeps the snapshot phase at "done"', () => {
      const component = makeBackgroundAgentComponent();
      component.setBackgroundTaskTerminalStatus('completed');
      const snap = component.getSubagentSnapshot();
      expect(snap.phase).toBe('done');
      expect(snap.errorText).toBeUndefined();
    });

    it('overrides win even when set before the spawn-success result is recorded', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_bg_agent',
          name: 'Agent',
          args: { description: 'background agent A', run_in_background: true },
        },
        undefined,
      );
      component.setBackgroundTaskTerminalStatus('lost');
      component.setResult({ ...spawnSuccessResult, tool_call_id: 'call_bg_agent' }, { known: false });
      expect(component.getSubagentSnapshot().phase).toBe('failed');
    });

    it('standalone render: lost bg agent must show Failed/Lost, not Completed', () => {
      const component = makeBackgroundAgentComponent();
      component.setBackgroundTaskTerminalStatus('lost');
      const out = strip(component.render(120).join('\n'));
      expect(out).not.toContain('Completed');
      expect(out).toMatch(/Failed|Lost/);
      expect(out).toContain('lost');
      expect(out).not.toContain('task_id:');
    });

    it('standalone render: completed bg agent still shows Completed', () => {
      const component = makeBackgroundAgentComponent();
      component.setBackgroundTaskTerminalStatus('completed');
      const out = strip(component.render(120).join('\n'));
      expect(out).toContain('Completed');
      expect(out).not.toMatch(/Failed/);
      expect(out).not.toContain('task_id:');
    });

    it('getSubagentAgentId parses agent_id from the spawn-success ToolResult', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_bg_agent',
          name: 'Agent',
          args: { description: 'background agent 1', run_in_background: true },
        },
        spawnSuccessResult,
      );
      expect(component.getSubagentAgentId()).toBe('agent-0');
    });

    it('getSubagentAgentId still prefers in-memory subagent metadata when set', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_bg_agent',
          name: 'Agent',
          args: { description: 'X', run_in_background: true },
        },
        spawnSuccessResult,
      );
      component.setSubagentMeta('agent-explicit', 'coder');
      expect(component.getSubagentAgentId()).toBe('agent-explicit');
    });

    it('getSubagentAgentId returns undefined for non-Agent tool calls even when output looks similar', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_bash',
          name: 'Bash',
          args: { command: 'echo agent_id: agent-fake' },
        },
        {
          tool_call_id: 'call_bash',
          output: 'agent_id: agent-fake\nstatus: running',
          is_error: false,
        },
      );
      expect(component.getSubagentAgentId()).toBeUndefined();
    });

    it('setBackgroundTaskTerminalStatus errorText overwrites the friendly generic', () => {
      const component = makeBackgroundAgentComponent();
      component.setBackgroundTaskTerminalStatus('failed');
      expect(component.getSubagentSnapshot().errorText).toBe('Background agent failed');

      component.setBackgroundTaskTerminalStatus('failed', {
        errorText: 'subagent exceeded max_steps',
      });
      expect(component.getSubagentSnapshot().errorText).toBe('subagent exceeded max_steps');
    });

    it('setBackgroundTaskTerminalStatus errorText is written even on first call', () => {
      const component = makeBackgroundAgentComponent();
      component.setBackgroundTaskTerminalStatus('failed', {
        errorText: 'OAuth refresh failed',
      });
      expect(component.getSubagentSnapshot().errorText).toBe('OAuth refresh failed');
    });

    it('setBackgroundTaskTerminalStatus does not overwrite a real onSubagentFailed error with the generic', () => {
      const component = makeBackgroundAgentComponent();
      component.onSubagentFailed({ error: 'real crash from subagent' });
      component.setBackgroundTaskTerminalStatus('failed');
      expect(component.getSubagentSnapshot().errorText).toBe('real crash from subagent');
    });
  });

  it('scrolls the Write streaming preview to the last COMMAND_PREVIEW_LINES', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 30; i++) lines.push(`line${String(i)}`);
    const escaped = lines.join('\\n');
    const component = new ToolCallComponent(
      {
        id: 'call_write_stream',
        name: 'Write',
        args: { file_path: 'foo.ts', content: lines.join('\n') },
        streamingArguments: `{"file_path":"foo.ts","content":"${escaped}`,
      },
      undefined,
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Using Write');
    expect(out).not.toContain('line1');
    expect(out).not.toContain('line20');
    expect(out).toContain('line21');
    expect(out).toContain('line30');
    expect(out).toContain('  21');
    expect(out).toContain('  30');
    expect(out).not.toContain('ctrl+o to expand');
  });

  it('switches a streaming tool call to Truncated when the step ended with max_tokens', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 10; i++) lines.push(`line${String(i)}`);
    const escaped = lines.join('\\n');
    const component = new ToolCallComponent(
      {
        id: 'call_write_truncated',
        name: 'Write',
        args: { file_path: 'foo.ts', content: lines.join('\n') },
        streamingArguments: `{"file_path":"foo.ts","content":"${escaped}`,
        truncated: true,
      },
      undefined,
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Truncated Write');
    expect(out).not.toContain('Preparing Write');
    expect(out).toContain('Tool call arguments truncated by max_tokens');
    expect(out).not.toContain('line1');
    expect(out).not.toContain('line10');
  });

  it('renders a stable Edit progress placeholder during the streaming delta window', () => {
    vi.useFakeTimers();
    vi.setSystemTime(4000);
    const oldLines: string[] = [];
    const newLines: string[] = [];
    for (let i = 1; i <= 20; i++) {
      oldLines.push(`old${String(i)}`);
      newLines.push(`new${String(i)}`);
    }
    const oldEscaped = oldLines.join('\\n');
    const newEscaped = newLines.join('\\n');
    const streaming = `{"file_path":"foo.ts","old_string":"${oldEscaped}","new_string":"${newEscaped}`;
    const component = new ToolCallComponent(
      {
        id: 'call_edit_stream',
        name: 'Edit',
        args: {
          file_path: 'foo.ts',
          old_string: oldLines.join('\n'),
          new_string: newLines.join('\n'),
        },
        streamingArguments: streaming,
        streamingStartedAtMs: 0,
      },
      undefined,
    );

    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('Using Edit');
    expect(out).toContain('foo.ts');
    expect(out).toContain('Preparing changes for foo.ts...');
    expect(out).toContain('4s elapsed');
    expect(out).toMatch(/\d+(?:\.\d+)? (?:B|KB|MB)/);
    expect(out).not.toContain('old20');
    expect(out).not.toContain('new20');
    expect(out).not.toMatch(/^\s*\d+\s+[+-]\s/m);
    expect(out).not.toContain('ctrl+o to expand');
  });

  it('caps the Write preview between finalized args and result to keep transcript height stable', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 30; i++) lines.push(`line${String(i)}`);
    const component = new ToolCallComponent(
      {
        id: 'call_write_pending',
        name: 'Write',
        args: { file_path: 'foo.ts', content: lines.join('\n') },
      },
      undefined,
    );
    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('line1');
    expect(out).toContain('line10');
    expect(out).not.toContain('line11');
    expect(out).not.toContain('line25');
    expect(out).toContain('ctrl+o to expand');
  });

  it('snaps a long Write preview to the collapsed cap when the result arrives', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 30; i++) lines.push(`line${String(i)}`);
    const escaped = lines.join('\\n');
    const component = new ToolCallComponent(
      {
        id: 'call_write_snap',
        name: 'Write',
        args: { file_path: 'big.txt', content: lines.join('\n') },
        streamingArguments: `{"file_path":"big.txt","content":"${escaped}"}`,
      },
      undefined,
    );
    expect(strip(component.render(100).join('\n'))).toContain('line25');

    component.setResult({
      tool_call_id: 'call_write_snap',
      output: 'Wrote big.txt',
      is_error: false,
    }, { known: false });

    const after = strip(component.render(100).join('\n'));
    expect(after).toContain('line1');
    expect(after).not.toContain('line25');
    expect(after).toContain('ctrl+o to expand');
  });

  it('shows a Write preview one row over the cap instead of swapping it for a same-height hint', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 11; i++) lines.push(`line${String(i)}`);
    const component = new ToolCallComponent(
      {
        id: 'call_write_edge',
        name: 'Write',
        args: { file_path: 'edge.ts', content: lines.join('\n') },
      },
      undefined,
    );
    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('line1');
    expect(out).toContain('line11');
    expect(out).not.toContain('more lines');
    expect(component.hasHiddenContent()).toBe(false);
  });

  it('caps the Write preview once folding saves at least one row', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 12; i++) lines.push(`line${String(i)}`);
    const component = new ToolCallComponent(
      {
        id: 'call_write_edge_cap',
        name: 'Write',
        args: { file_path: 'edge2.ts', content: lines.join('\n') },
      },
      undefined,
    );
    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('line1');
    expect(out).toContain('line10');
    expect(out).not.toContain('line11');
    expect(out).toContain('… (2 more lines, 12 total, ctrl+o to expand)');
    expect(component.hasHiddenContent()).toBe(true);
  });

  it('keeps the Write cap and the expand predicate consistent for a trailing newline', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 11; i++) lines.push(`line${String(i)}`);
    const component = new ToolCallComponent(
      {
        id: 'call_write_trailing',
        name: 'Write',
        args: { file_path: 'noext', content: lines.join('\n') + '\n' },
      },
      undefined,
    );
    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('… (2 more lines, 12 total, ctrl+o to expand)');
    expect(component.hasHiddenContent()).toBe(true);
  });

  it('refreshes the header when file_path arrives in a later streaming delta', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_write_path',
        name: 'Write',
        args: {},
        streamingArguments: '{',
      },
      undefined,
    );
    const before = strip(component.render(100).join('\n'));
    expect(before).toContain('Using Write');
    expect(before).not.toContain('foo.ts');

    component.updateToolCall({
      id: 'call_write_path',
      name: 'Write',
      args: { file_path: 'foo.ts' },
      streamingArguments: '{"file_path":"foo.ts","content":"hello',
    });
    const after = strip(component.render(100).join('\n'));
    expect(after).toContain('foo.ts');
  });

  it('builds the call preview when finalized args arrive after streaming', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_write_seq',
        name: 'Write',
        args: { file_path: 'foo.ts', content: 'a\nb' },
        streamingArguments: '{"file_path":"foo.ts","content":"a\\nb',
      },
      undefined,
    );
    expect(strip(component.render(100).join('\n'))).toMatch(/^\s*1\s+a\s*$/m);

    component.updateToolCall({
      id: 'call_write_seq',
      name: 'Write',
      args: { file_path: 'foo.ts', content: 'a\nb' },
    });
    const out = strip(component.render(100).join('\n'));
    expect(out).toMatch(/^\s*1\s+a\s*$/m);
    expect(out).toMatch(/^\s*2\s+b\s*$/m);
  });

  it('builds the Edit diff when finalized args arrive after streaming', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_edit_seq',
        name: 'Edit',
        args: { file_path: 'foo.ts' },
        streamingArguments: '{"file_path":"foo.ts","old_string":"a\\nb","new_string":"a\\nB',
        streamingStartedAtMs: Date.now(),
      },
      undefined,
    );
    expect(strip(component.render(100).join('\n'))).toContain('Preparing changes');
    expect(strip(component.render(100).join('\n'))).not.toMatch(/^\s*\d+\s+[+-]\s/m);

    component.updateToolCall({
      id: 'call_edit_seq',
      name: 'Edit',
      args: { file_path: 'foo.ts', old_string: 'a\nb', new_string: 'a\nB' },
    });
    const out = strip(component.render(100).join('\n'));
    expect(out).toContain('foo.ts');
    expect(out).toMatch(/^\s*2\s+- b\s*$/m);
    expect(out).toMatch(/^\s*2\s+\+ B\s*$/m);
  });

  it('refreshes and stops the Edit streaming progress timer', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const ui = { requestRender: vi.fn() };
    const component = new ToolCallComponent(
      {
        id: 'call_edit_timer',
        name: 'Edit',
        args: { file_path: 'foo.ts' },
        streamingArguments: '{"file_path":"foo.ts","old_string":"a',
        streamingStartedAtMs: 0,
      },
      undefined,
      ui as never,
    );

    expect(strip(component.render(100).join('\n'))).toContain('0s elapsed');
    vi.advanceTimersByTime(1000);
    expect(ui.requestRender).toHaveBeenCalled();
    expect(strip(component.render(100).join('\n'))).toContain('1s elapsed');

    ui.requestRender.mockClear();
    component.setResult({
      tool_call_id: 'call_edit_timer',
      output: 'Replaced 1 occurrence in foo.ts',
      is_error: false,
    }, { known: false });
    vi.advanceTimersByTime(1000);
    expect(ui.requestRender).not.toHaveBeenCalled();

    const componentToDispose = new ToolCallComponent(
      {
        id: 'call_edit_dispose',
        name: 'Edit',
        args: { file_path: 'bar.ts' },
        streamingArguments: '{"file_path":"bar.ts","old_string":"a',
        streamingStartedAtMs: 0,
      },
      undefined,
      ui as never,
    );
    ui.requestRender.mockClear();
    componentToDispose.dispose();
    vi.advanceTimersByTime(1000);
    expect(ui.requestRender).not.toHaveBeenCalled();
  });

  it('expands the Write call preview when ctrl+o expansion is set', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 30; i++) lines.push(`line${String(i)}`);
    const component = new ToolCallComponent(
      {
        id: 'call_write_done',
        name: 'Write',
        args: { file_path: 'big.txt', content: lines.join('\n') },
      },
      {
        tool_call_id: 'call_write_done',
        output: 'Wrote big.txt',
        is_error: false,
      },
    );

    const collapsed = strip(component.render(100).join('\n'));
    expect(collapsed).toContain('line1');
    expect(collapsed).toContain('line10');
    expect(collapsed).not.toContain('line25');
    expect(collapsed).toContain('ctrl+o to expand');

    component.setExpanded(true);

    const expanded = strip(component.render(100).join('\n'));
    expect(expanded).toContain('line25');
    expect(expanded).toContain('line30');
    expect(expanded).not.toContain('ctrl+o to expand');
  });

  it('renders unknown Write file extensions as plain text without stderr noise', () => {
    const stderr = captureProcessWrite('stderr');
    try {
      const component = new ToolCallComponent(
        {
          id: 'call_write_unknown_ext',
          name: 'Write',
          args: { file_path: 'demo.abcxyz', content: 'hello\nworld' },
        },
        {
          tool_call_id: 'call_write_unknown_ext',
          output: 'Wrote demo.abcxyz',
          is_error: false,
        },
      );

      const collapsed = strip(component.render(100).join('\n'));
      expect(collapsed).toContain('hello');

      component.setExpanded(true);
      const expanded = strip(component.render(100).join('\n'));
      expect(expanded).toContain('world');
      expect(stderr.text()).not.toContain('Could not find the language');
    } finally {
      stderr.restore();
    }
  });

  describe('WaitFor header', () => {
    const waitForCompletedOutput = [
      'wait_status: completed',
      'task_id: question-80w0h7nw',
      'waited_ms: 9607',
      'timeout_ms: 300000',
      '',
      '[finished]',
      'task_id: question-80w0h7nw',
      'description: demo question',
      'status: completed',
      'kind: question',
    ].join('\n');

    it('shows the waiting tense with the task id while pending', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_wait_pending',
          name: 'WaitFor',
          args: { task_id: 'question-80w0h7nw', timeout: 300 },
        },
        undefined,
        stubTui(30),
      );

      expect(strip(component.render(100).join('\n'))).toContain(
        'Waiting for background task (question-80w0h7nw)',
      );

      component.dispose();
    });

    it('falls back to "any background task" when no task id is given', () => {
      const component = new ToolCallComponent(
        { id: 'call_wait_any', name: 'WaitFor', args: { timeout: 300 } },
        undefined,
        stubTui(30),
      );

      expect(strip(component.render(100).join('\n'))).toContain('Waiting for any background task');

      component.dispose();
    });

    it('shows the waited tense with the elapsed chip once completed', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_wait_done',
          name: 'WaitFor',
          args: { task_id: 'question-80w0h7nw', timeout: 300 },
        },
        {
          tool_call_id: 'call_wait_done',
          output: waitForCompletedOutput,
          is_error: false,
        },
      );

      const out = strip(component.render(100).join('\n'));
      expect(out).toContain('Waited for background task (question-80w0h7nw)');
      expect(out).toContain('10s');
    });

    it('renders a timeout as its own non-error header', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_wait_timeout',
          name: 'WaitFor',
          args: { task_id: 'question-80w0h7nw', timeout: 1 },
        },
        {
          tool_call_id: 'call_wait_timeout',
          output: 'wait_status: timed_out\ntask_id: question-80w0h7nw\nwaited_ms: 1000\ntimeout_ms: 1000',
          is_error: false,
        },
      );

      expect(strip(component.render(100).join('\n'))).toContain(
        'Wait timed out (question-80w0h7nw)',
      );
    });

    it('renders a wait ended by new input as interrupted', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_wait_interrupted',
          name: 'WaitFor',
          args: { task_id: 'bash-x', timeout: 60 },
        },
        {
          tool_call_id: 'call_wait_interrupted',
          output: [
            'wait_status: interrupted',
            'reason: steer',
            'task_id: bash-x',
            'waited_ms: 4000',
            'timeout_ms: 60000',
            '',
            '[still_running]',
            'active_background_tasks: 1',
            'task_id: bash-x',
            'description: slow build',
          ].join('\n'),
          is_error: false,
        },
      );

      const out = strip(component.render(100).join('\n'));
      expect(out).toContain('Wait interrupted by new input (bash-x)');
      expect(out).toContain('1 background task still running: slow build');
    });

    it('renders errors with the failure tense', () => {
      const component = new ToolCallComponent(
        {
          id: 'call_wait_error',
          name: 'WaitFor',
          args: { task_id: 'bash-x', timeout: 300 },
        },
        {
          tool_call_id: 'call_wait_error',
          output: 'Task not found: bash-x',
          is_error: true,
        },
      );

      expect(strip(component.render(100).join('\n'))).toContain(
        'Could not wait for background task (bash-x)',
      );
    });

    it('replaces the previous status block when progress arrives with replace', () => {
      const component = new ToolCallComponent(
        { id: 'call_wait_replace', name: 'WaitFor', args: { timeout: 600 } },
        undefined,
        stubTui(30),
      );

      component.appendProgress('Waiting 10s / 600s · 2 background tasks still running', {
        replace: true,
      });
      component.appendProgress('Waiting 20s / 600s · 1 background task still running', {
        replace: true,
      });

      const out = strip(component.render(100).join('\n'));
      expect(out).toContain('Waiting 20s / 600s');
      expect(out).not.toContain('Waiting 10s / 600s');

      component.dispose();
    });

    it('keeps appending status rows when replace is not set', () => {
      const component = new ToolCallComponent(
        { id: 'call_wait_append', name: 'WaitFor', args: { timeout: 600 } },
        undefined,
        stubTui(30),
      );

      component.appendProgress('first status');
      component.appendProgress('second status');

      const out = strip(component.render(100).join('\n'));
      expect(out).toContain('first status');
      expect(out).toContain('second status');

      component.dispose();
    });

    it('replaces a sub-tool status row when child progress arrives with replace', () => {
      const component = new ToolCallComponent(
        { id: 'call_agent_wait', name: 'Agent', args: { description: 'child wait' } },
        undefined,
        stubTui(30),
      );
      component.onSubagentSpawned({
        agentId: 'sub_wait_1',
        agentName: 'coder',
        runInBackground: false,
      });
      component.appendSubToolCall({
        id: 'sub_wait_1:wait',
        name: 'WaitFor',
        args: { timeout: 600 },
      });

      component.appendSubToolLiveOutput(
        'sub_wait_1:wait',
        'Waiting 10s / 600s · 2 background tasks still running\n',
        { replace: true },
      );
      component.appendSubToolLiveOutput(
        'sub_wait_1:wait',
        'Waiting 20s / 600s · 1 background task still running\n',
        { replace: true },
      );

      const out = strip(component.render(120).join('\n'));
      expect(out).toContain('Waiting 20s / 600s');
      expect(out).not.toContain('Waiting 10s / 600s');

      component.dispose();
    });
  });
});

describe('ToolCallComponent hasHiddenContent', () => {
  function card(
    name: string,
    args: Record<string, unknown>,
    output?: string,
    isError = false,
  ): ToolCallComponent {
    return new ToolCallComponent(
      { id: 'tc', name, args },
      output === undefined ? undefined : { tool_call_id: 'tc', output, is_error: isError },
    );
  }

  it('is false while a short Bash result is shown whole and true once lines are folded', () => {
    expect(card('Bash', { command: 'ls' }, 'a\nb\nc').hasHiddenContent()).toBe(false);
    expect(card('Bash', { command: 'ls' }, 'a\nb\nc\nd').hasHiddenContent()).toBe(true);
  });

  it('counts a multi-line command as hidden because only its first line is in the header', () => {
    expect(card('Bash', { command: 'echo a\necho b' }, 'ok').hasHiddenContent()).toBe(true);
  });

  it('treats bodies that only render when expanded as hidden', () => {
    expect(card('Read', { path: 'a.ts' }, '1\tfoo').hasHiddenContent()).toBe(true);
    expect(card('Grep', { pattern: 'x' }, 'a.ts').hasHiddenContent()).toBe(true);
  });

  it('is false for a short failure preview and for suppressed bodies', () => {
    expect(card('Bash', { command: 'ls' }, 'boom', true).hasHiddenContent()).toBe(false);
    expect(card('AskUserQuestion', {}, 'a\nb\nc\nd\ne').hasHiddenContent()).toBe(false);
  });

  it('follows the live output while running and the result once it lands', () => {
    const component = card('Bash', { command: 'ls' });
    expect(component.hasHiddenContent()).toBe(false);
    component.appendLiveOutput('one\ntwo\n');
    expect(component.hasHiddenContent()).toBe(true);
    component.setResult({ tool_call_id: 'tc', output: 'one\ntwo', is_error: false }, { known: false });
    expect(component.hasHiddenContent()).toBe(false);
    component.dispose();
  });

  it('counts a width-cut outcome row as hidden at that width', () => {
    const longLine = 'x'.repeat(120);
    const component = card('Bash', { command: 'ls' }, `${longLine}\nshort`);
    expect(component.hasHiddenContent()).toBe(false);
    component.render(40);
    expect(component.hasHiddenContent()).toBe(true);
    component.render(200);
    expect(component.hasHiddenContent()).toBe(false);
    component.dispose();
  });

  it('counts a width-cut Bash command header as hidden, but not a cut key argument', () => {
    const bash = card('Bash', { command: `echo ${'a'.repeat(150)}` }, 'ok');
    bash.render(40);
    expect(bash.hasHiddenContent()).toBe(true);
    bash.dispose();

    const generic = card('TaskOutput', { task_id: `bg-${'x'.repeat(150)}` }, 'ok');
    generic.render(40);
    expect(generic.hasHiddenContent()).toBe(false);
    generic.dispose();
  });

  it('is false for an ExitPlanMode outcome card and true for a non-outcome result', () => {
    const approved = [
      'Exited plan mode. Selected approach: rebuild the parser',
      '',
      '## Approved Plan:',
      '1. read the grammar',
      '2. port the tests',
      '3. run the suite',
    ].join('\n');
    expect(card('ExitPlanMode', {}, approved).hasHiddenContent()).toBe(false);
    expect(card('ExitPlanMode', {}, 'a\nb\nc\nd').hasHiddenContent()).toBe(true);
  });

  it('counts an Edit with distant hunks as hidden when the clustered preview overflows', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line${String(i + 1)}`);
    const oldStr = lines.join('\n');
    const distant = [...lines];
    distant[0] = 'line1 changed';
    distant[29] = 'line30 changed';
    expect(
      card('Edit', { file_path: 'a.ts', old_string: oldStr, new_string: distant.join('\n') }, 'ok').hasHiddenContent(),
    ).toBe(true);

    const nearby = [...lines];
    nearby[0] = 'line1 changed';
    nearby[1] = 'line2 changed';
    expect(
      card('Edit', { file_path: 'a.ts', old_string: oldStr, new_string: nearby.join('\n') }, 'ok').hasHiddenContent(),
    ).toBe(false);
  });
});

describe('ToolCallComponent hasHiddenContent for a solo subagent card', () => {
  it('is false because the fixed subagent window never changes with ctrl+o', () => {
    const component = new ToolCallComponent(
      { id: 'call_agent', name: 'Agent', args: { description: 'explore' } },
      undefined,
    );
    component.onSubagentSpawned({ agentId: 'sub_1', agentName: 'explore', runInBackground: false });
    component.setResult({
      tool_call_id: 'call_agent',
      output: 'line 1\nline 2\nline 3\nline 4\nline 5',
      is_error: false,
    }, { known: false });
    expect(component.hasHiddenContent()).toBe(false);
    component.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent for width-cut and background results', () => {
  function card(
    name: string,
    args: Record<string, unknown>,
    output: string,
    isError = false,
  ): ToolCallComponent {
    return new ToolCallComponent(
      { id: 'tc', name, args },
      { tool_call_id: 'tc', output, is_error: isError },
    );
  }

  it('follows the line-count rule for a background question', () => {
    const legacyBlock = [
      'task_id: question-aaaaaaaa',
      'description: Which database?',
      'status: running',
      'automatic_notification: true',
      'next_step: Continue your current work.',
      'next_step: Use TaskOutput for a snapshot.',
      'next_step: Use TaskStop only to cancel.',
      'human_shell_hint: The pending question is also visible in /tasks.',
    ].join('\n');
    expect(card('AskUserQuestion', { background: true }, legacyBlock).hasHiddenContent()).toBe(true);
    const shortBlock = 'task_id: question-aaaaaaaa\nstatus: running\nnext_step: Continue your work.';
    expect(card('AskUserQuestion', { background: true }, shortBlock).hasHiddenContent()).toBe(false);
    expect(card('AskUserQuestion', {}, legacyBlock).hasHiddenContent()).toBe(false);
  });

  it('treats a failure whose one long line wraps past the preview as hidden, and keeps that while expanded', () => {
    const longError = `Error: ${'x'.repeat(200)}`;
    const bash = card('Bash', { command: 'ls' }, longError, true);
    expect(bash.hasHiddenContent()).toBe(false);
    bash.render(40);
    expect(bash.hasHiddenContent()).toBe(true);
    bash.setExpanded(true);
    bash.render(40);
    expect(bash.hasHiddenContent()).toBe(true);
    bash.dispose();

    const generic = card('SomethingUnknown', {}, longError, true);
    generic.render(40);
    expect(generic.hasHiddenContent()).toBe(true);
    generic.dispose();
  });
});

describe('ToolCallComponent with spilled tool output', () => {
  it('drops the chip and shows the envelope line for an oversized Read', () => {
    const envelope = [
      'Tool output exceeded 50000 characters; the full output was saved to a file.',
      'tool_name: Read',
      'tool_call_id: call_read_big',
      'output_size_chars: 90000',
      'output_path: /tmp/kimi/tool-output.txt',
      'next_step: Use Read with output_path to page through the saved output, or Grep to search it.',
      '',
      '[preview: chars [0, 10)]',
      '1\tline one',
    ].join('\n');
    const component = new ToolCallComponent(
      { id: 'call_read_big', name: 'Read', args: { path: 'big.log' } },
      { tool_call_id: 'call_read_big', output: envelope, is_error: false },
    );
    const rows = component.render(120).map(strip).filter((line) => line.trim().length > 0);
    expect(rows[0]).toContain('Used Read (big.log)');
    expect(rows[0]).not.toContain('lines');
    expect(rows[1]).toContain('Tool output exceeded 50000 characters');
    component.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent with a capped call preview', () => {
  const twelveLines = Array.from({ length: 12 }, (_, i) => `line ${String(i + 1)}`).join('\n');

  it('counts a capped Write preview as hidden even when the call failed with a short error', () => {
    const failed = new ToolCallComponent(
      { id: 'call_write', name: 'Write', args: { path: 'a.txt', content: twelveLines } },
      { tool_call_id: 'call_write', output: 'Permission denied', is_error: true },
    );
    expect(failed.hasHiddenContent()).toBe(true);
    failed.dispose();

    const running = new ToolCallComponent(
      { id: 'call_write_running', name: 'Write', args: { path: 'a.txt', content: twelveLines } },
      undefined,
    );
    expect(running.hasHiddenContent()).toBe(true);
    running.dispose();

    const short = new ToolCallComponent(
      { id: 'call_write_short', name: 'Write', args: { path: 'a.txt', content: 'one\ntwo' } },
      { tool_call_id: 'call_write_short', output: 'Permission denied', is_error: true },
    );
    expect(short.hasHiddenContent()).toBe(false);
    short.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent for a call truncated by max_tokens', () => {
  it('reports nothing to expand, since the card only shows the never-executed note', () => {
    const component = new ToolCallComponent(
      {
        id: 'call_cut',
        name: 'Bash',
        args: { command: 'echo one\necho two\necho three' },
        truncated: true,
      },
      undefined,
    );
    expect(component.hasHiddenContent()).toBe(false);
    component.render(30);
    expect(component.hasHiddenContent()).toBe(false);
    component.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent for goal cards', () => {
  it('reports nothing to expand for a parsed goal snapshot or a bodiless goal update', () => {
    const snapshot = JSON.stringify(
      {
        goal: {
        goalId: 'g1',
        objective: 'Ship the feature',
        status: 'active',
        turnsUsed: 3,
        tokensUsed: 100,
        wallClockMs: 1000,
        budget: { tokenBudget: null, turnBudget: null, wallClockBudgetMs: null },
        },
      },
      null,
      2,
    );
    const getGoal = new ToolCallComponent(
      { id: 'call_get_goal', name: 'GetGoal', args: {} },
      { tool_call_id: 'call_get_goal', output: snapshot, is_error: false },
    );
    expect(getGoal.hasHiddenContent()).toBe(false);
    getGoal.dispose();

    const update = new ToolCallComponent(
      { id: 'call_update_goal', name: 'UpdateGoal', args: { status: 'paused' } },
      { tool_call_id: 'call_update_goal', output: snapshot, is_error: false },
    );
    expect(update.hasHiddenContent()).toBe(false);
    update.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent at the Edit preview cap', () => {
  function editCard(lineCount: number): ToolCallComponent {
    const oldStr = Array.from({ length: lineCount }, (_, i) => `old ${String(i + 1)}`).join('\n');
    const newStr = Array.from({ length: lineCount }, (_, i) => `new ${String(i + 1)}`).join('\n');
    return new ToolCallComponent(
      { id: 'call_edit', name: 'Edit', args: { path: 'a.ts', old_string: oldStr, new_string: newStr } },
      { tool_call_id: 'call_edit', output: 'Edited a.ts', is_error: false },
    );
  }

  it('is false when the body fills the cap exactly, since the header row is not capped', () => {
    const exact = editCard(5);
    expect(exact.hasHiddenContent()).toBe(false);
    exact.dispose();
    const over = editCard(6);
    expect(over.hasHiddenContent()).toBe(true);
    over.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent for ReadMediaFile', () => {
  function mediaCard(output: string): ToolCallComponent {
    return new ToolCallComponent(
      { id: 'call_media', name: 'ReadMediaFile', args: { path: '/tmp/a.png' } },
      { tool_call_id: 'call_media', output, is_error: false },
    );
  }

  it('is true for a media envelope and follows the line-count rule for anything else', () => {
    const envelope = JSON.stringify([
      { type: 'text', text: '<image path="/tmp/a.png">' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
      { type: 'text', text: '</image>' },
    ]);
    const media = mediaCard(envelope);
    expect(media.hasHiddenContent()).toBe(true);
    media.dispose();

    const plain = mediaCard('unsupported format\nfalling back to text');
    expect(plain.hasHiddenContent()).toBe(false);
    plain.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent for a search cut short before any row', () => {
  it('is false, since the notice renders the same way in both states', () => {
    const glob = new ToolCallComponent(
      { id: 'call_glob', name: 'Glob', args: { pattern: '**/*.ts' } },
      { tool_call_id: 'call_glob', output: 'Glob timed out after 60s; partial results returned.', is_error: false },
    );
    expect(glob.hasHiddenContent()).toBe(false);
    glob.dispose();

    const grep = new ToolCallComponent(
      { id: 'call_grep', name: 'Grep', args: { pattern: 'foo' } },
      { tool_call_id: 'call_grep', output: 'a.ts\nGrep timed out after 30s; partial results returned.', is_error: false },
    );
    expect(grep.hasHiddenContent()).toBe(true);
    grep.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent for WaitFor', () => {
  it('is true for a parsed wait, whose raw result only appears when expanded', () => {
    const component = new ToolCallComponent(
      { id: 'call_wait', name: 'WaitFor', args: { timeout: 30 } },
      {
        tool_call_id: 'call_wait',
        output: 'wait_status: no_tasks\nwaited_ms: 0\ntimeout_ms: 30000',
        is_error: false,
      },
    );
    expect(component.hasHiddenContent()).toBe(true);
    component.dispose();
  });
});

describe('ToolCallComponent hasHiddenContent while arguments stream', () => {
  it('is false for Write and Edit, whose streaming previews ignore the toggle, and true for a Bash command', () => {
    const content = Array.from({ length: 12 }, (_, i) => `line ${String(i + 1)}`).join('\\n');
    const write = new ToolCallComponent(
      {
        id: 'call_w',
        name: 'Write',
        args: { path: 'a.txt', content: content.replaceAll('\\n', '\n') },
        streamingArguments: `{"path":"a.txt","content":"${content}`,
      },
      undefined,
    );
    expect(write.hasHiddenContent()).toBe(false);
    write.dispose();

    const bash = new ToolCallComponent(
      { id: 'call_b', name: 'Bash', args: {}, streamingArguments: '{"command":"pnpm te' },
      undefined,
    );
    expect(bash.hasHiddenContent()).toBe(true);
    bash.dispose();
  });
});

describe('ToolCallComponent render cache', () => {
  const readCall = { id: 'call_cache', name: 'Read', args: { path: 'foo.ts' } };
  const readResult = { tool_call_id: 'call_cache', output: 'content', is_error: false };

  it('returns the same array when nothing changed between renders', () => {
    const component = new ToolCallComponent(readCall, readResult);
    const first = component.render(100);
    expect(component.render(100)).toBe(first);
    component.dispose();
  });

  it('renders the same text as a fresh card after a width change and back', () => {
    const component = new ToolCallComponent(readCall, readResult);
    const wide = component.render(100);
    const narrow = component.render(20);
    expect(narrow).toEqual(new ToolCallComponent(readCall, readResult).render(20));
    expect(component.render(100)).toEqual(wide);
    component.dispose();
  });

  it('re-renders when the result arrives', () => {
    const component = new ToolCallComponent(readCall, undefined);
    const pending = component.render(100);
    component.setResult(readResult, { known: false });
    const done = component.render(100);
    expect(done).not.toBe(pending);
    expect(done).toEqual(new ToolCallComponent(readCall, readResult).render(100));
    component.dispose();
  });

  describe('with the render cache disabled', () => {
    beforeEach(() => setRenderCacheEnabled(false));
    afterEach(() => setRenderCacheEnabled(true));

    it('renders the card again with equal text', () => {
      const component = new ToolCallComponent(readCall, readResult);
      const first = component.render(100);
      const second = component.render(100);
      expect(second).not.toBe(first);
      expect(second).toEqual(first);
      component.dispose();
    });

    it('renders the spacer again with equal text', () => {
      const component = new ToolCallComponent(readCall, readResult);
      const spacer = component.children.find((child) => child.constructor.name === 'StableSpacer');
      if (spacer === undefined) throw new Error('spacer not found');
      const first = spacer.render(100);
      const second = spacer.render(100);
      expect(second).not.toBe(first);
      expect(second).toEqual(first);
      component.dispose();
    });
  });
});

describe('ToolCallComponent expanded clip detection', () => {
  const bashCall = { id: 'call_clip', name: 'Bash', args: { command: 'echo hi' } };
  const longLine = 'x'.repeat(200);
  const bashResult = { tool_call_id: 'call_clip', output: longLine, is_error: false };

  it('tracks the render width instead of keeping the first answer', () => {
    const component = new ToolCallComponent(bashCall, bashResult);
    component.setExpanded(true);
    component.render(400);
    expect(component.hasHiddenContent()).toBe(false);
    component.render(60);
    expect(component.hasHiddenContent()).toBe(true);
    component.dispose();
  });

  it('forgets the answer when the result changes', () => {
    const component = new ToolCallComponent(bashCall, { ...bashResult, output: 'short' });
    component.setExpanded(true);
    component.render(60);
    expect(component.hasHiddenContent()).toBe(false);
    component.setResult(bashResult, { known: false });
    component.render(60);
    expect(component.hasHiddenContent()).toBe(true);
    component.dispose();
  });

  it('measures the output again on every render when the render cache is disabled', () => {
    const measure = vi.spyOn(TruncatedHeaderLine.prototype, 'render');
    const countRenderCalls = (cacheEnabled: boolean): number[] => {
      setRenderCacheEnabled(cacheEnabled);
      const component = new ToolCallComponent(bashCall, { ...bashResult, output: 'short' });
      component.setExpanded(true);
      const counts: number[] = [];
      for (let pass = 0; pass < 2; pass += 1) {
        measure.mockClear();
        component.render(60);
        counts.push(measure.mock.calls.length);
      }
      component.dispose();
      return counts;
    };
    try {
      const [first, second] = countRenderCalls(true);
      expect(first).toBeGreaterThan(0);
      expect(second).toBeLessThan(first!);
      expect(countRenderCalls(false)).toEqual([first, first]);
    } finally {
      setRenderCacheEnabled(true);
      measure.mockRestore();
    }
  });
});
