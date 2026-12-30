import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

import { dirname, join } from 'pathe';

import { Disposable, toDisposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { parseBooleanEnv } from '#/_base/utils/env';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  isVisibilityClientKind,
  isVisibleToClient,
  parseClientKind,
  parseVisibility,
  VISIBILITY_NONE_SENTINEL,
  visibilityBit,
  visibilityFromMask,
  visibilityMask,
} from '#/app/clientKind/clientKind';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  SESSION_COLLECTION,
  SESSION_INDEX_SCHEMA_VERSION,
} from '#/app/sessionIndex/sessionIndexModel';
import {
  decodeGroupCursor,
  encodeGroupCursor,
  IQueryStore,
  QueryStoreRebuiltError,
  QueryStoreVersionMismatchError,
  type Checkpoint,
  type ColumnBounds,
  type ColumnPageQuery,
  type GroupPage,
  type GroupPageQuery,
  type GroupPageRow,
  type IndexDef,
  type IQuery,
  type Page,
  type QueryFilter,
  type SortDir,
  type ValueIndexDef,
  type WriteOp,
} from '#/persistence/interface/queryStore';
import { classifySqliteError, isTransientSqliteOpenError } from '#/persistence/sqliteError';

const CHECKPOINT_COLLECTION = '__checkpoint__';
export const SESSION_INDEX_STORE_FILE = `session-index-v${SESSION_INDEX_SCHEMA_VERSION}.sqlite`;
export const SESSION_INDEX_WAL_ENV = 'KIMI_CODE_SESSION_INDEX_WAL';
const SUPPORTED_USER_VERSION = 1;
const CORRUPTION_CHECK_WORKER_START_TIMEOUT_MS = 10_000;
const QUICK_CHECK_TIMEOUT_MS = 5_000;
const BUSY_RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1_000, 1_000, 1_000] as const;
const BUSY_RETRY_TELEMETRY_THRESHOLD = 3;
const OPEN_IO_RETRY_DELAYS_MS = [200, 500, 1_000] as const;
const SLOW_SYNC_CALL_THRESHOLD_MS = 20;
const SLOW_SYNC_TELEMETRY_THRESHOLD_MS = 200;
const SLOW_SYNC_TELEMETRY_INTERVAL_MS = 60_000;
const NETWORK_FS_MAGIC = new Set([0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x564c]);

const SCHEMA_V1 = `
  CREATE TABLE session_summary (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    archived INTEGER NOT NULL,
    archived_at INTEGER,
    parent_id TEXT,
    project_id TEXT,
    cwd TEXT,
    title TEXT,
    last_prompt TEXT,
    client_kind TEXT,
    visibility_mask INTEGER NOT NULL DEFAULT 0,
    extra TEXT NOT NULL
  );
  CREATE INDEX session_summary_recent
    ON session_summary (archived, updated_at DESC, id DESC, visibility_mask);
  CREATE INDEX session_summary_project_recent
    ON session_summary (project_id, archived, updated_at DESC, id DESC, visibility_mask)
    WHERE project_id IS NOT NULL;
  CREATE INDEX session_summary_parent_recent
    ON session_summary (parent_id, updated_at DESC, id DESC, visibility_mask)
    WHERE parent_id IS NOT NULL;
  CREATE TABLE query_documents (
    collection TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (collection, key)
  );
  CREATE TABLE query_numeric_values (
    collection TEXT NOT NULL,
    key TEXT NOT NULL,
    column_name TEXT NOT NULL,
    numeric_value REAL NOT NULL,
    PRIMARY KEY (collection, key, column_name),
    FOREIGN KEY (collection, key) REFERENCES query_documents(collection, key) ON DELETE CASCADE
  );
  CREATE INDEX qs_numeric_page
    ON query_numeric_values (collection, column_name, numeric_value, key);
  CREATE TABLE query_store_metadata (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    epoch INTEGER NOT NULL
  );
  INSERT INTO query_store_metadata (id, epoch) VALUES (1, 0);
  CREATE TABLE query_indexes (
    collection TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    definition TEXT NOT NULL,
    PRIMARY KEY (collection, kind, name)
  );
`;

let nodeSqlitePromise: Promise<typeof import('node:sqlite')> | undefined;

function loadNodeSqlite(): Promise<typeof import('node:sqlite')> {
  nodeSqlitePromise ??= import('node:sqlite');
  return nodeSqlitePromise;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isNetworkFileSystem(dir: string): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  try {
    const stats = await fsp.statfs(dir);
    return NETWORK_FS_MAGIC.has(stats.type);
  } catch {
    return false;
  }
}

function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { readonly user_version: number };
  return row.user_version;
}

function assertWritableVersion(db: DatabaseSync): void {
  const version = readUserVersion(db);
  if (version !== SUPPORTED_USER_VERSION) throw new QueryStoreVersionMismatchError(version);
}

function inImmediateTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isOpen) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The connection is already broken; surface the original error.
      }
    }
    throw error;
  }
}

function withWriteTransaction<T>(db: DatabaseSync, operation: () => T): T {
  return inImmediateTransaction(db, () => {
    assertWritableVersion(db);
    return operation();
  });
}

