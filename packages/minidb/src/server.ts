// src/server.ts
//
// A minimal RESP (REdis Serialization Protocol) TCP front-end for MiniDb, so
// existing Redis clients (redis-cli, ioredis, ...) can talk to it.

import net from 'node:net';
import type { Socket } from 'node:net';
import { pathToFileURL } from 'node:url';

import { MiniDb } from './index.js';
import { parseTtlMs } from './options.js';

const CRLF = '\r\n';
const NIL = `$-1${CRLF}`;

const reply = {
  ok: () => `+OK${CRLF}`,
  pong: () => `+PONG${CRLF}`,
  int: (n: number) => `:${n}${CRLF}`,
  err: (m: string) => `-ERR ${m}${CRLF}`,
  // Bulk replies carry raw bytes. Build a Buffer so non-ASCII / binary values
  // are written verbatim instead of being re-encoded as UTF-8 (which corrupted
  // them and desynced the protocol when `socket.write(string)` defaulted to
  // utf8).
  bulk: (v: unknown): Buffer => {
    if (v === undefined || v === null) return Buffer.from(NIL);
    const b = Buffer.isBuffer(v) ? v : Buffer.from(String(v as string));
    return Buffer.concat([Buffer.from(`$${b.length}${CRLF}`), b, Buffer.from(CRLF)]);
  },
  array: (items: unknown[]): Buffer => {
    const parts: Buffer[] = [Buffer.from(`*${items.length}${CRLF}`)];
    for (const it of items) parts.push(reply.bulk(it));
    return Buffer.concat(parts);
  },
};

export type ParsedCommand =
  | { readonly kind: 'command'; readonly args: Buffer[] }
  | { readonly kind: 'error'; readonly message: string };

export class RespParser {
  private buf: Buffer = Buffer.alloc(0);
  private readonly maxBuf: number;
  /** Payload bytes of a rejected oversized request still to be discarded. */
  private skipping = 0;

  constructor({ maxBuf = 64 * 1024 * 1024 }: { maxBuf?: number } = {}) {
    this.maxBuf = maxBuf;
  }

  *feed(chunk: Buffer): Generator<ParsedCommand> {
    // Discard the payload tail of a previously rejected oversized request
    // before parsing: its declared bulk length said exactly how much to skip,
    // so the pipelined commands behind it still arrive intact.
    if (this.skipping > 0) {
      const drop = Math.min(this.skipping, chunk.length);
      this.skipping -= drop;
      chunk = chunk.subarray(drop);
      if (chunk.length === 0) return;
    }
    this.buf = this.buf.length > 0 ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length > 0) {
      const parsed = this.tryParse();
      if (!parsed) break;
      yield parsed;
    }
    // Backstop for requests with no skippable length header (inline commands,
    // corrupt streams): buffered data parsing cannot consume must not grow
    // past the cap. Without the reset every later chunk would fail with the
    // same error and the giant buffer would be retained for the life of the
    // connection.
    if (this.buf.length > this.maxBuf) {
      this.buf = Buffer.alloc(0);
      yield { kind: 'error', message: `RESP request too large (>${this.maxBuf} bytes)` };
    }
  }

  private protocolError(message: string): never {
    this.buf = Buffer.alloc(0);
    throw new Error(message);
  }

  private tryParse(): ParsedCommand | null {
    if (this.buf[0] !== 0x2a /* '*' */) {
      const idx = this.buf.indexOf(CRLF);
      if (idx === -1) return null;
      const line = this.buf.subarray(0, idx).toString();
      this.buf = this.buf.subarray(idx + 2);
      return {
        kind: 'command',
        args: line
          .split(' ')
          .filter(Boolean)
          .map((s) => Buffer.from(s)),
      };
    }

    let pos = 1;
    let end = this.buf.indexOf(CRLF, pos);
    if (end === -1) return null;
    const argc = Number(this.buf.subarray(pos, end).toString());
    if (!Number.isSafeInteger(argc) || argc < 0) {
      this.protocolError('invalid RESP array length');
    }
    pos = end + 2;

    const args: Buffer[] = [];
    for (let i = 0; i < argc; i++) {
      if (pos >= this.buf.length || this.buf[pos] !== 0x24 /* '$' */) return null;
      pos++;
      end = this.buf.indexOf(CRLF, pos);
      if (end === -1) return null;
      const len = Number(this.buf.subarray(pos, end).toString());
      if (!Number.isSafeInteger(len) || len < 0) {
        this.protocolError('invalid RESP bulk length');
      }
      pos = end + 2;
      if (len > this.maxBuf) {
        // Reject from the declared length alone — buffer nothing. Skip the
        // payload (and its CRLF) so the next pipelined command still parses.
        const available = this.buf.length - pos;
        const needed = len + 2;
        if (available < needed) {
          this.skipping = needed - available;
          this.buf = Buffer.alloc(0);
        } else {
          this.buf = this.buf.subarray(pos + needed);
        }
        return {
          kind: 'error',
          message: `RESP request too large (bulk ${len} > ${this.maxBuf} bytes)`,
        };
      }
      if (this.buf.length - pos < len + 2) return null;
      args.push(this.buf.subarray(pos, pos + len));
      pos += len + 2;
    }
    this.buf = this.buf.subarray(pos);
    return { kind: 'command', args };
  }
}

