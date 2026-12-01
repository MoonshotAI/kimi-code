import { createReadStream, type ReadStream } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface, type Interface } from 'node:readline';

import type { CronTask } from './agent-record-types';

const VALID_CRON_ID = /^(?:[0-9a-f]{8}|[0-9A-HJKMNP-TV-Z]{26})$/i;

export function isSafeCronId(id: string): boolean {
  return VALID_CRON_ID.test(id);
}

function cronDirOf(agentDir: string): string {
  return join(agentDir, 'cron');
}

export async function listCronTasks(agentDir: string): Promise<CronTask[]> {
  const byId = new Map<string, CronTask>();
  for (const task of await listCronTaskFiles(agentDir)) {
    byId.set(task.id, task);
  }
  await foldCronWireInto(agentDir, byId);
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
}

async function listCronTaskFiles(agentDir: string): Promise<CronTask[]> {
  const dir = cronDirOf(agentDir);
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: CronTask[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -'.json'.length);
    if (!VALID_CRON_ID.test(id)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(join(dir, entry.name), 'utf8'));
    } catch {
      continue;
    }
    if (isCronTask(parsed)) out.push(parsed);
  }
  return out;
}

async function foldCronWireInto(agentDir: string, byId: Map<string, CronTask>): Promise<void> {
  // Only `cron.*` records matter here, and every one of them carries the
  // literal `cron.` in its `type`. Stream the wire and skip the other lines
  // without parsing them, so opening a session detail never materializes a
  // multi-hundred-MB wire just to read the cron fold.
  let stream: ReadStream;
  let rl: Interface;
  try {
    stream = createReadStream(join(agentDir, 'wire.jsonl'), { encoding: 'utf8' });
    rl = createInterface({ input: stream, crlfDelay: Infinity });
  } catch {
    return;
  }
  // readline does not forward input errors on its own; without this listener an
  // unreadable wire would be an uncaught 'error' event and the iterator could
  // wait forever for an 'end' that never comes.
  stream.on('error', () => {
    rl.close();
  });
  try {
    for await (const line of rl) {
      if (!line.includes('cron.')) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const rec = parsed as Record<string, unknown>;
      switch (rec['type']) {
        case 'cron.add': {
          const task: unknown = rec['task'];
          if (isCronTask(task)) byId.set(task.id, task);
          break;
        }
        case 'cron.delete': {
          const ids: unknown = rec['ids'];
          if (Array.isArray(ids)) {
            for (const id of ids) if (typeof id === 'string') byId.delete(id);
          }
          break;
        }
        case 'cron.cursor': {
          const id: unknown = rec['id'];
          const lastFiredAt: unknown = rec['lastFiredAt'];
          if (typeof id !== 'string' || typeof lastFiredAt !== 'number') break;
          const task = byId.get(id);
          if (task !== undefined) byId.set(id, { ...task, lastFiredAt });
          break;
        }
        default:
          break;
      }
    }
  } catch {
    // An unreadable wire contributes no records, exactly as before.
  }
}

function isCronTask(value: unknown): value is CronTask {
  if (typeof value !== 'object' || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o['id'] === 'string' &&
    typeof o['cron'] === 'string' &&
    typeof o['prompt'] === 'string' &&
    typeof o['createdAt'] === 'number'
  );
}
