import type { AppMessage, AppMessageContent, AppQueuedInput } from '../../core/api';
import type { PromptSkillActivation } from './types';

export function buildOptimisticUserMessage(
  sid: string,
  id: string,
  content: AppMessageContent[],
  skills: readonly PromptSkillActivation[],
  extraMetadata?: Record<string, unknown>,
): AppMessage {
  return {
    id,
    sessionId: sid,
    role: 'user',
    content,
    createdAt: new Date().toISOString(),
    metadata: {
      'kimiWeb.optimisticUserMessage': true,
      ...extraMetadata,
      ...(skills.length > 0
        ? {
            origin: {
              kind: 'user',
              skillActivations: skills.map((skill, index) => ({
                activationId: `optimistic-${index}-${skill.name}`,
                skillName: skill.name,
                skillPath: skill.path,
                skillArgs: skill.args,
              })),
            },
          }
        : {}),
    },
  };
}

export function steeredQueueMessage(sid: string, id: string, input: AppQueuedInput): AppMessage {
  const snapshot = input.clientMetadata?.['kimi_code_composer'];
  return buildOptimisticUserMessage(sid, id, [...input.content], input.skills ?? [], {
    'kimiWeb.promptId': input.promptId,
    'kimiWeb.steered': true,
    'kimiWeb.steerPhase': 'accepted',
    ...(snapshot === undefined ? {} : { 'kimiWeb.composerSnapshot': snapshot }),
  });
}
