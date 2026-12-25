import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const UI_PLUGINS_FLAG_ID = 'ui_plugins';
export const UI_PLUGINS_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_UI_PLUGINS';

export const uiPluginsFlag: FlagDefinitionInput = {
  id: UI_PLUGINS_FLAG_ID,
  title: 'UI extensions',
  description:
    'Enable sandboxed UI plugin extensions with pages, panels, session cards, dynamic tools, and runtime hooks.',
  env: UI_PLUGINS_FLAG_ENV,
  stages: {
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'immediate',
  channelPolicy: 'canary-only-default-on',
};

registerFlagDefinition(uiPluginsFlag);
