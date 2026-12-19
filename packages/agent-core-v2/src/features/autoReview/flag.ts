import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const AUTO_REVIEW_FLAG_ID = 'auto_review';
export const AUTO_REVIEW_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW';

export const autoReviewFlag: FlagDefinitionInput = {
  id: AUTO_REVIEW_FLAG_ID,
  title: 'Tool approval review',
  description: 'In Ask When Needed and Never Ask modes, use a model to review agent tool calls. May use your Kimi Code subscription quota.',
  env: AUTO_REVIEW_FLAG_ENV,
  stages: {
    tui: 'experimental',
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'next-session',
};

registerFlagDefinition(autoReviewFlag);
