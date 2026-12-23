import { describe, expect, it, vi } from 'vitest';

import { BUSINESS_MEMBERSHIP_REVOKED_MESSAGE } from '../src/business-membership';
import {
  activeBusinessWorkspaceName,
  buildManagedAccountProfile,
  fetchManagedAccountProfile,
  fetchManagedWorkspaces,
  kimiCodeWorkspacesUrl,
  parseManagedWorkspacesPayload,
} from '../src/managed-workspaces';

describe('kimiCodeWorkspacesUrl', () => {
  it('appends /workspaces without adding an extra /v1 segment', () => {
    vi.stubEnv('KIMI_CODE_BASE_URL', 'https://coding.example.com/coding/v1/');
    expect(kimiCodeWorkspacesUrl()).toBe('https://coding.example.com/coding/v1/workspaces');
  });
});

describe('parseManagedWorkspacesPayload', () => {
  it('parses personal and duplicate-named business workspaces keyed by business.id', () => {
    const parsed = parseManagedWorkspacesPayload({
      workspaces: [
        {
          type: 'personal',
          roles: ['ROLE_OWNER'],
          user: { nickname: 'Alice' },
        },
        {
          type: 'business',
          business: { id: 'biz-1', name: 'Acme Corp', status: 'STATUS_ACTIVE' },
          roles: ['ROLE_OWNER'],
          current: true,
          user: { nickname: 'Alice' },
        },
        {
          type: 'business',
          business: { id: 'biz-2', name: 'Acme Corp', status: 'STATUS_DISABLED' },
          roles: ['ROLE_MEMBER'],
          user: { nickname: 'Alice' },
        },
      ],
    });

    expect(parsed).toEqual([
      {
        kind: 'personal',
        key: 'personal',
        target: { kind: 'personal' },
        name: 'Alice',
        kindLabel: 'Personal workspace',
        current: false,
        disabled: false,
        switchable: true,
        roles: ['ROLE_OWNER'],
      },
      {
        kind: 'business',
        key: 'business:biz-1',
        target: { kind: 'business', businessId: 'biz-1' },
        businessId: 'biz-1',
        name: 'Acme Corp',
        status: 'STATUS_ACTIVE',
        kindLabel: 'Business workspace',
        current: true,
        disabled: false,
        switchable: true,
        nickname: 'Alice',
        roles: ['ROLE_OWNER'],
      },
      {
        kind: 'business',
        key: 'business:biz-2',
        target: { kind: 'business', businessId: 'biz-2' },
        businessId: 'biz-2',
        name: 'Acme Corp',
        status: 'STATUS_DISABLED',
        kindLabel: 'Business workspace',
        current: false,
        disabled: true,
        switchable: false,
        nickname: 'Alice',
        roles: ['ROLE_MEMBER'],
      },
    ]);
  });

  it('supports SSO users with only business workspaces and no personal entry', () => {
    const parsed = parseManagedWorkspacesPayload({
      workspaces: [
        {
          type: 'business',
          business: { id: 'sso-biz', name: 'Enterprise SSO', status: 'STATUS_ACTIVE' },
          current: true,
        },
      ],
    });
    expect(parsed).toHaveLength(1);
    expect(parsed?.[0]).toMatchObject({
      kind: 'business',
      businessId: 'sso-biz',
      current: true,
    });
  });

  it('accepts empty and whitespace-only business names while rejecting non-string names', () => {
    const parsed = parseManagedWorkspacesPayload({
      workspaces: [
        { type: 'personal', current: false, user: { nickname: 'Alice' } },
        {
          type: 'business',
          business: { id: 'biz-empty', name: '', status: 'STATUS_ACTIVE' },
          current: true,
        },
        {
          type: 'business',
          business: { id: 'biz-blank', name: '   ', status: 'STATUS_ACTIVE' },
        },
        {
          type: 'business',
          business: { id: 'biz-named', name: '  Acme Corp  ', status: 'STATUS_ACTIVE' },
        },
      ],
    });

    expect(parsed?.map((entry) => [entry.key, entry.name])).toEqual([
      ['personal', 'Alice'],
      ['business:biz-empty', ''],
      ['business:biz-blank', ''],
      ['business:biz-named', 'Acme Corp'],
    ]);

    for (const badName of [undefined, null, 42, {}, []]) {
      expect(
        parseManagedWorkspacesPayload({
          workspaces: [
            {
              type: 'business',
              business: { id: 'biz-bad', name: badName, status: 'STATUS_ACTIVE' },
            },
          ],
        }),
      ).toBeNull();
    }
  });

  it('rejects malformed payloads with multiple current entries or duplicate business IDs', () => {
    expect(
      parseManagedWorkspacesPayload({
        workspaces: [
          { type: 'personal', current: true },
          {
            type: 'business',
            business: { id: 'biz-1', name: 'Acme', status: 'STATUS_ACTIVE' },
            current: true,
          },
        ],
      }),
    ).toBeNull();

    expect(
      parseManagedWorkspacesPayload({
        workspaces: [
          { type: 'business', business: { id: 'dup', name: 'A', status: 'STATUS_ACTIVE' } },
          { type: 'business', business: { id: 'dup', name: 'B', status: 'STATUS_ACTIVE' } },
        ],
      }),
    ).toBeNull();
  });
});

