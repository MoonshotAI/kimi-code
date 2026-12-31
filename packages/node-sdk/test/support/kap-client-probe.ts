import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';

import { createKimiHarness, type Event, type KimiHostIdentity } from '../../src/index';

export interface SdkProbeInput {
  readonly homeDir: string;
  readonly sessionId: string;
  readonly outPath: string;
}

export interface SdkProbeResult {
  readonly resumedAgentKeys: readonly string[];
  readonly steerAck: unknown;
  readonly eventSummary: readonly string[];
  readonly contextRoles: readonly string[];
  readonly forkReplayCount: number;
  readonly postEscOutcome: string | undefined;
}

function summarizeEvent(event: Event): string {
  const row = event as unknown as Record<string, unknown>;
  const type = event.type as string;
  const promptId = typeof row['promptId'] === 'string' ? row['promptId'] : '';
  if (type === 'turn.started') return `turn.started:${promptId}`;
  if (type === 'turn.ended') return `turn.ended:${typeof row['reason'] === 'string' ? row['reason'] : ''}`;
  if (type === 'prompt.submitted') return `prompt.submitted:${promptId}`;
  if (type === 'prompt.queued') return `prompt.queued:${promptId}`;
  if (type === 'prompt.aborted') return `prompt.aborted:${promptId}`;
  if (type === 'prompt.completed') return `prompt.completed:${promptId}`;
  return type;
}

async function main(): Promise<void> {
  const input = JSON.parse(process.env['PROBE_INPUT'] ?? '{}') as SdkProbeInput;
  const identity: KimiHostIdentity = { productName: 'kimi-code-cli', version: '0.0.0-probe', platform: 'kimi_code_cli' };
  const harness = createKimiHarness({ homeDir: input.homeDir, identity });
  try {
    const session = await harness.resumeSession({ id: input.sessionId, includeSubagents: true, replayTurnLimit: 20 });
    const resumedAgentKeys = Object.keys(session.getResumeState()?.agents ?? {}).toSorted();
    const events: Event[] = [];
    session.onEvent((event) => { events.push(event); });
    const waitEvent = async (predicate: (event: Event) => boolean, description: string): Promise<void> => {
      await until(description, () => events.some(predicate));
    };

    await session.prompt('sdk first question', { promptId: 'sdk_p1' });
    await until('p1 model request held by parent', () => existsSync(join(input.homeDir, 'p1-held.gate')));
    const steerAck = await session.steer('sdk steered addendum', { promptId: 'sdk_s1' });
    await writeFile(join(input.homeDir, 'p1-steered.gate'), '1', 'utf8');
    await waitEvent((e) => e.type === 'turn.ended' && (e as unknown as { reason?: string }).reason === 'completed', 'steered turn completed');

    const p2Start = events.length;
    await session.prompt('sdk slow turn to esc', { promptId: 'sdk_p2' });
    await until('p2 model request held by parent', () => existsSync(join(input.homeDir, 'p2-held.gate')));
    await session.prompt('sdk queued to cancel', { promptId: 'sdk_p3' });
    await waitEvent((e) => e.type === 'prompt.queued' && (e as unknown as { promptId?: string }).promptId === 'sdk_p3', 'sdk_p3 queued');
    await session.cancel({ promptId: 'sdk_p3' });
    await waitEvent((e) => e.type === 'prompt.aborted' && (e as unknown as { promptId?: string }).promptId === 'sdk_p3', 'sdk_p3 aborted');
    await session.cancel();
    await waitEvent((e) => events.indexOf(e) >= p2Start && e.type === 'turn.ended' && (e as unknown as { reason?: string }).reason === 'cancelled', 'sdk_p2 cancelled');

    const p4Start = events.length;
    await session.prompt('sdk post-esc followup', { promptId: 'sdk_p4' });
    await waitEvent((e) => events.indexOf(e) >= p4Start && e.type === 'turn.ended' && (e as unknown as { reason?: string }).reason === 'completed', 'sdk_p4 completed');

    const context = await session.getContext();
    const forked = await harness.forkSession({ id: input.sessionId });
    const result: SdkProbeResult = {
      resumedAgentKeys,
      steerAck,
      eventSummary: events.map(summarizeEvent),
      contextRoles: context.history.map((message) => message.role),
      forkReplayCount: (forked.getResumeState()?.agents['main']?.replay ?? []).length,
      postEscOutcome: (events.at(-1) as unknown as { reason?: string } | undefined)?.reason,
    };
    await forked.close();
    await session.close();
    await writeFile(input.outPath, JSON.stringify(result), 'utf8');
  } finally {
    await harness.close();
  }
}

main().catch((error: unknown) => {
  console.error('SDK_CLIENT_PROBE_FAILED', error);
  process.exitCode = 1;
});
