export type SqliteErrorKind = 'busy' | 'corrupt' | 'io' | 'schema' | 'other';

const NAMED_SQLITE_ERRCODES: Readonly<Record<string, number>> = {
  SQLITE_ERROR: 1,
  SQLITE_BUSY: 5,
  SQLITE_BUSY_SNAPSHOT: 517,
  SQLITE_LOCKED: 6,
  SQLITE_READONLY: 8,
  SQLITE_IOERR: 10,
  SQLITE_CORRUPT: 11,
  SQLITE_FULL: 13,
  SQLITE_CANTOPEN: 14,
  SQLITE_CONSTRAINT: 19,
  SQLITE_NOTADB: 26,
};

const PRIMARY_SQLITE_ERROR_TYPES: Readonly<Record<number, string>> = {
  1: 'sqlite_error',
  5: 'sqlite_busy',
  6: 'sqlite_locked',
  8: 'sqlite_readonly',
  10: 'sqlite_ioerr',
  11: 'sqlite_corrupt',
  13: 'sqlite_full',
  14: 'sqlite_cantopen',
  19: 'sqlite_constraint',
  26: 'sqlite_notadb',
};

export function sqliteErrcode(error: unknown): number | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  const candidate = error as { code?: unknown; errcode?: unknown };
  if (candidate.code === 'ERR_SQLITE_ERROR' && typeof candidate.errcode === 'number') {
    return candidate.errcode;
  }
  if (typeof candidate.code === 'string') {
    return NAMED_SQLITE_ERRCODES[candidate.code];
  }
  return undefined;
}

export function classifySqliteError(error: unknown): SqliteErrorKind {
  if (error instanceof AggregateError) {
    return error.errors.some((inner) => classifySqliteError(inner) === 'corrupt')
      ? 'corrupt'
      : 'other';
  }
  const errcode = sqliteErrcode(error);
  if (errcode === undefined) return 'other';
  const primary = errcode & 0xff;
  if (primary === 5 || primary === 6) return 'busy';
  if (primary === 11 || primary === 26) return 'corrupt';
  if (primary === 8 || primary === 10 || primary === 13 || primary === 14) return 'io';
  if (primary === 1) return 'schema';
  return 'other';
}

export function isTransientSqliteOpenError(error: unknown): boolean {
  const errcode = sqliteErrcode(error);
  if (errcode === undefined) return false;
  const primary = errcode & 0xff;
  return primary === 10 || primary === 14;
}

export function sqliteErrorType(error: unknown): string | undefined {
  if (error instanceof AggregateError) {
    for (const inner of error.errors) {
      const classified = sqliteErrorType(inner);
      if (classified !== undefined) return classified;
    }
    return undefined;
  }
  const errcode = sqliteErrcode(error);
  if (errcode === undefined) return undefined;
  const primary = errcode & 0xff;
  return PRIMARY_SQLITE_ERROR_TYPES[primary] ?? `sqlite_errcode_${primary}`;
}
