import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const TUI_DOM_FLAG_ID = 'tui_dom';
export const TUI_DOM_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_TUI_DOM';

export const tuiDomFlag: FlagDefinitionInput = {
  id: TUI_DOM_FLAG_ID,
  title: 'New fullscreen renderer',
  description: 'Use the new rendering engine for fullscreen mode.',
  env: TUI_DOM_FLAG_ENV,
  stages: {
    tui: 'beta',
  },
  effectTiming: 'restart',
};

registerFlagDefinition(tuiDomFlag);
