import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { ErrorCode } from '../protocol/error-codes';
import { MEDIA_PREVIEW_TOKEN_QUERY, type MediaPreviewGrants } from '../services/auth/mediaPreviewGrants';

const targetSchema = z.object({ target: z.string().min(1).max(8192) }).strict();
const tokenSchema = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }).strict();

export function registerMediaPreviewGrantRoutes(app: FastifyInstance, grants: MediaPreviewGrants): void {
  app.post('/api/v1/media-preview-grants', { schema: { hide: true } }, async (req, reply) => {
    const parsed = targetSchema.safeParse(req.body);
    const grant = parsed.success ? grants.create(parsed.data.target) : null;
    if (grant === null) {
      return reply.code(400).send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'Invalid media target or too many open previews', req.id));
    }
    const url = new URL(grant.target, 'http://media-preview.invalid');
    url.searchParams.set(MEDIA_PREVIEW_TOKEN_QUERY, grant.token);
    const target = `${url.pathname}${url.search}`;
    try {
      const result = await app.inject({ method: 'HEAD', url: target, headers: { host: req.host } });
      const size = Number(result.headers['content-length']);
      if (result.statusCode !== 200 || !Number.isSafeInteger(size) || size < 0) {
        grants.revoke(grant.token);
        return await reply.code(result.statusCode >= 400 ? result.statusCode : 400).send(errEnvelope(ErrorCode.FS_PATH_NOT_FOUND, 'Media file is unavailable', req.id));
      }
      const mime = (result.headers['content-type'] ?? '').split(';')[0]!;
      if (!mime.startsWith('audio/') && !mime.startsWith('video/')) {
        grants.revoke(grant.token);
        return await reply.code(400).send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'Expected an audio or video file', req.id));
      }
      grants.setSize(grant.token, size);
      return await reply.header('cache-control', 'no-store').send(okEnvelope({
        token: grant.token,
        target: target.slice('/api/v1'.length),
        mime,
        size,
      }, req.id));
    } catch (error) {
      grants.revoke(grant.token);
      throw error;
    }
  });

  app.post<{ Params: { action: string } }>('/api/v1/media-preview-grants/:action', { schema: { hide: true } }, async (req, reply) => {
    const parsed = tokenSchema.safeParse(req.body);
    if (!parsed.success || !['renew', 'revoke'].includes(req.params.action)) {
      return reply.code(400).send(errEnvelope(ErrorCode.VALIDATION_FAILED, 'Invalid media grant action', req.id));
    }
    if (req.params.action === 'revoke') grants.revoke(parsed.data.token);
    else if (!grants.renew(parsed.data.token)) {
      return reply.code(410).send(errEnvelope(ErrorCode.FILE_NOT_FOUND, 'Media preview expired; reopen the file', req.id));
    }
    return reply.header('cache-control', 'no-store').send(okEnvelope({ ok: true }, req.id));
  });
}