describe('buildManagedAccountProfile', () => {
  it('omits statusWorkspaceLine and planLabel for pure personal users', () => {
    const workspaces = parseManagedWorkspacesPayload({
      workspaces: [{ type: 'personal', current: true, user: { nickname: 'Bob' } }],
    })!;
    const profile = buildManagedAccountProfile(
      {
        user_id: 'u-bob',
        nickname: 'Bob',
        user_level_name: 'Go',
      },
      workspaces,
    );
    expect(profile).toMatchObject({
      userId: 'u-bob',
      nickname: 'Bob',
      userLevelName: 'Go',
      hasBusinessWorkspace: false,
      activeWorkspaceName: 'Personal workspace',
    });
    expect(profile?.statusWorkspaceLine).toBeUndefined();
    expect(profile?.planLabel).toBeUndefined();
  });

  it('formats nickname, workspaceName, and planLabel for enterprise users in business and personal modes', () => {
    const inBusiness = parseManagedWorkspacesPayload({
      workspaces: [
        { type: 'personal', user: { nickname: 'Alice' } },
        {
          type: 'business',
          business: { id: 'biz-1', name: 'Acme Org', status: 'STATUS_ACTIVE' },
          current: true,
        },
      ],
    })!;
    expect(
      buildManagedAccountProfile(
        {
          user_id: 'u-1',
          nickname: 'Alice',
          user_level_name: 'Premium',
          workspace_name: 'Acme Org',
        },
        inBusiness,
      ),
    ).toMatchObject({
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Org',
      statusWorkspaceLine: 'Alice · Acme Org',
      planLabel: 'Premium',
    });

    const inPersonal = parseManagedWorkspacesPayload({
      workspaces: [
        { type: 'personal', current: true, user: { nickname: 'Alice' } },
        {
          type: 'business',
          business: { id: 'biz-1', name: 'Acme Org', status: 'STATUS_ACTIVE' },
        },
      ],
    })!;
    expect(
      buildManagedAccountProfile(
        {
          user_id: 'u-1',
          nickname: 'Alice',
          user_level_name: 'Go',
        },
        inPersonal,
      ),
    ).toMatchObject({
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Personal workspace',
      statusWorkspaceLine: 'Alice · Personal workspace',
      planLabel: 'Go',
    });
  });
  it.each(['', '   '])(
    'falls back to "Not set" in profile display fields for an unnamed active business workspace (%j)',
    (name) => {
      const workspaces = parseManagedWorkspacesPayload({
        workspaces: [
          { type: 'personal', user: { nickname: 'Alice' } },
          {
            type: 'business',
            business: { id: 'biz-1', name, status: 'STATUS_ACTIVE' },
            current: true,
          },
        ],
      })!;
      const profile = buildManagedAccountProfile(
        {
          user_id: 'u-1',
          nickname: 'Alice',
          user_level_name: 'Premium',
          workspace_name: '',
        },
        workspaces,
      );
      expect(profile).toMatchObject({
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Not set',
        statusWorkspaceLine: 'Alice · Not set',
      });
      expect(profile?.workspaceName).toBeUndefined();
      expect(activeBusinessWorkspaceName(profile!)).toBeUndefined();
    },
  );
});

describe('fetchManagedWorkspaces and fetchManagedAccountProfile', () => {
  it('fetches workspaces and account profile when a business workspace has an empty name', async () => {
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const payload = url.endsWith('/workspaces')
        ? {
            workspaces: [
              { type: 'personal', user: { nickname: 'Alice' } },
              {
                type: 'business',
                business: { id: 'biz-1', name: '', status: 'STATUS_ACTIVE' },
                current: true,
              },
            ],
          }
        : { user_id: 'u-1', nickname: 'Alice', user_level_name: 'Premium', workspace_name: '' };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    await expect(
      fetchManagedWorkspaces('https://api.example/workspaces', 'tok', { fetchImpl }),
    ).resolves.toMatchObject({
      kind: 'ok',
      workspaces: [
        { kind: 'personal', name: 'Alice' },
        { kind: 'business', businessId: 'biz-1', name: '', current: true },
      ],
    });

    await expect(
      fetchManagedAccountProfile({
        userInfoUrl: 'https://api.example/me',
        workspacesUrl: 'https://api.example/workspaces',
        accessToken: 'tok',
        fetchImpl,
      }),
    ).resolves.toMatchObject({
      kind: 'ok',
      profile: {
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Not set',
        statusWorkspaceLine: 'Alice · Not set',
      },
    });
  });

  it('surfaces REASON_BUSINESS_MEMBER_REMOVED with the normative message and errorCode', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 'REASON_BUSINESS_MEMBER_REMOVED',
            message: 'server raw text',
            type: 'invalid_authentication_error',
          },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    await expect(
      fetchManagedWorkspaces('https://api.example/workspaces', 'tok', { fetchImpl }),
    ).resolves.toEqual({
      kind: 'error',
      status: 401,
      errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
      message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
    });

    await expect(
      fetchManagedAccountProfile({
        userInfoUrl: 'https://api.example/me',
        workspacesUrl: 'https://api.example/workspaces',
        accessToken: 'tok',
        fetchImpl,
      }),
    ).resolves.toEqual({
      kind: 'error',
      status: 401,
      errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
      message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
    });
  });
});

