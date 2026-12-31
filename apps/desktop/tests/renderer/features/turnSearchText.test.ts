import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '../../../src/renderer/core/client/types';
import { BROWSER_TOOL_NAME, compileSearchQuery, compileSearchSegments, countCompiledMatches, formatDuration } from '../../../src/renderer/core/lib';
import { createTurnSearchIndexCache, extractTurnSearchSegments, turnSearchCacheKey, type TurnSearchContext } from '../../../src/renderer/features/chat/turnSearchText';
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

function makeBlockState(toolId: string, entries: [string, unknown][]): Map<string, unknown> {
  const card = new Map<string, unknown>(entries);
  const visible = new Map<string, Map<string, unknown>>([[toolId, card]]);
  return new Map<string, unknown>([['blocks:visible-blocks', visible]]);
}

function makeSoleRunBlockState(toolId: string, entries: [string, unknown][], sourceIndex = 0): Map<string, unknown> {
  const card = new Map<string, unknown>(entries);
  const openKey = `activity:${toolId}`;
  const runState = new Map<string, unknown>([
    [openKey, true],
    [`blocks:${openKey}`, new Map<string, Map<string, unknown>>([[toolId, card]])],
  ]);
  const visible = new Map<string, Map<string, unknown>>([[`activity-run-${sourceIndex}`, runState]]);
  return new Map<string, unknown>([['blocks:visible-blocks', visible]]);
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

  it('leaves the thinking time out, as the thinking row does not show it', () => {
    const turn: ChatTurn = {
      id: 'a-think-time',
      role: 'assistant',
      no: 2,
      text: 'Answer ready.',
      blocks: [
        { kind: 'thinking', thinking: 'Lantern reasoning', durationMs: 3000 },
        { kind: 'text', text: 'Answer ready.', final: true },
      ],
    };
    const shown: Partial<TurnSearchContext> = { turnFolding: false };
    expect(countInTurn(turn, msg('thinking.panelTitle'), shown)).toBe(1);
    expect(countInTurn(turn, formatDuration(3000, 'en'), shown)).toBe(0);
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

  it('invalidates cached index when an agent card open state in rowState changes', () => {
    const getIndex = createTurnSearchIndexCache();
    const turn: ChatTurn = {
      id: 'a-task',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'task-1',
            name: 'Task',
            arg: JSON.stringify({ description: 'Audit virtualized search edge cases', subagent_type: 'explore' }),
            status: 'ok',
          },
        },
      ],
    };
    const blockState = new Map<string, unknown>();
    const visibleStates = new Map<string, Map<string, unknown>>([['task-1', blockState]]);
    const rowState = new Map<string, unknown>([['blocks:visible-blocks', visibleStates]]);
    const ctx = makeContext({ turnFolding: false, activityRunFolding: false, rowState: () => rowState });

    const defaultOpen = getIndex(turn, 0, ctx);
    expect(countCompiledMatches(defaultOpen, compileSearchQuery('Audit virtualized search')).count).toBe(1);

    blockState.set('tool:task-1:expanded', false);
    const collapsed = getIndex(turn, 0, ctx);
    expect(collapsed).not.toBe(defaultOpen);
    expect(countCompiledMatches(collapsed, compileSearchQuery('Audit virtualized search')).count).toBe(0);

    blockState.set('tool:task-1:expanded', true);
    const reopened = getIndex(turn, 0, ctx);
    expect(reopened).not.toBe(collapsed);
    expect(countCompiledMatches(reopened, compileSearchQuery('Audit virtualized search')).count).toBe(1);
  });

  it('extracts TodoTool, SwarmTool, EditTool, BashTool, ReadTool, GrepTool, and GlobTool parity across collapsed and expanded states', () => {
    const todoTurn: ChatTurn = {
      id: 't-todo',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'todo-1',
            name: 'TodoWrite',
            arg: JSON.stringify({
              todos: [
                { title: 'Prepare fixture', status: 'done' },
                { title: 'Run paired bench', status: 'in_progress' },
                { title: 'Verify Windows CI', status: 'pending' },
              ],
            }),
            status: 'ok',
          },
        },
      ],
    };
    const baseOpts: Partial<TurnSearchContext> = { turnFolding: false, activityRunFolding: false };
    expect(countInTurn(todoTurn, 'Run paired bench', baseOpts)).toBe(1);
    expect(countInTurn(todoTurn, 'Verify Windows CI', baseOpts)).toBe(0);
    expect(countInTurn(todoTurn, '1 / 3', baseOpts)).toBe(1);
    const todoOpen = makeSoleRunBlockState('todo-1', [['tool:todo-1:open', true]]);
    expect(countInTurn(todoTurn, 'Verify Windows CI', { ...baseOpts, rowState: () => todoOpen })).toBe(1);
    expect(countInTurn(todoTurn, 'Prepare fixture', { ...baseOpts, rowState: () => todoOpen })).toBe(1);

    const swarmTurn: ChatTurn = {
      id: 't-swarm',
      role: 'assistant',
      no: 2,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'sw-1',
            name: 'AgentSwarm',
            arg: JSON.stringify({ description: 'Parallel review pass', items: [{}, {}] }),
            status: 'ok',
            output: [
              '<agent_swarm_result>',
              '<summary>completed: 1, failed: 0, aborted: 0</summary>',
              '<subagent outcome="completed" item="Track Reviewer">Found shadow host bug</subagent>',
              '</agent_swarm_result>',
            ],
          },
        },
      ],
    };
    expect(countInTurn(swarmTurn, 'Parallel review pass', baseOpts)).toBe(1);
    expect(countInTurn(swarmTurn, 'Track Reviewer', baseOpts)).toBe(1);
    const swarmNamed: Partial<TurnSearchContext> = {
      ...baseOpts,
      resolveSwarmMembers: () => [
        { id: 'm1', name: 'Track Reviewer', phase: 'completed', swarmIndex: 0, subagentType: 'explore', model: 'k3', thinkingEffort: 'high' },
      ],
      modelDisplay: (alias) => (alias === undefined ? undefined : `Model ${alias}`),
      subagentEffort: (effort) => effort,
    };
    expect(countInTurn(swarmTurn, 'explore · Model k3 · high', swarmNamed)).toBe(1);
    expect(countInTurn(swarmTurn, 'explore · Model k3 · high', { ...swarmNamed, rowState: () => makeBlockState('sw-1', [['tool:sw-1:open', false]]) })).toBe(0);
    expect(countInTurn(swarmTurn, '01', baseOpts)).toBe(1);
    expect(countInTurn(swarmTurn, 'Found shadow host bug', baseOpts)).toBe(0);
    const swarmRowExpanded = makeBlockState('sw-1', [['tool:sw-1:openRows', ['Track Reviewer']]]);
    expect(countInTurn(swarmTurn, 'Found shadow host bug', { ...baseOpts, rowState: () => swarmRowExpanded })).toBe(1);
    const swarmClosed = makeBlockState('sw-1', [['tool:sw-1:open', false]]);
    expect(countInTurn(swarmTurn, 'Parallel review pass', { ...baseOpts, rowState: () => swarmClosed })).toBe(1);
    expect(countInTurn(swarmTurn, 'Track Reviewer', { ...baseOpts, rowState: () => swarmClosed })).toBe(0);

    const editTurn: ChatTurn = {
      id: 't-edit',
      role: 'assistant',
      no: 3,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'ed-1',
            name: 'Edit',
            arg: JSON.stringify({
              file_path: 'src/app/search.ts',
              old_string: 'const oldLimit = 800;',
              new_string: 'const newLimit = 120;',
            }),
            status: 'ok',
          },
        },
      ],
    };
    expect(countInTurn(editTurn, 'search.ts', baseOpts)).toBe(1);
    expect(countInTurn(editTurn, 'newLimit', baseOpts)).toBe(0);
    const editOpen = makeSoleRunBlockState('ed-1', [['tool:ed-1:open', true]]);
    expect(countInTurn(editTurn, 'search.ts', { ...baseOpts, rowState: () => editOpen })).toBe(1);
    expect(countInTurn(editTurn, 'newLimit', { ...baseOpts, rowState: () => editOpen })).toBe(1);

    const writeTurn: ChatTurn = {
      id: 't-write',
      role: 'assistant',
      no: 4,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'wr-1',
            name: 'Write',
            arg: JSON.stringify({ file_path: 'src/newFile.ts', content: 'export const createdToken = 99;' }),
            status: 'ok',
          },
        },
      ],
    };
    expect(countInTurn(writeTurn, msg('tools.chip.created'), baseOpts)).toBe(1);
    expect(countInTurn(writeTurn, 'createdToken', baseOpts)).toBe(0);
    const writeOpen = makeSoleRunBlockState('wr-1', [['tool:wr-1:open', true]]);
    expect(countInTurn(writeTurn, 'createdToken', { ...baseOpts, rowState: () => writeOpen })).toBe(1);

    const longCommand = `echo ${'x'.repeat(140)} tailSentinelCommand`;
    const bashTurn: ChatTurn = {
      id: 't-bash',
      role: 'assistant',
      no: 5,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'bash-1',
            name: 'Bash',
            arg: JSON.stringify({ command: longCommand, cwd: '/workspace/pkg' }),
            status: 'ok',
            output: ['command stdout line'],
          },
        },
      ],
    };
    expect(countInTurn(bashTurn, 'tailSentinelCommand', baseOpts)).toBe(1);
    expect(countInTurn(bashTurn, '/workspace/pkg', baseOpts)).toBe(0);
    const bashOpen = makeSoleRunBlockState('bash-1', [['tool:bash-1:open', true]]);
    expect(countInTurn(bashTurn, '/workspace/pkg', { ...baseOpts, rowState: () => bashOpen })).toBe(1);
    expect(countInTurn(bashTurn, 'cwd', { ...baseOpts, rowState: () => bashOpen })).toBe(1);
    expect(countInTurn(bashTurn, 'command stdout line', { ...baseOpts, rowState: () => bashOpen })).toBe(1);

    const commandLineTurn: ChatTurn = {
      ...bashTurn,
      id: 't-command-line',
      blocks: [{
        kind: 'tool',
        tool: { id: 'bash-2', name: 'Bash', arg: JSON.stringify({ CommandLine: 'git status' }), status: 'ok', output: [] },
      }],
    };
    expect(countInTurn(commandLineTurn, 'git status', baseOpts)).toBe(1);
    expect(countInTurn(commandLineTurn, 'CommandLine', baseOpts)).toBe(0);

    const readTurn: ChatTurn = {
      id: 't-read',
      role: 'assistant',
      no: 6,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'rd-1',
            name: 'Read',
            arg: JSON.stringify({ file_path: '/workspace/file.ts' }),
            status: 'ok',
            output: ['     1\tconst alpha = 1;', '     2\tconst beta = 2;'],
          },
        },
      ],
    };
    expect(countInTurn(readTurn, msg('tools.chip.lines', { count: 2 }), baseOpts)).toBe(1);
    expect(countInTurn(readTurn, 'const alpha = 1;', baseOpts)).toBe(0);
    const lastLines = { id: 'rd-2', name: 'Read', arg: '{"path":"/workspace/file.ts","line_offset":-2}', status: 'ok' as const, output: ['8\tconst alpha = 1;', '9\tconst beta = 2;'] };
    expect(countInTurn({ ...readTurn, blocks: [{ kind: 'tool', tool: lastLines }] }, ':8-9', baseOpts)).toBe(1);
    const readOpen = makeSoleRunBlockState('rd-1', [['tool:rd-1:open', true]]);
    expect(countInTurn(readTurn, 'const alpha = 1;', { ...baseOpts, rowState: () => readOpen })).toBe(1);

    const grepTurn: ChatTurn = {
      id: 't-grep',
      role: 'assistant',
      no: 7,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'gr-1',
            name: 'Grep',
            arg: JSON.stringify({ pattern: 'needlePattern', path: 'apps/desktop' }),
            status: 'ok',
            output: ['src/a.ts:12:found needlePattern here'],
          },
        },
      ],
    };
    expect(countInTurn(grepTurn, 'needlePattern', baseOpts)).toBe(1);
    expect(countInTurn(grepTurn, 'apps/desktop', baseOpts)).toBe(1);
    expect(countInTurn(grepTurn, msg('tools.chip.results', { count: 1 }), baseOpts)).toBe(1);
    const grepOpen = makeSoleRunBlockState('gr-1', [['tool:gr-1:open', true]]);
    expect(countInTurn(grepTurn, 'src/a.ts:12', { ...baseOpts, rowState: () => grepOpen })).toBe(1);

    const globTurn: ChatTurn = {
      id: 't-glob',
      role: 'assistant',
      no: 8,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'gl-1',
            name: 'Glob',
            arg: JSON.stringify({ pattern: '**/*.vue', path: 'src/features' }),
            status: 'ok',
            output: ['Files covered by a Read or Glob deny rule are never included in the results.', 'src/features/A.vue', 'src/features/B.vue'],
          },
        },
      ],
    };
    expect(countInTurn(globTurn, '**/*.vue', baseOpts)).toBe(1);
    expect(countInTurn(globTurn, 'src/features', baseOpts)).toBe(1);
    expect(countInTurn(globTurn, msg('tools.chip.files', { count: 2 }), baseOpts)).toBe(1);
    const globOpen = makeSoleRunBlockState('gl-1', [['tool:gl-1:open', true]]);
    expect(countInTurn(globTurn, 'src/features/B.vue', { ...baseOpts, rowState: () => globOpen })).toBe(1);
  });

  it('decodes HTML entities, excludes closed details body, and reports ActivityRun error status', () => {
    const htmlTurn: ChatTurn = {
      id: 'a-html',
      role: 'assistant',
      no: 1,
      text: '<div>Tom &amp; Jerry &#39;ok&#39;</div>\n\n<details><summary>Shown Summary</summary><p>Hidden Detail Body</p></details>',
    };
    expect(countInTurn(htmlTurn, "Tom & Jerry 'ok'")).toBe(1);
    expect(countInTurn(htmlTurn, 'Shown Summary')).toBe(1);
    expect(countInTurn(htmlTurn, 'Hidden Detail Body')).toBe(0);

    const errorRunTurn: ChatTurn = {
      id: 'a-browser-err',
      role: 'assistant',
      no: 2,
      text: '',
      blocks: [
        { kind: 'thinking', thinking: 'Checking button' },
        {
          kind: 'tool',
          tool: {
            id: 'br-1',
            name: 'browser_click',
            arg: '{"selector":"#go"}',
            status: 'error',
            output: ['Timeout'],
          },
        },
      ],
    };
    expect(countInTurn(errorRunTurn, 'error', { turnFolding: false, activityRunFolding: true })).toBe(1);
  });

  it('indexes background AskUserQuestion disclosures in collapsed and expanded states', () => {
    const longQ1 = `${'Please confirm the deployment target for the staging environment before we proceed '.repeat(2)}TAIL_TOKEN_Q1`;
    const q2 = 'SECOND_QUESTION_ONLY_WHEN_EXPANDED';
    const bgAskTurn: ChatTurn = {
      id: 'a-ask-bg',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'ask-bg',
            name: 'AskUserQuestion',
            arg: JSON.stringify({
              background: true,
              questions: [
                { question: longQ1, header: 'Env', options: [], multi_select: false },
                { question: q2, header: 'Follow-up', options: [], multi_select: false },
              ],
            }),
            status: 'ok',
            output: ['Launched in background'],
          },
        },
      ],
    };
    const baseOpts: Partial<TurnSearchContext> = { turnFolding: false, activityRunFolding: false };
    expect(countInTurn(bgAskTurn, msg('tools.ask.background'), baseOpts)).toBe(1);
    expect(countInTurn(bgAskTurn, msg('tools.ask.waiting'), baseOpts)).toBe(1);
    expect(countInTurn(bgAskTurn, 'TAIL_TOKEN_Q1', baseOpts)).toBe(0);
    expect(countInTurn(bgAskTurn, q2, baseOpts)).toBe(0);
    const expanded = makeSoleRunBlockState('ask-bg', [['tool:ask-bg:open', true]]);
    expect(countInTurn(bgAskTurn, 'TAIL_TOKEN_Q1', { ...baseOpts, rowState: () => expanded })).toBe(1);
    expect(countInTurn(bgAskTurn, q2, { ...baseOpts, rowState: () => expanded })).toBe(1);
  });

  it('indexes BrowserTool resolved context headlines, SkillTool args, and GenericTool summaryFull', () => {
    const baseOpts: Partial<TurnSearchContext> = { turnFolding: false, activityRunFolding: false };

    const browserTool = {
      id: 'br-click-1',
      name: BROWSER_TOOL_NAME,
      arg: JSON.stringify({ protocol: 'kimi.browser/1.0.0', operation: 'page.element.click', snapshotId: 'snap-7', ref: 'e42', timeoutMs: 8000 }),
      status: 'ok' as const,
      output: [JSON.stringify({ ok: true, tab: { title: 'Checkout', url: 'https://shop.example.com/cart' } })],
    };
    const browserTurn: ChatTurn = {
      id: 'a-browser-ctx',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [{ kind: 'tool', tool: browserTool }],
    };
    const browserContexts = new Map([[browserTool, { element: 'Confirm purchase', page: 'Checkout', url: 'https://shop.example.com/cart', title: 'Checkout' }]]);
    expect(countInTurn(browserTurn, 'Confirm purchase', { ...baseOpts, browserContexts })).toBe(1);
    expect(countInTurn(browserTurn, 'https://shop.example.com/cart', { ...baseOpts, browserContexts })).toBe(0);
    expect(countInTurn(browserTurn, '8000 ms', { ...baseOpts, browserContexts })).toBe(0);
    const browserOpen = makeSoleRunBlockState('br-click-1', [['tool:br-click-1:open', true]]);
    expect(countInTurn(browserTurn, 'https://shop.example.com/cart', { ...baseOpts, browserContexts, rowState: () => browserOpen })).toBe(1);
    expect(countInTurn(browserTurn, '8000 ms', { ...baseOpts, browserContexts, rowState: () => browserOpen })).toBe(1);

    const questionReceiptTurn: ChatTurn = {
      id: 'a-q-receipt',
      role: 'assistant',
      no: 4,
      text: '',
      blocks: [
        {
          kind: 'notification',
          notification: {
            id: 'q-1',
            type: 'question_answer',
            sourceKind: 'question',
            sourceId: 'question-1',
            title: 'Question',
            severity: 'info',
            body: '',
            raw: '',
            questionAnswer: { answers: { 'Pick region?': 'Tokyo-East-99' }, note: '' },
          },
        },
      ],
    };
    expect(countInTurn(questionReceiptTurn, 'Tokyo-East-99', baseOpts)).toBe(1);
    const receiptClosed = makeBlockState('notification-0', [['notification:question:q-1#0:open', false]]);
    expect(countInTurn(questionReceiptTurn, 'Tokyo-East-99', { ...baseOpts, rowState: () => receiptClosed })).toBe(0);
    expect(countInTurn(questionReceiptTurn, msg('tools.ask.collected'), { ...baseOpts, rowState: () => receiptClosed })).toBe(1);

    const taskNotifTurn: ChatTurn = {
      id: 'a-task-notif',
      role: 'assistant',
      no: 5,
      text: '',
      blocks: [
        {
          kind: 'notification',
          notification: {
            id: 'tn-1',
            type: 'task',
            sourceKind: 'task',
            sourceId: 'task-88',
            title: 'Nightly build',
            severity: 'info',
            body: 'Wall time: 1.25 seconds\nBuild done',
            raw: '',
            outputFile: { path: '/tmp/build.log', bytes: 1536 },
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        },
      ],
    };
    expect(countInTurn(taskNotifTurn, '1.25s', baseOpts)).toBe(0);
    const notifOpen = makeBlockState('notification-0', [['notification:open', new Set(['tn-1#0'])]]);
    expect(countInTurn(taskNotifTurn, '1.25s', { ...baseOpts, rowState: () => notifOpen })).toBe(1);
    expect(countInTurn(taskNotifTurn, '/tmp/build.log (1.5 KB)', { ...baseOpts, rowState: () => notifOpen })).toBe(1);

    const dialogTool = {
      id: 'br-dlg-1',
      name: BROWSER_TOOL_NAME,
      arg: JSON.stringify({ protocol: 'kimi.browser/1.0.0', operation: 'page.element.click', snapshotId: 's1', ref: 'e2' }),
      status: 'ok' as const,
      output: [
        JSON.stringify({
          ok: true,
          handledDialogs: [
            {
              id: 'dlg-1',
              kind: 'prompt',
              origin: 'https://portal.example.com',
              message: 'DIALOG_MSG_UNIQUE',
              text: 'DIALOG_ANSWER_UNIQUE',
              outcome: 'accepted',
              answerer: 'agent',
              settledAt: 100,
              files: ['/tmp/upload-cert.pem'],
            },
          ],
        }),
      ],
    };
    const dialogTurn: ChatTurn = {
      id: 'a-browser-dialogs',
      role: 'assistant',
      no: 9,
      text: 'Done',
      blocks: [
        { kind: 'tool', tool: dialogTool },
        { kind: 'text', text: 'Done' },
      ],
    };
    const dialogOpts: Partial<TurnSearchContext> = {
      turnFolding: true,
      activityRunFolding: true,
      assistantRun: () => [dialogTurn],
      isAssistantRunEnd: () => true,
    };
    expect(countInTurn(dialogTurn, 'DIALOG_MSG_UNIQUE', dialogOpts)).toBe(0);
    const sourcesOpen = new Map<string, unknown>([['browser-sources:open', true]]);
    expect(countInTurn(dialogTurn, 'DIALOG_MSG_UNIQUE', { ...dialogOpts, rowState: () => sourcesOpen })).toBe(1);
    expect(countInTurn(dialogTurn, 'DIALOG_ANSWER_UNIQUE', { ...dialogOpts, rowState: () => sourcesOpen })).toBe(1);
    expect(countInTurn(dialogTurn, '/tmp/upload-cert.pem', { ...dialogOpts, rowState: () => sourcesOpen })).toBe(1);

    const detailsMdText = '<details><summary>Shown Summary</summary><p>Saved Open Secret</p></details>';
    const detailsTurn: ChatTurn = { id: 'a-details-saved', role: 'assistant', no: 6, text: detailsMdText };
    expect(countInTurn(detailsTurn, 'Saved Open Secret', baseOpts)).toBe(0);
    const detailsOpenedState = makeBlockState('text-0', [['markdown:text-0', { text: detailsMdText, details: [true] }]]);
    expect(countInTurn(detailsTurn, 'Saved Open Secret', { ...baseOpts, rowState: () => detailsOpenedState })).toBe(1);
    expect(turnSearchCacheKey(detailsTurn, 0, makeContext({ rowState: () => detailsOpenedState }))).not.toBe(
      turnSearchCacheKey(detailsTurn, 0, makeContext()),
    );

    const failedAttempt = {
      id: 'br-fail-1',
      name: BROWSER_TOOL_NAME,
      arg: JSON.stringify({ protocol: 'kimi.browser/1.0.0', operation: 'page.element.click', snapshotId: 's1', ref: 'e1' }),
      status: 'error' as const,
      output: [JSON.stringify({ ok: false, error: { code: 'STALE_ELEMENT', message: 'RETRY_ERR_UNIQUE_404' } })],
    };
    const okAttempt = {
      id: 'br-ok-2',
      name: BROWSER_TOOL_NAME,
      arg: JSON.stringify({ protocol: 'kimi.browser/1.0.0', operation: 'page.element.click', snapshotId: 's2', ref: 'e1' }),
      status: 'ok' as const,
      output: [JSON.stringify({ ok: true })],
    };
    const retryTurn: ChatTurn = {
      id: 'a-browser-retry',
      role: 'assistant',
      no: 7,
      text: '',
      blocks: [
        { kind: 'tool', tool: failedAttempt },
        { kind: 'tool', tool: okAttempt },
      ],
    };
    const retryContexts = new Map([
      [failedAttempt, { element: 'Submit', page: 'Form' }],
      [okAttempt, { element: 'Submit', page: 'Form' }],
    ]);
    expect(countInTurn(retryTurn, 'RETRY_ERR_UNIQUE_404', { ...baseOpts, browserContexts: retryContexts })).toBe(0);
    const failCardState = new Map<string, unknown>([['tool:br-fail-1:open', true]]);
    const retryItemState = new Map<string, unknown>([
      ['tool:br-ok-2:retries-open', true],
      ['retry:tool-br-fail-1', failCardState],
    ]);
    const actItems = new Map<string, Map<string, unknown>>([['retry-br-ok-2', retryItemState]]);
    const actState = new Map<string, unknown>([['blocks:activity:br-fail-1', actItems]]);
    const retryRowState = new Map<string, unknown>([['blocks:visible-blocks', new Map([['activity-run-0', actState]])]]);
    expect(
      countInTurn(retryTurn, 'RETRY_ERR_UNIQUE_404', { ...baseOpts, browserContexts: retryContexts, rowState: () => retryRowState }),
    ).toBe(1);

    const cronDelTurn: ChatTurn = {
      id: 'a-cron-del',
      role: 'assistant',
      no: 8,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'cd-1',
            name: 'CronDelete',
            arg: JSON.stringify({ id: 'job-9' }),
            status: 'ok',
            output: ['Deleted cron job job-9.'],
          },
        },
      ],
    };
    const cronContexts = new Map([['cd-1', { id: 'job-9', cron: '0 9 * * *', prompt: 'RECALLED_CRON_PROMPT', recurring: 'true' }]]);
    const cronOpen = makeSoleRunBlockState('cd-1', [['tool:cd-1:open', true]]);
    expect(
      countInTurn(cronDelTurn, 'RECALLED_CRON_PROMPT', { ...baseOpts, cronContexts, rowState: () => cronOpen }),
    ).toBe(1);

    const mdFenceText = '```markdown\nHello **previewed world**\n```';
    const mdFenceTurn: ChatTurn = { id: 'a-md-preview', role: 'assistant', no: 10, text: mdFenceText };
    expect(countInTurn(mdFenceTurn, 'Hello previewed world', baseOpts)).toBe(0);
    const mdPreviewState = makeBlockState('text-0', [['markdown:text-0', { text: mdFenceText, previews: [0] }]]);
    expect(countInTurn(mdFenceTurn, 'Hello previewed world', { ...baseOpts, rowState: () => mdPreviewState })).toBe(1);
    expect(turnSearchCacheKey(mdFenceTurn, 0, makeContext({ rowState: () => mdPreviewState }))).not.toBe(
      turnSearchCacheKey(mdFenceTurn, 0, makeContext()),
    );

    const bgTaskTurn: ChatTurn = {
      id: 'a-bg-task',
      role: 'assistant',
      no: 11,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'bg-1',
            name: 'TaskOutput',
            arg: JSON.stringify({ task_id: 'bg-1' }),
            status: 'ok',
            output: ['task_id: bg-1', 'status: completed', 'kind: process', 'description: Nightly check', '[output]', 'All green'],
          },
        },
      ],
    };
    const zhBgOpts: Partial<TurnSearchContext> = {
      ...baseOpts,
      t: (key) => (key === 'tools.bgTask.status.completed' ? '已完成' : key === 'tools.bgTask.kind.process' ? '命令' : msg(key)),
    };
    expect(countInTurn(bgTaskTurn, '已完成', zhBgOpts)).toBe(1);
    const bgOpen = makeSoleRunBlockState('bg-1', [['tool:bg-1:open', true]]);
    expect(countInTurn(bgTaskTurn, '已完成', { ...zhBgOpts, rowState: () => bgOpen })).toBe(2);
    expect(countInTurn(bgTaskTurn, '命令', { ...zhBgOpts, rowState: () => bgOpen })).toBe(1);

    const agentModelTurn: ChatTurn = {
      id: 'a-agent-model',
      role: 'assistant',
      no: 12,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'ag-1',
            name: 'Task',
            arg: JSON.stringify({ description: 'Run audit', subagent_type: 'explore' }),
            status: 'ok',
          },
        },
      ],
    };
    const agentOpts: Partial<TurnSearchContext> = {
      ...baseOpts,
      rowState: () => makeBlockState('ag-1', [['tool:ag-1:expanded', true]]),
      resolveAgentTaskId: (id) => (id === 'ag-1' ? 'agent-99' : undefined),
      resolveAgentModel: (id, agentId) => (id === 'ag-1' && agentId === 'agent-99' ? { display: 'Kimi K2.5', effort: 'high' } : undefined),
    };
    expect(countInTurn(agentModelTurn, 'explore · Kimi K2.5 · high', agentOpts)).toBe(1);
    expect(turnSearchCacheKey(agentModelTurn, 0, makeContext(agentOpts))).not.toBe(
      turnSearchCacheKey(agentModelTurn, 0, makeContext(baseOpts)),
    );

    const streamingAgentTurn: ChatTurn = {
      id: 'a-agent-streaming',
      role: 'assistant',
      no: 15,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'ag-stream',
            name: 'Agent',
            arg: '{"description":"Audit renderer layering","subagent_type":"explore","run_in_background":true,"prompt":"You are a read-only',
            status: 'running',
          },
        },
      ],
    };
    expect(countInTurn(streamingAgentTurn, 'Audit renderer layering', { ...baseOpts, rowState: () => makeBlockState('ag-stream', [['tool:ag-stream:expanded', true]]) })).toBe(1);
    expect(countInTurn(streamingAgentTurn, msg('tools.agent.backgroundAgent'), baseOpts)).toBe(1);

    const restBrowserTool = {
      id: 'br-rest-1',
      name: BROWSER_TOOL_NAME,
      arg: JSON.stringify({ protocol: 'kimi.browser/1.0.0', operation: 'tab.reload', customFlag: 'REST_SECRET_VAL' }),
      status: 'ok' as const,
      output: [JSON.stringify({ ok: true })],
    };
    const restBrowserTurn: ChatTurn = {
      id: 'a-browser-rest',
      role: 'assistant',
      no: 13,
      text: '',
      blocks: [{ kind: 'tool', tool: restBrowserTool }],
    };
    const brCardOpen = makeSoleRunBlockState('br-rest-1', [['tool:br-rest-1:open', true]]);
    expect(countInTurn(restBrowserTurn, 'REST_SECRET_VAL', { ...baseOpts, rowState: () => brCardOpen })).toBe(0);
    const brRestOpen = makeSoleRunBlockState('br-rest-1', [
      ['tool:br-rest-1:open', true],
      ['tool:br-rest-1:browser-rest', true],
    ]);
    expect(countInTurn(restBrowserTurn, 'REST_SECRET_VAL', { ...baseOpts, rowState: () => brRestOpen })).toBe(1);

    const urlBrowserTool = {
      id: 'br-url-1',
      name: BROWSER_TOOL_NAME,
      arg: JSON.stringify({ protocol: 'kimi.browser/1.0.0', operation: 'tab.navigate', url: 'https://example.test/?q=%E6%90%9C%E7%B4%A2%E8%AF%8D&token=prefix1234567890_HIDDEN_URL_SUFFIX_9999999' }),
      status: 'ok' as const,
      output: [JSON.stringify({ ok: true, tab: { title: 'Search', url: 'https://example.test/?q=%E6%90%9C%E7%B4%A2%E8%AF%8D&token=prefix1234567890_HIDDEN_URL_SUFFIX_9999999' } })],
    };
    const urlBrowserTurn: ChatTurn = {
      id: 'a-browser-url',
      role: 'assistant',
      no: 14,
      text: '',
      blocks: [{ kind: 'tool', tool: urlBrowserTool }],
    };
    const urlOpen = makeSoleRunBlockState('br-url-1', [['tool:br-url-1:open', true]]);
    expect(countInTurn(urlBrowserTurn, '搜索词', { ...baseOpts, rowState: () => urlOpen })).toBeGreaterThanOrEqual(1);
    expect(countInTurn(urlBrowserTurn, 'HIDDEN_URL_SUFFIX_9999999', { ...baseOpts, rowState: () => urlOpen })).toBe(0);

    const preludeSnapshot = {
      system_prompt: '# Mission Rules\nFirst section secret body\n# Extra Policy\nSecond section body',
      tools: [{ name: 'prelude_alpha_tool', description: 'Prelude tool desc', parameters: {} }],
    };
    const firstTurn: ChatTurn = { id: 'u-first', role: 'user', no: 1, text: 'Hi' };
    expect(countInTurn(firstTurn, 'Mission Rules', { contextPrelude: preludeSnapshot })).toBe(1);
    expect(countInTurn(firstTurn, 'prelude_alpha_tool', { contextPrelude: preludeSnapshot })).toBe(1);
    expect(countInTurn(firstTurn, 'First section secret body', { contextPrelude: preludeSnapshot })).toBe(0);
    const preludeSysOpen = new Map<string, unknown>([['context-prelude:system', true]]);
    expect(
      countInTurn(firstTurn, 'First section secret body', { contextPrelude: preludeSnapshot, rowState: () => preludeSysOpen }),
    ).toBe(1);
    expect(turnSearchCacheKey(firstTurn, 0, makeContext({ contextPrelude: preludeSnapshot }))).not.toBe(
      turnSearchCacheKey(firstTurn, 0, makeContext()),
    );

    const longSkillArgs = `${'deploy-step-argument '.repeat(8)}SKILL_TAIL_TOKEN`;
    const skillTurn: ChatTurn = {
      id: 'a-skill',
      role: 'assistant',
      no: 2,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'sk-1',
            name: 'Skill',
            arg: JSON.stringify({ skill: 'release-check', args: longSkillArgs }),
            status: 'ok',
          },
        },
      ],
    };
    expect(countInTurn(skillTurn, 'SKILL_TAIL_TOKEN', baseOpts)).toBe(0);
    const skillOpen = makeSoleRunBlockState('sk-1', [['tool:sk-1:open', true]]);
    expect(countInTurn(skillTurn, 'SKILL_TAIL_TOKEN', { ...baseOpts, rowState: () => skillOpen })).toBe(1);

    const longGenericArg = `${'generic-tool-payload-segment '.repeat(8)}GENERIC_TAIL_TOKEN`;
    const genericTurn: ChatTurn = {
      id: 'a-generic',
      role: 'assistant',
      no: 3,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'gen-1',
            name: 'custom_lookup',
            arg: JSON.stringify({ query: longGenericArg }),
            status: 'ok',
          },
        },
      ],
    };
    expect(countInTurn(genericTurn, 'GENERIC_TAIL_TOKEN', baseOpts)).toBe(0);
    const genericOpen = makeSoleRunBlockState('gen-1', [['tool:gen-1:open', true]]);
    expect(countInTurn(genericTurn, 'GENERIC_TAIL_TOKEN', { ...baseOpts, rowState: () => genericOpen })).toBe(1);
  });

  it('changes turnSearchCacheKey when secondary context fields or rowState openRows update and avoids quadratic run scans', () => {
    const turn: ChatTurn = { id: 'a-sig', role: 'assistant', no: 1, text: 'hello' };
    const withTime = makeContext({ turnTimeLabel: () => '12:00' });
    const base = turnSearchCacheKey(turn, 0, withTime);
    expect(base).not.toBeNull();
    expect(turnSearchCacheKey(turn, 0, makeContext({ streamingTurnId: 'a-sig' }))).toBeNull();
    expect(turnSearchCacheKey(turn, 0, makeContext({ turnTimeLabel: () => '12:00', turnFilesInteractive: false }))).not.toBe(base);
    expect(turnSearchCacheKey(turn, 0, makeContext({ turnTimeLabel: () => '12:00', forkEntryAvailable: () => true }))).not.toBe(base);
    expect(turnSearchCacheKey(turn, 0, makeContext({ turnTimeLabel: () => '12:00', assistantRunHasOutput: () => false }))).not.toBe(base);
    expect(turnSearchCacheKey(turn, 0, makeContext({ turnTimeLabel: () => '12:01' }))).not.toBe(base);
    expect(
      turnSearchCacheKey(
        turn,
        0,
        makeContext({
          turnTimeLabel: () => '12:00',
          turnFileChanges: () => ({ changes: [{ path: 'a.ts', added: 2, removed: 1 }] }),
        }),
      ),
    ).not.toBe(base);
    const rs = new Map<string, unknown>([['tool:sw-1:openRows', ['r1']]]);
    expect(turnSearchCacheKey(turn, 0, makeContext({ turnTimeLabel: () => '12:00', rowState: () => rs }))).not.toBe(base);

    let runCalls = 0;
    let hasOutputCalls = 0;
    const runTurns: ChatTurn[] = Array.from({ length: 200 }, (_, i) => ({
      id: `a-run-${i}`,
      role: 'assistant',
      no: i + 1,
      text: `Step ${i}`,
    }));
    const runCtx = makeContext({
      turnTimeLabel: () => '12:00',
      isAssistantRunEnd: (idx) => idx === runTurns.length - 1,
      assistantRun: () => {
        runCalls += 1;
        return runTurns;
      },
      assistantRunHasOutput: () => {
        hasOutputCalls += 1;
        return true;
      },
    });
    for (let i = 0; i < runTurns.length; i += 1) {
      expect(turnSearchCacheKey(runTurns[i]!, i, runCtx)).not.toBeNull();
    }
    expect(runCalls).toBe(1);
    expect(hasOutputCalls).toBe(1);
  });

  it('uses notify:${tool.id} markdown stateKey for NotifyUserTool retained details state', () => {
    const message = '<details><summary>Release note</summary><p>NOTIFY_SECRET_BODY</p></details>';
    const turn: ChatTurn = {
      id: 'a-notify',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'nu-42',
            name: 'NotifyUser',
            arg: JSON.stringify({ title: 'Update', message }),
            status: 'ok',
          },
        },
      ],
    };
    const baseOpts: Partial<TurnSearchContext> = {
      turnFolding: false,
      activityRunFolding: false,
      latestNotifyToolCallId: 'nu-42',
    };
    expect(countInTurn(turn, 'NOTIFY_SECRET_BODY', baseOpts)).toBe(0);

    const wrongBodyKey = makeBlockState('nu-42', [['markdown:body', { text: message, details: [true] }]]);
    expect(countInTurn(turn, 'NOTIFY_SECRET_BODY', { ...baseOpts, rowState: () => wrongBodyKey })).toBe(0);

    const matchedKey = makeBlockState('nu-42', [['markdown:notify:nu-42', { text: message, details: [true] }]]);
    expect(countInTurn(turn, 'NOTIFY_SECRET_BODY', { ...baseOpts, rowState: () => matchedKey })).toBe(1);
  });

  it('advances details and preview cursors inside closed details so subsequent disclosures stay aligned', () => {
    const md = [
      '<details>',
      '<summary>Outer closed</summary>',
      '',
      'OUTER_CLOSED_PARAGRAPH',
      '',
      '<details><summary>Nested closed</summary><p>HIDDEN_NESTED</p></details>',
      '',
      '```markdown',
      'Hidden **preview zero**',
      '```',
      '',
      '</details>',
      '',
      '<details>',
      '<summary>Second disclosure</summary>',
      '',
      'SECOND_OPEN_TARGET',
      '',
      '</details>',
      '',
      '```markdown',
      'Visible **preview one**',
      '```',
    ].join('\n');
    const turn: ChatTurn = { id: 'a-cursors', role: 'assistant', no: 1, text: md };
    const state = makeBlockState('text-0', [
      ['markdown:text-0', { text: md, details: [false, false, true], previews: [1] }],
    ]);
    const opts: Partial<TurnSearchContext> = { turnFolding: false, activityRunFolding: false, rowState: () => state };
    expect(countInTurn(turn, 'Outer closed', opts)).toBe(1);
    expect(countInTurn(turn, 'OUTER_CLOSED_PARAGRAPH', opts)).toBe(0);
    expect(countInTurn(turn, 'Nested closed', opts)).toBe(0);
    expect(countInTurn(turn, 'HIDDEN_NESTED', opts)).toBe(0);
    expect(countInTurn(turn, 'Hidden preview zero', opts)).toBe(0);
    expect(countInTurn(turn, 'SECOND_OPEN_TARGET', opts)).toBe(1);
    expect(countInTurn(turn, 'Visible preview one', opts)).toBe(1);
    expect(countInTurn(turn, 'SECOND_OPEN_TARGET', { turnFolding: false, activityRunFolding: false })).toBe(0);

    const attrMd = [
      '<details class="open"><summary>ClassAttr</summary><p>CLASS_ATTR_HIDDEN</p></details>',
      '<details data-open="false"><summary>DataAttr</summary><p>DATA_ATTR_HIDDEN</p></details>',
      '<details open><summary>RealOpen</summary><p>REAL_OPEN_VISIBLE</p></details>',
    ].join('\n\n');
    const attrTurn: ChatTurn = { id: 'a-details-attrs', role: 'assistant', no: 2, text: attrMd };
    const plainOpts: Partial<TurnSearchContext> = { turnFolding: false, activityRunFolding: false };
    expect(countInTurn(attrTurn, 'CLASS_ATTR_HIDDEN', plainOpts)).toBe(0);
    expect(countInTurn(attrTurn, 'DATA_ATTR_HIDDEN', plainOpts)).toBe(0);
    expect(countInTurn(attrTurn, 'REAL_OPEN_VISIBLE', plainOpts)).toBe(1);
  });

  it('keeps OutputPanel lines and EditTool diff signs in separate blocks and indexes CronList jobMeta and WaitForTool details', () => {
    const baseOpts: Partial<TurnSearchContext> = { turnFolding: false, activityRunFolding: false };

    const bashTurn: ChatTurn = {
      id: 'a-out-lines',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'bash-lines',
            name: 'Bash',
            arg: JSON.stringify({ command: 'echo hi' }),
            status: 'ok',
            output: ['alphaLine', 'betaLine'],
          },
        },
      ],
    };
    const bashOpen = makeSoleRunBlockState('bash-lines', [['tool:bash-lines:open', true]]);
    expect(countInTurn(bashTurn, 'alphaLine', { ...baseOpts, rowState: () => bashOpen })).toBe(1);
    expect(countInTurn(bashTurn, 'betaLine', { ...baseOpts, rowState: () => bashOpen })).toBe(1);
    expect(countInTurn(bashTurn, 'alphaLine betaLine', { ...baseOpts, rowState: () => bashOpen })).toBe(0);

    const editTurn: ChatTurn = {
      id: 'a-edit-boundary',
      role: 'assistant',
      no: 2,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'ed-boundary',
            name: 'Edit',
            arg: JSON.stringify({
              file_path: 'src/demo.ts',
              old_string: 'const oldToken = 1;',
              new_string: 'const newToken = 2;',
            }),
            status: 'ok',
          },
        },
      ],
    };
    const editOpen = makeSoleRunBlockState('ed-boundary', [['tool:ed-boundary:open', true]]);
    expect(countInTurn(editTurn, 'const newToken = 2;', { ...baseOpts, rowState: () => editOpen })).toBe(1);
    expect(countInTurn(editTurn, '+const newToken', { ...baseOpts, rowState: () => editOpen })).toBe(0);
    expect(countInTurn(editTurn, '-const oldToken', { ...baseOpts, rowState: () => editOpen })).toBe(0);

    const cronListTurn: ChatTurn = {
      id: 'a-cron-list',
      role: 'assistant',
      no: 3,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'cl-1',
            name: 'CronList',
            arg: '{}',
            status: 'ok',
            output: [
              'cron_jobs: 1',
              'id: job_77',
              'cron: 0 9 * * *',
              'prompt: "Nightly audit"',
              'recurring: true',
              'nextFireAt: null',
              'stale: true',
            ],
          },
        },
      ],
    };
    const cronOpen = makeSoleRunBlockState('cl-1', [['tool:cl-1:open', true]]);
    expect(countInTurn(cronListTurn, 'Nightly audit', { ...baseOpts, rowState: () => cronOpen })).toBe(1);
    expect(countInTurn(cronListTurn, 'job_77', { ...baseOpts, rowState: () => cronOpen })).toBe(1);
    expect(countInTurn(cronListTurn, msg('tools.cron.recurring.yes'), { ...baseOpts, rowState: () => cronOpen })).toBe(1);
    expect(countInTurn(cronListTurn, msg('conversation.cron.finalDelivery'), { ...baseOpts, rowState: () => cronOpen })).toBe(1);
    expect(countInTurn(cronListTurn, '—', { ...baseOpts, rowState: () => cronOpen })).toBe(1);

    const waitTurn: ChatTurn = {
      id: 'a-waitfor',
      role: 'assistant',
      no: 4,
      text: '',
      blocks: [
        {
          kind: 'tool',
          tool: {
            id: 'wf-1',
            name: 'WaitFor',
            arg: '{}',
            status: 'ok',
            output: [
              'wait_status: timed_out',
              'waited_ms: 45000',
              'timeout_ms: 60000',
              '',
              '[completed_during_wait]',
              'task_id: done_1',
              'Use TaskOutput with one of the task_id values above to read the full output.',
              '',
              '[still_running]',
              'active_background_tasks: 4',
              'task_id: bg_1',
              'description: Build frontend',
              'status: running',
              '---',
              'task_id: bg_2',
              'description: Run typecheck',
              'status: running',
              '---',
              'task_id: bg_3',
              'description: Watch styles',
              'status: running',
              '---',
              'task_id: bg_4',
              'description: Extra task',
              'status: running',
            ],
          },
        },
      ],
    };
    const waitOpen = makeSoleRunBlockState('wf-1', [['tool:wf-1:open', true]]);
    expect(countInTurn(waitTurn, msg('tools.waitfor.field.timeout'), { ...baseOpts, rowState: () => waitOpen })).toBe(1);
    expect(countInTurn(waitTurn, '1m', { ...baseOpts, rowState: () => waitOpen })).toBe(1);
    expect(countInTurn(waitTurn, msg('tools.waitfor.field.finishedDuringWait'), { ...baseOpts, rowState: () => waitOpen })).toBe(1);
    expect(countInTurn(waitTurn, msg('tools.waitfor.field.stillRunning'), baseOpts)).toBe(1);
    expect(countInTurn(waitTurn, msg('tools.waitfor.field.stillRunning'), { ...baseOpts, rowState: () => waitOpen })).toBe(2);
    expect(countInTurn(waitTurn, msg('tools.waitfor.moreRunning', { count: 1 }), { ...baseOpts, rowState: () => waitOpen })).toBe(1);
  });
});