async function handle(db: MiniDb<Buffer>, args: Buffer[]): Promise<string | Buffer | null> {
  const cmd = args[0]?.toString().toUpperCase();
  if (cmd === undefined) return reply.err('empty command');
  const S = (i: number): string | undefined =>
    args[i] === undefined ? undefined : args[i]!.toString();

  switch (cmd) {
    case 'PING':
      // Values travel as the raw argument bytes: decoding them as UTF-8 and
      // re-encoding on the way in rewrote every non-UTF-8 payload.
      return args[1] ? reply.bulk(args[1]) : reply.pong();
    case 'ECHO':
      return reply.bulk(args[1]);
    case 'GET': {
      const key = S(1);
      if (key === undefined) return reply.err("wrong number of arguments for 'get'");
      return reply.bulk(db.get(key) ?? null);
    }
    case 'SET': {
      const key = S(1);
      const val = args[2];
      if (key === undefined || val === undefined)
        return reply.err("wrong number of arguments for 'set'");
      let ttl: number | undefined;
      for (let i = 3; i < args.length; i++) {
        const opt = S(i)!.toUpperCase();
        if (opt === 'EX') ttl = Number(S(++i)) * 1000;
        else if (opt === 'PX') ttl = Number(S(++i));
        // Options this server does not implement must fail loudly, before the
        // write: ignoring NX/XX turned `SET lock owner NX EX 30` into an
        // unconditional overwrite that answered +OK, and ignoring KEEPTTL
        // cleared the TTL the caller asked to keep.
        else if (opt === 'NX' || opt === 'XX' || opt === 'GET' || opt === 'KEEPTTL')
          return reply.err(`unsupported option '${opt.toLowerCase()}' for 'set'`);
        else return reply.err('syntax error');
      }
      // `ttl ? … : {}` used to turn NaN/0 into "no expiry": `SET k v EX abc`
      // answered +OK and stored the key forever. Validate the same way the
      // programmatic API does so a bad EX/PX is an error, not a silent
      // no-op. `ttl` stays undefined when no option was given.
      if (ttl !== undefined) {
        parseTtlMs(ttl);
        // A zero TTL is not "no expiry" either: Redis answers with an error
        // rather than storing a key that can never expire.
        if (ttl <= 0) return reply.err("invalid expire time in 'set' command");
      }
      await db.set(key, val, ttl !== undefined ? { ttl } : {});
      return reply.ok();
    }
    case 'DEL': {
      if (args.length < 2) return reply.err("wrong number of arguments for 'del'");
      let n = 0;
      for (let i = 1; i < args.length; i++) if (await db.del(S(i)!)) n++;
      return reply.int(n);
    }
    case 'EXISTS': {
      if (args.length < 2) return reply.err("wrong number of arguments for 'exists'");
      let n = 0;
      for (let i = 1; i < args.length; i++) if (db.has(S(i)!)) n++;
      return reply.int(n);
    }
    case 'MGET': {
      const out: unknown[] = [];
      for (let i = 1; i < args.length; i++) {
        const v = db.get(S(i)!);
        out.push(v ?? null);
      }
      return reply.array(out);
    }
    case 'MSET': {
      // A trailing key without a value used to be dropped silently and still
      // answered +OK, so a truncated pipeline looked like a successful atomic
      // batch (Redis replies with a wrong-arity error instead).
      if (args.length === 1 || (args.length - 1) % 2 !== 0)
        return reply.err("wrong number of arguments for 'mset'");
      const entries: (readonly [string, Buffer])[] = [];
      for (let i = 1; i + 1 < args.length; i += 2) entries.push([S(i)!, args[i + 1]!]);
      await db.mset(entries); // atomic batch (single WAL frame), like Redis MSET
      return reply.ok();
    }
    case 'TTL': {
      const key = S(1);
      if (key === undefined) return reply.err("wrong number of arguments for 'ttl'");
      const t = db.ttl(key);
      // -1 (exists, no expiry) and -2 (missing) are sentinels, not seconds:
      // dividing them by 1000 collapsed both onto `:0`, so an expiring-now key
      // and a `nolimit` key were indistinguishable from "no such key".
      // The live branch rounds to the nearest second the way Redis does: a key
      // set with `PX 1000` already reads back 998 ms, and truncating that
      // answered `:0` for a key that had not expired yet.
      return reply.int(t < 0 ? t : Math.floor((t + 500) / 1000));
    }
    case 'DBSIZE':
      return reply.int(db.size);
    case 'COMPACT':
      await db.compact();
      return reply.ok();
    case 'INFO':
      return reply.bulk(
        `minidb_version:0.0.1${CRLF}keys:${db.size}${CRLF}compactions:${db.stats.compactions}${CRLF}`,
      );
    case 'QUIT':
      return null;
    default:
      return reply.err(`unknown command '${cmd}'`);
  }
}

