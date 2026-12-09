import type { ModelCapability } from '#/llm/request';

const MODEL_PREFIXES = ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'] as const;

const CAPABILITY: ModelCapability = Object.freeze({
  image_in: true,
  video_in: true,
  audio_in: true,
  thinking: true,
  tool_use: true,
});

export function getGoogleAIPlanModelCapability(modelName: string): ModelCapability | undefined {
  const normalized = modelName.toLowerCase();
  if (!MODEL_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return undefined;
  return CAPABILITY;
}
