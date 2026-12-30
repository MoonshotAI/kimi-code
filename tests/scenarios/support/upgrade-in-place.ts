import { isAbsolute, join } from 'node:path';

import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import type { KapProcess, KapTurn } from '@moonshot-ai/testkit/kap';
import type { FakeModel } from '@moonshot-ai/testkit/model';

import type { ContinuedContext } from './released-checks';
import { contextOf, untilTurnEndedInWire } from './released-corpus';
import { firstSentForms, writeRichSession, type CapturedSession } from './released-writer';

export const UPGRADE_ENV = { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined };

interface UpgradeWriter {
  readonly entry: string;
  readonly spec: string;
}

interface ListedSession {
  readonly id: string;
  readonly title: string;
  readonly cwd: string;
  readonly workspace_id: string;
  readonly workspace_root?: string;
  readonly archived: boolean;
  readonly last_prompt?: string;
  readonly client_kind?: string;
  readonly visibility?: readonly string[];
}

export interface SessionList {
  readonly items: readonly ListedSession[];
  readonly total: number;
  readonly has_more: boolean;
}

export function upgradeWriter(): UpgradeWriter {
  const entry = requiredEnv('RELEASED_WRITER_ENTRY');
  const spec = requiredEnv('RELEASED_WRITER_SPEC');
  if (!isAbsolute(entry)) throw new Error(`RELEASED_WRITER_ENTRY must be an absolute path, got ${JSON.stringify(entry)}`);
  return { entry, spec };
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') throw new Error(`${name} is required for the nightly upgrade-in-place tests`);
  return value;
}

export async function prepareUpgradeSession(writer: UpgradeWriter, work: TestHome, model: FakeModel): Promise<{
  session: CapturedSession;
  workspace: string;
  context: ContinuedContext;
}> {
  const written = await writeRichSession({ ...writer, work, model, env: UPGRADE_ENV });
  const requests = model.requests('main');
  const context: ContinuedContext = {
    writer: writer.spec,
    firstSent: firstSentForms(requests),
    lastSent: contextOf(requests.at(-1)!.view.messages),
    model,
    requestsBefore: requests.length,
  };
  return { ...written, context };
}

export async function sessionsForWorkspace(server: KapProcess, workspaceKey: string): Promise<SessionList> {
  const listed = await server.rest.get<SessionList>('/api/v1/sessions', {
    workspace_id: workspaceKey,
    page_size: 100,
    archived: false,
    sort: 'updated_at_desc',
  });
  if (listed.has_more) throw new Error(`The rich recipe unexpectedly needs another session list page for ${workspaceKey}`);
  return {
    items: listed.items.map(({ id, title, cwd, workspace_id, workspace_root, archived, last_prompt, client_kind, visibility }) => ({ id, title, cwd, workspace_id, workspace_root, archived, last_prompt, client_kind, visibility })),
    total: listed.total,
    has_more: listed.has_more,
  };
}

// Releases up to 2.12.0 took the time of a compaction, and the turn id made from it, from the record that ends it; now it comes from the record with the summary, a millisecond earlier.
export function withoutCompactionTime(turns: readonly KapTurn[]): readonly Record<string, unknown>[] {
  return turns.map((turn) => {
    if (turn['kind'] !== 'system' || turn.items[0]?.['kind'] !== 'compaction') return turn;
    const { turn_id: _turnId, started_at: _startedAt, ended_at: _endedAt, ...shown } = turn;
    return { ...shown, items: turn.items.map(({ item_id: _itemId, created_at: _createdAt, ...item }) => item) };
  });
}

export async function untilUpgradeTurnEndedOnDisk(work: TestHome, session: CapturedSession, writer: string, turnNumber: unknown): Promise<void> {
  await untilTurnEndedInWire(join(work.dataDir, 'sessions', session.workspaceKey, session.id, 'agents', 'main', 'wire.jsonl'), writer, turnNumber);
}
