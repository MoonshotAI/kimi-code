import { z } from 'zod';

import { fileContentSchema, imageContentSchema, textContentSchema, videoContentSchema } from './message';
import { repeatedParam } from './rest-session';
import { skillDescriptorSchema } from './skill';

export const listSkillsResponseSchema = z.object({
  skills: z.array(skillDescriptorSchema),
});
export type ListSkillsResponse = z.infer<typeof listSkillsResponseSchema>;

export const activateSkillAttachmentSchema = z.discriminatedUnion('type', [
  textContentSchema,
  imageContentSchema,
  videoContentSchema,
  fileContentSchema,
]);
export type ActivateSkillAttachment = z.infer<typeof activateSkillAttachmentSchema>;

export const activateSkillRequestSchema = z.object({
  path: z.string().optional(),
  args: z.string().optional(),
  agent_id: z
    .string()
    .min(1)
    .optional()
    .describe('The project thread that gets the skill; the main agent when absent. A working thread takes it after its turn.'),
  prompt_id: z.string().min(1).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  attachments: z.array(activateSkillAttachmentSchema).optional(),
});
export type ActivateSkillRequest = z.infer<typeof activateSkillRequestSchema>;

export const activateSkillResultSchema = z.object({
  activated: z.literal(true),
  skill_name: z.string().min(1),
  held: z.literal(true).optional(),
  prompt_id: z.string().min(1).optional(),
});
export type ActivateSkillResult = z.infer<typeof activateSkillResultSchema>;

export const skillEntrySourceSchema = z.enum(['custom', 'plugin', 'builtin']);
export const skillEntryScopeSchema = z.enum(['global', 'project']);

export const skillOverrideSchema = z.object({
  source: skillEntrySourceSchema,
  scope: skillEntryScopeSchema.optional(),
  project_id: z.string().optional(),
  plugin: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type SkillOverrideWire = z.infer<typeof skillOverrideSchema>;

export const skillEntrySchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  source: skillEntrySourceSchema,
  scope: skillEntryScopeSchema,
  path: z.string().optional(),
  project_id: z.string().optional(),
  project_dir: z.string().optional(),
  plugin: z.object({ id: z.string(), name: z.string() }).optional(),
  enabled: z.boolean(),
  toggleable: z.boolean(),
  type: z.string().optional(),
  overridden_by: skillOverrideSchema.optional(),
});
export type SkillEntryWire = z.infer<typeof skillEntrySchema>;

export const listSkillEntriesQuerySchema = z.object({
  source: repeatedParam(skillEntrySourceSchema),
  scope: repeatedParam(skillEntryScopeSchema),
  project_id: z.string().min(1).optional(),
});
export type ListSkillEntriesQuery = z.infer<typeof listSkillEntriesQuerySchema>;

export const listSkillEntriesResponseSchema = z.object({
  skills: z.array(skillEntrySchema),
});
export type ListSkillEntriesResponse = z.infer<typeof listSkillEntriesResponseSchema>;

export const setSkillEnabledRequestSchema = z.object({
  path: z.string().min(1),
  enabled: z.boolean(),
});
export type SetSkillEnabledRequest = z.infer<typeof setSkillEnabledRequestSchema>;

export const deleteSkillRequestSchema = z.object({
  path: z.string().min(1),
});
export type DeleteSkillRequest = z.infer<typeof deleteSkillRequestSchema>;

export const listSkillFilesQuerySchema = z.object({
  path: z.string().min(1).optional(),
  builtin: z.string().min(1).optional(),
});
export type ListSkillFilesQuery = z.infer<typeof listSkillFilesQuerySchema>;

export const skillFileEntrySchema = z.object({
  path: z.string().min(1),
  kind: z.enum(['file', 'directory']),
});
export type SkillFileEntryWire = z.infer<typeof skillFileEntrySchema>;

export const listSkillFilesResponseSchema = z.object({
  files: z.array(skillFileEntrySchema),
});
export type ListSkillFilesResponse = z.infer<typeof listSkillFilesResponseSchema>;

export const readSkillFileQuerySchema = z.object({
  path: z.string().min(1).optional(),
  builtin: z.string().min(1).optional(),
  file: z.string().min(1),
});
export type ReadSkillFileQuery = z.infer<typeof readSkillFileQuerySchema>;

export const skillFileContentSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
  encoding: z.enum(['utf-8', 'base64']),
  is_binary: z.boolean(),
  size: z.number().int().nonnegative(),
});
export type SkillFileContentWire = z.infer<typeof skillFileContentSchema>;
