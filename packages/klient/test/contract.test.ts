import { describe, expect, it } from 'vitest';

import { configContract } from '../src/contract/global/config.js';
import { globalEvents } from '../src/contract/global/events.js';
import { pluginManifestSchema } from '../src/contract/global/plugins.js';
import { mcpServerAuthFlowHandleSchema } from '../src/contract/global/mcpManagement.js';
import { approvalRequestSchema } from '../src/contract/session/approval.js';
import {
  interactionResolutionSchema,
  interactionSchema,
  sessionInteractionContract,
} from '../src/contract/session/interaction.js';
import { createSessionOptionsSchema } from '../src/contract/session/lifecycle.js';
import {
  sessionMetaPatchSchema,
  sessionMetaSchema,
  sessionMetadataChangedEventSchema,
} from '../src/contract/session/metadata.js';
import { LOOP_EMITTED_TYPES } from '@moonshot-ai/core/loop/index';
import { agentEvents, toolCallStartedEventSchema, toolResultEventSchema } from '../src/contract/agent/events.js';
import { promptPayloadSchema } from '../src/contract/agent/schemas.js';

type McpTimeoutField = 'startupTimeoutMs' | 'toolTimeoutMs';

const timeoutCases = [
  {
    surface: 'plugin manifests',
    parse: (field: McpTimeoutField, value: number) =>
      pluginManifestSchema.safeParse({
        name: 'example',
        mcpServers: {
          example: { transport: 'stdio', command: 'node', [field]: value },
        },
      }),
  },
].flatMap(({ surface, parse }) => [
  { surface, field: 'startupTimeoutMs' as const, parse },
  { surface, field: 'toolTimeoutMs' as const, parse },
]);

