import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import type {
  IBootstrapService,
  IConfigService,
  ILogService,
  ISessionIndex,
  SessionSummary,
} from "@moonshot-ai/agent-core-v2";
import { DATABASE_SECTION } from "@moonshot-ai/agent-core-v2";

import { GlobalSearchService } from "../../src/search/searchService";

export const WS = "ws_test";
export const T1 = 1_700_000_000_000;

export function summary(id: string, title: string, updatedAt = T1): SessionSummary {
  return { id, workspaceId: WS, title, createdAt: updatedAt, updatedAt, archived: false };
}

export function makeBootstrap(home: string): IBootstrapService {
  return {
    homeDir: home,
    scope: (name: string) => name,
  } as unknown as IBootstrapService;
}

export function makeSessionIndex(list: ISessionIndex["listRecent"]): ISessionIndex {
  return {
    _serviceBrand: undefined,
    prepare: () => Promise.resolve({ state: "uninitialized", degradedCount: 0 }),
    status: () => ({ state: "uninitialized", degradedCount: 0 }),
    listRecent: list,
    get: () => Promise.resolve(void 0),
    count: () => Promise.resolve(0),
    remove: () => Promise.resolve(),
  };
}

export function staticIndex(summaries: SessionSummary[]): ISessionIndex {
  return makeSessionIndex(() => Promise.resolve({ items: summaries, nextCursor: void 0 }));
}

export function userLine(text: string, time: number, origin?: unknown): string {
  return JSON.stringify({
    type: "context.append_message",
    time,
    message: {
      role: "user",
      content: [{ type: "text", text }],
      origin: origin ?? { kind: "user" },
    },
  });
}

export function assistantLine(text: string, time: number): string {
  return JSON.stringify({
    type: "context.append_loop_event",
    time,
    event: { type: "content.part", part: { type: "text", text } },
  });
}

export async function writeWire(
  home: string,
  sessionId: string,
  agentId: string,
  lines: string[],
): Promise<string> {
  const dir = join(home, "sessions", WS, sessionId, "agents", agentId);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "wire.jsonl");
  await writeFile(file, lines.map((line) => `${line}\n`).join(""), "utf8");
  return file;
}

export const noopLog = {
  error: () => {},
  warn: () => {},
  info: () => {},
  debug: () => {},
} as unknown as ILogService;

export function makeConfig(searchEnabled: boolean): IConfigService {
  return {
    ready: Promise.resolve(),
    get: (domain: string) =>
      domain === DATABASE_SECTION
        ? { globalSearch: searchEnabled, search: searchEnabled }
        : undefined,
  } as unknown as IConfigService;
}

export function makeService(home: string, index: ISessionIndex): GlobalSearchService {
  const service = new GlobalSearchService(index, makeBootstrap(home), noopLog, makeConfig(true));
  service.syncDebounceMs = 0;
  return service;
}

export async function medianMs(fn: () => Promise<unknown>, runs = 5): Promise<number> {
  const times: number[] = [];
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();
    await fn();
    times.push(performance.now() - started);
  }
  const sorted = times.toSorted((left, right) => left - right);
  return sorted[Math.trunc(sorted.length / 2)]!;
}

const TOPICS = ["compaction", "walrus", "snapshot", "recovery", "索引", "持久化"];

export async function writeCorpus(
  home: string,
  from: number,
  to: number,
): Promise<SessionSummary[]> {
  const summaries: SessionSummary[] = [];
  for (let index = from; index < to; index += 1) {
    const id = `s${index}`;
    summaries.push(summary(id, `session ${index} 索引讨论`, T1 + index));
    const lines: string[] = [];
    for (let message = 0; message < 8; message += 1) {
      lines.push(
        userLine(
          `session ${index} message ${message} about ${TOPICS[(index + message) % TOPICS.length]!}`,
          T1 + index * 100 + message,
        ),
      );
      lines.push(
        assistantLine(
          `reply ${message} covering ${TOPICS[(index + 2 * message) % TOPICS.length]!}`,
          T1 + index * 100 + message + 1,
        ),
      );
    }
    await writeWire(home, id, "main", lines);
  }
  return summaries;
}
