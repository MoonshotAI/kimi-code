export interface SpecBaselineProcess {
  run(command: string): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;
}

export interface SpecBaselineEnvironment {
  readonly available?: boolean;
  readonly process?: SpecBaselineProcess;
}

export interface SpecBaselineLease {
  readonly environment?: SpecBaselineEnvironment;
  release?(): Promise<void> | void;
}

export interface SpecTestBaselineDeps {
  acquireWhenReady(): Promise<SpecBaselineLease>;
}

export type SpecTestBaselineStatus = 'RED' | 'GREEN' | 'BLOCKED';

export interface SpecTestBaselineResult {
  readonly status: SpecTestBaselineStatus;
  readonly exitCode?: number;
  readonly output: string;
  readonly error?: string;
}

export async function runSpecTestBaseline(
  deps: SpecTestBaselineDeps,
  command: string,
): Promise<SpecTestBaselineResult> {
  let lease: SpecBaselineLease;
  try {
    lease = await deps.acquireWhenReady();
  } catch (error) {
    return {
      status: 'BLOCKED',
      output: '',
      error: `environment acquisition failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  try {
    const environment = lease.environment;
    if (environment === undefined || environment.available === false) {
      return { status: 'BLOCKED', output: '', error: 'environment is unavailable' };
    }
    const process = environment.process;
    if (process === undefined) {
      return { status: 'BLOCKED', output: '', error: 'environment.process is missing' };
    }
    const result = await process.run(command);
    const output = `${result.stdout}${result.stderr}`;
    return {
      status: result.exitCode === 0 ? 'GREEN' : 'RED',
      exitCode: result.exitCode,
      output,
    };
  } finally {
    await lease.release?.();
  }
}
