import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export type SortDir = 'asc' | 'desc';

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}

export interface ComparisonOp {
  readonly $eq?: unknown;
  readonly $ne?: unknown;
  readonly $gt?: number | string;
  readonly $gte?: number | string;
  readonly $lt?: number | string;
  readonly $lte?: number | string;
  readonly $in?: readonly unknown[];
  readonly $nin?: readonly unknown[];
  readonly $exists?: boolean;
  readonly $visibleTo?: string;
  readonly $notVisibleTo?: string;
  readonly $hiddenOnly?: boolean;
  readonly $notHidden?: boolean;
  readonly $includeHidden?: string;
  readonly $like?: string;
}

export type QueryFilter = {
  readonly [field: string]: unknown;
};

export interface IQuery<T> {
  where(filter: QueryFilter): IQuery<T>;
  whereColumn(column: string, bounds: ColumnBounds): IQuery<T>;
  orderBy(field: string, dir?: SortDir): IQuery<T>;
  limit(n: number): IQuery<T>;
  cursor(cursor: string | undefined): IQuery<T>;
  execute(): Promise<Page<T>>;
}

export interface ValueIndexDef {
  readonly kind: 'value';
  readonly name: string;
  readonly field: string;
  readonly unique?: boolean;
}

export interface CompoundIndexDef {
  readonly kind: 'compound';
  readonly name: string;
  readonly groupBy: string;
  readonly orderBy: string;
}

export interface TextIndexDef {
  readonly kind: 'text';
  readonly name: string;
  readonly fields?: readonly string[];
}

export type IndexDef = ValueIndexDef | CompoundIndexDef | TextIndexDef;

export type WriteOp =
  | {
      readonly kind: 'put';
      readonly collection: string;
      readonly key: string;
      readonly value: unknown;
      readonly columns?: Record<string, number>;
    }
  | { readonly kind: 'delete'; readonly collection: string; readonly key: string };

export interface Checkpoint {
  readonly seq: number;
  readonly sourceSessionCount?: number;
  readonly schemaVersion?: number;
  readonly projectSignals?: Record<string, number>;
  readonly projectPrimaries?: Record<string, string>;
}

export class QueryStoreRebuiltError extends Error {
  constructor() {
    super('the query-store was rebuilt while the operation was in flight');
    this.name = 'QueryStoreRebuiltError';
  }
}

export class QueryStoreVersionMismatchError extends Error {
  constructor(readonly version: number) {
    super(`query-store schema version ${version} does not match the supported version`);
    this.name = 'QueryStoreVersionMismatchError';
  }
}

export interface ColumnBounds {
  readonly gt?: number;
  readonly gte?: number;
  readonly lt?: number;
  readonly lte?: number;
}

export interface ColumnPageQuery {
  readonly column: string;
  readonly dir?: SortDir;
  readonly filter?: QueryFilter;
  readonly bounds?: ColumnBounds;
  readonly limit: number;
}

export interface GroupCursor {
  readonly groupLatestAt: number;
  readonly groupKey: string;
  readonly updatedAt: number;
  readonly id: string;
}

export interface GroupPageQuery {
  readonly groupBy: string;
  readonly groupFallback: string;
  readonly filter?: QueryFilter;
  readonly limit: number;
  readonly cursor?: string;
}

export interface GroupPageRow<T> {
  readonly value: T;
  readonly groupKey: string;
  readonly groupLatestAt: number;
  readonly groupTotal: number;
  readonly cursor: GroupCursor;
}

export interface GroupPage<T> {
  readonly items: readonly GroupPageRow<T>[];
  readonly total: number;
  readonly nextCursor?: string;
}

export function encodeGroupCursor(cursor: GroupCursor): string {
  return Buffer.from(JSON.stringify([cursor.groupLatestAt, cursor.groupKey, cursor.updatedAt, cursor.id])).toString('base64url');
}

export class InvalidGroupCursorError extends Error {
  constructor() {
    super('invalid group page cursor');
    this.name = 'InvalidGroupCursorError';
  }
}

export function decodeGroupCursor(raw: string): GroupCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new InvalidGroupCursorError();
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 4 ||
    typeof parsed[0] !== 'number' ||
    !Number.isFinite(parsed[0]) ||
    typeof parsed[1] !== 'string' ||
    typeof parsed[2] !== 'number' ||
    !Number.isFinite(parsed[2]) ||
    typeof parsed[3] !== 'string'
  ) {
    throw new InvalidGroupCursorError();
  }
  return {
    groupLatestAt: parsed[0],
    groupKey: parsed[1],
    updatedAt: parsed[2],
    id: parsed[3],
  };
}

export interface IQueryStore {
  readonly _serviceBrand: undefined;

  put<T>(
    collection: string,
    key: string,
    value: T,
    options?: { columns?: Record<string, number> },
  ): Promise<void>;
  batch(ops: readonly WriteOp[]): Promise<void>;
  delete(collection: string, key: string): Promise<void>;
  get<T>(collection: string, key: string): Promise<T | undefined>;
  getMany<T>(collection: string, keys: readonly string[]): Promise<Map<string, T>>;
  query<T>(collection: string): IQuery<T>;
  pageByColumn<T>(collection: string, query: ColumnPageQuery): Promise<Page<T>>;
  pageByGroup<T>(collection: string, query: GroupPageQuery): Promise<GroupPage<T>>;
  count(collection: string, filter?: QueryFilter): Promise<number>;
  ensureIndex(collection: string, def: IndexDef): Promise<void>;
  listKeys(collection: string): Promise<readonly string[]>;
  dropCollection(collection: string): Promise<void>;
  getCheckpoint(source: string): Promise<Checkpoint | undefined>;
  setCheckpoint(source: string, checkpoint: Checkpoint, expectedStoreEpoch?: number): Promise<void>;
  storeEpoch(): number;
  close(): Promise<void>;
}

export const IQueryStore: ServiceIdentifier<IQueryStore> = createDecorator<IQueryStore>('queryStore');
