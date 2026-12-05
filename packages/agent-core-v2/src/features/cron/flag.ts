import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const SESSION_CRON_PANEL_FLAG_ID = 'session_cron_panel';
export const SESSION_CRON_PANEL_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_SESSION_CRON_PANEL';

export const sessionCronPanelFlag: FlagDefinitionInput = {
  id: SESSION_CRON_PANEL_FLAG_ID,
  title: 'Session cron panel',
  description: 'View and delete scheduled tasks of the current session from the session sidebar.',
  env: SESSION_CRON_PANEL_FLAG_ENV,
  stages: {
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'immediate',
};

registerFlagDefinition(sessionCronPanelFlag);
