import { describe, expect, it } from 'vitest';

import { McpServerConfigSchema } from '#/mcpCore/config-schema';

describe('McpServerConfigSchema disabled alias', () => {
  it('maps boolean disabled to enabled when enabled is absent', () => {
    const disabled = McpServerConfigSchema.parse({ command: 'echo', disabled: true });
    expect(disabled.enabled).toBe(false);
    expect('disabled' in disabled).toBe(false);

    const enabled = McpServerConfigSchema.parse({ command: 'echo', disabled: false });
    expect(enabled.enabled).toBe(true);
    expect('disabled' in enabled).toBe(false);
  });

  it('rejects non-boolean disabled values', () => {
    expect(McpServerConfigSchema.safeParse({ command: 'echo', disabled: 'true' }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ command: 'echo', disabled: 1 }).success).toBe(false);
    expect(
      McpServerConfigSchema.safeParse({ command: 'echo', enabled: true, disabled: 'true' }).success,
    ).toBe(false);
  });
});
