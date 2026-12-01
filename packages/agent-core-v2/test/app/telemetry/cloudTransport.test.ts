import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CloudTransport,
  DISK_EVENT_MAX_BYTES,
  DISK_EVENT_MAX_FILES,
} from '#/app/telemetry/cloudTransport';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';

async function seedFailed(home: string, timestamps: readonly number[]): Promise<void> {
  const storage = new FileStorageService(home);
  for (const timestamp of timestamps) {
    await storage.write(
      'telemetry',
      `failed_${timestamp}_${timestamp}.jsonl`,
      new TextEncoder().encode('{"event_id":"e"}\n'),
    );
  }
}

function failedKeys(home: string): string[] {
  return readdirSync(join(home, 'telemetry'))
    .filter((name) => name.startsWith('failed_'))
    .sort();
}

describe('CloudTransport disk caps', () => {
  it('prunes down to the configured maxDiskFiles', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cloud-transport-caps-'));
    try {
      await seedFailed(home, [1_000, 2_000, 3_000]);
      const transport = new CloudTransport({
        storage: new FileStorageService(home),
        deviceId: 'dev',
        now: () => 3_000,
        maxDiskFiles: 2,
      });

      await transport.pruneExpiredDiskEvents();

      expect(failedKeys(home)).toEqual(['failed_2000_2000.jsonl', 'failed_3000_3000.jsonl']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('prunes down to the configured maxDiskBytes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cloud-transport-bytes-'));
    try {
      await seedFailed(home, [1_000, 2_000]);
      const transport = new CloudTransport({
        storage: new FileStorageService(home),
        deviceId: 'dev',
        now: () => 2_000,
        maxDiskBytes: 1,
      });

      await transport.pruneExpiredDiskEvents();

      expect(failedKeys(home)).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('releases the response body of every telemetry post', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cloud-transport-body-'));
    try {
      const response = new Response('ok', { status: 200 });
      const transport = new CloudTransport({
        storage: new FileStorageService(home),
        deviceId: 'dev',
        endpoint: 'https://telemetry.example.test/v1/events',
        fetchImpl: (() => Promise.resolve(response)) as never,
      });

      await transport.send([
        {
          event_id: 'e1',
          device_id: 'dev',
          session_id: null,
          event: 'kfc_test',
          timestamp: 1,
          properties: {},
          context: {},
        },
      ]);

      expect(response.bodyUsed).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps the built-in caps when no option is given', () => {
    const transport = new CloudTransport({
      storage: new FileStorageService(mkdtempSync(join(tmpdir(), 'cloud-transport-default-'))),
      deviceId: 'dev',
    });

    expect(transport.maxDiskFiles).toBe(DISK_EVENT_MAX_FILES);
    expect(transport.maxDiskBytes).toBe(DISK_EVENT_MAX_BYTES);
  });
});
