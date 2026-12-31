import type { ToolDescription } from '@moonshot-ai/core/llm/message';
import type { LlmResolveControl } from '@moonshot-ai/core/llm/policy/resolver';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import { describe, expect, it } from 'vitest';

import { renderSystemPromptResult } from '#/features/agentProfile/catalog/profile-shared';
import {
  createSubagentRestrictionResolver,
  SUBAGENT_SP_RESTRICTION,
  SUBAGENT_TOOL_RESTRICTION,
} from '#/agent/loop/subagentRestrictionPolicy';

import AGENT_BACKGROUND_MD from '../../../src/features/subagent/tools/agent/agent-background-enabled.md?raw';
import AGENT_MD from '../../../src/features/subagent/tools/agent/agent.md?raw';

const EXPECTED_SP_RESTRICTION =
  'Do not launch subagents with Agent unless the user, AGENTS.md, or a skill asks for them, or the user turned on a multi-agent mode such as swarm or tower mode.';
const EXPECTED_TOOL_RESTRICTION =
  'Do not launch a subagent unless the user explicitly asks for one, including delegation, parallel agents, or a named agent type. Explicit instructions in AGENTS.md or a skill, and user-enabled multi-agent modes, also authorize launching. Large or multi-part tasks and requests for depth, thoroughness, research, or investigation do not; do that work yourself. Agent type descriptions in the latest system reminder guide selection only after authorization. Resuming already-authorized work needs no new request. Each subagent starts cold and re-derives context, costing time and tokens.';

const SP_ANCHOR = 'Make independent tool calls in parallel in one response.';
const TOOL_ANCHOR = 'Launch a subagent to handle a task in its own context.';

const ctl: LlmResolveControl = {
  signal: new AbortController().signal,
  report: () => {},
  appliedRecoveries: [],
};

function defaultAgentDescription(): string {
  return `${AGENT_MD}\n\n${AGENT_BACKGROUND_MD}`;
}

function toolParameters(): Record<string, unknown> {
  return { type: 'object', properties: { prompt: { type: 'string' } } };
}

