import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '../../../src/renderer/core/client/types';
import { compileSearchQuery, compileSearchSegments, countCompiledMatches } from '../../../src/renderer/core/lib';
import { createTurnSearchIndexCache, extractTurnSearchSegments, type TurnSearchContext } from '../../../src/renderer/features/chat/turnSearchText';
import { msg } from './helpers/dom';

function makeContext(overrides: Partial<TurnSearchContext> = {}): TurnSearchContext {
  return {
    t: (key, params) => msg(key, params),
    locale: 'en',
    cwd: '/workspace',
    inspector: false,
    turnFolding: true,
    activityRunFolding: true,
    notifyUserEnabled: true,
    showDebugContext: false,
    streamingTurnId: null,
    latestNotifyToolCallId: undefined,
    isMobile: false,
    turnFilesInteractive: true,
    mediaLabels: { image: 'Image', video: 'Video' },
    pastedTextMeta: (n) => `${n} lines`,
    userTextContent: (turn) => turn.text || null,
    turnSnapshot: () => undefined,
    editRefillAttachments: (turn) => turn.attachments ?? [],
    fileAttachments: (turn) => (turn.attachments ?? []).filter((a) => a.kind === 'file'),
    rowState: () => undefined,
    turnFileChanges: () => undefined,
    browserContexts: new Map(),
    assistantRun: () => [],
    isAssistantRunEnd: () => true,
    assistantRunHasOutput: () => true,
    assistantRunFinalText: (index) => String(index),
    forkEntryAvailable: () => false,
    interruptedTurnId: null,
    isNextTurnSteered: () => false,
    steerReceiptText: () => '',
    turnTimeLabel: () => '',
    clampableUserTurns: new Set(),
    expandedUserTurns: new Set(),
    ...overrides,
  };
}

function countInTurn(turn: ChatTurn, query: string, overrides: Partial<TurnSearchContext> = {}): number {
  const segments = extractTurnSearchSegments(turn, 0, makeContext(overrides));
  return countCompiledMatches(compileSearchSegments(segments), compileSearchQuery(query)).count;
}

