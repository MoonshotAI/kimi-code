import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  target: null as { baseUrl: string; authorization?: string } | null,
}));

vi.mock('electron', () => ({ net: { fetch: mocks.fetch } }));
vi.mock('../../../src/main/server/region', () => ({
  serverRequestTarget: () => mocks.target,
}));

import { fetchConfiguredUpdateChannel, parseConfiguredUpdateChannel } from '../../../src/main/release/configuredChannel';

afterEach(() => {
  mocks.target = null;
  vi.clearAllMocks();
});

describe('parseConfiguredUpdateChannel', () => {
  it('reads update_channel from the config envelope and rejects unknown values', () => {
    expect(parseConfiguredUpdateChannel({ data: { update_channel: 'enterprise' } })).toBe('enterprise');
    expect(parseConfiguredUpdateChannel({ data: { update_channel: 'stable' } })).toBe('stable');
    expect(parseConfiguredUpdateChannel({ data: { update_channel: 'nightly' } })).toBeNull();
    expect(parseConfiguredUpdateChannel({ data: {} })).toBeNull();
    expect(parseConfiguredUpdateChannel(null)).toBeNull();
  });
});

describe('fetchConfiguredUpdateChannel', () => {
  it('requests /api/v1/config with the server authorization header', async () => {
    mocks.target = { baseUrl: 'http://127.0.0.1:58627', authorization: 'Bearer test-token' };
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { update_channel: 'enterprise' } }),
    });

    await expect(fetchConfiguredUpdateChannel()).resolves.toBe('enterprise');
    expect(mocks.fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:58627/api/v1/config',
      expect.objectContaining({
        headers: { Authorization: 'Bearer test-token' },
      }),
    );
  });

  it('returns null when the server is unavailable or responds with an error', async () => {
    await expect(fetchConfiguredUpdateChannel()).resolves.toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();

    mocks.target = { baseUrl: 'http://127.0.0.1:58627' };
    mocks.fetch.mockResolvedValue({ ok: false });
    await expect(fetchConfiguredUpdateChannel()).resolves.toBeNull();

    mocks.fetch.mockRejectedValue(new Error('connection refused'));
    await expect(fetchConfiguredUpdateChannel()).resolves.toBeNull();
  });
});
