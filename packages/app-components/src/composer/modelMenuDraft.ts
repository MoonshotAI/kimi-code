import type { ThinkingLevel } from '@moonshot-ai/app-core/api';

export interface ModelMenuDraft {
  readonly modelId: string;
  readonly effort?: ThinkingLevel;
  readonly picked?: boolean;
}

interface ApplyModelMenuDraftOptions {
  readonly currentModelId: string | undefined;
  readonly currentSessionId: string | null | undefined;
  readonly getCurrentModelId: () => string | undefined;
  readonly getCurrentSessionId: () => string | null | undefined;
  readonly selectModel: (modelId: string) => Promise<boolean>;
  readonly setThinking: (effort: ThinkingLevel) => Promise<boolean>;
  readonly saveSelection: (modelId: string) => Promise<boolean>;
}

export async function applyModelMenuDraft(
  draft: ModelMenuDraft,
  options: ApplyModelMenuDraftOptions,
): Promise<void> {
  const stillOnDraft = () =>
    options.getCurrentSessionId() === options.currentSessionId &&
    options.getCurrentModelId() === draft.modelId;
  if (draft.modelId !== options.currentModelId) {
    const switched = await options.selectModel(draft.modelId);
    if (!switched || !stillOnDraft()) return;
  }
  if (draft.effort !== undefined && !(await options.setThinking(draft.effort))) return;
  if (draft.picked === true && stillOnDraft()) await options.saveSelection(draft.modelId);
}
