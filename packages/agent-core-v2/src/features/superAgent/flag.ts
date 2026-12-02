import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

import { isSuperAgentFeatureAssembled } from './mode/superAgentModeAssembled';

export const SUPERAGENT_FLAG_ID = 'superagent';
export const SUPERAGENT_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_SUPERAGENT';

export const superAgentFlag: FlagDefinitionInput = {
  id: SUPERAGENT_FLAG_ID,
  title: 'Super Agent mode',
  description:
    'Run a resident, event-driven agent: external events pass a deterministic gate and a model assessment, accepted work becomes a durable ticket, and each ticket runs in its own worker session and git worktree. Router and worker sessions stay out of the normal session list.',
  env: SUPERAGENT_FLAG_ENV,
  stages: {
    tui: 'experimental',
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'restart',
  isExposed: (flags) => isSuperAgentFeatureAssembled(flags),
};

registerFlagDefinition(superAgentFlag);
