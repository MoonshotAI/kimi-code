import { describe, expect, it } from 'vitest';
import type { ToolDescription, ToolExecuteContext } from '@moonshot-ai/core/tool/types';
import { createAssistantMessage, createUserMessage, type Message } from '@moonshot-ai/core/llm/message';

import { buildContextCompactionShape } from '#/agent/contextMemory/compactionHandoff';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import type { AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { DYNAMIC_TOOL_SCHEMA_VARIANT } from '#/features/toolSelect/dynamicTools';
import type { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import type { SelectToolsInput } from '#/features/toolSelect/tools/select-tools/select-tools';
import { SelectToolsTool } from '#/features/toolSelect/tools/select-tools/selectToolsTool';

function stubToolSelect(schemas: readonly ToolDescription[]): IAgentToolSelectService {
  return {
    _serviceBrand: undefined,
    load: () => ({
      toLoad: schemas.map((tool) => tool.name),
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: [],
      escalated: {},
      consecutiveFailures: 0,
      suggestions: {},
      loadable: [],
      schemas: [...schemas],
    }),
  } as unknown as IAgentToolSelectService;
}

describe('SelectToolsTool', () => {
  it('emits canonical core system messages recognized by compaction accounting', () => {
    const schema: ToolDescription = {
      name: 'mcp__srv__alpha',
      description: 'alpha desc',
      parameters: { type: 'object', properties: {} },
    };
    const reminded: Message[] = [];
    const tool = new SelectToolsTool(stubToolSelect([schema]));
    const ctx = {
      args: { names: [schema.name] },
      context: {
        remind: (message: Message) => {
          reminded.push(message);
        },
      },
    } as unknown as ToolExecuteContext<SelectToolsInput, AgentToolContext, AgentToolFields, AgentToolPrepared>;

    const result = tool.execute(ctx);

    expect(result.outcome).toBeUndefined();
    expect(result.content).toEqual([{ type: 'text', text: 'Loaded: mcp__srv__alpha' }]);
    expect(reminded).toHaveLength(1);
    const emitted = reminded[0]!;
    expect(emitted).toEqual({
      role: 'system',
      content: [],
      tools: [schema],
      attributes: {
        origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
      },
    });
    expect('origin' in emitted).toBe(false);

    const history: Message[] = [
      createUserMessage('u1'),
      createAssistantMessage([{ type: 'text', text: 'a1' }], []),
      emitted,
    ];
    const shape = buildContextCompactionShape(history, {
      summary: 'summary',
      compactedCount: 2,
      tokensBefore: 0,
    });
    expect(shape.appendedInjectionCount).toBe(1);
  });
});
