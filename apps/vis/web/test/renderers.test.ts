import { describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { renderToStaticMarkup } from 'react-dom/server';

import { WIRE_RENDERERS } from '../src/components/wire/renderers';

type CheckpointRecord = Parameters<
  (typeof WIRE_RENDERERS)['file_history.checkpoint']['headline']
>[0];
type TrackedRecord = Parameters<(typeof WIRE_RENDERERS)['file_history.tracked']['headline']>[0];
type CompactionRecord = Parameters<
  (typeof WIRE_RENDERERS)['context.apply_compaction']['headline']
>[0];

function checkpointRecord(overrides: Record<string, unknown> = {}): CheckpointRecord {
  return {
    type: 'file_history.checkpoint',
    agentId: 'main',
    turnId: 7,
    phase: 'start',
    entries: {},
    ...overrides,
  } as unknown as CheckpointRecord;
}

function trackedRecord(overrides: Record<string, unknown> = {}): TrackedRecord {
  return {
    type: 'file_history.tracked',
    agentId: 'main',
    turnId: 7,
    path: '/workspace/example.txt',
    entry: { key: 'snapshot-7', version: 2 },
    ...overrides,
  } as unknown as TrackedRecord;
}

function compactionRecord(overrides: Record<string, unknown> = {}): CompactionRecord {
  return {
    type: 'context.apply_compaction',
    agentId: 'main',
    summary: 'compact summary',
    compactedCount: 4,
    ...overrides,
  } as unknown as CompactionRecord;
}

const HISTORICAL_OR_HEADER_TYPES = new Set([
  'metadata',
  'context.update_token_count',
  'staleGuard.recorded',
  'staleGuard.cleared',
  // Legacy fork-only record: the retired native engine's prediction fast-path
  // wrote it, but agent-core-v2 (and therefore the wire manifest) does not
  // declare it.
  'context.replace_tool_result',
  // v2-dropped durable record: old wires still contain it, but the loop-side
  // prompt admission facility that declared it is gone from agent-core-v2.
  'prompt.accepted',
]);

describe('wire renderers', () => {
  it('covers every durable record and renders MCP failure resolution', async () => {
    const manifestPath = resolve(
      import.meta.dirname,
      '../../../../packages/agent-core-v2/docs/wire-manifest.d.ts',
    );
    const manifest = await readFile(manifestPath, 'utf8');
    const index = /\/\/ Index \(\d+ record types\)\n((?:\/\/   .*\n)+)/.exec(manifest)?.[1];
    expect(index).toBeDefined();

    const upstreamTypes = [...(index ?? '').matchAll(/^\/\/   (\S+)/gm)]
      .map((match) => match[1])
      .toSorted();
    const renderedCurrentTypes = Object.keys(WIRE_RENDERERS)
      .filter((type) => !HISTORICAL_OR_HEADER_TYPES.has(type))
      .toSorted();

    expect(renderedCurrentTypes).toEqual(upstreamTypes);
    const renderer = WIRE_RENDERERS['mcp.server_failure_resolved'];
    const headline = renderer.headline({
      type: 'mcp.server_failure_resolved',
      agentId: 'main',
      serverName: 'example',
      transport: 'http',
      resolution: 'recovered',
    });
    const markup = renderToStaticMarkup(headline.main);
    expect(markup).toContain('example');
    expect(markup).toContain('recovered');
  });

  it('renders a change-notifier snapshot written before the belief fields existed', () => {
    const renderer = WIRE_RENDERERS['changeNotifier.snapshot'];
    const legacy = {
      type: 'changeNotifier.snapshot',
      agentId: 'main',
      agentsMdHash: 'legacy-hash',
      skillsHash: 'legacy-skills',
      subagentNames: ['default'],
      modelPoolAliases: ['k1'],
    } as unknown as Parameters<typeof renderer.headline>[0];
    const headline = renderer.headline(legacy);
    const markup = renderToStaticMarkup(headline.main);
    expect(markup).toContain('1 profiles');
  });

  it('renders the model pool size from the models record', () => {
    const renderer = WIRE_RENDERERS['changeNotifier.snapshot'];
    const record = {
      type: 'changeNotifier.snapshot',
      agentId: 'main',
      agentsMdHash: null,
      agentsMdFiles: { '/p/AGENTS.md': 'hash' },
      skillsHash: null,
      subagentNames: null,
      modelPool: { defaultModel: 'k1', models: { k1: '', k2: '' } },
    } as unknown as Parameters<typeof renderer.headline>[0];
    const markup = renderToStaticMarkup(renderer.headline(record).main);
    expect(markup).toContain('1 agents.md');
    expect(markup).toContain('2 pool models');
  });

  it('distinguishes oversized snapshots from files that did not exist', () => {
    const renderer = WIRE_RENDERERS['file_history.tracked'];
    const oversized = trackedRecord({
      entry: { key: null, version: 2, oversize: true, size: 10_000_000 },
    });
    const oversizedHeadline = renderer.headline(oversized);
    const oversizedDetail = renderer.detail?.(oversized);

    expect(renderToStaticMarkup(oversizedHeadline.right)).toContain('oversize');
    expect(renderToStaticMarkup(oversizedHeadline.right)).not.toContain('new');
    expect(renderToStaticMarkup(oversizedDetail)).toContain('not captured: oversized');
    expect(renderToStaticMarkup(oversizedDetail)).not.toContain('file did not exist');

    const missing = trackedRecord({ entry: { key: null, version: 2 } });
    const missingHeadline = renderer.headline(missing);
    const missingDetail = renderer.detail?.(missing);

    expect(renderToStaticMarkup(missingHeadline.right)).toContain('new');
    expect(renderToStaticMarkup(missingDetail)).toContain('file did not exist');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['scalar', 'broken'],
    ['array', []],
  ])('renders a checkpoint with %s entries without throwing', (_label, entries) => {
    const renderer = WIRE_RENDERERS['file_history.checkpoint'];
    const record = checkpointRecord({
      turnId: { unexpected: true },
      phase: { unexpected: true },
      entries,
    });
    const headline = renderer.headline(record);
    const detail = renderer.detail?.(record);

    expect(renderToStaticMarkup(headline.main)).toContain('entries unavailable');
    expect(renderToStaticMarkup(headline.main)).toContain('invalid');
    expect(renderToStaticMarkup(headline.right)).toContain('invalid');
    expect(() => renderToStaticMarkup(detail)).not.toThrow();
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['scalar', 'broken'],
    ['array', []],
  ])('renders a tracked record with a %s entry without throwing', (_label, entry) => {
    const renderer = WIRE_RENDERERS['file_history.tracked'];
    const record = trackedRecord({
      turnId: { unexpected: true },
      path: { unexpected: true },
      entry,
    });
    const headline = renderer.headline(record);
    const detail = renderer.detail?.(record);

    expect(renderToStaticMarkup(headline.main)).toContain('invalid');
    expect(renderToStaticMarkup(headline.right)).toContain('entry unavailable');
    expect(renderToStaticMarkup(detail)).toContain('entry unavailable');
  });

  it('renders malformed tracked fields as readable text', () => {
    const renderer = WIRE_RENDERERS['file_history.tracked'];
    const malformed = { unexpected: true };
    const record = trackedRecord({
      turnId: malformed,
      path: malformed,
      entry: {
        key: malformed,
        version: malformed,
        contentHash: malformed,
        size: malformed,
        mtimeMs: malformed,
        oversize: malformed,
      },
    });
    const headline = renderer.headline(record);
    const detail = renderer.detail?.(record);

    expect(renderToStaticMarkup(headline.main)).toContain('invalid');
    expect(renderToStaticMarkup(headline.right)).toContain('invalid entry');
    expect(renderToStaticMarkup(detail)).toContain('invalid');
    expect(renderToStaticMarkup(detail)).not.toContain('[object Object]');
  });

  it('renders a valid compaction wire-line range in the headline and detail', () => {
    const renderer = WIRE_RENDERERS['context.apply_compaction'];
    const record = compactionRecord({ wireLines: { start: 12, end: 34 } });
    const headline = renderer.headline(record);
    const detail = renderer.detail?.(record);

    expect(renderToStaticMarkup(headline.right)).toContain('L12–34');
    expect(renderToStaticMarkup(detail)).toContain('wireLines');
    expect(renderToStaticMarkup(detail)).toContain('12–34');
  });

  it('preserves each compaction summary variant and legacy field names', () => {
    const renderer = WIRE_RENDERERS['context.apply_compaction'];
    const dual = compactionRecord({
      summary: 'raw summary',
      contextSummary: 'model summary',
    });
    const dualMarkup = renderToStaticMarkup(renderer.detail?.(dual));
    expect(dualMarkup).toContain('raw summary');
    expect(dualMarkup).toContain('contextSummary');
    expect(dualMarkup).toContain('model summary');

    const contextOnly = compactionRecord({
      summary: undefined,
      contextSummary: 'context-only summary',
    });
    expect(renderToStaticMarkup(renderer.headline(contextOnly).main)).toContain('contextSummary');
    expect(renderToStaticMarkup(renderer.detail?.(contextOnly))).toContain('context-only summary');

    const legacy = compactionRecord({
      summary: {
        role: 'user',
        content: [
          { type: 'text', text: 'first' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
          { type: 'text', text: 'second' },
        ],
        toolCalls: [{ type: 'function', id: 'call-1', name: 'Read', arguments: '{}' }],
        origin: { kind: 'compaction_summary' },
      },
      compactedCount: undefined,
      count: 3,
      legacyTail: true,
    });
    const legacyMarkup = renderToStaticMarkup(renderer.detail?.(legacy));
    expect(legacyMarkup).toContain('firstsecond');
    expect(legacyMarkup).toContain('summaryMessage');
    expect(legacyMarkup).toContain('toolCalls');
    expect(legacyMarkup).toContain('count');
    expect(legacyMarkup).not.toContain('compactedCount');
    expect(legacyMarkup).toContain('legacyTail');
    expect(legacyMarkup).toContain('true');
  });

  it.each([
    ['null', null],
    ['scalar', 'broken'],
    ['array', [12, 34]],
    ['missing start', { end: 34 }],
    ['missing end', { start: 12 }],
    ['NaN start', { start: Number.NaN, end: 34 }],
    ['NaN end', { start: 12, end: Number.NaN }],
    ['infinite start', { start: Number.POSITIVE_INFINITY, end: 34 }],
    ['negative start', { start: -1, end: 34 }],
    ['fractional end', { start: 12, end: 34.5 }],
  ])('omits a compaction wire-line range with %s', (_label, wireLines) => {
    const renderer = WIRE_RENDERERS['context.apply_compaction'];
    const record = compactionRecord({ wireLines });
    const headline = renderer.headline(record);
    const detail = renderer.detail?.(record);

    const headlineMarkup = renderToStaticMarkup(headline.right);
    const detailMarkup = renderToStaticMarkup(detail);
    expect(headlineMarkup).toBe('');
    expect(headlineMarkup).not.toContain('Lundefined');
    expect(detailMarkup).not.toContain('wireLines');
    expect(detailMarkup).not.toContain('undefined');
  });

  it('renders malformed compaction scalars as readable text', () => {
    const renderer = WIRE_RENDERERS['context.apply_compaction'];
    const malformed = { unexpected: true };
    const record = compactionRecord({
      summary: malformed,
      contextSummary: malformed,
      compactedCount: malformed,
      tokensBefore: malformed,
      tokensAfter: malformed,
      summaryOutputTokens: malformed,
      keptUserMessageCount: malformed,
      keptHeadUserMessageCount: malformed,
      droppedCount: malformed,
    });

    const headline = renderer.headline(record);
    const detail = renderer.detail?.(record);
    const markup = [headline.main, headline.right, detail]
      .map((node) => renderToStaticMarkup(node))
      .join('');

    expect(markup).toContain('invalid');
    expect(markup).not.toContain('[object Object]');
  });

  // Audit a37/F2 — `permission.record_approval_result.result` is asserted by
  // the type only, so an imported / hand-edited record can reach the renderer
  // without it. Dereferencing `r.result` used to throw here and unmount the
  // React root (blank app); the renderer must instead show a neutral
  // placeholder and keep rendering.
  it.each([
    ['missing result', undefined],
    ['null result', null],
    ['string result', 'broken'],
    ['numeric result', 42],
  ])('renders an approval record with a %s as a placeholder', (_label, result) => {
    const renderer = WIRE_RENDERERS['permission.record_approval_result'];
    const record = {
      type: 'permission.record_approval_result',
      toolName: 'Bash',
      toolCallId: 'call-12345678',
      action: 'approve',
      turnId: 't1',
      result,
    } as unknown as Parameters<typeof renderer.headline>[0];

    const headline = renderer.headline(record);
    const detail = renderer.detail?.(record);
    const markup = [headline.main, headline.right, detail]
      .map((node) => renderToStaticMarkup(node))
      .join('');

    // react-dom/server escapes the angle brackets in static markup.
    expect(markup).toContain('&lt;missing result&gt;');
    expect(markup).not.toContain('undefined');
    expect(markup).not.toContain('[object Object]');
  });

  it('still renders a well-formed approval decision and its scope', () => {
    const renderer = WIRE_RENDERERS['permission.record_approval_result'];
    const record = {
      type: 'permission.record_approval_result',
      toolName: 'Bash',
      toolCallId: 'call-12345678',
      action: 'approve',
      turnId: 't1',
      result: { decision: 'approved', scope: 'session', feedback: 'ok' },
    } as unknown as Parameters<typeof renderer.headline>[0];

    const headline = renderToStaticMarkup(renderer.headline(record).main);
    const detail = renderToStaticMarkup(renderer.detail?.(record));

    expect(headline).toContain('approved');
    expect(headline).toContain('session');
    expect(headline).not.toContain('<missing result>');
    expect(detail).toContain('approved');
    expect(detail).toContain('session');
    expect(detail).toContain('ok');
  });

  // Same class as the approval record above: `tool.result.result` is asserted
  // by the type only, and the server's blob-resolver deliberately tolerates a
  // null / non-object payload (warning only), so an imported debug bundle
  // delivers one. Dereferencing `event.result` used to throw during render and
  // unmount the React root — a blank page that a refresh could not recover
  // from, because the wire query never goes stale.
  it.each([
    ['missing result', undefined],
    ['null result', null],
    ['string result', 'broken'],
    ['numeric result', 42],
  ])('renders a tool.result loop event with a %s as a placeholder', (_label, result) => {
    const renderer = WIRE_RENDERERS['context.append_loop_event'];
    const record = {
      type: 'context.append_loop_event',
      agentId: 'main',
      time: 1,
      event: { type: 'tool.result', parentUuid: 'a', toolCallId: 'call-12345678', result },
    } as unknown as Parameters<typeof renderer.headline>[0];

    const headline = renderer.headline(record);
    const detail = renderer.detail?.(record);
    const markup = [headline.main, headline.right, detail]
      .map((node) => renderToStaticMarkup(node))
      .join('');

    expect(markup).toContain('12345678');
    // react-dom/server escapes the angle brackets in static markup.
    expect(markup).toContain('&lt;missing result&gt;');
    expect(markup).not.toContain('undefined');
    expect(markup).not.toContain('[object Object]');
  });

  it('renders a tool.result loop event without a toolCallId', () => {
    const renderer = WIRE_RENDERERS['context.append_loop_event'];
    const record = {
      type: 'context.append_loop_event',
      agentId: 'main',
      time: 1,
      event: { type: 'tool.result', parentUuid: 'a', result: { output: 'x' } },
    } as unknown as Parameters<typeof renderer.headline>[0];

    const headline = renderer.headline(record);
    expect(() => renderToStaticMarkup(headline.main)).not.toThrow();
    expect(() => renderToStaticMarkup(renderer.detail?.(record))).not.toThrow();
  });

  it('still renders a well-formed tool.result output and error flag', () => {
    const renderer = WIRE_RENDERERS['context.append_loop_event'];
    const record = {
      type: 'context.append_loop_event',
      agentId: 'main',
      time: 1,
      event: {
        type: 'tool.result',
        parentUuid: 'a',
        toolCallId: 'call-12345678',
        result: {
          output: 'command output',
          isError: true,
          truncated: true,
          message: 'exit 1',
        },
      },
    } as unknown as Parameters<typeof renderer.headline>[0];

    const headline = renderToStaticMarkup(renderer.headline(record).main);
    const detail = renderToStaticMarkup(renderer.detail?.(record));

    expect(headline).toContain('12345678');
    expect(headline).toContain('(error)');
    expect(detail).toContain('command output');
    expect(detail).toContain('exit 1');
    expect(detail).not.toContain('&lt;missing result&gt;');
  });

  it.each([
    ['missing result', undefined],
    ['null result', null],
    ['string result', 'broken'],
    ['numeric result', 42],
  ])('renders a context.replace_tool_result with a %s as a placeholder', (_label, result) => {
    const renderer = WIRE_RENDERERS['context.replace_tool_result'];
    const record = {
      type: 'context.replace_tool_result',
      agentId: 'main',
      toolCallId: 'call-12345678',
      result,
    } as unknown as Parameters<typeof renderer.headline>[0];

    const headline = renderer.headline(record);
    const markup = renderToStaticMarkup(headline.main);

    expect(markup).toContain('12345678');
    expect(markup).toContain('&lt;missing result&gt;');
  });

  it('still renders the replaced output of a well-formed record', () => {
    const renderer = WIRE_RENDERERS['context.replace_tool_result'];
    const record = {
      type: 'context.replace_tool_result',
      agentId: 'main',
      toolCallId: 'call-12345678',
      result: { output: 'replaced output' },
    } as unknown as Parameters<typeof renderer.headline>[0];

    const markup = renderToStaticMarkup(renderer.headline(record).main);

    expect(markup).toContain('replaced output');
    expect(markup).not.toContain('&lt;missing result&gt;');
  });
});
