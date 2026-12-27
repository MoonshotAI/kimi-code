import type { ManagedWorkspace } from '@moonshot-ai/kimi-code-sdk';
import type { TuiMouseEvent } from '@moonshot-ai/pi-tui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceSelectorComponent } from '#/tui/components/dialogs/workspace-selector';
import { setLocale } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';

const ANSI = /\u001B\[[0-9;]*m/g;
const strip = (line: string): string => line.replaceAll(ANSI, '');
const ESC = String.fromCodePoint(27);
const DOWN = `${ESC}[B`;
const UP = `${ESC}[A`;

const sampleWorkspaces: readonly ManagedWorkspace[] = [
  {
    kind: 'personal',
    key: 'personal',
    target: { kind: 'personal' },
    name: 'Alice',
    kindLabel: 'Personal workspace',
    current: false,
    disabled: false,
    switchable: true,
    roles: ['ROLE_OWNER'],
  },
  {
    kind: 'business',
    key: 'business:1a17b651-36a2-8eb5-8000-00006b62410d',
    target: { kind: 'business', businessId: '1a17b651-36a2-8eb5-8000-00006b62410d' },
    businessId: '1a17b651-36a2-8eb5-8000-00006b62410d',
    name: 'Acme Corp',
    status: 'STATUS_ACTIVE',
    kindLabel: 'Business workspace',
    current: true,
    disabled: false,
    switchable: true,
    roles: ['ROLE_OWNER'],
  },
  {
    kind: 'business',
    key: 'business:1a17c06a-1782-8010-8000-00006321ed0b',
    target: { kind: 'business', businessId: '1a17c06a-1782-8010-8000-00006321ed0b' },
    businessId: '1a17c06a-1782-8010-8000-00006321ed0b',
    name: 'Acme Corp',
    status: 'STATUS_DISABLED',
    kindLabel: 'Business workspace',
    current: false,
    disabled: true,
    switchable: false,
    roles: ['ROLE_MEMBER'],
  },
];

function renderPlain(selector: WorkspaceSelectorComponent, width = 120): string {
  return selector.render(width).map(strip).join('\n');
}

function mouse(
  type: TuiMouseEvent['type'],
  y: number,
  wheelDelta?: number,
): TuiMouseEvent {
  return {
    type,
    button: type === 'move' || type === 'wheel' ? 'none' : 'left',
    x: 4,
    y,
    screenX: 4,
    screenY: y,
    width: 120,
    height: 12,
    shift: false,
    alt: false,
    ctrl: false,
    wheelDelta,
  };
}

afterEach(() => {
  vi.useRealTimers();
  setLocale('en');
});

describe('WorkspaceSelectorComponent', () => {
  it('focuses the current workspace, omits business id suffixes on duplicate names, and marks disabled entries', () => {
    const selector = new WorkspaceSelectorComponent({
      workspaces: sampleWorkspaces,
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });

    const out = renderPlain(selector);
    expect(out).toContain('Switch workspace  (type to search)');
    expect(out).toContain('↑↓ navigate · Enter select · Esc cancel');
    expect(out).toMatch(/Alice\s+Personal workspace/);
    expect(out).toMatch(/❯ Acme Corp\s+Business workspace ← current/);
    expect(out).toMatch(/Acme Corp\s+Business workspace\s+disabled/);
    expect(out).not.toContain('6b62410d');
    expect(out).not.toContain('6321ed0b');
  });

  it('renders "Not set" for unnamed business workspaces and matches the fallback in search', () => {
    const current = sampleWorkspaces[1]!;
    if (current.kind !== 'business') throw new Error('Expected business fixture');
    const unnamed: ManagedWorkspace = {
      ...current,
      key: 'business:biz_unnamed',
      target: { kind: 'business', businessId: 'biz_unnamed' },
      businessId: 'biz_unnamed',
      name: '   ',
      current: false,
    };
    const selector = new WorkspaceSelectorComponent({
      workspaces: [sampleWorkspaces[0]!, unnamed],
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });

    expect(renderPlain(selector)).toMatch(/Not set\s+Business workspace/);

    for (const ch of 'Not set') selector.handleInput(ch);
    const filtered = renderPlain(selector);
    expect(filtered).toContain('1 / 2');
    expect(filtered).toMatch(/❯ Not set\s+Business workspace/);
    expect(filtered).not.toContain('Alice');
  });

  it.each(['企业空间', 'business'])('finds the business workspaces in the Chinese panel: %s', (query) => {
    setLocale('zh');
    const selector = new WorkspaceSelectorComponent({
      workspaces: sampleWorkspaces,
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });

    for (const ch of query) selector.handleInput(ch);

    expect(renderPlain(selector)).toContain('Acme Corp');
    expect(renderPlain(selector)).not.toContain('Alice');
  });

  it('blocks selecting a disabled business workspace and shows an inline warning', () => {
    const onSelect = vi.fn();
    const selector = new WorkspaceSelectorComponent({
      workspaces: sampleWorkspaces,
      onSelect,
      onCancel: vi.fn(),
    });

    selector.handleInput(DOWN);
    selector.handleInput('\r');

    expect(onSelect).not.toHaveBeenCalled();
    expect(renderPlain(selector)).toContain(
      'This business workspace is disabled and cannot be selected.',
    );
  });

  it('shows the Chinese warning on a disabled workspace until the selection moves', () => {
    setLocale('zh');
    const onSelect = vi.fn();
    const selector = new WorkspaceSelectorComponent({
      workspaces: sampleWorkspaces,
      onSelect,
      onCancel: vi.fn(),
    });
    const warning = '这个企业空间已停用，无法选择。';

    selector.handleInput(DOWN);
    expect(renderPlain(selector)).not.toContain(warning);
    selector.handleInput('\r');
    expect(onSelect).not.toHaveBeenCalled();
    expect(renderPlain(selector)).toContain(warning);
    selector.handleInput(UP);
    expect(renderPlain(selector)).not.toContain(warning);
  });

  it('clears the search query on the first Esc and cancels on the second Esc', () => {
    const onCancel = vi.fn();
    const onSelect = vi.fn();
    const selector = new WorkspaceSelectorComponent({
      workspaces: sampleWorkspaces,
      onSelect,
      onCancel,
    });

    selector.handleInput('P');
    selector.handleInput('e');
    selector.handleInput('r');
    expect(renderPlain(selector)).toContain('Search: Per');

    selector.handleInput(ESC);
    expect(onCancel).not.toHaveBeenCalled();
    expect(renderPlain(selector)).not.toContain('Search:');

    for (const ch of '6b62410d') selector.handleInput(ch);
    expect(renderPlain(selector)).toContain('No matches');
    selector.handleInput(ESC);

    selector.handleInput(ESC);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('supports fullscreen mouse focus, hover, wheel navigation, click selection, and disabled click blocking', () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    const selector = new WorkspaceSelectorComponent({
      workspaces: sampleWorkspaces,
      onSelect,
      onCancel: vi.fn(),
    });

    selector.focused = true;
    const focusedLines = selector.render(120);
    selector.focused = false;
    expect(selector.render(120)).toEqual(focusedLines.map((line) => currentTheme.fade(line)));

    const plainLines = focusedLines.map(strip);
    const personalRow = plainLines.findIndex((line) => line.includes('Personal workspace'));
    const disabledRow = plainLines.findIndex((line) => line.includes('disabled'));

    expect(selector.handleMouse(mouse('click', personalRow))).toEqual({
      handled: true,
      focus: true,
    });
    expect(onSelect).not.toHaveBeenCalled();

    selector.focused = true;
    expect(selector.handleMouse(mouse('click', personalRow))).toEqual({
      handled: true,
    });
    expect(onSelect).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);

    expect(selector.handleMouse(mouse('move', disabledRow))).toEqual({
      handled: true,
      render: true,
    });
    for (const type of ['press', 'release', 'click'] as const) {
      selector.handleMouse(mouse(type, disabledRow));
    }
    expect(onSelect).not.toHaveBeenCalled();
    expect(renderPlain(selector)).toContain(
      'This business workspace is disabled and cannot be selected.',
    );

    expect(selector.handleMouse(mouse('wheel', disabledRow, -1))).toEqual({
      handled: true,
      render: true,
    });
    expect(renderPlain(selector)).not.toContain(
      'This business workspace is disabled and cannot be selected.',
    );

    const refreshedRows = selector.render(120).map(strip);
    const nextPersonalRow = refreshedRows.findIndex((line) => line.includes('Personal workspace'));
    for (const type of ['press', 'release', 'click'] as const) {
      selector.handleMouse(mouse(type, nextPersonalRow));
    }
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(sampleWorkspaces[0]);
  });
});
