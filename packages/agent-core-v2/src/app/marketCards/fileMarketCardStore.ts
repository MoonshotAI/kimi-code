import fs, { type Stats } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath, readdir, mkdir, readFile, open, link, unlink, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { syncDir } from '@moonshot-ai/core/utils/fs';
import lockfile from 'proper-lockfile';
import type { IHostClock } from '#/os/interface/hostClock';
import type { IProjectService } from '#/app/project/project';
import { Error2, ErrorCodes } from '#/errors';
import { StorageError, toStorageIoError } from '#/persistence/interface/storage';
import type {
  CreateMarketCardInput,
  MarketArtifactKind,
  MarketCardIdentity,
  MarketCardRun,
  MarketCardView,
  MarketRunCompletion,
  MarketSecurityBinding,
} from './marketCard';
import { serializeMarketTable } from './marketCardData';
import {
  admissionRecordSchema,
  artifactKind,
  artifactKinds,
  bindingSchema,
  identitySchema,
  inputSchema,
  manifestSchema,
  marketId,
  revisionSchema,
  runSchema,
  type Manifest,
  type Revision,
  type RunRef,
} from './marketCardStorageSchema';

const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const revisionName = (revision: number) => String(revision).padStart(16, '0') + '.json';
function code(error: unknown) {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}
function corrupt(message: string) {
  return new StorageError('storage.corrupted', message);
}
export class MarketCardBusyError extends StorageError {
  constructor() {
    super('storage.locked', 'Market card is busy');
  }
}
export class MarketCardConflictError extends Error {}
export class MarketCardDirectoryUnavailableError extends Error {
  constructor(path: string) {
    super(`Workspace directory is unavailable: ${path}. Restore it or update the project directories before creating a market card.`);
  }
}
export class MarketCardLeaseLostError extends Error {}
export interface MarketCardTransaction {
  readonly signal: AbortSignal;
  readonly view: MarketCardView;
  getRunByIdempotencyKey(key: string): Promise<MarketCardRun | undefined>;
  start(input: MarketCardRun, admission?: MarketCardAdmission): Promise<{ run: MarketCardRun; outputDir: string }>;
  finish(result: MarketRunCompletion, publication?: MarketPublicationGuard): Promise<MarketCardView>;
}
export interface MarketPublicationGuard {
  signal: AbortSignal;
  verify(): Promise<void>;
}
export interface MarketCardAdmission extends MarketPublicationGuard {
  find(key: string): Promise<MarketCardRun | undefined>;
  joinActive(key: string): Promise<MarketCardRun | undefined>;
}
interface Lease {
  signal: AbortSignal;
  guard: () => void;
  verify(): Promise<void>;
}
async function locked<T>(target: string, operation: (lease: Lease) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const lost = (cause: unknown) => controller.abort(new MarketCardLeaseLostError('Market card lease lost', { cause }));
  const path = target + '.lock';
  let owner: Stats | undefined;
  let contender: Stats | undefined;
  const matches = (stat: Stats, expected: Stats | undefined) =>
    expected?.ino === stat.ino && expected.dev === stat.dev && expected.birthtimeMs === stat.birthtimeMs;
  const lockFs = {
    ...fs,
    mkdir(file: string, done: (error: NodeJS.ErrnoException | null) => void) {
      fs.mkdir(file, (error) => {
        if (error) return done(error);
        fs.lstat(file, (statError, stat) => {
          if (statError) return done(statError);
          owner = stat;
          done(null);
        });
      });
    },
    stat(file: string, done: (error: NodeJS.ErrnoException | null, stat?: Stats) => void) {
      fs.lstat(file, (error, stat) => {
        if (error) return done(error);
        if (!stat.isDirectory()) return done(corrupt('Market lock path is not a directory'));
        if (owner && !matches(stat, owner)) {
          lost('Lock directory replaced');
          return done(Object.assign(new Error('Lock directory replaced'), { code: 'ENOENT' }));
        }
        if (!owner) contender = stat;
        done(null, stat);
      });
    },
    rmdir(file: string, done: (error: NodeJS.ErrnoException | null) => void) {
      fs.lstat(file, (error, stat) => {
        if (error) return done(error);
        if (!stat.isDirectory()) return done(corrupt('Market lock path is not a directory'));
        if (
          controller.signal.aborted ||
          !matches(stat, owner ?? contender) ||
          (!owner && stat.mtimeMs !== contender?.mtimeMs)
        ) {
          return done(new MarketCardLeaseLostError('Market lock directory changed before cleanup'));
        }
        fs.rmdir(file, done);
      });
    },
    rmdirSync(file: string) {
      if (owner && !controller.signal.aborted && matches(fs.lstatSync(file), owner)) fs.rmdirSync(file);
    },
  };
  const release = await lockfile
    .lock(target + '.' + randomUUID(), {
      lockfilePath: path,
      fs: lockFs,
      realpath: false,
      retries: 0,
      stale: 10000,
      update: 2000,
      onCompromised: lost,
    })
    .catch((error: unknown) => {
      controller.signal.throwIfAborted();
      if (code(error) === 'ELOCKED') throw new MarketCardBusyError();
      throw toStorageIoError(error, { path, op: 'lock' });
    });
  let closed = false;
  function guard() {
    controller.signal.throwIfAborted();
    if (closed) throw new Error('Market card transaction closed');
  }
  async function verify() {
    const current = await lstat(path).catch(lost);
    if (!current || !matches(current, owner)) lost('Lock directory replaced');
    controller.signal.throwIfAborted();
  }
  async function close() {
    closed = true;
    await verify();
    await release();
  }
  let result: T;
  try {
    result = await operation({ signal: controller.signal, guard, verify });
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
  await close();
  return result;
}
async function makeDirectory(path: string) {
  await mkdir(path, { mode: 0o700 });
  await syncDir(dirname(path));
}
async function directory(parent: string, name: string, create = false) {
  const path = join(parent, name);
  if (create) {
    try {
      await makeDirectory(path);
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
    }
  }
  if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path)
    throw corrupt('Unsafe market card directory: ' + path);
  return path;
}
const maxFileBytes = 32 * 1024 * 1024;
async function bytesAt(dir: string, name: string) {
  const path = join(dir, name);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maxFileBytes || (await realpath(path)) !== path)
    throw corrupt('Unsafe market card file: ' + name);
  return readFile(path);
}
async function immutable(
  dir: string,
  name: string,
  bytes: string | Uint8Array,
  beforeLink: () => Promise<void>,
  guard: () => void
) {
  guard();
  if (Buffer.byteLength(bytes) > maxFileBytes) throw new RangeError('Market file exceeds 32 MiB');
  if ((await realpath(dir)) !== dir) throw corrupt('Unsafe market publication directory');
  guard();
  const temp = join(dir, '.tmp-' + randomUUID());
  const handle = await open(temp, 'wx', 0o600);
  let linked = false;
  try {
    try {
      guard();
      await handle.writeFile(bytes);
      guard();
      await handle.sync();
      guard();
    } finally {
      await handle.close();
    }
    await beforeLink();
    if ((await realpath(dir)) !== dir) throw corrupt('Unsafe market publication directory');
    guard();
    await link(temp, join(dir, name)).catch((error: unknown) => {
      if (code(error) === 'EEXIST') throw new MarketCardConflictError('Market card publication conflict');
      throw toStorageIoError(error, { path: dir, op: 'publish by hard link' });
    });
    linked = true;
    await syncDir(dir);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    if (linked) throw toStorageIoError(error, { path: dir, op: 'sync already published market file' });
    throw error;
  }
  await unlink(temp).catch((error: unknown) => {
    throw toStorageIoError(error, { path: dir, op: 'clean up already published market file' });
  });
}
function json(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (cause) {
    throw new StorageError('storage.decode_failed', 'Invalid market card JSON', { cause });
  }
}
interface Entry {
  dir: string;
  identity: MarketCardIdentity;
  input: CreateMarketCardInput;
  identityDigest: string;
}
interface Snapshot {
  revision: Revision;
  view: MarketCardView;
  revisionDigest: string;
}
async function checkedRequest(runDir: string, ref: RunRef) {
  const bytes = await bytesAt(runDir, 'request.json');
  if (digest(bytes) !== (ref.publication ? ref.requestDigest : ref.digest))
    throw corrupt('Market request checksum mismatch');
  const manifest = manifestSchema.parse(json(bytes));
  if (
    manifest.run.runId !== ref.runId ||
    manifest.run.state !== 'running' ||
    manifest.quote ||
    Object.keys(manifest.artifacts).length
  )
    throw corrupt('Invalid market request');
  return manifest;
}
async function acceptedKeys(entry: Entry, runDir: string, ref: RunRef) {
  let dir: string;
  try {
    dir = await directory(runDir, 'accepted');
  } catch (error) {
    if (code(error) === 'ENOENT') return [];
    throw error;
  }
  const keys: string[] = [];
  for (const file of await readdir(dir)) {
    if (file.startsWith('.tmp-')) continue;
    const record = admissionRecordSchema.parse(json(await bytesAt(dir, file)));
    if (file !== digest(record.key) + '.json' || record.workspaceId !== entry.identity.workspaceId ||
        record.cardId !== entry.identity.cardId || record.runId !== ref.runId ||
        record.requestDigest !== (ref.requestDigest ?? ref.digest))
      throw corrupt('Invalid market admission record');
    keys.push(record.key);
  }
  return keys;
}
async function readManifest(entry: Entry, ref: RunRef) {
  const runs = await directory(entry.dir, 'runs');
  const runDir = await directory(runs, ref.runId);
  const dir = ref.publication ? await directory(runDir, ref.publication) : runDir;
  const request = await checkedRequest(runDir, ref);
  let manifest = request;
  if (ref.publication) {
    const bytes = await bytesAt(dir, 'result.json');
    if (digest(bytes) !== ref.digest) throw corrupt('Market run manifest checksum mismatch');
    manifest = manifestSchema.parse(json(bytes));
    if (manifest.run.state === 'running') throw corrupt('Market run reference mismatch');
    for (const key of ['runId', 'requestedDate', 'idempotencyKey', 'startedAt'] as const) {
      if (request.run[key] !== manifest.run[key]) throw corrupt('Market result request mismatch');
    }
  }
  const { run, quote, artifacts } = manifest;
  if (run.state === 'success') {
    if (!quote || artifactKinds.some((kind) => !artifacts[kind])) throw corrupt('Incomplete market success');
    for (const key of ['securityCode', 'adjustment', 'actualSource', 'currency', 'unit'] as const) {
      if (quote[key] !== entry.identity.binding[key]) throw corrupt('Market quote binding mismatch');
    }
    if (quote.tradeDate !== run.requestedDate) throw corrupt('Market quote date mismatch');
  } else if (quote || artifacts.table) throw corrupt('Invalid market run publication');
  return { manifest, dir };
}
async function loadManifest(entry: Entry, ref: RunRef) {
  const { manifest, dir } = await readManifest(entry, ref);
  const { quote, artifacts } = manifest;
  const files: Partial<Record<MarketArtifactKind, Buffer>> = {};
  for (const kind of artifactKinds) {
    const descriptor = artifacts[kind];
    if (!descriptor) continue;
    const data = await bytesAt(dir, kind);
    if (digest(data) !== descriptor.digest) throw corrupt('Market artifact checksum mismatch: ' + kind);
    files[kind] = data;
  }
  if (quote && !files.table?.equals(serializeMarketTable(quote))) throw corrupt('Market table differs from quote');
  return { manifest, files };
}
async function revisions(entry: Entry) {
  const dir = await directory(entry.dir, 'revisions');
  const names = (await readdir(dir))
    .filter((name) => !name.startsWith('.tmp-'))
    .toSorted()
    .toReversed();
  if (names.length === 0 || names.some((name, i) => name !== revisionName(names.length - i)))
    throw corrupt('Missing or invalid market revisions');
  return { dir, names };
}
async function readRevision(entry: Entry, dir: string, name: string) {
  const bytes = await bytesAt(dir, name);
  const revision = revisionSchema.parse(json(bytes));
  if (
    revisionName(revision.revision) !== name ||
    revision.cardId !== entry.identity.cardId ||
    revision.identityDigest !== entry.identityDigest ||
    (revision.revision === 1 ? Boolean(revision.attempt || revision.success) : !revision.attempt)
  )
    throw corrupt('Market revision identity mismatch');
  return { revision, revisionDigest: digest(bytes) };
}
async function checkedHistory(entry: Entry) {
  const { dir, names } = await revisions(entry);
  const started = new Set<string>();
  let active: RunRef | undefined;
  let successful: RunRef | undefined;
  let current = await readRevision(entry, dir, names.at(-1)!);
  for (const name of names.toReversed().slice(1)) {
    current = await readRevision(entry, dir, name);
    const { attempt, success } = current.revision;
    if (!attempt) throw corrupt('Market revision missing attempt');
    if (!attempt.publication) {
      if (active || started.has(attempt.runId) || attempt.requestDigest)
        throw corrupt('Invalid market run start transition');
      started.add(attempt.runId);
      active = attempt;
    } else {
      if (!active || active.runId !== attempt.runId || active.digest !== attempt.requestDigest)
        throw corrupt('Invalid market run finish transition');
      const { manifest } = await readManifest(entry, attempt);
      if (manifest.run.state === 'success') successful = attempt;
      active = undefined;
    }
    if (!isDeepStrictEqual(success, successful)) throw corrupt('Invalid market success transition');
  }
  return current;
}
async function snapshot(entry: Entry): Promise<Snapshot> {
  const current = await checkedHistory(entry);
  const { attempt, success } = current.revision;
  const last = attempt && (await loadManifest(entry, attempt)).manifest;
  const good = success && (isDeepStrictEqual(success, attempt) ? last : (await loadManifest(entry, success)).manifest);
  const { identity } = entry;
  return {
    ...current,
    view: {
      cardId: identity.cardId,
      workspaceId: identity.workspaceId,
      identity,
      ...(last && { lastAttempt: last.run }),
      ...(good?.quote && {
        lastSuccess: { runId: good.run.runId, quote: good.quote, refreshedAt: good.run.finishedAt! },
      }),
    },
  };
}
type Located = { cardId: string; dir: string; entry?: Entry; error?: string };