describe('extractTurnSearchSegments', () => {
  it('matches rendered markdown across inline formatting, headings, lists, tables, links, and code blocks', () => {
    const turn: ChatTurn = {
      id: 'a0',
      role: 'assistant',
      no: 1,
      text: [
        '---',
        'title: Deploy Guide',
        'tags:',
        '  - alpha',
        '  - beta',
        '---',
        '',
        '### Finding 1',
        '',
        'The ser**ver po**rt counts **twice** and `empty` [docs](https://hidden.example/secret-url) ![alt hidden](img.png).',
        '',
        '- Validate input',
        '- Keep retry count',
        '',
        '| Case | Before | After |',
        '|---|---|---|',
        '| cold | 420 ms | 180 ms |',
        '',
        '```ts',
        'export function step1_0(retries = 2) { return retries; }',
        '```',
        '',
        '```diff',
        '@@ -1 +1 @@',
        '-const oldName = 1;',
        '+const newName = 2;',
        '```',
      ].join('\n'),
    };

    expect(countInTurn(turn, 'Deploy Guide')).toBe(1);
    expect(countInTurn(turn, 'alpha')).toBe(1);
    expect(countInTurn(turn, 'Finding 1')).toBe(1);
    expect(countInTurn(turn, '###')).toBe(0);
    expect(countInTurn(turn, 'server port')).toBe(1);
    expect(countInTurn(turn, 'twice')).toBe(1);
    expect(countInTurn(turn, '**twice**')).toBe(0);
    expect(countInTurn(turn, 'docs')).toBe(1);
    expect(countInTurn(turn, 'secret-url')).toBe(0);
    expect(countInTurn(turn, 'alt hidden')).toBe(0);
    expect(countInTurn(turn, '420 ms')).toBe(1);
    expect(countInTurn(turn, 'cold 420 ms')).toBe(0);
    expect(countInTurn(turn, 'TypeScript')).toBe(1);
    expect(countInTurn(turn, 'step1_0')).toBe(1);
    expect(countInTurn(turn, 'newName')).toBe(1);
  });

  it('excludes folded TurnFold and ThinkingBlock bodies until expanded in rowState', () => {
    const turn: ChatTurn = {
      id: 'a1',
      role: 'assistant',
      no: 2,
      text: 'Final summary ready.',
      durationMs: 3000,
      blocks: [
        { kind: 'thinking', thinking: 'Hidden reasoning lantern' },
        { kind: 'tool', tool: { id: 'tool-1', name: 'Read', arg: '{"path":"/workspace/secret.ts"}', status: 'ok', output: ['secret payload'] } },
        { kind: 'text', text: 'Final summary ready.', final: true },
      ],
    };

    expect(countInTurn(turn, 'Final summary')).toBe(1);
    expect(countInTurn(turn, 'Hidden reasoning')).toBe(0);
    expect(countInTurn(turn, 'secret payload')).toBe(0);
    expect(countInTurn(turn, 'Worked')).toBe(1);

    const foldOpen = new Map<string, unknown>([['turn-fold', true]]);
    expect(countInTurn(turn, 'Hidden reasoning', { rowState: () => foldOpen })).toBe(0);

    const thinkingState = new Map<string, unknown>([['thinking:open', true]]);
    const activityItems = new Map<string, Map<string, unknown>>([['thinking-0', thinkingState]]);
    const activityState = new Map<string, unknown>([
      ['activity:thinking-0', true],
      ['blocks:activity:thinking-0', activityItems],
    ]);
    const foldBlocks = new Map<string, Map<string, unknown>>([['activity-run-0', activityState]]);
    const allOpen = new Map<string, unknown>([
      ['turn-fold', true],
      ['blocks:turn-fold', foldBlocks],
    ]);
    expect(countInTurn(turn, 'Hidden reasoning', { rowState: () => allOpen })).toBe(1);
  });

  it('extracts user verbatim text, attachments, plugin commands, compaction, cron, and goal turns', () => {
    const userTurn: ChatTurn = {
      id: 'u0',
      role: 'user',
      no: 1,
      text: 'Line one\n  indented   lantern',
      attachments: [{ kind: 'file', url: 'https://files.example/1', name: 'report.csv' }],
      pluginCommand: { pluginId: 'git', commandName: 'status', args: 'short' },
    };
    expect(countInTurn(userTurn, 'indented lantern')).toBe(1);
    expect(countInTurn(userTurn, 'report.csv')).toBe(1);
    expect(countInTurn(userTurn, '/git:status')).toBe(1);

    const compactionTurn: ChatTurn = {
      id: 'c0',
      role: 'compaction',
      no: 2,
      text: '',
      compaction: { trigger: 'manual', tokensBefore: 80 * 1024, tokensAfter: 20 * 1024 },
    };
    expect(countInTurn(compactionTurn, '80k')).toBe(1);
    expect(countInTurn(compactionTurn, '-60k')).toBe(1);

    const cronTurn: ChatTurn = {
      id: 'cr0',
      role: 'cron',
      no: 3,
      text: 'Check nightly build',
      cron: { cron: '0 9 * * *', recurring: true },
    };
    expect(countInTurn(cronTurn, 'nightly build')).toBe(1);

    const goalTurn: ChatTurn = {
      id: 'g0',
      role: 'goal',
      no: 4,
      text: 'Hidden goal prompt text',
    };
    expect(countInTurn(goalTurn, 'Hidden goal prompt')).toBe(0);
    const goalOpen = new Map<string, unknown>([['goal:prompt:open', true]]);
    expect(countInTurn(goalTurn, 'Hidden goal prompt', { rowState: () => goalOpen })).toBe(1);
  });

  it('caches compiled turn indices and invalidates when fold state changes', () => {
    const getIndex = createTurnSearchIndexCache();
    const turn: ChatTurn = {
      id: 'g1',
      role: 'goal',
      no: 1,
      text: 'Cache invalidation sentinel',
    };
    const rowState = new Map<string, unknown>();
    const ctx = makeContext({ rowState: () => rowState });

    const first = getIndex(turn, 0, ctx);
    const second = getIndex(turn, 0, ctx);
    expect(second).toBe(first);
    expect(countCompiledMatches(first, compileSearchQuery('sentinel')).count).toBe(0);

    rowState.set('goal:prompt:open', true);
    const third = getIndex(turn, 0, ctx);
    expect(third).not.toBe(first);
    expect(countCompiledMatches(third, compileSearchQuery('sentinel')).count).toBe(1);
  });
});
