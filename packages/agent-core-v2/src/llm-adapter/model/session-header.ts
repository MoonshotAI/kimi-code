import type { LlmModel } from '#human/llm/model';

import { hasSessionHeader, sessionHeaderEntries } from '#/provider-catalog/session-header';

export function withSessionHeader(model: LlmModel, sessionId: string | undefined): LlmModel {
  if (hasSessionHeader(model.defaultHeaders)) return model;
  return {
    ...model,
    defaultHeaders: {
      ...model.defaultHeaders,
      ...sessionHeaderEntries(model.defaultHeaders, sessionId),
    },
  };
}
