import type { ToolPreparation } from '@moonshot-ai/core/tool/types';
import type { AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { matchesGlobRuleSubject } from '#/tool/rule-match';

export function taskToolPreparation(
  toolName: string,
  description: string,
  ruleSubject: string,
): ToolPreparation<AgentToolPrepared> {
  return {
    type: 'execute',
    prepared: {
      description,
      approvalRule: toolName,
      matchesRule: (ruleArgs, decision) => matchesGlobRuleSubject(ruleArgs, ruleSubject, decision),
    },
  };
}
