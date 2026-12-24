export interface WindowsShell {
  readonly path: string;
  readonly id: string;
}

export interface ProcessTree {
  readonly pid: number;
  readonly parentPid: number;
  readonly startedAtMs: number;
  readonly shell?: WindowsShell;
  readonly leaderExited?: boolean;
}
