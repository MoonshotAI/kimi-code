import { z } from 'zod';

import { hostSnapshotSchema } from './events-zod';
import { limitUtf16Length } from './primitives';

export const hostWireObjectSchema = z
  .object({
    host: z.string().min(1).refine((value) => !value.startsWith('-'), 'host must not start with "-"'),
    name: limitUtf16Length(z.string().min(1), 64).optional(),
    enabled: z.boolean().optional(),
    identity_file: z.string().min(1).optional(),
    remote_bin: z.string().min(1).optional(),
  })
  .strict();
export type HostWireObject = z.input<typeof hostWireObjectSchema>;

export const hostIdBodySchema = z.object({ id: z.string() });

export const hostTestResultSchema = z.object({
  connected: z.boolean(),
  remote_version: z.string().optional(),
  connect_error: z.string().optional(),
  connect_failure: z.string().optional(),
});
export type HostTestResult = z.infer<typeof hostTestResultSchema>;

export const listHostsResponseSchema = z.object({ hosts: z.array(hostSnapshotSchema) });
export type ListHostsResponse = z.infer<typeof listHostsResponseSchema>;

export const sshConfigHostSchema = z.object({
  alias: z.string(),
  host_name: z.string().optional(),
  user: z.string().optional(),
  port: z.number().optional(),
});
export type SshConfigHost = z.infer<typeof sshConfigHostSchema>;

export const sshConfigHostsResponseSchema = z.object({
  config_path: z.string(),
  exists: z.boolean(),
  hosts: z.array(sshConfigHostSchema),
});
export type SshConfigHostsResponse = z.infer<typeof sshConfigHostsResponseSchema>;
