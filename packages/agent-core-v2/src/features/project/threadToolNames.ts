import { PROJECT_SHARED_TOOL_NAMES } from './coordinatorTools';

/** The project's own tools of a thread's main agent. */
export const THREAD_PROJECT_TOOL_NAMES: readonly string[] = [...PROJECT_SHARED_TOOL_NAMES, 'TurnProgress'];

/** Tools of earlier versions, which a thread of such a version is no longer offered. */
export const FORMER_THREAD_TOOL_NAMES: readonly string[] = ['PinFiles'];

/**
 * A chat stores the tools of its profile when it is created. For the project's own tools of a thread
 * the list of the running version counts, so that threads made by an earlier version get new ones too.
 */
export function withThreadProjectTools(stored: readonly string[] | undefined): readonly string[] | undefined {
  if (stored === undefined) return undefined;
  const missing = THREAD_PROJECT_TOOL_NAMES.filter((name) => !stored.includes(name));
  return missing.length === 0 ? stored : [...stored, ...missing];
}
