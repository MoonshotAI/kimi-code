import { z } from 'zod';

/**
 * Accepts a record whose key is missing, for schemas that already accept `undefined`.
 * JSON leaves out `undefined`, so a stored record can lack the key although its type requires it.
 */
export const allowMissing = <T extends z.ZodType>(schema: T) => z.preprocess((value) => value, schema);