export interface ServerOptions {
  dir: string;
  port?: number;
  host?: string;
  fsyncPolicy?: 'always' | 'everysec' | 'no';
}

export interface ServerHandle {
  server: net.Server;
  db: MiniDb<Buffer>;
  close: () => Promise<void>;
  port: number;
  host: string;
}

export async function startServer({
  dir,
  port = 6379,
  host = '127.0.0.1',
  fsyncPolicy = 'everysec',
}: ServerOptions): Promise<ServerHandle> {
  // Values are stored as raw bytes: the RESP wire format is binary-safe, and a
  // string codec would rewrite every non-UTF-8 payload on the way in.
  const db = (await MiniDb.open({ dir, valueCodec: 'buffer', fsyncPolicy })) as MiniDb<Buffer>;
  const connections = new Set<Socket>();
  const server = net.createServer((socket: Socket) => {
    connections.add(socket);
    socket.once('close', () => {
      connections.delete(socket);
    });
    const parser = new RespParser();
    // Serialize per-connection processing: a new chunk's commands are queued
    // behind the previous chunk's in-flight work, so replies always leave in
    // request order. Without this, a slow command in one packet (e.g. SET with
    // fsync 'always') let replies from the next packet overtake it, breaking
    // pipelined clients.
    let queue: Promise<void> = Promise.resolve();
    // A client that resets the connection while a large reply is being written
    // makes the next write fail with EPIPE/ECONNRESET. Without an 'error'
    // listener that event becomes an uncaught exception and takes the whole
    // process down, so swallow it: the connection is dead either way, and the
    // queued work below skips further writes to it.
    socket.on('error', () => {});
    // Never write to a destroyed socket: write-after-destroy would just
    // surface as another 'error' event on the dead connection.
    const send = (res: string | Buffer): void => {
      if (!socket.destroyed) socket.write(res);
    };
    socket.on('data', (chunk: Buffer) => {
      queue = queue.then(async () => {
        try {
          for (const parsed of parser.feed(chunk)) {
            if (socket.destroyed) return;
            let res: string | Buffer | null;
            if (parsed.kind === 'error') {
              res = reply.err(parsed.message);
            } else {
              try {
                // One failing command must not starve the replies of the
                // commands already parsed from the same chunk.
                res = await handle(db, parsed.args);
              } catch (error) {
                res = reply.err((error as Error).message);
              }
            }
            if (res === null) {
              socket.end();
              return;
            }
            send(res);
          }
        } catch (error) {
          send(reply.err((error as Error).message));
        }
      });
    });
  });

  // A listen failure (EADDRINUSE, EACCES, EADDRNOTAVAIL) arrives as an 'error'
  // event, not a throw: with no listener registered it is an uncaught exception
  // that takes the whole process down and strands the already-open database.
  // Reject the open instead, after releasing the database.
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening);
      void db.close().then(
        () => reject(error),
        () => reject(error),
      );
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      resolve();
    };
    server.on('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
  const actualPort = (server.address() as net.AddressInfo).port;

  const close = async (): Promise<void> => {
    process.off('SIGINT', onSigint);
    server.close();
    // `server.close()` only stops accepting NEW connections. An idle client
    // (redis-cli, a pooled driver) keeps its socket — and the process — alive
    // and keeps issuing commands against the database closed below.
    for (const socket of connections) socket.destroy();
    connections.clear();
    await db.close();
  };
  // Every startServer call adds a SIGINT listener that nothing ever removes, so
  // repeated opens leak listeners and one Ctrl-C runs them all. Drop it when the
  // server goes away, and never leave close()'s rejection unhandled.
  const onSigint = (): void => {
    void close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  process.on('SIGINT', onSigint);
  server.once('close', () => {
    process.off('SIGINT', onSigint);
  });
  return { server, db, close, port: actualPort, host };
}

// Run directly: bun src/server.ts --dir ./data --port 6379
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const arg = (name: string, def: string): string => {
    const i = argv.indexOf(`--${name}`);
    const v = i === -1 ? undefined : argv[i + 1];
    return v ?? def;
  };
  const dir = arg('dir', './data');
  const port = Number(arg('port', '6379'));
  const fsyncPolicy = arg('fsync', 'everysec') as 'always' | 'everysec' | 'no';
  const { host, port: p } = await startServer({ dir, port, fsyncPolicy });
  console.log(`minidb RESP server listening on ${host}:${p} (dir=${dir}, fsync=${fsyncPolicy})`);
}
