import { kimiCliEnv, writeKimiConfig, type KimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, vi } from 'vitest';

import type { CLIOptions } from '#/cli/options';
import type { PromptProcess } from '#/cli/run-prompt';
import { runV2Print } from '#/cli/v2/run-v2-print';

export function restoreAfterPrintRuns(): void {
  let exitCode: typeof process.exitCode;
  beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
  });
  afterEach(() => {
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  });
}

export async function preparePrintRun(home: TestHome, model: FakeModel, config: KimiConfig = {}, cwd = home.workspace): Promise<void> {
  await model.listen();
  await writeKimiConfig(home.dataDir, { promptPrediction: { enabled: false }, ...fakeModelConfig(model), ...config });
  for (const [key, value] of Object.entries(kimiCliEnv(home))) vi.stubEnv(key, value);
  vi.spyOn(process, 'cwd').mockReturnValue(cwd);
}

function output(columns?: number) {
  let text = '';
  return {
    columns,
    write(chunk: string): boolean {
      text += chunk;
      return true;
    },
    text: () => text,
  };
}

export function startPrint(prompt: string, overrides: Partial<CLIOptions> = {}, options: { columns?: number; process?: PromptProcess } = {}) {
  const stdout = output(options.columns);
  const stderr = output(options.columns);
  const done = runV2Print(
    {
      session: undefined,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: undefined,
      outputFormat: undefined,
      prompt,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
      ...overrides,
    },
    '1.2.3-test',
    { stdout, stderr, process: options.process },
  );
  return { done, stdout, stderr };
}

export function printRecords(stdout: string): Record<string, unknown>[] {
  return stdout.trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

export function interruptiblePrintProcess() {
  const listeners = new Map<string, () => Promise<void>>();
  const exit = vi.fn<(code?: number) => void>();
  const promptProcess: PromptProcess = {
    on: (signal, listener) => listeners.set(signal, listener),
    off: (signal) => listeners.delete(signal),
    exit,
  };
  return { process: promptProcess, exit, listeners, interrupt: async () => listeners.get('SIGINT')?.() };
}