async function confirmCorruption(file: string, log: ILogService): Promise<boolean> {
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    try {
      const db = new DatabaseSync(workerData, { readOnly: true, timeout: 0 });
      try {
        parentPort.postMessage({ phase: 'checking' });
        const row = db.prepare('PRAGMA quick_check(1)').get();
        const value = row === undefined ? 'ok' : String(Object.values(row)[0]);
        parentPort.postMessage({ phase: 'done', corrupt: value !== 'ok' });
      } finally {
        db.close();
      }
    } catch (error) {
      const primary = typeof error?.errcode === 'number' ? error.errcode & 0xff : undefined;
      parentPort.postMessage({ phase: 'done', corrupt: primary === 11 || primary === 26 });
    }
  `;
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      let phase: 'starting' | 'checking' = 'starting';
      const armTimer = (ms: number): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          log.warn('sqlite corruption check timed out; leaving store untouched', { file, phase, timeoutMs: ms });
          finish(false);
        }, ms);
      };
      const finish = (corrupt: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(corrupt);
      };
      worker = new Worker(source, { eval: true, workerData: file });
      worker.unref();
      worker.on('message', (message: { readonly phase?: string; readonly corrupt?: boolean }) => {
        if (message?.phase === 'checking') {
          phase = 'checking';
          armTimer(QUICK_CHECK_TIMEOUT_MS);
          return;
        }
        if (message?.phase === 'done') finish(message.corrupt === true);
      });
      worker.once('error', (error: unknown) => {
        log.warn('sqlite corruption check worker failed; leaving store untouched', {
          file,
          error: String(error),
        });
        finish(false);
      });
      worker.once('exit', (code) => {
        if (code !== 0) finish(false);
      });
      armTimer(CORRUPTION_CHECK_WORKER_START_TIMEOUT_MS);
    });
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (worker !== undefined) await worker.terminate();
  }
}

interface DocumentRow {
  readonly key: string;
  readonly value: string;
}

interface SessionSummaryRow {
  readonly id: string;
  readonly created_at: number;
  readonly updated_at: number;
  readonly archived: number;
  readonly archived_at: number | null;
  readonly parent_id: string | null;
  readonly project_id: string | null;
  readonly cwd: string | null;
  readonly title: string | null;
  readonly last_prompt: string | null;
  readonly client_kind: string | null;
  readonly visibility_mask: number;
  readonly extra: string;
}

interface SessionExtra {
  readonly environmentId?: string;
  readonly environmentCwd?: string;
  readonly forkedFrom?: string;
  readonly custom?: Record<string, unknown>;
  readonly lastTurnReason?: 'completed' | 'cancelled' | 'failed';
  readonly [key: string]: unknown;
}

const SESSION_SCALAR_COLUMNS: Readonly<Record<string, string>> = {
  id: 'id',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  archived: 'archived',
  archivedAt: 'archived_at',
  projectId: 'project_id',
  cwd: 'cwd',
  title: 'title',
  lastPrompt: 'last_prompt',
  clientKind: 'client_kind',
  visibility: 'visibility_mask',
};

function isSessionCollection(collection: string): boolean {
  return collection === SESSION_COLLECTION || collection.startsWith(`${SESSION_COLLECTION}:`);
}

function encodeSessionRow(key: string, value: unknown): SQLInputValue[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('session summary must be an object');
  }
  const record = value as Record<string, unknown>;
  const id = record['id'] ?? key;
  if (
    typeof id !== 'string' ||
    id !== key ||
    !Number.isFinite(record['createdAt']) ||
    !Number.isFinite(record['updatedAt']) ||
    typeof record['archived'] !== 'boolean'
  ) {
    throw new TypeError('session summary is missing required fields');
  }
  const custom =
    record['custom'] !== null && typeof record['custom'] === 'object' && !Array.isArray(record['custom'])
      ? (record['custom'] as Record<string, unknown>)
      : undefined;
  const parentId = typeof custom?.['parent_session_id'] === 'string' ? custom['parent_session_id'] : null;
  const extra: Record<string, unknown> = {};
  for (const [field, fieldValue] of Object.entries(record)) {
    if (field in SESSION_SCALAR_COLUMNS || fieldValue === undefined) continue;
    extra[field] = fieldValue;
  }
  return [
    id,
    record['createdAt'] as number,
    record['updatedAt'] as number,
    record['archived'] ? 1 : 0,
    Number.isFinite(record['archivedAt']) ? (record['archivedAt'] as number) : null,
    parentId,
    typeof record['projectId'] === 'string' ? record['projectId'] : null,
    typeof record['cwd'] === 'string' ? record['cwd'] : null,
    typeof record['title'] === 'string' ? record['title'] : null,
    typeof record['lastPrompt'] === 'string' ? record['lastPrompt'] : null,
    parseClientKind(record['clientKind']) ?? null,
    visibilityMask(parseVisibility(record['visibility'])),
    JSON.stringify(extra),
  ];
}

function decodeSessionRow(row: SessionSummaryRow): unknown {
  const extra = JSON.parse(row.extra) as SessionExtra | null;
  const fields = extra !== null && typeof extra === 'object' ? extra : {};
  return {
    ...fields,
    id: row.id,
    projectId: row.project_id ?? undefined,
    cwd: row.cwd ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archived: row.archived === 1,
    archivedAt: row.archived_at ?? undefined,
    title: row.title ?? undefined,
    lastPrompt: row.last_prompt ?? undefined,
    clientKind: parseClientKind(row.client_kind ?? undefined),
    visibility: visibilityFromMask(row.visibility_mask),
  };
}

function sqlParam(value: unknown): SQLInputValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  return JSON.stringify(value);
}

function tokenizePath(path: string): (string | number)[] {
  const tokens: (string | number)[] = [];
  for (const segment of path.split('.')) {
    let rest = segment;
    while (rest.length > 0) {
      const matched = rest.match(/^([^[]*)\[(\d+)\](.*)$/);
      if (matched) {
        if (matched[1]) tokens.push(matched[1]);
        tokens.push(Number(matched[2]));
        rest = matched[3]!;
      } else {
        tokens.push(rest);
        rest = '';
      }
    }
  }
  return tokens;
}

function getPath(doc: unknown, path: string): unknown {
  let current: unknown = doc;
  for (const token of tokenizePath(path)) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[token];
  }
  return current;
}

function getIndexField(doc: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (current, key) =>
        current === null || current === undefined
          ? undefined
          : (current as Record<string, unknown>)[key],
      doc,
    );
}

function matchCond(value: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== 'object' || cond instanceof RegExp) {
    if (cond instanceof RegExp) {
      cond.lastIndex = 0;
      return typeof value === 'string' && cond.test(value);
    }
    return value === cond;
  }
  for (const op of Object.keys(cond as Record<string, unknown>)) {
    const arg = (cond as Record<string, unknown>)[op];
    switch (op) {
      case '$eq':
        if (value !== arg) return false;
        break;
      case '$ne':
        if (value === arg) return false;
        break;
      case '$gt':
        if (!((value as number) > (arg as number))) return false;
        break;
      case '$gte':
        if (!((value as number) >= (arg as number))) return false;
        break;
      case '$lt':
        if (!((value as number) < (arg as number))) return false;
        break;
      case '$lte':
        if (!((value as number) <= (arg as number))) return false;
        break;
      case '$in':
        if (!Array.isArray(arg) || !arg.includes(value)) return false;
        break;
      case '$nin':
        if (!Array.isArray(arg) || arg.includes(value)) return false;
        break;
      case '$regex': {
        const regex =
          arg instanceof RegExp
            ? arg
            : Array.isArray(arg)
              ? new RegExp(arg[0] as string, arg[1] as string | undefined)
              : new RegExp(arg as string);
        if (typeof value !== 'string') return false;
        regex.lastIndex = 0;
        if (!regex.test(value)) return false;
        break;
      }
      case '$exists':
        if ((value !== undefined) !== !!arg) return false;
        break;
      case '$visibleTo':
        if (!isVisibleToClient(parseVisibility(value), isVisibilityClientKind(arg) ? arg : undefined)) {
          return false;
        }
        break;
      case '$notVisibleTo':
        if (!isVisibilityClientKind(arg) || isVisibleToClient(parseVisibility(value), arg)) return false;
        break;
      case '$hiddenOnly': {
        const parsed = parseVisibility(value);
        const isHidden = parsed !== undefined && parsed.length === 0;
        if (isHidden !== Boolean(arg)) return false;
        break;
      }
      case '$notHidden': {
        const parsed = parseVisibility(value);
        const isHidden = parsed !== undefined && parsed.length === 0;
        if (arg ? isHidden : !isHidden) return false;
        break;
      }
      case '$includeHidden': {
        if (!isVisibilityClientKind(arg)) break;
        const parsed = parseVisibility(value);
        const isHidden = parsed !== undefined && parsed.length === 0;
        if (!isHidden && !isVisibleToClient(parsed, arg)) return false;
        break;
      }
      case '$like':
        if (typeof arg !== 'string' || typeof value !== 'string') return false;
        if (!value.toLowerCase().includes(arg.toLowerCase())) return false;
        break;
      case '$contains':
        if (!Array.isArray(value) || !value.includes(arg)) return false;
        break;
      case '$type':
        if (typeof value !== arg) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

function match(doc: unknown, filter?: QueryFilter | null): boolean {
  if (!filter || Object.keys(filter).length === 0) return true;
  for (const key of Object.keys(filter)) {
    const cond = filter[key];
    if (key === '$and') {
      if (!Array.isArray(cond) || !cond.every((entry) => match(doc, entry as QueryFilter))) {
        return false;
      }
    } else if (key === '$or') {
      if (!Array.isArray(cond) || !cond.some((entry) => match(doc, entry as QueryFilter))) {
        return false;
      }
    } else if (key === '$nor') {
      if (Array.isArray(cond) && cond.some((entry) => match(doc, entry as QueryFilter))) {
        return false;
      }
    } else if (key === '$not') {
      if (match(doc, cond as QueryFilter)) return false;
    } else if (!matchCond(getPath(doc, key), cond)) {
      return false;
    }
  }
  return true;
}

function encode(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new TypeError('value must be JSON-serializable');
  return encoded;
}

function decode(value: string): unknown {
  return JSON.parse(value);
}

function sqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function jsonPath(field: string): string {
  return tokenizePath(field).reduce<string>(
    (path, token) =>
      typeof token === 'number'
        ? `${path}[${token}]`
        : `${path}."${token.replaceAll('"', '""')}"`,
    '$',
  );
}

