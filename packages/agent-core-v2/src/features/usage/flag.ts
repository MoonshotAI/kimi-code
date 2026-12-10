import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const QUOTA_AUTO_RESUME_FLAG_ID = 'quota_auto_resume';
export const QUOTA_AUTO_RESUME_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_QUOTA_AUTO_RESUME';

export const quotaAutoResumeFlag: FlagDefinitionInput = {
  id: QUOTA_AUTO_RESUME_FLAG_ID,
  title: 'Auto-continue when credits reset',
  description:
    'Automatically continue Kimi subscription sessions interrupted by usage limits if credits reset within 24 hours of the error.',
  env: QUOTA_AUTO_RESUME_FLAG_ENV,
  stages: {
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'immediate',
};

registerFlagDefinition(quotaAutoResumeFlag);
