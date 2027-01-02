import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { z } from 'zod';

import { Disposable } from '#/_base/di/lifecycle';
import { Emitter } from '#/_base/event';
import type { KimiCodeClientConfigSnapshot } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import { watchCandidates } from '#human/utils/watch';

type Snapshot = KimiCodeClientConfigSnapshot<{ version: number }>;

const stateSchema = z.object({
  dismissed_versions: z.record(z.string(), z.number().int().min(0)).default({}),
});

export class SecondaryModelDismissals extends Disposable {
  private readonly changed = this._register(new Emitter<void>());
  readonly onDidChange = this.changed.event;
  private readonly file: string;
  private versions: Record<string, number>;
  private pending: boolean | undefined;

  constructor(homeDir: string) {
    super();
    this.file = join(homeDir, 'secondary-model-cloud.json');
    this.versions = this.read();
    const watcher = this._register(watchCandidates(homeDir, [this.file]));
    const reload = () => {
      this.versions = this.read();
      this.changed.fire();
    };
    this._register(watcher.onDidChange(reload));
    void watcher.ready.then(reload, () => {});
  }

  isDismissed({ identityKey, config }: Snapshot): boolean {
    return (this.versions[identityKey] ?? -1) >= config.version;
  }

  onSnapshotChanged(snapshot: Snapshot | undefined): void {
    if (snapshot && this.pending !== undefined) this.record(snapshot, this.pending);
    this.pending = undefined;
  }

  record(snapshot: Snapshot | undefined, dismiss: boolean): void {
    if (!snapshot) {
      this.pending = dismiss;
      return;
    }
    this.pending = undefined;
    const { identityKey, config } = snapshot;
    this.versions = this.read();
    if (dismiss) {
      if (this.isDismissed(snapshot)) return;
      this.versions[identityKey] = config.version;
    } else {
      if (!Object.hasOwn(this.versions, identityKey)) return;
      delete this.versions[identityKey];
    }
    const tmp = this.file + '.' + process.pid + '.tmp';
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify({ dismissed_versions: this.versions }), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      try {
        rmSync(tmp, { force: true });
      } catch {}
    }
  }

  private read(): Record<string, number> {
    try {
      return stateSchema.parse(JSON.parse(readFileSync(this.file, 'utf8'))).dismissed_versions;
    } catch {
      return {};
    }
  }
}