function indexSqlName(collection: string, def: IndexDef): string {
  return sqlIdentifier(`qs_${def.kind}_${JSON.stringify([collection, def.name])}`);
}

function createIndexSql(collection: string, def: IndexDef): string {
  const name = indexSqlName(collection, def);
  if (def.kind === 'value') {
    const path = sqlString(jsonPath(def.field));
    return `CREATE INDEX IF NOT EXISTS ${name} ON query_documents (collection, json_extract(value, ${path})) WHERE json_type(value, ${path}) IS NOT NULL`;
  }
  if (def.kind === 'compound') {
    const group = sqlString(jsonPath(def.groupBy));
    const order = sqlString(jsonPath(def.orderBy));
    return `CREATE INDEX IF NOT EXISTS ${name} ON query_documents (collection, json_extract(value, ${group}), json_extract(value, ${order})) WHERE json_type(value, ${group}) IS NOT NULL AND json_type(value, ${order}) IS NOT NULL`;
  }
  throw new Error('text indexes are not supported');
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) as string;
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(',')}}`;
}

function scalarKey(value: unknown): string {
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') {
    return `${type}:${String(value)}`;
  }
  return `json:${stableStringify(value)}`;
}

function validateUniqueIndex(db: DatabaseSync, collection: string, def: ValueIndexDef): void {
  if (def.unique !== true) return;
  const owners = new Map<string, string>();
  const rows = db
    .prepare('SELECT key, value FROM query_documents WHERE collection = ?')
    .iterate(collection) as Iterable<DocumentRow>;
  for (const row of rows) {
    const value = getIndexField(decode(row.value), def.field);
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      const key = scalarKey(item);
      const previous = owners.get(key);
      if (previous !== undefined && previous !== row.key) {
        const error = new Error(
          `unique index "${collection}:${def.name}" violation on value ${JSON.stringify(item)}`,
        );
        error.name = 'UniqueViolationError';
        throw error;
      }
      owners.set(key, row.key);
    }
  }
}

function validateUniqueIndexes(db: DatabaseSync, collections: ReadonlySet<string>): void {
  if (collections.size === 0) return;
  const names = [...collections];
  const placeholders = names.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT definition FROM query_indexes WHERE kind = 'value' AND collection IN (${placeholders})`,
    )
    .all(...names) as { readonly definition: string }[];
  for (const row of rows) {
    const def = decode(row.definition) as ValueIndexDef & { readonly collection: string };
    validateUniqueIndex(db, def.collection, def);
  }
}

function readStoreEpoch(db: DatabaseSync): number {
  const row = db.prepare('SELECT epoch FROM query_store_metadata WHERE id = 1').get() as
    | { readonly epoch: number }
    | undefined;
  return row?.epoch ?? 0;
}

function writeSessionBatch(db: DatabaseSync, ops: readonly WriteOp[]): void {
  const upsert = db.prepare(`
    INSERT INTO session_summary (
      id, created_at, updated_at, archived, archived_at, parent_id, project_id, cwd, title, last_prompt,
      client_kind, visibility_mask, extra
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      created_at = excluded.created_at,
      updated_at = excluded.updated_at,
      archived = excluded.archived,
      archived_at = excluded.archived_at,
      parent_id = excluded.parent_id,
      project_id = excluded.project_id,
      cwd = excluded.cwd,
      title = excluded.title,
      last_prompt = excluded.last_prompt,
      client_kind = excluded.client_kind,
      visibility_mask = excluded.visibility_mask,
      extra = excluded.extra
  `);
  const remove = db.prepare('DELETE FROM session_summary WHERE id = ?');
  for (const op of ops) {
    if (op.kind === 'delete') {
      remove.run(op.key);
      continue;
    }
    upsert.run(...encodeSessionRow(op.key, op.value));
  }
}

function writeDocumentBatch(db: DatabaseSync, ops: readonly WriteOp[]): void {
  const deleteNumeric = db.prepare(
    'DELETE FROM query_numeric_values WHERE collection = ? AND key = ?',
  );
  const deleteDocument = db.prepare('DELETE FROM query_documents WHERE collection = ? AND key = ?');
  const upsertDocument = db.prepare(`
    INSERT INTO query_documents (collection, key, value) VALUES (?, ?, ?)
    ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value
  `);
  const upsertNumeric = db.prepare(`
    INSERT INTO query_numeric_values (collection, key, column_name, numeric_value)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(collection, key, column_name)
    DO UPDATE SET numeric_value = excluded.numeric_value
  `);
  const touched = new Set<string>();
  for (const op of ops) {
    deleteNumeric.run(op.collection, op.key);
    if (op.kind === 'delete') {
      deleteDocument.run(op.collection, op.key);
      continue;
    }
    const encoded = encode(op.value);
    upsertDocument.run(op.collection, op.key, encoded);
    touched.add(op.collection);
    for (const [column, value] of Object.entries(op.columns ?? {})) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        upsertNumeric.run(op.collection, op.key, column, value);
      }
    }
  }
  validateUniqueIndexes(db, touched);
}

function boundsSql(bounds: ColumnBounds, columnSql: string): { sql: string; params: SQLInputValue[] } {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  for (const [operator, value] of [
    ['>', bounds.gt],
    ['>=', bounds.gte],
    ['<', bounds.lt],
    ['<=', bounds.lte],
  ] as const) {
    if (value !== undefined) {
      clauses.push(`${columnSql} ${operator} ?`);
      params.push(value);
    }
  }
  return { sql: clauses.length > 0 ? clauses.join(' AND ') : '', params };
}

interface CompiledSessionQuery {
  readonly where: string;
  readonly params: SQLInputValue[];
  readonly residual?: QueryFilter;
  readonly hasParentEquality: boolean;
}

function sessionFieldSql(field: string): string {
  if (field === 'custom.parent_session_id') return 'parent_id';
  const scalar = SESSION_SCALAR_COLUMNS[field];
  if (scalar !== undefined) return scalar;
  return `json_extract(extra, ${sqlString(jsonPath(field))})`;
}

