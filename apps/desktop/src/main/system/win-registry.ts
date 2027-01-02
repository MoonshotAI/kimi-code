import { spawn } from 'node:child_process';

export type RegQuery = (key: string, valueName: string | null) => Promise<string | null>;

export type RegBatchRunner = (queries: readonly string[][]) => Promise<Array<string | undefined>>;

export interface RegQueryOptions {
  missTtlMs?: number;
  now?: () => number;
}

const CMD_EXE = 'cmd.exe';
const REG_EXE = 'reg.exe';
const BATCH_TIMEOUT_MS = 15_000;
const MISS_TTL_MS = 5 * 60_000;
const MAX_BATCH_QUERIES = 16;
const BATCH_END = 'end';
const BATCH_MARKER = /^#kimi-reg-(\d+|end)#$/;

function batchMarker(id: number | typeof BATCH_END): string {
  return `#kimi-reg-${id}#`;
}

export function buildRegBatchCommand(queries: readonly string[][]): string {
  const steps = queries.map((args, index) => {
    const quoted = args.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg));
    return `echo ${batchMarker(index)} & ${REG_EXE} ${quoted.join(' ')}`;
  });
  return ['chcp 65001>nul', ...steps, `echo ${batchMarker(BATCH_END)}`].join(' & ');
}

export function splitRegBatchOutput(stdout: string, count: number): Array<string | undefined> {
  const outputs: Array<string | undefined> = Array.from({ length: count }, () => undefined);
  let current: number | undefined;
  let lines: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const marker = BATCH_MARKER.exec(line.trim())?.[1];
    if (marker === undefined) {
      lines.push(line);
      continue;
    }
    if (current !== undefined && current < count) outputs[current] = lines.join('\n');
    lines = [];
    current = marker === BATCH_END ? undefined : Number(marker);
  }
  return outputs;
}

function runRegBatch(queries: readonly string[][]): Promise<Array<string | undefined>> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(CMD_EXE, ['/d', '/s', '/c', `"${buildRegBatchCommand(queries)}"`], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
    } catch {
      resolve(queries.map(() => undefined));
      return;
    }
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(splitRegBatchOutput(Buffer.concat(chunks).toString('utf-8'), queries.length));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish();
    }, BATCH_TIMEOUT_MS);
    child.stdout?.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.once('error', finish);
    child.once('close', finish);
  });
}

export function parseRegOutput(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const match = /REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/.exec(line.trimEnd());
    const value = match?.[1];
    if (value !== undefined) return value;
  }
  return null;
}

interface PendingQuery {
  args: string[];
  settle: (output: string | undefined) => void;
}

export function createRegQuery(run: RegBatchRunner = runRegBatch, options: RegQueryOptions = {}): RegQuery {
  const missTtlMs = options.missTtlMs ?? MISS_TTL_MS;
  const now = options.now ?? Date.now;
  const known = new Map<string, { value: string | null; at: number }>();
  const loading = new Map<string, Promise<string | null>>();
  let queue: PendingQuery[] = [];

  const flush = (): void => {
    const pending = queue;
    queue = [];
    for (let start = 0; start < pending.length; start += MAX_BATCH_QUERIES) {
      const batch = pending.slice(start, start + MAX_BATCH_QUERIES);
      void run(batch.map((query) => query.args)).then(
        (outputs) => batch.forEach((query, index) => query.settle(outputs[index])),
        () => batch.forEach((query) => query.settle(undefined)),
      );
    }
  };

  const load = (cacheKey: string, key: string, valueName: string | null): Promise<string | null> => {
    const running = loading.get(cacheKey);
    if (running !== undefined) return running;
    const result = new Promise<string | null>((resolve) => {
      if (queue.length === 0) setImmediate(flush);
      queue.push({
        args: valueName === null ? ['query', key, '/ve'] : ['query', key, '/v', valueName],
        settle: (output) => {
          loading.delete(cacheKey);
          const previous = known.get(cacheKey);
          if (output === undefined) {
            if (previous !== undefined) known.set(cacheKey, { value: previous.value, at: now() });
            resolve(previous?.value ?? null);
            return;
          }
          const value = parseRegOutput(output);
          known.set(cacheKey, { value, at: now() });
          resolve(value);
        },
      });
    });
    loading.set(cacheKey, result);
    return result;
  };

  return (key, valueName) => {
    const cacheKey = `${key}::${valueName ?? ''}`;
    const cached = known.get(cacheKey);
    if (cached === undefined) return load(cacheKey, key, valueName);
    if (cached.value === null && now() - cached.at >= missTtlMs) void load(cacheKey, key, valueName);
    return Promise.resolve(cached.value);
  };
}

export const queryRegValue: RegQuery = createRegQuery();
