import { z } from 'zod';

export const BrowserModeSchema = z.enum(['enabled', 'agent_only', 'disabled']);
export type BrowserMode = z.infer<typeof BrowserModeSchema>;

export const CloudBrowserPolicySchema = z.object({
  mode: BrowserModeSchema.optional(),
  reason: z.string().max(500).optional(),
});
export type CloudBrowserPolicy = z.infer<typeof CloudBrowserPolicySchema>;

export function strictestBrowserMode(
  ...modes: readonly (BrowserMode | undefined)[]
): BrowserMode {
  if (modes.includes('disabled')) return 'disabled';
  if (modes.includes('agent_only')) return 'agent_only';
  return 'enabled';
}
