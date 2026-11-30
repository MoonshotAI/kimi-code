import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const READ_MEDIA_MERGED_FLAG_ID = 'read_media_merged';
export const READ_MEDIA_MERGED_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED';

export const readMediaMergedFlag: FlagDefinitionInput = {
  id: READ_MEDIA_MERGED_FLAG_ID,
  title: 'Read handles images and videos',
  description: 'Let Read read image and video files and retire ReadMediaFile in new sessions.',
  env: READ_MEDIA_MERGED_FLAG_ENV,
  stages: {
    tui: 'experimental',
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'next-session',
};

registerFlagDefinition(readMediaMergedFlag);