describe('activeBusinessWorkspaceName', () => {
  it('returns trimmed workspaceName or current business entry name when a business workspace is current', () => {
    const workspaces = parseManagedWorkspacesPayload({
      workspaces: [
        { type: 'personal', user: { nickname: 'Alice' } },
        {
          type: 'business',
          business: { id: 'biz-1', name: '  Acme Org  ', status: 'STATUS_ACTIVE' },
          current: true,
        },
      ],
    })!;
    expect(
      activeBusinessWorkspaceName({
        userId: 'u-1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaceName: '  Acme Prime  ',
        workspaces,
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Acme Prime',
      }),
    ).toBe('Acme Prime');

    expect(
      activeBusinessWorkspaceName({
        userId: 'u-1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaceName: '   ',
        workspaces,
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Acme Org',
      }),
    ).toBe('Acme Org');
  });

  it('returns undefined when the current entry is personal even if workspaceName is set', () => {
    const workspaces = parseManagedWorkspacesPayload({
      workspaces: [
        { type: 'personal', current: true, user: { nickname: 'Alice' } },
        {
          type: 'business',
          business: { id: 'biz-1', name: 'Acme Org', status: 'STATUS_ACTIVE' },
        },
      ],
    })!;
    expect(
      activeBusinessWorkspaceName({
        userId: 'u-1',
        nickname: 'Alice',
        userLevelName: 'Go',
        workspaceName: 'Acme Org',
        workspaces,
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Personal workspace',
      }),
    ).toBeUndefined();
  });

  it('falls back to trimmed profile.workspaceName when no current workspace entry is marked', () => {
    expect(
      activeBusinessWorkspaceName({
        userId: 'u-1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaceName: '  Beta Studio  ',
        workspaces: [],
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Beta Studio',
      }),
    ).toBe('Beta Studio');

    expect(
      activeBusinessWorkspaceName({
        userId: 'u-1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaceName: '   ',
        workspaces: [],
        hasBusinessWorkspace: false,
        activeWorkspaceName: 'Personal workspace',
      }),
    ).toBeUndefined();
  });
});

describe('answers the account service should not give', () => {
  const me = {
    user_id: 'u-1',
    nickname: 'Ada',
    status: 'USER_STATUS_NORMAL',
    region: 'REGION_CN',
    user_level: 1,
    user_level_name: 'Free',
    domain: 1,
    domain_name: 'DOMAIN_EXAMPLE',
  };
  const reply = (byPath: Record<string, unknown>) =>
    vi.fn<typeof fetch>(async (input) => Response.json(byPath[new URL(input instanceof Request ? input.url : input).pathname]));
  const urls = { userInfoUrl: 'https://api.example.test/me', workspacesUrl: 'https://api.example.test/workspaces' };

  it.each([
    { label: 'no list', workspaces: { items: [] } },
    { label: 'an unknown kind of workspace', workspaces: { workspaces: [{ type: 'team', business: 'Acme' }] } },
  ])('reports workspaces it cannot read when the answer has $label', async ({ workspaces }) => {
    const error = { kind: 'error', message: 'Failed to fetch workspaces: malformed response.' };
    const fetchImpl = reply({ '/me': me, '/workspaces': workspaces });

    await expect(fetchManagedWorkspaces(urls.workspacesUrl, 'tok', { fetchImpl })).resolves.toEqual(error);
    await expect(fetchManagedAccountProfile({ ...urls, accessToken: 'tok', fetchImpl })).resolves.toEqual(error);
  });

  it('reports a profile it cannot read', async () => {
    const fetchImpl = reply({ '/me': 'ok', '/workspaces': { workspaces: [] } });

    await expect(fetchManagedAccountProfile({ ...urls, accessToken: 'tok', fetchImpl })).resolves.toEqual({
      kind: 'error',
      message: 'Failed to fetch profile: malformed response.',
    });
  });

  it.each([
    { workspaceName: 'Acme', shown: 'Acme' },
    { workspaceName: undefined, shown: 'Personal workspace' },
  ])('names the active workspace $shown when no listed workspace is marked current', ({ workspaceName, shown }) => {
    expect(buildManagedAccountProfile({ ...me, workspace_name: workspaceName }, [])).toMatchObject({
      activeWorkspaceName: shown,
      hasBusinessWorkspace: false,
    });
  });
});
