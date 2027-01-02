import type { AgentReplayRecord, ResumedAgentState } from '@moonshot-ai/kimi-code-sdk';

import { SESSION_EFFORT, SESSION_MODEL } from './kimi-models';

export function baseAgentState(
  replay: readonly AgentReplayRecord[],
  overrides: Partial<ResumedAgentState> = {},
): ResumedAgentState {
  return {
    type: 'main',
    config: {
      cwd: '/tmp/proj-a',
      modelAlias: 'k2',
      provider: undefined,
      model: { provider: SESSION_MODEL.provider, name: SESSION_MODEL.model, maxContextSize: SESSION_MODEL.maxContextSize },
      modelCapabilities: {
        image_in: true,
        video_in: true,
        audio_in: false,
        thinking: true,
        tool_use: true,
        max_context_tokens: SESSION_MODEL.maxContextSize,
      },
      thinkingEffort: SESSION_EFFORT,
      systemPrompt: '',
    },
    context: { history: [], tokenCount: 0 },
    replay,
    permission: { mode: 'manual', rules: [] },
    plan: null,
    swarmMode: false,
    usage: {},
    tools: [],
    toolStore: {},
    background: [],
    ...overrides,
  };
}
