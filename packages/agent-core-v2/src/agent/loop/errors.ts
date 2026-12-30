import { registerErrorDomain, type ErrorDomain } from '#/_base/errors/codes';

export const LoopErrors = {
  codes: {
    LOOP_MAX_STEPS_EXCEEDED: 'loop.max_steps_exceeded',
    TURN_AGENT_BUSY: 'turn.agent_busy',
    TURN_NOT_FOUND: 'turn.not_found',
    TURN_NOT_CONTINUABLE: 'turn.not_continuable',
  },
  retryable: ['turn.agent_busy'],
  info: {
    'loop.max_steps_exceeded': {
      title: 'Loop max steps exceeded',
      retryable: false,
      public: true,
      action:
        'Raise loop_control.max_steps_per_turn in config.toml (takes effect without /reload) or run "/update-config" to update it.',
    },
  },
} as const satisfies ErrorDomain;

registerErrorDomain(LoopErrors);
