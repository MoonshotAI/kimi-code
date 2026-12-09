import type { FastifyReply, FastifyRequest } from 'fastify';

import { errEnvelope } from '../envelope';
import type { IAuthTokenService } from '../services/auth/authTokenService';
import { MEDIA_PREVIEW_CHUNK_BYTES, type MediaPreviewGrants } from '../services/auth/mediaPreviewGrants';
import { parseRangeHeader, sendRangeNotSatisfiable } from '../lib/httpRange';
import type { CredentialValidator } from '../services/auth/credentials';
import {
  AUTH_RATE_LIMIT_CODE,
  AUTH_RATE_LIMIT_MSG,
  type AuthFailureLimiter,
} from './rateLimit';

const AUTH_ERROR_CODE = 40101;
const AUTH_ERROR_MSG = 'Unauthorized';
const REDACTED = '[redacted]';
const BEARER_PREFIX = 'Bearer ';
const mediaPreviewRequests = new WeakSet<FastifyRequest>();

export interface AuthHookOptions {
  readonly isBypassed?: (req: FastifyRequest) => boolean;
  readonly limiter?: Pick<AuthFailureLimiter, 'recordFailure' | 'isBanned'>;
  readonly validateCredential?: CredentialValidator;
  readonly mediaPreviewGrants?: MediaPreviewGrants;
}

function decodeRequestPath(rawUrl: string): string | null {
  const path = rawUrl.split('?', 1)[0] ?? rawUrl;
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

function defaultIsBypassed(req: FastifyRequest): boolean {
  if (req.method === 'OPTIONS') {
    return true;
  }
  const path = decodeRequestPath(req.url);
  if (path === null) {
    return false;
  }
  if (req.method === 'GET' && path === '/api/v1/healthz') {
    return true;
  }
  const isApi = path.startsWith('/api/');
  const isMeta = path === '/openapi.json' || path === '/asyncapi.json';
  return !isApi && !isMeta;
}

function extractBearer(header: string | undefined): string | null {
  if (header === undefined || !header.startsWith(BEARER_PREFIX)) {
    return null;
  }
  const token = header.slice(BEARER_PREFIX.length);
  return token.length === 0 ? null : token;
}

export function createAuthHook(
  authTokenService: IAuthTokenService,
  opts?: AuthHookOptions,
): (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | void> {
  const isBypassed = opts?.isBypassed ?? defaultIsBypassed;
  const validateCredential: CredentialValidator =
    opts?.validateCredential ?? ((candidate) => authTokenService.isValid(candidate));

  return async (req, reply) => {
    if (opts?.limiter?.isBanned(req.ip) === true) {
      return reply.code(429).send(errEnvelope(AUTH_RATE_LIMIT_CODE, AUTH_RATE_LIMIT_MSG, req.id));
    }

    const header = req.headers.authorization;
    const token = extractBearer(header);

    const bypassed = isBypassed(req);
    if (header !== undefined && !bypassed) {
      req.headers.authorization = REDACTED;
    }

    const mediaGrant = opts?.mediaPreviewGrants?.authorize(req.method, req.url);
    if (mediaGrant) {
      mediaPreviewRequests.add(req);
      if (req.method === 'GET' && mediaGrant.size !== undefined) {
        const header = req.headers.range;
        const range = parseRangeHeader(header, mediaGrant.size);
        if (header !== undefined && range === null) {
          return sendRangeNotSatisfiable(reply, mediaGrant.size);
        }
        const start = range?.start ?? 0;
        const end = Math.min(range?.end ?? MEDIA_PREVIEW_CHUNK_BYTES - 1, start + MEDIA_PREVIEW_CHUNK_BYTES - 1);
        req.headers.range = `bytes=${String(start)}-${String(end)}`;
      }
      return;
    }

    if (bypassed) return;

    if (token === null) {
      opts?.limiter?.recordFailure(req.ip);
      return reply.code(401).send(errEnvelope(AUTH_ERROR_CODE, AUTH_ERROR_MSG, req.id));
    }

    if (!(await validateCredential(token))) {
      opts?.limiter?.recordFailure(req.ip);
      return reply.code(401).send(errEnvelope(AUTH_ERROR_CODE, AUTH_ERROR_MSG, req.id));
    }
  };
}

export async function mediaPreviewHeaders(req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<unknown> {
  if (mediaPreviewRequests.has(req)) {
    reply.header('accept-ranges', 'bytes');
    reply.header('cache-control', 'no-store');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('content-security-policy', "sandbox; default-src 'none'");
  }
  return payload;
}
