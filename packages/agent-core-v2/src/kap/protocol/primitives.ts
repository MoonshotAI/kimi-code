import { z } from 'zod';

/**
 * Accepts a payload whose key is missing, for schemas that already accept `undefined`.
 * JSON leaves out `undefined`, so a peer can omit the key although the contract lists it as required.
 */
export const allowMissing = <T extends z.ZodType>(schema: T) => z.preprocess((value) => value, schema);

/**
 * Trimmed, non-empty text that is forwarded to a Kimi service, limited in UTF-16 units like the clients' inputs.
 * `.max()` alone counts an emoji as one character, so it would forward text longer than the clients allow.
 */
export const forwardedTextSchema = (max: number) =>
  z.string().trim().min(1).max(max, { abort: true }).check((ctx) => {
    if (ctx.value.length <= max) return;
    ctx.issues.push({ code: 'too_big', origin: 'string', maximum: max, inclusive: true, input: ctx.value });
  });

const ISO_8601_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

export const isoDateTimeSchema = z
  .string()
  .refine((value) => ISO_8601_REGEX.test(value), {
    error: 'must be an ISO 8601 datetime string',
  })
  .transform((value, ctx) => {
    const ms = Date.parse(value);
    if (Number.isNaN(ms)) {
      ctx.addIssue({
        code: 'custom',
        message: 'invalid ISO 8601 datetime',
      });
      return z.NEVER;
    }
    return new Date(ms).toISOString();
  });

export const CLIENT_KINDS = ['desktop', 'desktop/rc', 'cli', 'cli/web', 'cli/rc', 'vscode', 'acp'] as const;
export const VISIBILITY_CLIENT_KINDS = ['desktop', 'cli', 'vscode', 'acp'] as const;
export const IMPORTABLE_CLIENT_KINDS = ['cli'] as const;

export const clientKindSchema = z.enum(CLIENT_KINDS);
export type ClientKind = z.infer<typeof clientKindSchema>;

export const visibilityClientKindSchema = z.enum(VISIBILITY_CLIENT_KINDS);
export type VisibilityClientKind = z.infer<typeof visibilityClientKindSchema>;

export const importableClientKindSchema = z.enum(IMPORTABLE_CLIENT_KINDS);
export type ImportableClientKind = z.infer<typeof importableClientKindSchema>;

export const PROVIDER_ID_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}\-_ ]*$/u;

export const FILE_ID_REGEX = /^f_[A-Za-z0-9][A-Za-z0-9_-]*$/;

export const hostIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'host id must be 1-64 letters, digits, ".", "_" or "-"');
