import type { ThinkingEffort } from '@moonshot-ai/kimi-code-sdk';

export function isThinkingOn(effort: ThinkingEffort): boolean {
  return effort !== 'off';
}

export function thinkingEffortFromConfig(
  config: { enabled?: boolean; effort?: string } | undefined,
): ThinkingEffort | undefined {
  if (config?.enabled === false) return 'off';
  return config?.effort;
}
