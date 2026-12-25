import { z } from 'zod';

export const SECONDARY_MODEL_CLIENT_CONFIG_NAME = 'secondary_model';

const RESERVED_INHERIT_ALIAS = 'inherit';

const cloudEntryObjectSchema = z.object({
  description: z.string().optional(),
  effort: z.string().optional(),
});

export type CloudSecondaryModelEntry = z.infer<typeof cloudEntryObjectSchema> | string;

const cloudEntrySchema = z.union([z.string(), cloudEntryObjectSchema]);

export const cloudSecondaryModelConfigSchema = z
  .object({
    version: z.number().int().min(0),
    models: z.record(z.string(), z.unknown()),
    follow_main: z.boolean().optional().catch(undefined),
    rule: z.string().optional().catch(undefined),
  })
  .transform((raw) => {
    const models: Record<string, CloudSecondaryModelEntry> = {};
    for (const [name, entry] of Object.entries(raw.models)) {
      const trimmed = name.trim();
      if (trimmed.length === 0 || trimmed === RESERVED_INHERIT_ALIAS) continue;
      const parsed = cloudEntrySchema.safeParse(entry);
      if (parsed.success) models[trimmed] = parsed.data;
    }
    const rule = raw.rule?.trim();
    return {
      version: raw.version,
      models,
      ...(raw.follow_main === true ? { follow_main: true } : {}),
      ...(rule !== undefined && rule.length > 0 ? { rule } : {}),
    };
  });

export type CloudSecondaryModelConfig = z.infer<typeof cloudSecondaryModelConfigSchema>;
