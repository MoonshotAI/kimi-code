import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const ASYNC_COMPACTION_FLAG_ID = 'async_compaction';
export const ASYNC_COMPACTION_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_ASYNC_COMPACTION';

export const asyncCompactionFlag: FlagDefinitionInput = {
  id: ASYNC_COMPACTION_FLAG_ID,
  title: 'Background context compaction',
  description:
    'Precompute the context compaction summary in the background near the context limit while the prompt cache is warm, then apply it without stalling when compaction becomes due. May use a small amount of background tokens if a turn is undone or cleared before compaction applies.',
  env: ASYNC_COMPACTION_FLAG_ENV,
  stages: {
    tui: 'beta',
    desktop: 'beta',
    web: 'beta',
  },
  effectTiming: 'immediate',
};

registerFlagDefinition(asyncCompactionFlag);
