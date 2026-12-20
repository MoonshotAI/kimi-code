export interface KnownBug {
  readonly issue: string;
  readonly title: string;
}

const excludeKnownBug = (bug: KnownBug): KnownBug => bug;

export const UNDO_DROPS_SETTLED_TOOLS = excludeKnownBug({
  issue: '091',
  title: 'restoring an undo drops the tool list the undone turn settled',
});

export const STEER_MISSES_RETRIED_TOOL_CALLS = excludeKnownBug({
  issue: '097',
  title: 'a steer does not interrupt the retry of a reply whose failed attempt streamed tool calls',
});

export const KNOWN_BUGS: readonly KnownBug[] = [
  UNDO_DROPS_SETTLED_TOOLS,
  STEER_MISSES_RETRIED_TOOL_CALLS,
];
