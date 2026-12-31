/** The one logging call the worktree code makes; a pino logger satisfies it. */
export interface WorktreeLogger {
  warn(fields: Record<string, unknown>, message: string): void;
}