function escapeLikePattern(value: string): string {
  return value.replaceAll(/[\\%_]/g, (ch) => `\\${ch}`);
}

function compileSessionCond(
  columnSql: string,
  cond: unknown,
): { sql: string; params: SQLInputValue[] } | undefined {
  if (cond === null || typeof cond !== 'object' || cond instanceof RegExp) {
    if (cond instanceof RegExp) return undefined;
    return cond === null
      ? { sql: `${columnSql} IS NULL`, params: [] }
      : { sql: `${columnSql} = ?`, params: [sqlParam(cond)] };
  }
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  for (const [op, arg] of Object.entries(cond as Record<string, unknown>)) {
    switch (op) {
      case '$eq':
        clauses.push(arg === null ? `${columnSql} IS NULL` : `${columnSql} = ?`);
        if (arg !== null) params.push(sqlParam(arg));
        break;
      case '$ne':
        clauses.push(arg === null ? `${columnSql} IS NOT NULL` : `(${columnSql} IS NULL OR ${columnSql} != ?)`);
        if (arg !== null) params.push(sqlParam(arg));
        break;
      case '$gt':
      case '$gte':
      case '$lt':
      case '$lte': {
        const operator = { $gt: '>', $gte: '>=', $lt: '<', $lte: '<=' }[op]!;
        clauses.push(`${columnSql} ${operator} ?`);
        params.push(sqlParam(arg));
        break;
      }
      case '$in': {
        if (!Array.isArray(arg)) return undefined;
        if (arg.length === 0) {
          clauses.push('0 = 1');
          break;
        }
        clauses.push(`${columnSql} IN (${arg.map(() => '?').join(', ')})`);
        params.push(...arg.map(sqlParam));
        break;
      }
      case '$nin': {
        if (!Array.isArray(arg)) return undefined;
        if (arg.length === 0) break;
        clauses.push(`(${columnSql} IS NULL OR ${columnSql} NOT IN (${arg.map(() => '?').join(', ')}))`);
        params.push(...arg.map(sqlParam));
        break;
      }
      case '$exists':
        clauses.push(arg ? `${columnSql} IS NOT NULL` : `${columnSql} IS NULL`);
        break;
      case '$visibleTo': {
        if (arg === undefined) break;
        if (!isVisibilityClientKind(arg) || columnSql !== SESSION_SCALAR_COLUMNS['visibility']) {
          return undefined;
        }
        clauses.push(`(${columnSql} = 0 OR (${columnSql} & ?) != 0)`);
        params.push(visibilityBit(arg));
        break;
      }
      case '$notVisibleTo': {
        if (arg === undefined) break;
        if (!isVisibilityClientKind(arg) || columnSql !== SESSION_SCALAR_COLUMNS['visibility']) {
          return undefined;
        }
        clauses.push(`(${columnSql} != 0 AND (${columnSql} & ?) = 0)`);
        params.push(visibilityBit(arg));
        break;
      }
      case '$hiddenOnly': {
        if (arg === undefined) break;
        if (typeof arg !== 'boolean' || columnSql !== SESSION_SCALAR_COLUMNS['visibility']) {
          return undefined;
        }
        clauses.push(arg ? `${columnSql} = ?` : `${columnSql} != ?`);
        params.push(VISIBILITY_NONE_SENTINEL);
        break;
      }
      case '$notHidden': {
        if (arg === undefined) break;
        if (typeof arg !== 'boolean' || columnSql !== SESSION_SCALAR_COLUMNS['visibility']) {
          return undefined;
        }
        clauses.push(arg ? `${columnSql} != ?` : `${columnSql} = ?`);
        params.push(VISIBILITY_NONE_SENTINEL);
        break;
      }
      case '$includeHidden': {
        if (arg === undefined) break;
        if (!isVisibilityClientKind(arg) || columnSql !== SESSION_SCALAR_COLUMNS['visibility']) {
          return undefined;
        }
        clauses.push(`(${columnSql} = 0 OR ${columnSql} = ? OR (${columnSql} & ?) != 0)`);
        params.push(VISIBILITY_NONE_SENTINEL, visibilityBit(arg));
        break;
      }
      case '$like': {
        if (typeof arg !== 'string') return undefined;
        clauses.push(`${columnSql} LIKE ? ESCAPE '\\'`);
        params.push(`%${escapeLikePattern(arg)}%`);
        break;
      }
      default:
        return undefined;
    }
  }
  return { sql: clauses.join(' AND '), params };
}

function compileSessionFilter(filter: QueryFilter | undefined): CompiledSessionQuery {
  if (filter === undefined || Object.keys(filter).length === 0) {
    return { where: '', params: [], hasParentEquality: false };
  }
  const compiled = compileSessionFilterNode(filter);
  if (compiled === undefined) return { where: '', params: [], residual: filter, hasParentEquality: false };
  return {
    where: compiled.sql,
    params: compiled.params,
    hasParentEquality: hasParentEqualityFilter(filter),
  };
}

function hasParentEqualityFilter(filter: QueryFilter): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === 'custom.parent_session_id') {
      if (typeof cond === 'string') return true;
      if (cond !== null && typeof cond === 'object' && typeof (cond as Record<string, unknown>)['$eq'] === 'string') {
        return true;
      }
    }
    if ((key === '$and' || key === '$or') && Array.isArray(cond)) {
      if (cond.some((entry) => hasParentEqualityFilter(entry as QueryFilter))) return true;
    }
  }
  return false;
}

function compileSessionFilterNode(
  filter: QueryFilter,
): { sql: string; params: SQLInputValue[] } | undefined {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$and' || key === '$or') {
      if (!Array.isArray(cond)) return undefined;
      const parts: { sql: string; params: SQLInputValue[] }[] = [];
      for (const entry of cond) {
        const compiled = compileSessionFilterNode(entry as QueryFilter);
        if (compiled === undefined) return undefined;
        parts.push(compiled);
      }
      if (parts.length === 0) continue;
      clauses.push(`(${parts.map((part) => part.sql).join(key === '$and' ? ' AND ' : ' OR ')})`);
      for (const part of parts) params.push(...part.params);
      continue;
    }
    if (key === '$nor' || key === '$not') {
      const entries = key === '$nor' ? (cond as QueryFilter[] | undefined) : [cond as QueryFilter];
      if (!Array.isArray(entries)) return undefined;
      const parts: { sql: string; params: SQLInputValue[] }[] = [];
      for (const entry of entries) {
        const compiled = compileSessionFilterNode(entry);
        if (compiled === undefined) return undefined;
        parts.push(compiled);
      }
      if (parts.length === 0) continue;
      clauses.push(`NOT (${parts.map((part) => part.sql).join(' OR ')})`);
      for (const part of parts) params.push(...part.params);
      continue;
    }
    const compiled = compileSessionCond(sessionFieldSql(key), cond);
    if (compiled === undefined) return undefined;
    clauses.push(compiled.sql);
    params.push(...compiled.params);
  }
  return { sql: clauses.join(' AND '), params };
}

