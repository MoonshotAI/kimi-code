import type { AgentReplayRecord, ResumedAgentState } from '@moonshot-ai/kimi-code-sdk';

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
      model: { provider: 'test', name: 'k2', maxContextSize: 100 },
      modelCapabilities: {
        image_in: false,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
        max_context_tokens: 100,
      },
      thinkingEffort: 'off',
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
