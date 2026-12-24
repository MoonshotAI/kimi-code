import { visibleWidth } from '@moonshot-ai/pi-tui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReadGroupComponent } from '#/tui/components/messages/read-group';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';

import { openMessage, SURFACES } from './message-surfaces';

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

function readCall(id: string, path: string, lines: number): ToolCallComponent {
  return new ToolCallComponent(
    { id, name: 'Read', args: { path } },
    {
      tool_call_id: id,
      output: Array.from({ length: lines }, (_, i) => `${String(i + 1)}\tline`).join('\n'),
      is_error: false,
    },
  );
}

function makeGroup(): ReadGroupComponent {
  const group = new ReadGroupComponent(undefined);
  group.attach('r1', readCall('r1', 'src/very/deeply/nested/directory/alpha-component.ts', 120));
  group.attach('r2', readCall('r2', 'src/very/deeply/nested/directory/beta-component.ts', 80));
  return group;
}

function rows(group: ReadGroupComponent, width: number): string[] {
  return group.render(width).map(strip).filter((line) => line.trim().length > 0);
}

describe('ReadGroupComponent', () => {
  it('collapses to a single header row and hides the per-file body until expanded', () => {
    const group = makeGroup();

    const collapsed = rows(group, 100);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]).toContain('Read 2 files · 200 lines');
    expect(collapsed[0]).not.toContain('alpha-component.ts');

    group.setExpanded(true);
    const expanded = rows(group, 100);
    expect(expanded[0]).toContain('Read 2 files · 200 lines');
    expect(expanded.join('\n')).toContain('alpha-component.ts · 120 lines');
    expect(expanded.join('\n')).toContain('beta-component.ts · 80 lines');

    group.setExpanded(false);
    expect(rows(group, 100)).toHaveLength(1);
  });

  it('truncates the header to the terminal width instead of wrapping', () => {
    const group = makeGroup();
    for (const width of [16, 24]) {
      const collapsed = rows(group, width);
      expect(collapsed).toHaveLength(1);
      expect(visibleWidth(collapsed[0]!)).toBeLessThanOrEqual(width);
      expect(collapsed[0]).toContain('…');
    }
  });
});

describe('ReadGroupComponent hasHiddenContent', () => {
  it('is true once a Read is attached, since the file bodies only render expanded', () => {
    expect(new ReadGroupComponent(undefined).hasHiddenContent()).toBe(false);
    expect(makeGroup().hasHiddenContent()).toBe(true);
  });
});

describe('ReadGroupComponent header on a narrow terminal', () => {
  function failedRead(id: string, path: string): ToolCallComponent {
    return new ToolCallComponent(
      { id, name: 'Read', args: { path } },
      { tool_call_id: id, output: 'ENOENT: no such file or directory', is_error: true },
    );
  }

  it('keeps the failure count visible when the row is cut', () => {
    const group = new ReadGroupComponent(undefined);
    group.attach('ok', readCall('ok', 'src/very/deeply/nested/directory/alpha-component.ts', 120));
    group.attach('bad', failedRead('bad', 'src/very/deeply/nested/directory/missing.ts'));

    const wide = rows(group, 120);
    expect(wide[0]).toContain('Read 2 files · 120 lines · 1 failed');

    const narrow = rows(group, 26);
    expect(visibleWidth(narrow[0]!)).toBeLessThanOrEqual(26);
    expect(narrow[0]!.endsWith('1 failed')).toBe(true);
    expect(narrow[0]).not.toContain('lines');
  });
});

describe.each(SURFACES)('a group of file reads on the %s screen', (surface) => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function reading(id: string, path: string): ToolCallComponent {
    return new ToolCallComponent({ id, name: 'Read', args: { path } }, undefined);
  }

  it('follows every file from reading to read or failed', () => {
    const group = new ReadGroupComponent(undefined);
    const [first, second] = [reading('r1', 'src/a.ts'), reading('r2', 'src/b.ts')];
    group.attach('r1', first);
    group.attach('r2', second);
    group.setExpanded(true);
    const lines = openMessage(group, surface);
    expect(lines()).toEqual(['● Reading 2 files…', '  ├─ src/a.ts · reading…', '  └─ src/b.ts · reading…']);

    first.setResult({ tool_call_id: 'r1', output: 'no such file', is_error: true }, { known: false });
    expect(lines()).toEqual(['● Reading 2 files…', '  ├─ src/a.ts · failed', '  └─ src/b.ts · reading…']);

    second.setResult({ tool_call_id: 'r2', output: '1\tonly line', is_error: false }, { known: false });
    expect(lines()).toEqual([
      '● Read 2 files · 1 line · 1 failed',
      '  ├─ src/a.ts · failed',
      '  └─ src/b.ts · 1 line',
    ]);
  });

  it('says that the reads failed when none of them worked', () => {
    const group = new ReadGroupComponent(undefined);
    for (const id of ['r1', 'r2']) {
      const call = reading(id, `src/${id}.ts`);
      call.setResult({ tool_call_id: id, output: 'no such file', is_error: true }, { known: false });
      group.attach(id, call);
    }

    expect(openMessage(group, surface)()).toEqual(['✗ Read 2 files · failed']);
  });

  it('shows the path of a file as soon as the model has written it', () => {
    const group = new ReadGroupComponent(undefined);
    const calls = ['r1', 'r2'].map((id) => {
      const call = new ToolCallComponent({ id, name: 'Read', args: {} }, undefined);
      group.attach(id, call);
      return call;
    });
    group.setExpanded(true);
    const lines = openMessage(group, surface);
    expect(lines()).toEqual(['● Reading 2 files…']);

    calls[0]!.updateToolCall({ id: 'r1', name: 'Read', args: { path: 'src/a.ts' } });
    calls[1]!.updateToolCall({ id: 'r2', name: 'Read', args: { path: 'src/b.ts' } });
    vi.advanceTimersByTime(200);
    expect(lines()).toEqual(['● Reading 2 files…', '  ├─ src/a.ts · reading…', '  └─ src/b.ts · reading…']);

    calls[0]!.updateToolCall({ id: 'r1', name: 'Read', args: { path: 'src/c.ts' } });
    group.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
