import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveComposerBinding } from '@moonshot-ai/app-client/contracts';

interface Evidence {
  readonly file: string;
  readonly testName: string;
}

interface Disposition {
  readonly prefix?: string;
  readonly ids?: readonly string[];
  readonly evidence: Evidence;
}

const GROUPS: readonly Disposition[] = [
  {
    ids: ['tui.input.newLine'],
    evidence: {
      file: 'packages/app-client/test/composer-keymap.test.ts',
      testName: 'shift+enter inserts a newline',
    },
  },
  {
    ids: ['tui.input.submit'],
    evidence: {
      file: 'packages/app-client/test/composer-keymap.test.ts',
      testName: 'enter sends when the composer is collapsed',
    },
  },
  {
    ids: ['tui.input.tab'],
    evidence: {
      file: 'packages/app-components/test/composerInlineSlash.test.ts',
      testName: 'completes through the slash word when Tab is pressed at an interior caret',
    },
  },
  {
    ids: ['tui.input.copy'],
    evidence: {
      file: 'packages/app-client/test/composer-keymap.test.ts',
      testName: 'never swallows shift+enter',
    },
  },
  {
    prefix: 'tui.editor.',
    evidence: {
      file: 'packages/app-client/test/composer-keymap.test.ts',
      testName: 'never swallows shift+enter',
    },
  },
  {
    prefix: 'tui.select.',
    evidence: {
      file: 'packages/app-ui/test/menuNavigation.test.ts',
      testName: 'wraps at both ends and supports tab direction',
    },
  },
  {
    ids: ['tui.altScreen.search'],
    evidence: {
      file: 'packages/app-core/test/transcriptSearch.test.ts',
      testName: 'matches Cmd+F on Apple platforms and Ctrl+F elsewhere',
    },
  },
  {
    ids: ['tui.altScreen.searchClose'],
    evidence: {
      file: 'packages/app-ui/test/menuNavigation.test.ts',
      testName: 'handles no focused item, empty menus and unrelated keys',
    },
  },
  {
    prefix: 'tui.altScreen.',
    evidence: {
      file: 'packages/app-components/test/transcriptList.test.ts',
      testName: 'exposes list semantics and keyboard navigation between rows',
    },
  },
];

const SOURCE = resolve(process.cwd(), '../../packages/pi-tui/src/keybindings.ts');

function tuiKeybindingIds(): string[] {
  const text = readFileSync(SOURCE, 'utf8');
  return [...text.matchAll(/"(tui\.[^"]+)": \{/g)].map((match) => match[1] ?? '');
}

function evidenceFor(id: string): Evidence | undefined {
  for (const group of GROUPS) {
    if (group.ids?.includes(id) === true) return group.evidence;
    if (group.prefix !== undefined && id.startsWith(group.prefix)) return group.evidence;
  }
  return undefined;
}

function keyEvent(init: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init } as KeyboardEvent;
}

function evidenceViolations(): string[] {
  const repoRoot = resolve(process.cwd(), '../..');
  const violations: string[] = [];
  for (const id of tuiKeybindingIds()) {
    const evidence = evidenceFor(id);
    if (evidence === undefined) {
      violations.push(`${id}: missing disposition`);
      continue;
    }
    const testPath = resolve(repoRoot, evidence.file);
    if (!existsSync(testPath)) {
      violations.push(`${id}: missing ${evidence.file}`);
      continue;
    }
    if (!readFileSync(testPath, 'utf8').includes(evidence.testName)) {
      violations.push(`${id}: test name missing from ${evidence.file}`);
    }
  }
  return violations;
}

describe('TUI keybinding dispositions', () => {
  it('maps every TUI keybinding to a desktop disposition', () => {
    const ids = tuiKeybindingIds();
    expect(ids).toHaveLength(47);
    expect(ids.filter((id) => evidenceFor(id) === undefined)).toEqual([]);
  });

  it('keeps every disposition backed by an existing test', () => {
    expect(evidenceViolations()).toEqual([]);
  });

  it('keeps composer newline and submit behavior on the desktop keymap', () => {
    const newline = resolveComposerBinding('newline', { expanded: false });
    expect(newline?.matches(keyEvent({ key: 'Enter', shiftKey: true }))).toBe(true);
    const send = resolveComposerBinding('send', { expanded: false });
    expect(send?.matches(keyEvent({ key: 'Enter' }))).toBe(true);
  });
});