describe('MCP timeout contract validation', () => {
  it.each(timeoutCases)('accepts the maximum $field for $surface', ({ field, parse }) => {
    expect(parse(field, 2_147_483_647).success).toBe(true);
  });

  it.each(timeoutCases)('rejects an above-maximum $field for $surface', ({ field, parse }) => {
    expect(parse(field, 2_147_483_648).success).toBe(false);
  });

  it('plugin manifest schema accepts optional id alongside free-text name', () => {
    const parsed = pluginManifestSchema.safeParse({
      id: 'kimi-code-sprint-board',
      name: 'Sprint Board（冲刺看板）',
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({
      id: 'kimi-code-sprint-board',
      name: 'Sprint Board（冲刺看板）',
    });
  });

  it('session creation options accept ephemeral mcpServers', () => {
    const parsed = createSessionOptionsSchema.safeParse({
      workDir: '/tmp/example',
      mcpServers: {
        stdioExample: { transport: 'stdio', command: 'node', args: ['server.mjs'] },
        httpExample: { transport: 'http', url: 'https://example.com/mcp', headers: { a: 'b' } },
        sseExample: { transport: 'sse', url: 'https://example.com/sse' },
      },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.mcpServers?.['stdioExample']).toEqual({
      transport: 'stdio',
      command: 'node',
      args: ['server.mjs'],
    });
  });

  it('session creation options preserve the per-server deferred field', () => {
    const parsed = createSessionOptionsSchema.safeParse({
      workDir: '/tmp/example',
      mcpServers: {
        stdioExample: { transport: 'stdio', command: 'node', deferred: false },
        httpExample: { transport: 'http', url: 'https://example.com/mcp', deferred: true },
        sseExample: { transport: 'sse', url: 'https://example.com/sse' },
      },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.mcpServers?.['stdioExample']).toEqual({
      transport: 'stdio',
      command: 'node',
      deferred: false,
    });
    expect(parsed.data?.mcpServers?.['httpExample']).toEqual({
      transport: 'http',
      url: 'https://example.com/mcp',
      deferred: true,
    });
    expect(parsed.data?.mcpServers?.['sseExample']).toEqual({
      transport: 'sse',
      url: 'https://example.com/sse',
    });
  });

  it('session creation options reject malformed mcpServers entries', () => {
    const parsed = createSessionOptionsSchema.safeParse({
      workDir: '/tmp/example',
      mcpServers: {
        example: { transport: 'http', url: 'not-a-url' },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it('completeAuth timeoutMs accepts the setTimeout maximum and rejects above it', () => {
    expect(
      mcpServerAuthFlowHandleSchema.safeParse({ flowId: 'flow-1', timeoutMs: 2_147_483_647 })
        .success,
    ).toBe(true);
    expect(
      mcpServerAuthFlowHandleSchema.safeParse({ flowId: 'flow-1', timeoutMs: 2_147_483_648 })
        .success,
    ).toBe(false);
  });
});

describe('session metadata contract validation', () => {
  it('preserves session snapshots and snapshot change keys', () => {
    const parsed = sessionMetaSchema.safeParse({
      id: 's1',
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      snapshot: { organizationInstructions: null },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.snapshot).toEqual({ organizationInstructions: null });
    expect(sessionMetaPatchSchema.parse({ snapshot: { organizationInstructions: 'RULE' } })).toEqual({});
    expect(sessionMetadataChangedEventSchema.safeParse({ changed: ['snapshot'] }).success).toBe(true);
  });
});

describe('agent flat loop event contract', () => {
  it('registers every Core LoopEmitted type as a flat stream event without envelope events', () => {
    for (const type of LOOP_EMITTED_TYPES) {
      const registration = agentEvents[type];
      expect(registration).toMatchObject({ kind: 'stream', name: 'events', type });
      const parsed = registration.schema.safeParse({ type, agentId: 'main', time: 42, turnId: 1 });
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual({ type, agentId: 'main', time: 42, turnId: 1 });
      expect(registration.schema.safeParse({ type, time: 42 }).success).toBe(false);
      expect(registration.schema.safeParse({ type, agentId: 'main' }).success).toBe(false);
    }
    expect(Object.keys(agentEvents).some((name) => name.startsWith('agent.loop'))).toBe(false);
  });
});

describe('prompt contract validation', () => {
  it('rejects an empty caller-chosen promptId', () => {
    expect(promptPayloadSchema.safeParse({ input: [], promptId: '' }).success).toBe(false);
  });

  it('accepts a non-empty caller-chosen promptId', () => {
    expect(promptPayloadSchema.safeParse({ input: [], promptId: 'submission-1' }).success).toBe(true);
  });
});

describe('clientKind and visibility contract validation', () => {
  it('preserves clientKind and visibility on session metadata reads', () => {
    const parsed = sessionMetaSchema.safeParse({
      id: 's1',
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      clientKind: 'acp',
      visibility: ['cli', 'vscode', 'acp'],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ clientKind: 'acp', visibility: ['cli', 'vscode', 'acp'] });
  });

  it('strips clientKind and visibility from external metadata patches', () => {
    const parsed = sessionMetaPatchSchema.safeParse({
      title: 'renamed',
      clientKind: 'desktop',
      visibility: ['desktop'],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ title: 'renamed' });
  });
});

describe('payloads that leave out a field whose value may be undefined', () => {
  const toolCall = { turnId: 1, toolCallId: 'c1' };

  it.each([
    ['config.changed', globalEvents['config.changed'].schema, { domain: 'models', source: 'reload' }],
    ['tool.call.started', toolCallStartedEventSchema, { type: 'tool.call.started', origin: 'loop', ...toolCall, name: 'Read' }],
    ['tool.result', toolResultEventSchema, { type: 'tool.result', origin: 'loop', ...toolCall }],
    ['approval request', approvalRequestSchema, { toolName: 'Bash', action: 'run' }],
    ['pending interaction', interactionSchema, { id: 'i1', kind: 'question', tags: {}, createdAt: 1 }],
    ['resolved interaction', interactionResolutionSchema, { id: 'i1' }],
  ])('reads %s without adding the field', (_name, schema, payload) => {
    expect(schema.parse(payload)).toStrictEqual(payload);
  });

  it.each([
    ['config.set', configContract.set.input],
    ['config.replace', configContract.replace.input],
    ['interaction.respond', sessionInteractionContract.respond.input],
  ])('accepts a %s call without its value', (_name, input) => {
    expect(input.safeParse(['id']).success).toBe(true);
  });
});
