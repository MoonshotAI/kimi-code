import { stripVTControlCharacters } from 'node:util';

import { TuiDomScreen, VStack } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, renderElementToAnsiLines } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ShellRunComponent } from '#/tui/components/messages/shell-run';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';

import { openMessage, SURFACES, type Surface } from './message-surfaces';

function stripTheme(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

describe('ShellRunComponent hardening', () => {
  let component: ShellRunComponent | undefined;

  afterEach(() => {
    component?.dispose();
    component = undefined;
  });

  function create(): ShellRunComponent {
    component = new ShellRunComponent(() => {});
    return component;
  }

  it('caps the running buffer and never throws on huge streaming output', () => {
    const c = create();
    const chunk = 'x'.repeat(50_000);
    expect(() => {
      for (let i = 0; i < 20; i++) c.appendOutput(chunk);
      c.render(100);
    }).not.toThrow();
  });

  it('finish switches to the final view and ignores later appends', () => {
    const c = create();
    c.finish('final output', '', false);
    c.appendOutput('should be ignored');
    const rendered = stripTheme(c.render(100).join('\n'));
    expect(rendered).toContain('final output');
    expect(rendered).not.toContain('should be ignored');
  });

  it('finishBackgrounded renders the background hint', () => {
    const c = create();
    c.finishBackgrounded();
    const rendered = stripTheme(c.render(100).join('\n'));
    expect(rendered).toContain('Moved to background.');
  });

  it('append / finish are no-ops after dispose', () => {
    const c = create();
    c.dispose();
    expect(() => {
      c.appendOutput('late');
      c.finish('late', '', false);
      c.finishBackgrounded();
      c.render(100);
    }).not.toThrow();
  });

  it('does not throw when the render callback throws', () => {
    const c = new ShellRunComponent(() => {
      throw new Error('render failed');
    });
    component = c;
    expect(() => {
      c.appendOutput('output');
      c.render(100);
    }).not.toThrow();
  });
});

describe('ShellRunComponent finished collapse', () => {
  let component: ShellRunComponent | undefined;

  afterEach(() => {
    component?.dispose();
    component = undefined;
  });

  function create(): ShellRunComponent {
    component = new ShellRunComponent(() => {});
    return component;
  }

  function rows(n: number): string {
    return Array.from({ length: n }, (_, i) => `row-${String(i + 1).padStart(2, '0')}`).join('\n');
  }

  it('collapses finished output to the first 10 visual rows with an expand hint', () => {
    const c = create();
    c.finish(rows(30), '', false);
    const rendered = stripTheme(c.render(80).join('\n'));
    expect(rendered).toContain('… (20 more lines, ctrl+o to expand)');
    expect(rendered).toContain('row-01');
    expect(rendered).toContain('row-10');
    expect(rendered).not.toContain('row-11');
  });

  it('renders short finished output in full without a hint', () => {
    const c = create();
    c.finish(rows(10), '', false);
    const rendered = stripTheme(c.render(80).join('\n'));
    expect(rendered).toContain('row-01');
    expect(rendered).toContain('row-10');
    expect(rendered).not.toContain('more lines');
  });

  it('setExpanded toggles the finished view', () => {
    const c = create();
    c.finish(rows(30), '', false);

    c.setExpanded(true);
    const expanded = stripTheme(c.render(80).join('\n'));
    expect(expanded).toContain('row-30');
    expect(expanded).not.toContain('more lines');

    c.setExpanded(false);
    const collapsed = stripTheme(c.render(80).join('\n'));
    expect(collapsed).toContain('… (20 more lines, ctrl+o to expand)');
    expect(collapsed).not.toContain('row-11');
  });

  it('expands the running view via setExpanded', () => {
    const c = create();
    c.appendOutput(rows(10));

    c.setExpanded(true);
    const expanded = stripTheme(c.render(80).join('\n'));
    expect(expanded).toContain('row-01');
    expect(expanded).toContain('row-10');
    expect(expanded).toContain('(ctrl+b to run in background)');
    expect(expanded).not.toContain('+5 lines');

    c.setExpanded(false);
    const collapsed = stripTheme(c.render(80).join('\n'));
    expect(collapsed).toContain('+5 lines');
    expect(collapsed).not.toContain('row-01');
  });

  it('carries the expanded state over to the finished view', () => {
    const c = create();
    c.appendOutput(rows(10));
    c.setExpanded(true);

    c.finish(rows(30), '', false);
    const finished = stripTheme(c.render(80).join('\n'));
    expect(finished).toContain('row-30');
    expect(finished).not.toContain('more lines');
  });

  it('flags a truncated buffer in the expanded running view', () => {
    const c = create();
    c.appendOutput('x'.repeat(300 * 1024));
    c.setExpanded(true);
    const rendered = stripTheme(c.render(80).join('\n'));
    expect(rendered).toContain('… (output truncated)');
  });

  it('keeps the backgrounded view when toggled', () => {
    const c = create();
    c.finishBackgrounded();
    c.setExpanded(true);
    const rendered = stripTheme(c.render(80).join('\n'));
    expect(rendered).toContain('Moved to background.');
  });

  it('collapses failed output the same way instead of auto-expanding', () => {
    const c = create();
    c.finish(rows(30), 'boom', true);
    const collapsed = stripTheme(c.render(80).join('\n'));
    expect(collapsed).toContain('… (21 more lines, ctrl+o to expand)');

    c.setExpanded(true);
    const expanded = stripTheme(c.render(80).join('\n'));
    expect(expanded).toContain('boom');
  });
});

describe('ShellRunComponent hasHiddenContent', () => {
  let component: ShellRunComponent | undefined;

  afterEach(() => {
    component?.dispose();
    component = undefined;
  });

  function create(): ShellRunComponent {
    component = new ShellRunComponent(() => {});
    return component;
  }

  it('reports hidden rows while the running tail leaves earlier output behind', () => {
    const c = create();
    c.appendOutput('one\ntwo\nthree\n');
    expect(c.hasHiddenContent()).toBe(false);
    c.appendOutput('four\nfive\nsix\nseven\n');
    expect(c.hasHiddenContent()).toBe(true);
  });

  it('follows the finished preview cap after a collapsed render', () => {
    const c = create();
    c.finish(Array.from({ length: 20 }, (_, i) => `row ${String(i + 1)}`).join('\n'), '', false);
    c.render(100);
    expect(c.hasHiddenContent()).toBe(true);

    const short = create();
    short.finish('done', '', false);
    short.render(100);
    expect(short.hasHiddenContent()).toBe(false);
  });

  it('does not advertise ctrl+o when only one row would hide', () => {
    const c = create();
    c.finish(Array.from({ length: 11 }, (_, i) => `row ${String(i + 1)}`).join('\n'), '', false);
    c.render(100);
    expect(c.hasHiddenContent()).toBe(false);

    const foldable = create();
    foldable.finish(Array.from({ length: 12 }, (_, i) => `row ${String(i + 1)}`).join('\n'), '', false);
    foldable.render(100);
    expect(foldable.hasHiddenContent()).toBe(true);
  });
});

describe('ShellRunComponent hasHiddenContent when finished while expanded', () => {
  let component: ShellRunComponent | undefined;

  afterEach(() => {
    component?.dispose();
    component = undefined;
  });

  it('still reports the rows a collapse would hide, without a prior collapsed render', () => {
    component = new ShellRunComponent(() => {});
    component.setExpanded(true);
    component.finish(Array.from({ length: 20 }, (_, i) => `row ${String(i + 1)}`).join('\n'), '', false);
    component.render(100);
    expect(component.hasHiddenContent()).toBe(true);
  });
});

const screens: TuiDomScreen[] = [];

function openAtWidth(run: ShellRunComponent, surface: Surface, width: number): () => string[] {
  if (surface === 'regular') return openMessage(run, surface, width);
  const screen = new TuiDomScreen(new VirtualTerminal(width, 40));
  screens.push(screen);
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.setLayoutRoot(new VStack([{ component: run, basis: 'auto' }]));
  screen.start();
  return () => {
    screen.renderNow();
    return renderElementToAnsiLines(run[DOM_ELEMENT](), width)
      .map((line) => stripVTControlCharacters(line).trimEnd())
      .filter((line) => line.length > 0);
  };
}

describe.each(SURFACES)('a command the user runs with ! on the %s screen', (surface) => {
  afterEach(() => {
    for (const screen of screens.splice(0)) screen.stop();
    vi.useRealTimers();
  });

  function start(width?: number) {
    vi.useFakeTimers();
    const run = new ShellRunComponent(() => {});
    return { run, lines: width === undefined ? openMessage(run, surface) : openAtWidth(run, surface, width) };
  }

  const hint = '  (ctrl+b to run in background)';

  it('counts the seconds while nothing has been printed and stops once it moves to the background', () => {
    const { run, lines } = start();
    expect(lines()).toEqual(['  Running…', '  (0s)', hint]);

    vi.advanceTimersByTime(3000);
    expect(lines()).toEqual(['  Running…', '  (3s)', hint]);
    expect(run.hasHiddenContent()).toBe(false);

    run.finishBackgrounded();
    expect(lines()).toEqual(['  Moved to background.']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the last five lines while running and all of them once expanded', () => {
    const { run, lines } = start();
    const output = Array.from({ length: 5 }, (_, index) => `line ${String(index + 1)}`);
    run.appendOutput(`${output.join('\n')}\n`);
    expect(lines()).toEqual([...output.map((line) => `  ${line}`), '  (0s)', hint]);
    expect(run.hasHiddenContent()).toBe(false);

    run.appendOutput('line 6\nline 7\n');
    output.push('line 6', 'line 7');
    expect(lines()).toEqual([...output.slice(2).map((line) => `  ${line}`), '  +2 lines (0s)', hint]);
    expect(run.hasHiddenContent()).toBe(true);

    run.setExpanded(true);
    expect(lines()).toEqual([...output.map((line) => `  ${line}`), '  (0s)', hint]);
  });

  it('says that the beginning was dropped when a running command has printed too much', () => {
    const { run, lines } = start();
    run.appendOutput(`first line\n${'x'.repeat(256 * 1024)}`);
    run.appendOutput('\nlast line\n');
    run.setExpanded(true);

    const shown = lines();
    expect(shown[0]).toBe('  … (output truncated)');
    expect(shown.slice(-3)).toEqual(['  last line', '  (0s)', hint]);
    expect(shown.join('\n')).not.toContain('first line');
    expect(run.hasHiddenContent()).toBe(true);
  });

  it('knows that a long finished line is cut on a narrow screen and not on a wide one', () => {
    const longLine = Array.from({ length: 60 }, (_, index) => `word${String(index)}`).join(' ');
    const narrow = start(20);
    narrow.run.finish(longLine, '', false);
    expect(narrow.lines().join('\n')).not.toContain('word59');
    expect(narrow.run.hasHiddenContent()).toBe(true);

    narrow.run.setExpanded(true);
    expect(narrow.lines().join('\n')).toContain('word59');

    const wide = start(120);
    wide.run.finish(longLine, '', false);
    expect(wide.lines().join('\n')).toContain('word59');
    expect(wide.run.hasHiddenContent()).toBe(false);
  });
});

describe('a running command on TuiDomScreen', () => {
  it.each([false, true])('keeps the output selected while more of it is printed, expanded: %s', async (expanded) => {
    const copied: string[] = [];
    const terminal = new VirtualTerminal(40, 12);
    const screen = new TuiDomScreen(terminal, {
      copySelection: async (text) => {
        copied.push(text);
        return true;
      },
    });
    screen.document.theme = documentTheme(currentTheme.palette);
    const run = new ShellRunComponent(() => {
      screen.requestRender();
    });
    try {
      run.setExpanded(expanded);
      run.appendOutput('compiling\nlinking');
      screen.setLayoutRoot(new VStack([{ component: run, basis: 'auto' }]));
      screen.start();
      await terminal.waitForRender();
      const row = terminal.getViewport().findIndex((line) => line.includes('linking'));
      terminal.sendInput(`\u001B[<0;3;${String(row)}M`);
      terminal.sendInput(`\u001B[<32;9;${String(row + 1)}M`);
      terminal.sendInput(`\u001B[<0;9;${String(row + 1)}m`);
      await terminal.waitForRender();
      expect(copied).toEqual(['compiling\nlinking']);

      for (const more of [' the app', '\n', 'done\n']) {
        run.appendOutput(more);
        await terminal.waitForRender();
        await screen.copyActiveSelectionToClipboard();
        expect(copied.splice(1)).toEqual(['compiling\nlinking']);
      }
      expect(terminal.getViewport().slice(row - 1, row + 2).map((line) => line.trimEnd())).toEqual([
        '  compiling',
        '  linking the app',
        '  done',
      ]);
    } finally {
      run.dispose();
      screen.stop();
    }
  });
});