function makeRequest(
  modelName: string,
  systemPrompt: string | undefined = renderSystemPromptResult('', {}, {}).text,
  agentDescription: string = defaultAgentDescription(),
): { request: LlmRequest; parameters: Record<string, unknown>; bashTool: ToolDescription } {
  const parameters = toolParameters();
  const bashTool: ToolDescription = {
    name: 'Bash',
    description: TOOL_ANCHOR,
    parameters,
  };
  const request = {
    model: { spec: { provider: 'mock', name: modelName } },
    profile: {
      ...(systemPrompt === undefined ? {} : { systemPrompt }),
      tools: [
        { name: 'Agent', description: agentDescription, parameters },
        bashTool,
      ],
    },
    content: { messages: [] },
  } as unknown as LlmRequest;
  return { request, parameters, bashTool };
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('subagent restriction policy', () => {
  it('keeps the restriction wording constants identical to the expected text', () => {
    expect(SUBAGENT_SP_RESTRICTION).toBe(EXPECTED_SP_RESTRICTION);
    expect(SUBAGENT_TOOL_RESTRICTION).toBe(EXPECTED_TOOL_RESTRICTION);
  });

  it('omits both restrictions from the bundled default system prompt and Agent tool description', () => {
    const defaultSystem = renderSystemPromptResult('', {}, {}).text;
    const defaultTool = defaultAgentDescription();

    expect(defaultSystem).toContain(SP_ANCHOR);
    expect(defaultSystem).not.toContain(EXPECTED_SP_RESTRICTION);
    expect(defaultTool).toContain(TOOL_ANCHOR);
    expect(defaultTool).toContain('Writing the prompt:');
    expect(defaultTool).not.toContain(EXPECTED_TOOL_RESTRICTION);
  });

  it.each(['k3.1-pro', 'k3.1-pro-highspeed'])(
    'adds both restrictions for %s in their original positions without touching parameters or other tools',
    async (modelName) => {
      const { request, parameters, bashTool } = makeRequest(modelName);
      const originalAgent = request.profile!.tools![0]!;
      const resolver = createSubagentRestrictionResolver();

      const resolved = await resolver.resolve(request, ctl);

      expect(resolved).not.toBe(request);
      expect(resolved.profile?.systemPrompt).toContain(
        `${SP_ANCHOR}\n\n${EXPECTED_SP_RESTRICTION}\n\nTool calls run behind the user's permission settings.`,
      );
      const tools = resolved.profile!.tools!;
      expect(tools).toHaveLength(2);
      expect(tools[0]).not.toBe(originalAgent);
      expect(tools[0]!.description).toContain(
        `${TOOL_ANCHOR}\n\n${EXPECTED_TOOL_RESTRICTION}\n\nWriting the prompt:`,
      );
      expect(tools[0]!.description).toContain(AGENT_BACKGROUND_MD.trim());
      expect(tools[0]!.parameters).toBe(parameters);
      expect(tools[1]).toBe(bashTool);
    },
  );

  it.each(['k3.2-flash', 'k3', 'k3.1-flash', 'k3.1-pro-preview', 'K3.1-Pro', 'mock-model'])(
    'leaves %s requests untouched',
    async (modelName) => {
      const { request } = makeRequest(modelName);
      const resolver = createSubagentRestrictionResolver();

      expect(await resolver.resolve(request, ctl)).toBe(request);
    },
  );

  it('is idempotent when applied more than once for a restricted model', async () => {
    const { request } = makeRequest('k3.1-pro');
    const resolver = createSubagentRestrictionResolver();

    const first = await resolver.resolve(request, ctl);
    const second = await resolver.resolve(first, ctl);

    expect(second).toBe(first);
    expect(countOccurrences(second.profile?.systemPrompt ?? '', EXPECTED_SP_RESTRICTION)).toBe(1);
    expect(countOccurrences(second.profile?.tools?.[0]?.description ?? '', EXPECTED_TOOL_RESTRICTION)).toBe(1);
  });

  it('does not inject SP text into a custom system prompt without the anchor, while still restricting the Agent tool', async () => {
    const { request } = makeRequest('k3.1-pro', 'Custom SYSTEM.md instructions.');
    const resolver = createSubagentRestrictionResolver();

    const resolved = await resolver.resolve(request, ctl);

    expect(resolved.profile?.systemPrompt).toBe('Custom SYSTEM.md instructions.');
    expect(resolved.profile?.tools?.[0]?.description).toContain(EXPECTED_TOOL_RESTRICTION);
  });

  it('passes through requests without a profile', async () => {
    const request = {
      model: { spec: { provider: 'mock', name: 'k3.1-pro' } },
      content: { messages: [] },
    } as unknown as LlmRequest;
    const resolver = createSubagentRestrictionResolver();

    expect(await resolver.resolve(request, ctl)).toBe(request);
  });

  it('leaves a user tool named Agent without the built-in anchor untouched', async () => {
    const { request } = makeRequest('k3.1-pro', 'Custom prompt.', 'User-provided description.');
    const resolver = createSubagentRestrictionResolver(() => false);
    expect(await resolver.resolve(request, ctl)).toBe(request);
  });

  it('trims trailing newlines before appending the restriction to a cloud Agent description', async () => {
    const { request } = makeRequest('k3.1-pro', 'Custom prompt.', 'Cloud delegation guidance.\r\n');
    const resolver = createSubagentRestrictionResolver(() => true);
    const resolved = await resolver.resolve(request, ctl);
    expect(resolved.profile?.tools?.[0]?.description).toBe(
      `Cloud delegation guidance.\n\n${EXPECTED_TOOL_RESTRICTION}`,
    );
  });
});