describe('turn search text for a notification inside an activity run', () => {
  const turn: ChatTurn = {
    id: 'a-run-notif',
    role: 'assistant',
    no: 1,
    text: '',
    blocks: [
      { kind: 'tool', tool: { id: 'run-bash', name: 'Bash', arg: JSON.stringify({ command: 'sleep 60' }), status: 'ok', output: ['done'] } },
      {
        kind: 'notification',
        notification: {
          id: 'tn-run',
          type: 'task',
          sourceKind: 'task',
          sourceId: 'task-run',
          title: 'RUN_NOTIF_SUBJECT',
          severity: 'info',
          body: 'Wall time: 1.25 seconds',
          raw: '',
          outputFile: { path: '/tmp/run-notif.log', bytes: 1536 },
        },
      },
      { kind: 'text', text: 'Done' },
    ],
  };
  const summary = msg('tools.group.notifications', { count: 1 });
  const runState = (entries: [string, unknown][], open: boolean): Map<string, unknown> => {
    const openKey = 'activity:run-bash';
    const run = new Map<string, unknown>([
      [openKey, open],
      [`blocks:${openKey}`, new Map<string, Map<string, unknown>>([['notification-1', new Map<string, unknown>(entries)]])],
    ]);
    return new Map<string, unknown>([['blocks:visible-blocks', new Map<string, Map<string, unknown>>([['activity-run-0', run]])]]);
  };

  it('finds only the header count while the run is folded', () => {
    const opts: Partial<TurnSearchContext> = { turnFolding: false, activityRunFolding: true, rowState: () => runState([], false) };
    expect(countInTurn(turn, summary, opts)).toBe(1);
    expect(countInTurn(turn, 'RUN_NOTIF_SUBJECT', opts)).toBe(0);
  });

  it('finds the notification row once the run is open and its details once the row is open', () => {
    const open: Partial<TurnSearchContext> = { turnFolding: false, activityRunFolding: true, rowState: () => runState([], true) };
    expect(countInTurn(turn, 'RUN_NOTIF_SUBJECT', open)).toBe(1);
    expect(countInTurn(turn, '/tmp/run-notif.log (1.5 KB)', open)).toBe(0);
    const rowOpen: Partial<TurnSearchContext> = {
      turnFolding: false,
      activityRunFolding: true,
      rowState: () => runState([['notification:open', new Set(['tn-run#0'])]], true),
    };
    expect(countInTurn(turn, '/tmp/run-notif.log (1.5 KB)', rowOpen)).toBe(1);
  });
});