function sessionTableSql(compiled: CompiledSessionQuery): string {
  return compiled.hasParentEquality
    ? 'session_summary INDEXED BY session_summary_parent_recent'
    : 'session_summary';
}

const pendingDisposals = new Set<Promise<void>>();

export async function drainQueryStoreDisposals(): Promise<void> {
  await Promise.all(pendingDisposals);
}

export class SqliteQueryStore extends Disposable implements IQueryStore {
  declare readonly _serviceBrand: undefined;

  private readonly file: string;
  private dbPromise: Promise<DatabaseSync> | undefined;
  private rebuildPromise: Promise<void> | undefined;
  private storeEpochCounter = 0;
  private networkFs = false;
  private closed = false;
  private readonly lastSlowTelemetryAt = new Map<string, number>();

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ILogService private readonly log: ILogService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
  ) {
    super();
    this.file = join(this.bootstrap.homeDir, 'database', SESSION_INDEX_STORE_FILE);
    this._register(
      toDisposable(() => {
        const pending = this.close().catch(() => {});
        pendingDisposals.add(pending);
        void pending.finally(() => pendingDisposals.delete(pending));
      }),
    );
  }

  private openDb(): Promise<DatabaseSync> {
    if (this.closed) throw new Error('sqlite query-store is closed');
    if (this.rebuildPromise !== undefined) return this.openDbAfterRebuild();
    this.dbPromise ??= this.openFresh().catch((error: unknown) => {
      this.dbPromise = undefined;
      throw error;
    });
    return this.dbPromise;
  }

  private async openDbAfterRebuild(): Promise<DatabaseSync> {
    await this.rebuildPromise;
    return this.openDb();
  }

  private async openFresh(): Promise<DatabaseSync> {
    for (let attempt = 0; ; attempt++) {
      try {
        const db = await this.openFreshOnce();
        if (attempt > 0) {
          this.log.info('sqlite query-store open recovered after transient I/O error', {
            file: this.file,
            retries: attempt,
          });
        }
        return db;
      } catch (error) {
        if (!isTransientSqliteOpenError(error) || attempt >= OPEN_IO_RETRY_DELAYS_MS.length || this.closed) {
          throw error;
        }
        const retryInMs = OPEN_IO_RETRY_DELAYS_MS[attempt]!;
        this.log.warn('sqlite query-store open hit transient I/O error; retrying', {
          file: this.file,
          error: String(error),
          retryInMs,
        });
        await delay(retryInMs);
      }
    }
  }

  private async openFreshOnce(): Promise<DatabaseSync> {
    this.log.info('sqlite query-store opening', { file: this.file });
    const dir = dirname(this.file);
    await fsp.mkdir(dir, { recursive: true });
    this.networkFs = await isNetworkFileSystem(dir);
    const walAllowed =
      !this.networkFs && parseBooleanEnv(this.bootstrap.getEnv(SESSION_INDEX_WAL_ENV)) !== false;
    const { DatabaseSync } = await loadNodeSqlite();
    const db = await this.withBusyRetry('open', () =>
      this.measureSync('open', () => new DatabaseSync(this.file, { timeout: 0 })),
    );
    try {
      await this.withBusyRetry('open.pragmas', () =>
        this.measureSync('open.pragmas', () => {
          db.exec('PRAGMA foreign_keys = ON');
          const pageCountRow = db.prepare('PRAGMA page_count').get() as { readonly page_count: number };
          const modeRow = db.prepare('PRAGMA journal_mode').get() as { readonly journal_mode: string };
          const mode = modeRow.journal_mode.toLowerCase();
          if (pageCountRow.page_count === 0) {
            db.exec('PRAGMA page_size = 4096');
            db.exec(walAllowed ? 'PRAGMA journal_mode = WAL' : 'PRAGMA journal_mode = DELETE');
            db.exec(walAllowed ? 'PRAGMA synchronous = NORMAL' : 'PRAGMA synchronous = FULL');
          } else {
            db.exec(mode === 'wal' && walAllowed ? 'PRAGMA synchronous = NORMAL' : 'PRAGMA synchronous = FULL');
          }
        }),
      );
      const version = await this.withBusyRetry('open.user_version', () =>
        this.measureSync('open.user_version', () => readUserVersion(db)),
      );
      if (version > SUPPORTED_USER_VERSION) throw new QueryStoreVersionMismatchError(version);
      if (version < SUPPORTED_USER_VERSION) {
        await this.withBusyRetry('open.migrate', () =>
          this.measureSync('open.migrate', () =>
            inImmediateTransaction(db, () => {
              const current = readUserVersion(db);
              if (current > SUPPORTED_USER_VERSION) throw new QueryStoreVersionMismatchError(current);
              if (current < SUPPORTED_USER_VERSION) {
                db.exec(SCHEMA_V1);
                db.exec(`PRAGMA user_version = ${SUPPORTED_USER_VERSION}`);
              }
            }),
          ),
        );
      }
      this.storeEpochCounter = this.measureSync('open.epoch', () => readStoreEpoch(db));
      return db;
    } catch (error) {
      if (db.isOpen) db.close();
      throw error;
    }
  }

  private measureSync<T>(operation: string, run: () => T): T {
    const startedAt = performance.now();
    try {
      return run();
    } finally {
      const durationMs = performance.now() - startedAt;
      if (durationMs > SLOW_SYNC_CALL_THRESHOLD_MS) {
        this.log.warn('sqlite synchronous call exceeded threshold', {
          file: this.file,
          operation,
          durationMs: Math.round(durationMs * 10) / 10,
          thresholdMs: SLOW_SYNC_CALL_THRESHOLD_MS,
        });
        const now = Date.now();
        const lastReported = this.lastSlowTelemetryAt.get(operation) ?? Number.NEGATIVE_INFINITY;
        if (
          durationMs >= SLOW_SYNC_TELEMETRY_THRESHOLD_MS &&
          now - lastReported >= SLOW_SYNC_TELEMETRY_INTERVAL_MS
        ) {
          this.lastSlowTelemetryAt.set(operation, now);
          this.telemetry.track2('session_index_sqlite_slow', {
            operation,
            duration_ms: Math.round(durationMs),
          });
        }
      }
    }
  }

  private async withBusyRetry<T>(operation: string, run: () => T): Promise<T> {
    const startedAt = performance.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const result = run();
        if (attempt >= BUSY_RETRY_TELEMETRY_THRESHOLD) {
          this.telemetry.track2('session_index_sqlite_busy', {
            operation,
            retries: attempt,
            duration_ms: Math.round(performance.now() - startedAt),
            exhausted: false,
          });
        }
        return result;
      } catch (error) {
        if (classifySqliteError(error) !== 'busy') throw error;
        if (attempt >= BUSY_RETRY_DELAYS_MS.length) {
          const durationMs = Math.round(performance.now() - startedAt);
          this.log.warn('sqlite busy retries exhausted', {
            file: this.file,
            operation,
            retries: attempt,
            durationMs,
          });
          this.telemetry.track2('session_index_sqlite_busy', {
            operation,
            retries: attempt,
            duration_ms: durationMs,
            exhausted: true,
          });
          throw error;
        }
        await delay(BUSY_RETRY_DELAYS_MS[attempt]!);
      }
    }
  }

  private async quarantineCorruptStore(): Promise<void> {
    const quarantineDir = `${this.file}.corrupt-${randomUUID()}`;
    await fsp.mkdir(quarantineDir, { recursive: true });
    let movedAny = false;
    try {
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          await fsp.rename(
            `${this.file}${suffix}`,
            join(quarantineDir, `${SESSION_INDEX_STORE_FILE}${suffix}`),
          );
          movedAny = true;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT') continue;
          if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
            throw Object.assign(new Error('sqlite store is locked by an active process'), { code });
          }
          throw error;
        }
      }
    } catch (error) {
      if (!movedAny) await fsp.rm(quarantineDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  private quarantineAndReopen(cause: unknown, operation: string): Promise<void> {
    this.rebuildPromise ??= (async () => {
      const startedAt = performance.now();
      const previous = this.dbPromise;
      this.dbPromise = undefined;
      const db = await previous?.catch(() => undefined);
      if (db?.isOpen) db.close();
      if (this.networkFs) throw cause;
      const confirmed = await confirmCorruption(this.file, this.log);
      if (!confirmed) throw cause;
      this.log.warn('sqlite query-store quarantining confirmed corrupt database', {
        file: this.file,
        error: String(cause),
      });
      await this.quarantineCorruptStore();
      this.storeEpochCounter += 1;
      const fresh = await this.openFresh();
      try {
        withWriteTransaction(fresh, () => {
          fresh
            .prepare('UPDATE query_store_metadata SET epoch = ? WHERE id = 1')
            .run(this.storeEpochCounter);
        });
        if (this.closed) throw new Error('sqlite query-store is closed');
        this.dbPromise = Promise.resolve(fresh);
        this.telemetry.track2('session_index_sqlite_quarantined', {
          operation,
          duration_ms: Math.round(performance.now() - startedAt),
        });
      } catch (error) {
        if (fresh.isOpen) fresh.close();
        throw error;
      }
    })();
    const settled = this.rebuildPromise;
    return settled.then(
      () => {
        if (this.rebuildPromise === settled) this.rebuildPromise = undefined;
      },
      (error: unknown) => {
        if (this.rebuildPromise === settled) this.rebuildPromise = undefined;
        throw error;
      },
    );
  }

  private async withDb<T>(
    operation: string,
    op: (db: DatabaseSync) => T,
    expectedStoreEpoch?: number,
  ): Promise<T> {
    try {
      const db = await this.openDb();
      return await this.withBusyRetry(operation, () => this.measureSync(operation, () => op(db)));
    } catch (error) {
      if (
        error instanceof QueryStoreRebuiltError ||
        error instanceof QueryStoreVersionMismatchError ||
        error instanceof TypeError ||
        (error instanceof Error && error.name === 'UniqueViolationError')
      ) {
        throw error;
      }
      if (classifySqliteError(error) !== 'corrupt') throw error;
      try {
        await this.quarantineAndReopen(error, operation);
      } catch {
        throw error;
      }
      if (expectedStoreEpoch !== undefined) throw new QueryStoreRebuiltError();
      throw error;
    }
  }

  private async writeOps(ops: readonly WriteOp[], expectedStoreEpoch?: number): Promise<void> {
    if (ops.length === 0) return;
    await this.withDb(
      'write',
      (db) =>
        withWriteTransaction(db, () => {
          this.storeEpochCounter = readStoreEpoch(db);
          if (expectedStoreEpoch !== undefined && this.storeEpochCounter !== expectedStoreEpoch) {
            throw new QueryStoreRebuiltError();
          }
          const sessionOps = ops.filter((op) => isSessionCollection(op.collection));
          const documentOps = ops.filter((op) => !isSessionCollection(op.collection));
          if (sessionOps.length > 0) writeSessionBatch(db, sessionOps);
          if (documentOps.length > 0) writeDocumentBatch(db, documentOps);
          this.storeEpochCounter = readStoreEpoch(db);
        }),
      expectedStoreEpoch,
    );
  }

  async put(
    collection: string,
    key: string,
    value: unknown,
    options?: { columns?: Record<string, number> },
  ): Promise<void> {
    await this.writeOps([{ kind: 'put', collection, key, value, columns: options?.columns }]);
  }

  async batch(ops: readonly WriteOp[]): Promise<void> {
    await this.writeOps(ops);
  }

  async delete(collection: string, key: string): Promise<void> {
    await this.writeOps([{ kind: 'delete', collection, key }]);
  }

  async get<T>(collection: string, key: string): Promise<T | undefined> {
    return this.withDb('get', (db) => {
      if (isSessionCollection(collection)) {
        const row = db.prepare('SELECT * FROM session_summary WHERE id = ?').get(key) as
          | SessionSummaryRow
          | undefined;
        return row === undefined ? undefined : (decodeSessionRow(row) as T);
      }
      const row = db
        .prepare('SELECT value FROM query_documents WHERE collection = ? AND key = ?')
        .get(collection, key) as { readonly value: string } | undefined;
      return row === undefined ? undefined : (decode(row.value) as T);
    });
  }

  async getMany<T>(collection: string, keys: readonly string[]): Promise<Map<string, T>> {
    const out = new Map<string, T>();
    if (keys.length === 0) return out;
    return this.withDb('getMany', (db) => {
      if (isSessionCollection(collection)) {
        const get = db.prepare('SELECT * FROM session_summary WHERE id = ?');
        for (const key of keys) {
          const row = get.get(key) as SessionSummaryRow | undefined;
          if (row !== undefined) out.set(key, decodeSessionRow(row) as T);
        }
        return out;
      }
      const get = db.prepare('SELECT value FROM query_documents WHERE collection = ? AND key = ?');
      for (const key of keys) {
        const row = get.get(collection, key) as { readonly value: string } | undefined;
        if (row !== undefined) out.set(key, decode(row.value) as T);
      }
      return out;
    });
  }

  async count(collection: string, filter?: QueryFilter): Promise<number> {
    return this.withDb('count', (db) => {
      if (isSessionCollection(collection)) {
        const compiled = compileSessionFilter(filter);
        const where = compiled.where.length > 0 ? ` WHERE ${compiled.where}` : '';
        if (compiled.residual === undefined) {
          const row = db
            .prepare(`SELECT count(*) AS n FROM ${sessionTableSql(compiled)}${where}`)
            .get(...compiled.params) as { readonly n: number };
          return row.n;
        }
        const rows = db
          .prepare(`SELECT * FROM ${sessionTableSql(compiled)}${where}`)
          .iterate(...compiled.params) as Iterable<SessionSummaryRow>;
        let total = 0;
        for (const row of rows) {
          if (match(decodeSessionRow(row), compiled.residual)) total += 1;
        }
        return total;
      }
      const rows = db
        .prepare('SELECT value FROM query_documents WHERE collection = ?')
        .iterate(collection) as Iterable<{ readonly value: string }>;
      let total = 0;
      for (const row of rows) {
        if (match(decode(row.value), filter)) total += 1;
      }
      return total;
    });
  }

  async pageByColumn<T>(collection: string, query: ColumnPageQuery): Promise<Page<T>> {
    return this.withDb('pageByColumn', (db) => {
      if (isSessionCollection(collection)) {
        const compiled = compileSessionFilter(query.filter);
        const columnSql = sessionFieldSql(query.column);
        const bounds = boundsSql(query.bounds ?? {}, columnSql);
        const clauses = [compiled.where, bounds.sql].filter((part) => part.length > 0);
        const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
        const direction = query.dir === 'desc' ? 'DESC' : 'ASC';
        const limit = Math.max(0, query.limit);
        const rowLimit = compiled.residual === undefined ? limit : Number.MAX_SAFE_INTEGER;
        const sql = `SELECT * FROM ${sessionTableSql(compiled)}${where} ORDER BY ${columnSql} ${direction}, id ${direction} LIMIT ?`;
        const rows = db
          .prepare(sql)
          .iterate(...compiled.params, ...bounds.params, rowLimit) as Iterable<SessionSummaryRow>;
        const items: T[] = [];
        for (const row of rows) {
          const value = decodeSessionRow(row) as T;
          if (compiled.residual !== undefined && !match(value, compiled.residual)) continue;
          items.push(value);
          if (items.length >= limit) break;
        }
        return { items };
      }
      const direction = query.dir === 'desc' ? 'DESC' : 'ASC';
      const bounds = boundsSql(query.bounds ?? {}, 'n.numeric_value');
      const rows = db
        .prepare(
          `SELECT d.key, d.value FROM query_numeric_values AS n
           JOIN query_documents AS d ON d.collection = n.collection AND d.key = n.key
           WHERE n.collection = ? AND n.column_name = ?${bounds.sql.length > 0 ? ` AND ${bounds.sql}` : ''}
           ORDER BY n.numeric_value ${direction}, n.key ${direction}`,
        )
        .iterate(collection, query.column, ...bounds.params) as Iterable<DocumentRow>;
      const items: T[] = [];
      for (const row of rows) {
        const value = decode(row.value) as T;
        if (!match(value, query.filter)) continue;
        items.push(value);
        if (items.length >= query.limit) break;
      }
      return { items };
    });
  }

  async pageByGroup<T>(collection: string, query: GroupPageQuery): Promise<GroupPage<T>> {
    if (!isSessionCollection(collection)) {
      throw new Error('pageByGroup is only supported for the session collection');
    }
    return this.withDb('pageByGroup', (db) => {
      const compiled = compileSessionFilter(query.filter);
      const groupDirSql = `COALESCE(NULLIF(${sessionFieldSql(query.groupBy)}, ''), ${sessionFieldSql(query.groupFallback)})`;
      const groupKeySql = `CASE WHEN ${groupDirSql} GLOB '[A-Za-z]:/*' OR ${groupDirSql} LIKE '//%' THEN LOWER(${groupDirSql}) ELSE ${groupDirSql} END`;
      const where = compiled.where.length > 0 ? ` WHERE ${compiled.where}` : '';
      const limit = Math.max(0, query.limit);
      const target = limit + 1;
      const cursor = query.cursor === undefined ? undefined : decodeGroupCursor(query.cursor);
      const cursorWhere =
        cursor === undefined
          ? ''
          : ` WHERE (
              group_latest_at < ?
              OR (group_latest_at = ? AND group_key > ?)
              OR (group_latest_at = ? AND group_key = ? AND updated_at < ?)
              OR (group_latest_at = ? AND group_key = ? AND updated_at = ? AND id > ?)
            )`;
      const cursorParams: SQLInputValue[] =
        cursor === undefined
          ? []
          : [
              cursor.groupLatestAt,
              cursor.groupLatestAt,
              cursor.groupKey,
              cursor.groupLatestAt,
              cursor.groupKey,
              cursor.updatedAt,
              cursor.groupLatestAt,
              cursor.groupKey,
              cursor.updatedAt,
              cursor.id,
            ];
      const rowLimit = compiled.residual === undefined ? target : Number.MAX_SAFE_INTEGER;
      const sql = `
        WITH filtered AS (
          SELECT rowid AS row_id, id, updated_at, ${groupKeySql} AS group_key
          FROM ${sessionTableSql(compiled)}${where}
        ),
        grouped AS (
          SELECT row_id, id, updated_at, group_key,
            MAX(updated_at) OVER (PARTITION BY group_key) AS group_latest_at,
            COUNT(*) OVER (PARTITION BY group_key) AS group_total,
            COUNT(*) OVER () AS total_count
          FROM filtered
        ),
        page AS (
          SELECT * FROM grouped${cursorWhere}
          ORDER BY group_latest_at DESC, group_key ASC, updated_at DESC, id ASC
          LIMIT ?
        )
        SELECT session_summary.*, page.group_key, page.group_latest_at, page.group_total, page.total_count
        FROM page JOIN session_summary ON session_summary.rowid = page.row_id
        ORDER BY page.group_latest_at DESC, page.group_key ASC, page.updated_at DESC, page.id ASC
      `;
      const rows = db
        .prepare(sql)
        .iterate(...compiled.params, ...cursorParams, rowLimit) as Iterable<
        SessionSummaryRow & {
          readonly group_key: string;
          readonly group_latest_at: number;
          readonly group_total: number;
          readonly total_count: number;
        }
      >;
      const items: GroupPageRow<T>[] = [];
      let total = 0;
      for (const row of rows) {
        total = row.total_count;
        const value = decodeSessionRow(row) as T;
        if (compiled.residual !== undefined && !match(value, compiled.residual)) continue;
        items.push({
          value,
          groupKey: row.group_key,
          groupLatestAt: row.group_latest_at,
          groupTotal: row.group_total,
          cursor: {
            groupLatestAt: row.group_latest_at,
            groupKey: row.group_key,
            updatedAt: row.updated_at,
            id: row.id,
          },
        });
        if (items.length >= target) break;
      }
      if (items.length <= limit) return { items, total };
      items.length = limit;
      return { items, total, nextCursor: encodeGroupCursor(items.at(-1)!.cursor) };
    });
  }

  async listKeys(collection: string): Promise<readonly string[]> {
    return this.withDb('listKeys', (db) => {
      if (isSessionCollection(collection)) {
        const rows = db.prepare('SELECT id FROM session_summary ORDER BY id ASC').all() as {
          readonly id: string;
        }[];
        return rows.map((row) => row.id);
      }
      const rows = db
        .prepare('SELECT key FROM query_documents WHERE collection = ? ORDER BY key ASC')
        .all(collection) as { readonly key: string }[];
      return rows.map((row) => row.key);
    });
  }

  async dropCollection(collection: string): Promise<void> {
    await this.withDb('dropCollection', (db) =>
      withWriteTransaction(db, () => {
        const indexes = db
          .prepare('SELECT kind, name FROM query_indexes WHERE collection = ?')
          .all(collection) as { readonly kind: string; readonly name: string }[];
        for (const index of indexes) {
          db.exec(`DROP INDEX IF EXISTS ${indexSqlName(collection, { kind: index.kind, name: index.name } as IndexDef)}`);
        }
        db.prepare('DELETE FROM query_indexes WHERE collection = ?').run(collection);
        db.prepare('DELETE FROM query_numeric_values WHERE collection = ?').run(collection);
        db.prepare('DELETE FROM query_documents WHERE collection = ?').run(collection);
        if (isSessionCollection(collection)) {
          db.prepare('DELETE FROM session_summary').run();
        }
      }),
    );
  }

  query<T>(collection: string): IQuery<T> {
    return new SqliteQuery<T>((op) => this.withDb('query', op), collection);
  }

  async ensureIndex(collection: string, def: IndexDef): Promise<void> {
    if (def.kind === 'text') {
      throw new Error(
        `sqlite query-store is a structural read model: text index "${def.name}" on collection "${collection}" is rejected`,
      );
    }
    if (isSessionCollection(collection)) return;
    await this.withDb('ensureIndex', (db) =>
      withWriteTransaction(db, () => {
        const existing = db
          .prepare('SELECT definition FROM query_indexes WHERE collection = ? AND kind = ? AND name = ?')
          .get(collection, def.kind, def.name);
        if (existing !== undefined) return;
        db.exec(createIndexSql(collection, def));
        db.prepare(
          'INSERT INTO query_indexes (collection, kind, name, definition) VALUES (?, ?, ?, ?)',
        ).run(collection, def.kind, def.name, encode({ ...def, collection }));
        if (def.kind === 'value') validateUniqueIndex(db, collection, def);
      }),
    );
  }

  async getCheckpoint(source: string): Promise<Checkpoint | undefined> {
    return this.get<Checkpoint>(CHECKPOINT_COLLECTION, source);
  }

  async setCheckpoint(
    source: string,
    checkpoint: Checkpoint,
    expectedStoreEpoch?: number,
  ): Promise<void> {
    await this.writeOps(
      [{ kind: 'put', collection: CHECKPOINT_COLLECTION, key: source, value: checkpoint }],
      expectedStoreEpoch,
    );
  }

  storeEpoch(): number {
    return this.storeEpochCounter;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.rebuildPromise?.catch(() => {});
    const pending = this.dbPromise;
    this.dbPromise = undefined;
    const db = await pending?.catch(() => undefined);
    if (db?.isOpen) db.close();
  }
}

class SqliteQuery<T> implements IQuery<T> {
  private filter: QueryFilter = {};
  private column?: { name: string; bounds: ColumnBounds };
  private sortField?: string;
  private sortDir: SortDir = 'asc';
  private lim?: number;
  private skip = 0;

  constructor(
    private readonly withDb: <R>(op: (db: DatabaseSync) => R) => Promise<R>,
    private readonly collection: string,
  ) {}

  where(filter: QueryFilter): IQuery<T> {
    this.filter = { ...this.filter, ...filter };
    return this;
  }

  whereColumn(column: string, bounds: ColumnBounds): IQuery<T> {
    this.column = { name: column, bounds };
    return this;
  }

  orderBy(field: string, dir: SortDir = 'asc'): IQuery<T> {
    this.sortField = field;
    this.sortDir = dir;
    return this;
  }

  limit(n: number): IQuery<T> {
    this.lim = n;
    return this;
  }

  cursor(cursor: string | undefined): IQuery<T> {
    this.skip = cursor !== undefined && cursor.length > 0 ? Number(cursor) : 0;
    return this;
  }

  async execute(): Promise<Page<T>> {
    if (isSessionCollection(this.collection)) return this.executeSession();
    return this.executeDocument();
  }

  private async executeSession(): Promise<Page<T>> {
    return this.withDb((db) => {
      const compiled = compileSessionFilter(this.filter);
      const clauses = compiled.where.length > 0 ? [compiled.where] : [];
      const params: SQLInputValue[] = [...compiled.params];
      if (this.column !== undefined) {
        const bounds = boundsSql(this.column.bounds, sessionFieldSql(this.column.name));
        if (bounds.sql.length > 0) {
          clauses.push(bounds.sql);
          params.push(...bounds.params);
        }
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const direction = this.sortDir === 'desc' ? 'DESC' : 'ASC';
      const order =
        this.sortField === undefined
          ? 'ORDER BY id ASC'
          : `ORDER BY ${sessionFieldSql(this.sortField)} ${direction}, id ${direction}`;
      const target = this.lim === undefined ? Number.MAX_SAFE_INTEGER : this.lim + 1;
      const sqlPushdown = compiled.residual === undefined;
      const limit = sqlPushdown ? target : Number.MAX_SAFE_INTEGER;
      const offset = sqlPushdown ? this.skip : 0;
      const rows = db
        .prepare(`SELECT * FROM ${sessionTableSql(compiled)}${where} ${order} LIMIT ? OFFSET ?`)
        .iterate(...params, limit, offset) as Iterable<SessionSummaryRow>;
      const items: T[] = [];
      let seen = 0;
      for (const row of rows) {
        const value = decodeSessionRow(row) as T;
        if (!match(value, compiled.residual)) continue;
        if (!sqlPushdown && seen++ < this.skip) continue;
        items.push(value);
        if (items.length >= target) break;
      }
      let nextCursor: string | undefined;
      if (this.lim !== undefined && items.length > this.lim) {
        items.length = this.lim;
        nextCursor = String(this.skip + this.lim);
      }
      return { items, nextCursor };
    });
  }

  private async executeDocument(): Promise<Page<T>> {
    return this.withDb((db) => {
      const params: SQLInputValue[] = [this.collection];
      let sql = 'SELECT key, value FROM query_documents AS d WHERE d.collection = ?';
      if (this.column !== undefined) {
        const bounds = boundsSql(this.column.bounds, 'n.numeric_value');
        sql += ` AND EXISTS (
          SELECT 1 FROM query_numeric_values AS n
          WHERE n.collection = d.collection AND n.key = d.key AND n.column_name = ?${bounds.sql.length > 0 ? ` AND ${bounds.sql}` : ''}
        )`;
        params.push(this.column.name, ...bounds.params);
      }
      sql += ' ORDER BY d.key ASC';
      const target = this.lim === undefined ? Infinity : this.lim + 1;
      const rows = db.prepare(sql).iterate(...params) as Iterable<DocumentRow>;
      const docs: { readonly key: string; readonly value: T }[] = [];
      if (this.sortField === undefined) {
        let seen = 0;
        for (const row of rows) {
          const value = decode(row.value) as T;
          if (!match(value, this.filter)) continue;
          if (seen++ < this.skip) continue;
          docs.push({ key: row.key, value });
          if (docs.length >= target) break;
        }
      } else {
        for (const row of rows) {
          const value = decode(row.value) as T;
          if (match(value, this.filter)) docs.push({ key: row.key, value });
        }
        const sortField = this.sortField;
        docs.sort((a, b) => {
          const av = getPath(a.value, sortField) as number | string;
          const bv = getPath(b.value, sortField) as number | string;
          const compared = av < bv ? -1 : av > bv ? 1 : 0;
          return this.sortDir === 'desc' ? -compared : compared;
        });
      }
      const sliced =
        this.sortField !== undefined && (this.skip || target !== Infinity)
          ? docs.slice(this.skip, this.skip + target)
          : docs;
      let items = sliced.map((row) => row.value);
      let nextCursor: string | undefined;
      if (this.lim !== undefined && items.length > this.lim) {
        items = items.slice(0, this.lim);
        nextCursor = String(this.skip + this.lim);
      }
      return { items, nextCursor };
    });
  }
}

