import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const READ_MEDIA_MERGED_FLAG_ID = 'read_media_merged';
export const READ_MEDIA_MERGED_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED';

export const readMediaMergedFlag: FlagDefinitionInput = {
  id: READ_MEDIA_MERGED_FLAG_ID,
  title: 'Read media files with Read',
  description: 'Read images and videos directly with Read instead of a separate ReadMediaFile tool. Applies to new sessions.',
  env: READ_MEDIA_MERGED_FLAG_ENV,
  stages: {
    tui: 'experimental',
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'next-session',
};

registerFlagDefinition(readMediaMergedFlag);
