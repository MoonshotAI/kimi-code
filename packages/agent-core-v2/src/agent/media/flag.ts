import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const READ_MEDIA_MERGED_FLAG_ID = 'read_media_merged';
export const READ_MEDIA_MERGED_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED';

export const readMediaMergedFlag: FlagDefinitionInput = {
  id: READ_MEDIA_MERGED_FLAG_ID,
  title: 'Unified image and video reading',
  description: 'Let the agent read text, images, and videos with a single tool instead of a separate ReadMediaFile tool. Applies to new sessions; ongoing sessions keep their current tools.',
  env: READ_MEDIA_MERGED_FLAG_ENV,
  stages: {
    tui: 'experimental',
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'next-session',
};

registerFlagDefinition(readMediaMergedFlag);
