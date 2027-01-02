import { expect, it, onTestFinished } from 'vitest';

import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';

import { createCommandRunner, execEnvServices, openTestAgent, type TestAgentInput } from './agent';

async function runShell(...inputs: TestAgentInput[]): Promise<string> {
  const agent = await openTestAgent(...inputs);
  onTestFinished(() => agent.dispose());
  const environment = agent.get(IAgentEnvironmentService).inspect();
  const child = await environment.process!.spawn(environment.host!.shellPath, ['-c', 'echo real']);
  try {
    let output = '';
    for await (const chunk of child.stdout) output += String(chunk);
    expect(await child.wait()).toBe(0);
    return output.trim();
  } finally {
    await child.dispose();
  }
}

it('rejects an implicit real shell on the simulated Linux host even when /bin/bash exists', async () => {
  await expect(runShell()).rejects.toThrow('realHostServices');
});

it('allows an explicit process double on the simulated host', async () => {
  await expect(runShell(execEnvServices({ processRunner: createCommandRunner('simulated') }))).resolves.toBe('simulated');
});
