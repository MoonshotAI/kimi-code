export interface E2eStep {
  command: string;
  args: string[];
  env: Record<string, string | undefined>;
}

export function e2eSteps(options?: {
  args?: string[];
  env?: Record<string, string | undefined>;
  platform?: string;
  xvfb?: boolean;
}): E2eStep[];

export function runSteps(
  steps: E2eStep[],
  spawn?: (
    command: string,
    args: string[],
    options: { cwd: string; stdio: string; shell: boolean; env: Record<string, string | undefined> },
  ) => { status: number | null },
): void;
