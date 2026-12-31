// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { UIQuestion } from '../../src/renderer/core/client/types';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import { useLiveUi } from './support/liveUi';

function sourceStyle(path: string): string {
  const source = readFileSync(resolve(__dirname, '../../src/renderer', path), 'utf8');
  return [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n');
}

const styles = document.createElement('style');

beforeAll(() => {
  styles.textContent = [
    ':root { --space-2: 8px; --space-4: 16px; --safe-left: 0px; --safe-right: 0px; }',
    sourceStyle('components/chat/ChatDock.vue'),
    sourceStyle('features/chat/QuestionCard.vue'),
    sourceStyle('components/chat/ApprovalCard.vue'),
    readFileSync(resolve(__dirname, '../../src/renderer/features/lib/dock-card.css'), 'utf8'),
    sourceStyle('features/composer/Composer.vue'),
    '.chat-dock.align-center { --dock-inline-left: 52px; --dock-inline-right: 52px; }',
  ].join('\n').replaceAll(':deep(', '(');
  document.head.append(styles);
});

afterAll(() => styles.remove());

function sideTokens(shorthand: string): string[] {
  const parts = shorthand.match(/var\((?:[^()]|\([^()]*\))*\)|[^\s]+/g) ?? [];
  if (parts.length === 1) return [parts[0]!, parts[0]!, parts[0]!, parts[0]!];
  if (parts.length === 2) return [parts[0]!, parts[1]!, parts[0]!, parts[1]!];
  return parts;
}

function resolvePx(expression: string, scope: Element, depth = 0): number {
  if (depth > 10) throw new Error(`Circular CSS variable reference: ${expression}`);
  const match = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(expression.trim());
  if (match === null) return Number.parseFloat(expression);
  const raw = getComputedStyle(scope).getPropertyValue(match[1]!).trim() || match[2] || '0';
  return resolvePx(raw, scope, depth + 1);
}

function horizontalInset(el: Element, property: 'margin' | 'padding', scope: Element): { left: number; right: number } {
  if (property === 'margin') {
    const inline = getComputedStyle(el).getPropertyValue('margin-inline').trim();
    if (inline !== '') {
      const tokens = sideTokens(inline);
      return { left: resolvePx(tokens[0]!, scope), right: resolvePx(tokens[1] ?? tokens[0]!, scope) };
    }
  }
  const tokens = sideTokens(getComputedStyle(el)[property]);
  if (tokens.length === 0) return { left: Number.NaN, right: Number.NaN };
  return { left: resolvePx(tokens[3]!, scope), right: resolvePx(tokens[1]!, scope) };
}

const idleDock = {
  dockPanel: null,
  bashTasks: [],
  subagentTasks: [],
  bashRunning: 0,
  subagentRunning: 0,
  todoDoneCount: 0,
  hasDockWork: false,
  todos: [],
};

const question: UIQuestion = {
  questionId: 'question-1',
  sessionId: 'session-1',
  questions: [{ id: 'q-0', question: 'Continue?', options: [{ id: 'yes', label: 'Yes' }], multiSelect: false }],
};

const ui = useLiveUi();

describe('ChatDock card alignment', () => {
  it('insets question and approval cards horizontally to match the composer', async () => {
    for (const props of [
      { pendingQuestion: question, cardSelector: '.qcard' },
      { pendingApproval: { approvalId: 'a-1', block: { kind: 'shell' as const, command: 'git status', language: 'bash' } }, cardSelector: '.appr' },
    ]) {
      const { host, unmount } = await ui.mount(ChatDock, { ...idleDock, ...props });
      const dock = host.querySelector('.chat-dock')!;
      const composer = host.querySelector('.composer')!;
      const card = host.querySelector(props.cardSelector)!;
      const composerInset = horizontalInset(composer, 'padding', dock);

      expect(composerInset).toEqual({ left: 52, right: 52 });
      expect(horizontalInset(card, 'margin', dock)).toEqual(composerInset);
      unmount();
    }
  });
});
