export interface KnownBug {
  readonly issue: string;
  readonly title: string;
}

const excludeKnownBug = (bug: KnownBug): KnownBug => bug;

export const UNDO_KEEPS_TURN_REMINDERS = excludeKnownBug({
  issue: '084',
  title: 'undo keeps the reminders the undone turn injected',
});

export const UNDO_DROPS_SETTLED_TOOLS = excludeKnownBug({
  issue: '091',
  title: 'restoring an undo drops the tool list the undone turn settled',
});

export const GEMINI_MOVES_TEXT_BEFORE_RESULTS = excludeKnownBug({
  issue: '094',
  title: 'Gemini moves the user text that follows the tool results of the previous request in front of them',
});

export const STEER_MISSES_RETRIED_TOOL_CALLS = excludeKnownBug({
  issue: '097',
  title: 'a steer does not interrupt the retry of a reply whose failed attempt streamed tool calls',
});

export const THROWN_TOOL_GAINS_WALL_TIME = excludeKnownBug({
  issue: '100',
  title: 'a timed tool that throws has no wall time in the live request but gains one in the agent resumed from the wire',
});

export const KNOWN_BUGS: readonly KnownBug[] = [
  UNDO_KEEPS_TURN_REMINDERS,
  UNDO_DROPS_SETTLED_TOOLS,
  GEMINI_MOVES_TEXT_BEFORE_RESULTS,
  STEER_MISSES_RETRIED_TOOL_CALLS,
  THROWN_TOOL_GAINS_WALL_TIME,
];
