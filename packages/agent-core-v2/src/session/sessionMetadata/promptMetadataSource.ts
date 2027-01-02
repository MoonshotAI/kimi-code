import {
  annotateBundledSkillParts,
  isSkillActivationPart,
  type BundledSkillActivation,
} from '@moonshot-ai/core/llm/origin';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import {
  promptMetadataTextFromContentParts,
  promptMetadataTextFromText,
} from '#/agent/prompt/promptMetadataText';
import { promptMetadataTextFromSkill, skillCommandLabel } from '#/features/skill/prompt';

export interface PromptMetadataSource {
  readonly content: unknown;
  readonly origin: unknown;
}

export function promptMetadataTextOf(source: PromptMetadataSource): string | undefined {
  const origin = asRecord(source.origin);
  switch (origin?.['kind']) {
    case 'user':
      return userPromptText(source.content, origin);
    case 'skill_activation':
      return origin['trigger'] === 'user-slash' ? skillActivationText(origin) : undefined;
    case 'plugin_command':
      return origin['trigger'] === 'user-slash' ? pluginCommandText(origin) : undefined;
    default:
      return undefined;
  }
}

export function lastPromptMetadataText(
  sources: readonly PromptMetadataSource[],
): string | undefined {
  for (let i = sources.length - 1; i >= 0; i--) {
    const text = promptMetadataTextOf(sources[i]!);
    if (text !== undefined) return text;
  }
  return undefined;
}

function userPromptText(content: unknown, origin: Record<string, unknown>): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const activations = origin['skillActivations'];
  const bundled = Array.isArray(activations) ? (activations as BundledSkillActivation[]) : [];
  const text = promptMetadataTextFromContentParts(
    annotateBundledSkillParts(content as readonly ContentPart[], bundled).filter(
      (part) => !isSkillActivationPart(part) && !isUserPromptSubmitHookPart(part),
    ),
    origin['clientMetadata'],
  );
  if (text !== undefined || bundled.length === 0) return text;
  return promptMetadataTextFromText(
    bundled.map((skill) => skillCommandLabel(skill.skillName, skill.skillArgs)).join(' '),
  );
}

function skillActivationText(origin: Record<string, unknown>): string | undefined {
  const name = origin['skillName'];
  if (typeof name !== 'string') return undefined;
  const args = origin['skillArgs'];
  const clientMetadata = origin['clientMetadata'];
  return promptMetadataTextFromSkill({
    name,
    args: typeof args === 'string' ? args : undefined,
    clientMetadata: Array.isArray(clientMetadata)
      ? (clientMetadata as readonly Readonly<Record<string, unknown>>[])
      : undefined,
  });
}

function pluginCommandText(origin: Record<string, unknown>): string | undefined {
  const pluginId = origin['pluginId'];
  const commandName = origin['commandName'];
  if (typeof pluginId !== 'string' || typeof commandName !== 'string') return undefined;
  const args = origin['commandArgs'];
  const trimmed = typeof args === 'string' ? args.trim() : undefined;
  const command = `/${pluginId}:${commandName}`;
  return promptMetadataTextFromText(
    trimmed === undefined || trimmed.length === 0 ? command : `${command} ${trimmed}`,
  );
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
