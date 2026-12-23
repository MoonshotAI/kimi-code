import { registerFlagDefinition } from '#/app/flag/flagRegistry';

registerFlagDefinition({
  id: 'rc_cold_history',
  title: 'Paged conversation history',
  description: 'Keep recent turns in memory and load earlier turns from local storage in CLI Web and Remote Control.',
  env: 'KIMI_CODE_EXPERIMENTAL_RC_COLD_HISTORY',
  stages: { web: 'experimental' },
  effectTiming: 'restart',
});