async function availableRoot(path: string) {
  try {
    const root = await realpath(path);
    if ((await lstat(root)).isDirectory()) return root;
  } catch (error) {
    if (code(error) !== 'ENOENT' && code(error) !== 'ENOTDIR') throw error;
  }
  throw new MarketCardDirectoryUnavailableError(path);
}

function sameRoots(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every(root => right.includes(root));
}

export class FileMarketCardStore {
  constructor(
    private readonly projects: Pick<IProjectService, 'get'>,
    private readonly lockRoot: string,
    private readonly clock: Pick<IHostClock, 'now'> = { now: () => new Date() }
  ) {}
  private async roots(workspaceId: string, requireAllRoots = false) {
    const project = await this.projects.get(workspaceId);
    if (!project || project.id !== workspaceId) throw new Error2(ErrorCodes.WORKSPACE_NOT_FOUND, 'Workspace not found');
    const roots = new Set([await realpath(project.root)]);
    for (const path of project.additionalDirs) {
      try {
        roots.add(await availableRoot(path));
      } catch (error) {
        if (requireAllRoots || !(error instanceof MarketCardDirectoryUnavailableError)) throw error;
      }
    }
    return [...roots];
  }
  private async scan(workspaceId: string, requireAllRoots = false) {
    const found = new Map<string, Located>();
    const roots = await this.roots(workspaceId, requireAllRoots);
    for (const root of roots) {
      let parent: string;
      try {
        parent = await directory(await directory(root, '.kimi'), 'market-cards');
      } catch (error) {
        if (code(error) === 'ENOENT') {
          if (requireAllRoots) await availableRoot(root);
          continue;
        }
        throw error;
      }
      for (const cardId of await readdir(parent)) {
        if (!marketId.safeParse(cardId).success) continue;
        const located: Located = { cardId, dir: join(parent, cardId) };
        try {
          const dir = await directory(parent, cardId);
          const bytes = await bytesAt(dir, 'identity.json');
          const record = identitySchema.extend({ creationInput: inputSchema }).parse(json(bytes));
          const { creationInput, ...identity } = record;
          if (
            identity.cardId !== cardId ||
            identity.creationKey !== creationInput.idempotencyKey ||
            identity.binding.securityCode !== creationInput.securityCode ||
            identity.binding.adjustment !== creationInput.adjustment
          )
            throw corrupt('Market card identity mismatch');
          if (identity.workspaceId !== workspaceId) continue;
          located.entry = { dir, identity, input: creationInput, identityDigest: digest(bytes) };
        } catch (error) {
          located.error = String(error);
        }
        if (found.has(cardId)) located.error = 'Conflicting physical market card directories';
        found.set(cardId, located);
      }
    }
    const keys = new Map<string, Located>();
    for (const card of found.values()) {
      if (!card.entry) continue;
      const key = card.entry.identity.creationKey;
      const prior = keys.get(key);
      if (prior) prior.error = card.error = 'Conflicting market card creation key';
      keys.set(key, card);
    }
    if (requireAllRoots && !sameRoots(roots, await this.roots(workspaceId, true)))
      throw new MarketCardConflictError('Workspace directories changed during market card creation');
    return { roots, cards: found };
  }
  private async locate(workspaceId: string, cardId: string) {
    marketId.parse(cardId);
    const located = (await this.scan(workspaceId)).cards.get(cardId);
    if (!located) throw new StorageError('storage.not_found', 'Market card not found');
    return located;
  }
  private async entry(workspaceId: string, cardId: string) {
    const located = await this.locate(workspaceId, cardId);
    if (located.error || !located.entry) throw corrupt(located.error ?? 'Missing market card identity');
    return located.entry;
  }
  private async view(workspaceId: string, located: Located): Promise<MarketCardView> {
    const { cardId, entry } = located;
    if (located.error || !entry) return { workspaceId, cardId, integrityError: located.error ?? 'Missing identity' };
    try {
      return (await snapshot(entry)).view;
    } catch (error) {
      return { workspaceId, cardId, identity: entry.identity, integrityError: String(error) };
    }
  }
  async list(workspaceId: string, options?: { requireAllRoots?: boolean }): Promise<MarketCardView[]> {
    const located = [...(await this.scan(workspaceId, options?.requireAllRoots)).cards.values()];
    const cards: MarketCardView[] = [];
    for (const card of located) cards.push(await this.view(workspaceId, card));
    return cards.toSorted((a, b) => {
      const left = a.identity ? Date.parse(a.identity.createdAt) : Infinity;
      const right = b.identity ? Date.parse(b.identity.createdAt) : Infinity;
      return left - right || a.cardId.localeCompare(b.cardId);
    });
  }
  async get(workspaceId: string, cardId: string) {
    return this.view(workspaceId, await this.locate(workspaceId, cardId));
  }
  async create(workspaceId: string, request: CreateMarketCardInput, source: MarketSecurityBinding, publication?: MarketPublicationGuard) {
    const input = inputSchema.parse(request);
    const binding = bindingSchema.parse(source);
    if (input.securityCode !== binding.securityCode || input.adjustment !== binding.adjustment)
      throw new Error('Market binding differs from request');
    await mkdir(this.lockRoot, { recursive: true, mode: 0o700 });
    const lock = join(await realpath(this.lockRoot), digest(workspaceId));
    return locked(lock, async (lease) => {
      const initial = await this.scan(workspaceId, true);
      const cards = [...initial.cards.values()].filter(
        (card) => card.entry?.identity.creationKey === input.idempotencyKey
      );
      const existing = cards[0];
      if (existing?.entry) {
        if (
          cards.length !== 1 ||
          existing.error ||
          JSON.stringify(existing.entry.input) !== JSON.stringify(input) ||
          !isDeepStrictEqual(existing.entry.identity.binding, binding)
        )
          throw new MarketCardConflictError('Market card creation key conflict');
        return (await snapshot(existing.entry)).view;
      }
      const root = initial.roots[0]!;
      const parent = await directory(await directory(root, '.kimi', true), 'market-cards', true);
      const cardId = randomUUID();
      const identity = identitySchema.parse({
        schemaVersion: 1,
        cardId,
        workspaceId,
        title: input.title ?? input.securityCode,
        createdAt: this.clock.now().toISOString(),
        creationKey: input.idempotencyKey,
        binding,
        sourceSessionId: input.sourceSessionId,
      });
      const bytes = JSON.stringify({ ...identity, creationInput: input });
      const dir = await mkdtemp(join(parent, '.prepare-'));
      try {
        await immutable(dir, 'identity.json', bytes, () => lease.verify(), lease.guard);
        await directory(dir, 'runs', true);
        const revDir = await directory(dir, 'revisions', true);
        const revision: Revision = { revision: 1, cardId, identityDigest: digest(bytes) };
        await immutable(revDir, revisionName(1), JSON.stringify(revision), () => lease.verify(), lease.guard);
        if (await realpath(dir) !== dir || digest(await bytesAt(dir, 'identity.json')) !== revision.identityDigest)
          throw corrupt('Market identity changed');
        await snapshot({ dir, identity, identityDigest: revision.identityDigest, input });
        await lease.verify();
        await publication?.verify();
        const destination = join(parent, cardId);
        const existing = await lstat(destination).catch((error: unknown) => {
          if (code(error) !== 'ENOENT') throw error;
        });
        if (existing) throw new MarketCardConflictError('Market card publication conflict');
        const current = await this.scan(workspaceId, true);
        if (!sameRoots(current.roots, initial.roots))
          throw new MarketCardConflictError('Workspace directories changed during market card creation');
        if ([...current.cards.values()].some(card => card.entry?.identity.creationKey === input.idempotencyKey))
          throw new MarketCardConflictError('Market card creation key conflict');
        lease.guard();
        publication?.signal.throwIfAborted();
        await rename(dir, destination);
      } catch (error) {
        if (await realpath(dir).catch(() => undefined) === dir)
          await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      await syncDir(parent);
      return this.get(workspaceId, cardId);
    });
  }
  private async published(workspaceId: string, cardId: string, runId: string) {
    marketId.parse(runId);
    const entry = await this.entry(workspaceId, cardId);
    await snapshot(entry);
    const { dir, names } = await revisions(entry);
    for (const name of names) {
      const { revision } = await readRevision(entry, dir, name);
      if (revision.attempt?.runId === runId) return loadManifest(entry, revision.attempt);
    }
    throw new StorageError('storage.not_found', 'Market run not found');
  }
  async getRunByIdempotencyKey(workspaceId: string, cardId: string, key: string): Promise<MarketCardRun | undefined> {
    const entry = await this.entry(workspaceId, cardId);
    await snapshot(entry);
    const { dir, names } = await revisions(entry);
    const seen = new Set<string>();
    const runs = await directory(entry.dir, 'runs');
    let match: RunRef | undefined;
    for (const name of names) {
      const { revision } = await readRevision(entry, dir, name);
      const ref = revision.attempt;
      if (!ref || seen.has(ref.runId)) continue;
      seen.add(ref.runId);
      const runDir = await directory(runs, ref.runId);
      const request = await checkedRequest(runDir, ref);
      const aliases = await acceptedKeys(entry, runDir, ref);
      if (request.run.idempotencyKey !== key && !aliases.includes(key)) continue;
      if (match) throw corrupt('Market key accepted by more than one run');
      match = ref;
    }
    if (match) return (await loadManifest(entry, match)).manifest.run;
  }
  async getRun(workspaceId: string, cardId: string, runId: string): Promise<MarketCardRun> {
    return (await this.published(workspaceId, cardId, runId)).manifest.run;
  }
  async readArtifact(workspaceId: string, cardId: string, runId: string, kind: MarketArtifactKind) {
    artifactKind.parse(kind);
    const { files, manifest } = await this.published(workspaceId, cardId, runId);
    const file = manifest.artifacts[kind];
    const bytes = files[kind];
    if (!file || !bytes) throw new StorageError('storage.not_found', 'Market artifact not published');
    return { fileName: file.fileName, mimeType: file.mimeType, bytes };
  }
  private async withCardLease<T>(
    workspaceId: string, cardId: string, kind: 'run' | 'admission',
    operation: (entry: Entry, lease: Lease) => Promise<T>,
  ): Promise<T> {
    const entry = await this.entry(workspaceId, cardId);
    return locked(kind === 'run' ? entry.dir : join(entry.dir, 'admission'), async (lease) => {
      const original = await lstat(entry.dir, { bigint: true });
      const verify = async () => {
        lease.guard();
        const fresh = await this.entry(workspaceId, cardId);
        const stat = await lstat(fresh.dir, { bigint: true });
        if (fresh.dir !== entry.dir || fresh.identityDigest !== entry.identityDigest ||
            original.ino !== stat.ino || original.dev !== stat.dev)
          throw new MarketCardConflictError('Market card ownership changed');
        await lease.verify();
        lease.guard();
      };
      await verify();
      return operation(entry, { ...lease, verify });
    });
  }

  async withAdmission<T>(workspaceId: string, cardId: string, operation: (admission: MarketCardAdmission) => Promise<T>, request?: MarketPublicationGuard) {
    return this.withCardLease(workspaceId, cardId, 'admission', async (entry, lease) => {
      const signal = request ? AbortSignal.any([request.signal, lease.signal]) : lease.signal;
      const verify = async () => {
        signal.throwIfAborted();
        await lease.verify();
        await request?.verify();
        signal.throwIfAborted();
      };
      const find = async (key: string) => {
        await lease.verify();
        const found = await this.getRunByIdempotencyKey(workspaceId, cardId, key);
        await lease.verify();
        return found;
      };
      return operation({
        signal, verify,
        find,
        joinActive: async (key) => {
          const previous = await find(key);
          if (previous) return previous;
          const current = await snapshot(entry);
          const run = current.view.lastAttempt;
          const ref = current.revision.attempt;
          if (!ref || ref.publication || !run || run.state !== 'running') return undefined;
          const runs = await directory(entry.dir, 'runs');
          const runDir = await directory(runs, run.runId);
          const dir = await directory(runDir, 'accepted', true);
          const record = admissionRecordSchema.parse({
            schemaVersion: 1, workspaceId, cardId, runId: run.runId, key, requestDigest: ref.digest,
          });
          await immutable(dir, digest(record.key) + '.json', JSON.stringify(record), async () => {
            await lease.verify();
            const revDir = await directory(entry.dir, 'revisions');
            const { revisionDigest } = await readRevision(entry, revDir, revisionName(current.revision.revision));
            if (revisionDigest !== current.revisionDigest) throw corrupt('Market admission origin changed');
            await checkedRequest(runDir, ref);
            await verify();
          }, () => {
            lease.guard();
            signal.throwIfAborted();
          });
          return run;
        },
      });
    });
  }

  async withLock<T>(
    workspaceId: string,
    cardId: string,
    operation: (tx: MarketCardTransaction) => Promise<T>
  ): Promise<T> {
    return this.withCardLease(workspaceId, cardId, 'run', async (entry, lease) => {
      let current = await snapshot(entry);
      let started = false;
      let finished = false;
      let finalizationFailed = false;
      let pending = false;
      const verify = async () => {
        await lease.verify();
        const { dir, names } = await revisions(entry);
        if (
          names[0] !== revisionName(current.revision.revision) ||
          digest(await bytesAt(dir, names[0])) !== current.revisionDigest
        )
          throw new MarketCardConflictError('Market revision changed');
        lease.guard();
      };
      const commit = async (attempt: RunRef, success: RunRef | undefined, guard?: Pick<MarketCardAdmission, 'verify'> & { signal?: AbortSignal }) => {
        const revision: Revision = { ...current.revision, revision: current.revision.revision + 1, attempt, success };
        const revDir = await directory(entry.dir, 'revisions');
        await immutable(
          revDir,
          revisionName(revision.revision),
          JSON.stringify(revision),
          async () => {
            if ((await checkedHistory(entry)).revisionDigest !== current.revisionDigest)
              throw new MarketCardConflictError('Market revision changed');
            await loadManifest(entry, attempt);
            if (success && success !== attempt) await loadManifest(entry, success);
            await verify();
            await guard?.verify();
          },
          () => {
            lease.guard();
            guard?.signal?.throwIfAborted();
          }
        );
        await lease.verify();
        current = await snapshot(entry);
        return structuredClone(current.view);
      };
      const tx: MarketCardTransaction = {
        signal: lease.signal,
        get view() {
          lease.guard();
          return structuredClone(current.view);
        },
        getRunByIdempotencyKey: async (key) => {
          await verify();
          const run = await this.getRunByIdempotencyKey(workspaceId, cardId, key);
          await verify();
          return run;
        },
        async start(input, admission) {
          lease.guard();
          if (pending || started || finished || current.view.lastAttempt?.state === 'running')
            throw new MarketCardConflictError('Market run already started');
          started = true;
          pending = true;
          try {
            await verify();
            const run = runSchema.parse(input);
            if (run.state !== 'running' || run.error)
              throw new MarketCardConflictError('Expected a new running market run');
            const runDir = join(await directory(entry.dir, 'runs'), run.runId);
            await makeDirectory(runDir);
            const outputDir = await directory(runDir, 'output', true);
            const bytes = JSON.stringify({ run, artifacts: {} });
            await immutable(runDir, 'request.json', bytes, verify, lease.guard);
            await commit({ runId: run.runId, digest: digest(bytes) }, current.revision.success, admission);
            return { run, outputDir };
          } finally {
            pending = false;
          }
        },
        async finish(result, guard) {
          lease.guard();
          const previous = current.view.lastAttempt;
          if (pending || finished || !previous || previous.state !== 'running' || previous.runId !== result.runId)
            throw new MarketCardConflictError('Market run cannot finish');
          if (finalizationFailed && result.state !== 'error' && result.state !== 'interrupted')
            throw new MarketCardConflictError('Failed market publication can only record an error or interruption');
          if (!started && result.state !== 'interrupted')
            throw new MarketCardConflictError('Abandoned market run requires interruption');
          pending = true;
          try {
            await verify();
            const { artifacts, quote, ...fields } = result;
            const run = runSchema.parse({ ...previous, ...fields });
            const runs = await directory(entry.dir, 'runs');
            const runDir = await directory(runs, run.runId);
            const publication = randomUUID();
            const dir = join(runDir, publication);
            await makeDirectory(dir);
            const refs: Manifest['artifacts'] = {};
            for (const kind of artifactKinds) {
              const file = artifacts?.[kind];
              if (!file) continue;
              if (kind === 'table' && run.state !== 'success') throw corrupt('Failed run cannot publish a table');
              await immutable(dir, kind, file.bytes, verify, lease.guard);
              refs[kind] = { fileName: file.fileName, mimeType: file.mimeType, digest: digest(file.bytes) };
            }
            const bytes = JSON.stringify(manifestSchema.parse({ run, quote, artifacts: refs }));
            await immutable(dir, 'result.json', bytes, verify, lease.guard);
            const attempt = {
              runId: run.runId,
              publication,
              digest: digest(bytes),
              requestDigest: current.revision.attempt!.digest,
            };
            const view = await commit(attempt, run.state === 'success' ? attempt : current.revision.success, guard);
            finished = true;
            return view;
          } catch (error) {
            finalizationFailed = true;
            throw error;
          } finally {
            pending = false;
          }
        },
      };
      return operation(tx);
    });
  }
}
