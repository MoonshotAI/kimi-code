import { kimiModel, kimiModelOptions, type KimiModelId } from '@moonshot-ai/testkit/model';

/** What a sign-in writes into the config for a Kimi model. */
export function signedInModel(id: KimiModelId) {
  const { modelName, maxContextSize, capabilities, supportEfforts, defaultEffort } = kimiModelOptions(id);
  return {
    provider: 'managed:kimi-code',
    model: modelName,
    displayName: kimiModel(id).display_name,
    maxContextSize,
    capabilities: [...capabilities],
    supportEfforts: supportEfforts && [...supportEfforts],
    defaultEffort,
  };
}

/** The model of the shared fake session: it thinks before every answer, reads images and video, and holds a million tokens. */
export const SESSION_MODEL = signedInModel('k3.1-pro');
export const SESSION_EFFORT = 'high';
