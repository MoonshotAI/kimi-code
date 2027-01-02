import { TuiDomScreen, visibleWidth } from '@moonshot-ai/pi-tui';
import { renderElementToAnsiLines, type Box } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { TruncatedOutputComponent } from '#/tui/components/messages/tool-renderers/truncated';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { setRenderCacheEnabled } from '#/tui/utils/render-cache';


function strip(text: string): string {
  return text.replaceAll(/\[[0-9;]*m/g, '');
}

describe('TruncatedOutputComponent', () => {
  it('indents content and the truncation hint by the configured amount', () => {
    const component = new TruncatedOutputComponent(['a', 'b', 'c', 'd', 'e'].join('\n'), {
      expanded: false,
      isError: false,
      maxLines: 2,
      indent: 6,
    });

    const lines = strip(component.render(80).join('\n')).split('\n');
    expect(lines[0]?.startsWith('      a')).toBe(true);
    expect(lines[1]?.startsWith('      b')).toBe(true);
    expect(lines[2]).toBe('      … (3 more lines, ctrl+o to expand)');
  });

  it('defaults to a two-space indent for both content and hint', () => {
    const component = new TruncatedOutputComponent('x\ny\nz', {
      expanded: false,
      isError: false,
      maxLines: 1,
    });

    const lines = strip(component.render(80).join('\n')).split('\n');
    expect(lines[0]?.startsWith('  x')).toBe(true);
    expect(lines[1]).toBe('  … (2 more lines, ctrl+o to expand)');
  });

  it('omits the ctrl+o promise when expandHint is false', () => {
    const component = new TruncatedOutputComponent('a\nb\nc\nd', {
      expanded: false,
      isError: false,
      maxLines: 2,
      indent: 4,
      expandHint: false,
    });

    const lines = strip(component.render(80).join('\n')).split('\n');
    expect(lines[2]).toBe('    … (2 more lines)');
  });

  it('renders all lines without a hint when expanded', () => {
    const component = new TruncatedOutputComponent('a\nb\nc\nd', {
      expanded: true,
      isError: false,
      maxLines: 2,
      indent: 4,
    });

    const out = strip(component.render(80).join('\n'));
    expect(out).toContain('d');
    expect(out).not.toContain('more lines, ctrl+o');
  });

  it('shows a single overflow line instead of swapping it for a same-height hint', () => {
    const component = new TruncatedOutputComponent('a\nb\nc\nd', {
      expanded: false,
      isError: false,
      maxLines: 3,
    });

    const lines = strip(component.render(80).join('\n')).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[3]).toContain('d');
    expect(lines.some((line) => line.includes('more lines'))).toBe(false);
    expect(component.wasTruncated()).toBe(false);
  });

  it('collapses once folding saves at least one row', () => {
    const component = new TruncatedOutputComponent('a\nb\nc\nd\ne', {
      expanded: false,
      isError: false,
      maxLines: 3,
    });

    const lines = strip(component.render(80).join('\n')).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe('  … (2 more lines, ctrl+o to expand)');
    expect(component.wasTruncated()).toBe(true);
  });

  it('keeps the truncation footer within the requested render width', () => {
    const output = Array.from({ length: 20 }, (_, i) => `line ${String(i)}`).join('\n');
    const component = new TruncatedOutputComponent(output, {
      expanded: false,
      isError: false,
      maxLines: 3,
      indent: 2,
    });

    for (const line of component.render(37)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(37);
    }
  });

  it('renders output verbatim, including literal <system> text in file content', () => {
    const component = new TruncatedOutputComponent(
      '<system>literal text from a user file</system>\n<image path="/tmp/x.png">',
      { expanded: true, isError: false },
    );
    const out = strip(component.render(80).join('\n'));
    expect(out).toContain('<system>literal text from a user file</system>');
    expect(out).toContain('<image path="/tmp/x.png">');
  });

  it('slices DOM output on exact wrapped token boundaries for head, tail, and ANSI SGR sequences matching render(width)', () => {
    const stripAllAnsi = (text: string): string =>
      text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g, '');

    const screen = new TuiDomScreen(new VirtualTerminal(40, 10));
    screen.document.theme = documentTheme(currentTheme.palette);
    const renderDom = (box: Box, width: number): string[] => {
      screen.document.root.replaceChildren(box);
      return renderElementToAnsiLines(box, width).map((line) => stripAllAnsi(line).trimEnd());
    };

    const headWordWrap = new TruncatedOutputComponent('first\nhello world\nthird\nfourth', {
      expanded: false,
      isError: false,
      maxLines: 2,
      indent: 2,
    });
    const legacyHead = headWordWrap.render(11).map((line) => stripAllAnsi(line).trimEnd());
    const domHead = renderDom(headWordWrap.createDomElement(11), 11);
    expect(domHead).toEqual(legacyHead);
    expect(domHead[1]).toBe('  hello');

    const tailWrapped = new TruncatedOutputComponent('alpha\n123456789012345', {
      expanded: false,
      isError: false,
      maxLines: 1,
      indent: 2,
      tail: true,
    });
    const legacyTail = tailWrapped.render(14).map((line) => stripAllAnsi(line).trimEnd());
    const domTail = renderDom(tailWrapped.createDomElement(14), 14);
    expect(domTail).toEqual(legacyTail);
    expect(domTail[1]).toBe('  12345');

    const tabbed = new TruncatedOutputComponent('a\tb c\td e\tf g\th i\tj', {
      expanded: false,
      isError: false,
      maxLines: 2,
      indent: 2,
    });
    const legacyTabbed = tabbed.render(14).map((line) => stripAllAnsi(line).trimEnd());
    const domTabbed = renderDom(tabbed.createDomElement(14), 14);
    expect(domTabbed).toEqual(legacyTabbed);
    expect(domTabbed.slice(0, 2)).toEqual(['  a   b c', '  d e   f g']);

    const ansiHeavy = Array.from({ length: 5 }, (_, row) =>
      `\u001B[38;2;240;100;80mtok${String(row)}a\u001B[39m \u001B[1;32mtok${String(row)}b\u001B[22;39m`,
    ).join('\n');
    const ansiComp = new TruncatedOutputComponent(ansiHeavy, {
      expanded: false,
      isError: false,
      maxLines: 2,
      indent: 2,
    });
    const legacyAnsi = ansiComp.render(13).map((line) => stripAllAnsi(line).trimEnd());
    const domAnsi = renderDom(ansiComp.createDomElement(13), 13);
    expect(domAnsi).toEqual(legacyAnsi);
  });
});

describe('TruncatedOutputComponent render cache', () => {
  const output = ['a', 'b', 'c', 'd', 'e', 'f'].join('\n');
  const make = (tail = false) =>
    new TruncatedOutputComponent(output, { expanded: false, isError: false, maxLines: 2, tail });

  it('returns the same array when nothing changed between renders', () => {
    for (const tail of [false, true]) {
      const component = make(tail);
      const first = component.render(80);
      expect(component.render(80)).toBe(first);
    }
  });

  it('matches a fresh component after a width change and back', () => {
    const component = make();
    const wide = component.render(80);
    expect(component.render(5)).toEqual(make().render(5));
    expect(component.render(80)).toEqual(wide);
  });

  it('drops the cached lines on invalidate', () => {
    const component = make();
    const first = component.render(80);
    component.invalidate();
    const second = component.render(80);
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  describe('with the render cache disabled', () => {
    afterEach(() => setRenderCacheEnabled(true));

    it('renders again with equal text', () => {
      setRenderCacheEnabled(false);
      for (const tail of [false, true]) {
        const component = make(tail);
        const first = component.render(80);
        const second = component.render(80);
        expect(second).not.toBe(first);
        expect(second).toEqual(first);
      }
    });
  });
});
