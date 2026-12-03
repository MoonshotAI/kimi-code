import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const READ_MEDIA_MERGED_FLAG_ID = 'read_media_merged';
export const READ_MEDIA_MERGED_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED';

export const readMediaMergedFlag: FlagDefinitionInput = {
  id: READ_MEDIA_MERGED_FLAG_ID,
  title: 'Merged Read tool',
  description: 'Give the model a single Read tool for text, images, and videos instead of a separate ReadMediaFile tool.',
  env: READ_MEDIA_MERGED_FLAG_ENV,
  stages: {
    tui: 'experimental',
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'next-session',
};

registerFlagDefinition(readMediaMergedFlag);
