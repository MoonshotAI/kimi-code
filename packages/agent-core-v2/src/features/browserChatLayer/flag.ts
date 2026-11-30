import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const BROWSER_CHAT_LAYER_FLAG_ID = 'browser_chat_layer';
export const BROWSER_CHAT_LAYER_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_BROWSER_CHAT_LAYER';

export const browserChatLayerFlag: FlagDefinitionInput = {
  id: BROWSER_CHAT_LAYER_FLAG_ID,
  title: 'Floating chat over browser tabs',
  description:
    'In the desktop app, float the chat card over the page when the right panel is expanded on a browser tab.',
  env: BROWSER_CHAT_LAYER_FLAG_ENV,
  stages: {
    desktop: 'experimental',
  },
  effectTiming: 'immediate',
};

registerFlagDefinition(browserChatLayerFlag);
