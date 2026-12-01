import { afterEach, describe, expect, it } from 'bun:test';

import chalk from 'chalk';

import { ShellRunComponent } from '#/tui/components/messages/shell-run';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';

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
      for (let i = 0; i < 20; i++) c.append(chunk);
      c.render(100);
    }).not.toThrow();
  });

  it('finish switches to the final view and ignores later appends', () => {
    const c = create();
    c.finish('final output', '', false);
    c.append('should be ignored');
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
      c.append('late');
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
      c.append('output');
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
    c.append(rows(10));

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
    c.append(rows(10));
    c.setExpanded(true);

    c.finish(rows(30), '', false);
    const finished = stripTheme(c.render(80).join('\n'));
    expect(finished).toContain('row-30');
    expect(finished).not.toContain('more lines');
  });

  it('flags a truncated buffer in the expanded running view', () => {
    const c = create();
    c.append('x'.repeat(300 * 1024));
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
    c.append('one\ntwo\nthree\n');
    expect(c.hasHiddenContent()).toBe(false);
    c.append('four\nfive\nsix\nseven\n');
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
    foldable.finish(
      Array.from({ length: 12 }, (_, i) => `row ${String(i + 1)}`).join('\n'),
      '',
      false,
    );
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
    component.finish(
      Array.from({ length: 20 }, (_, i) => `row ${String(i + 1)}`).join('\n'),
      '',
      false,
    );
    component.render(100);
    expect(component.hasHiddenContent()).toBe(true);
  });
});

describe('ShellRunComponent line-count caching', () => {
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

  it('keeps the preview cap boundary the same across repeated probes and a rebuild', () => {
    const atCap = create();
    // 11 physical lines hides one row, which the hint row replaces.
    atCap.finish(rows(11), '', false);
    atCap.render(80);
    expect(atCap.hasHiddenContent()).toBe(false);
    expect(atCap.hasHiddenContent()).toBe(false);

    const overCap = create();
    overCap.finish(rows(12), '', false);
    overCap.render(80);
    expect(overCap.hasHiddenContent()).toBe(true);
    // The cached count survives the rebuild a theme switch triggers.
    overCap.invalidate();
    expect(overCap.hasHiddenContent()).toBe(true);
  });
});

describe('ShellRunComponent incremental sanitizing', () => {
  let component: ShellRunComponent | undefined;

  afterEach(() => {
    component?.dispose();
    component = undefined;
  });

  function create(): ShellRunComponent {
    component = new ShellRunComponent(() => {});
    return component;
  }

  function readClean(c: ShellRunComponent): string {
    return (c as unknown as { clean: string }).clean;
  }

  it('strips a control sequence that straddles two chunks', () => {
    const c = create();
    c.append('before\u001B[3');
    c.append('1mafter\n');
    const rendered = stripTheme(c.render(100).join('\n'));
    expect(rendered).toContain('beforeafter');
    expect(rendered).not.toContain('[31m');
  });

  it('strips an OSC that straddles two chunks', () => {
    const c = create();
    c.append('head\u001B]0;ti');
    c.append('tle\u0007tail\n');
    const rendered = stripTheme(c.render(100).join('\n'));
    expect(rendered).toContain('headtail');
    expect(rendered).not.toContain('title');
  });

  it('strips an OSC whose string terminator straddles two chunks', () => {
    const c = create();
    c.append('a\u001B]0;t\u001B');
    c.append('\\b\n');
    const rendered = stripTheme(c.render(100).join('\n'));
    expect(rendered).toContain('ab');
    expect(rendered).not.toContain('0;t');
  });

  it('sanitizes only the arriving chunk instead of the whole buffer', () => {
    const c = create();
    c.append('first\n');
    expect(readClean(c)).toBe('first\n');
    c.append('second\n');
    expect(readClean(c)).toBe('first\nsecond\n');
    expect((c as unknown as { pendingRaw: string }).pendingRaw).toBe('');
  });
});

describe('ShellRunComponent theme repaint', () => {
  let component: ShellRunComponent | undefined;

  afterEach(() => {
    component?.dispose();
    component = undefined;
  });

  /** The truecolor foreground sequence chalk emits for a `#rrggbb` value. */
  function fgCode(hex: string): string {
    const r = Number.parseInt(hex.slice(1, 3), 16);
    const g = Number.parseInt(hex.slice(3, 5), 16);
    const b = Number.parseInt(hex.slice(5, 7), 16);
    return `\u001B[38;2;${r};${g};${b}m`;
  }

  it('rebuilds a finished card from the active palette when invalidated', () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      component = new ShellRunComponent(() => {});
      component.finish('done', '', false);
      const before = component.render(80).join('\n');
      expect(before).toContain(fgCode(darkColors.textDim));

      currentTheme.setPalette(lightColors, 'light');
      // The render cache still holds the old palette's colours until the
      // component is told to rebuild.
      expect(component.render(80).join('\n')).toBe(before);

      component.invalidate();
      const after = component.render(80).join('\n');
      expect(after).toContain(fgCode(lightColors.textDim));
      expect(after).not.toContain(fgCode(darkColors.textDim));
    } finally {
      currentTheme.setPalette(darkColors, 'dark');
      chalk.level = previousLevel;
    }
  });

  it('re-renders the running label from the active palette when invalidated', () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      component = new ShellRunComponent(() => {});
      component.append('working\n');
      expect(component.render(80).join('\n')).toContain(fgCode(darkColors.textDim));

      currentTheme.setPalette(lightColors, 'light');
      component.invalidate();
      const after = component.render(80).join('\n');
      expect(after).toContain(fgCode(lightColors.textDim));
      expect(after).not.toContain(fgCode(darkColors.textDim));
    } finally {
      currentTheme.setPalette(darkColors, 'dark');
      chalk.level = previousLevel;
    }
  });
});
