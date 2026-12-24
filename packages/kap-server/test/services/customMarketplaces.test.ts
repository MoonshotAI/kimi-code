import { startKimiServices } from '@moonshot-ai/testkit/services';
import { describe, expect, it } from 'vitest';

import {
  loadCustomMarketplaces,
  normalizeCustomMarketplaceEntry,
} from '../../src/services/plugins/customMarketplaces';

const MARKETPLACE_URL = 'https://plugins.example.com/marketplace.json';
const SUBDIR_MARKETPLACE_URL = 'https://catalog.example.com/plugins/marketplace.json';

describe('normalizeCustomMarketplaceEntry', () => {
  it('passes through HTTP(S) homepage and share URLs from either key spelling', () => {
    expect(
      normalizeCustomMarketplaceEntry(
        {
          id: 'demo-board',
          zipUrl: './packages/demo-board-1.0.0.zip',
          homepage: 'https://plugins.example.com/demo-board',
          shareUrl: 'https://plugins.example.com/?install=demo-board',
        },
        MARKETPLACE_URL,
      ),
    ).toMatchObject({
      id: 'demo-board',
      homepage: 'https://plugins.example.com/demo-board',
      share_url: 'https://plugins.example.com/?install=demo-board',
      install_source: 'https://plugins.example.com/packages/demo-board-1.0.0.zip',
    });

    expect(
      normalizeCustomMarketplaceEntry(
        {
          id: 'demo-notes',
          source: 'https://plugins.example.com/demo-notes.zip',
          homepage: 'http://plugins.example.com/demo-notes',
          share_url: 'http://plugins.example.com/?install=demo-notes',
        },
        MARKETPLACE_URL,
      ),
    ).toMatchObject({
      homepage: 'http://plugins.example.com/demo-notes',
      share_url: 'http://plugins.example.com/?install=demo-notes',
    });
  });

  it.each([
    ['javascript URL', 'javascript:alert(1)'],
    ['file URL', 'file:///tmp/evil.html'],
    ['data URL', 'data:text/html,<script>alert(1)</script>'],
    ['embedded credentials', 'https://user:secret@plugins.example.com/?install=demo-board'],
    ['embedded username', 'https://user@plugins.example.com/?install=demo-board'],
    ['relative path', './demo-board'],
    ['custom scheme', 'kimi-code://plugin-install?id=demo-board'],
  ])('drops a %s homepage and share URL', (_label, unsafe) => {
    const entry = normalizeCustomMarketplaceEntry(
      {
        id: 'demo-board',
        source: 'https://plugins.example.com/demo-board.zip',
        homepage: unsafe,
        shareUrl: unsafe,
      },
      MARKETPLACE_URL,
    );
    expect(entry).toBeDefined();
    expect(entry).not.toHaveProperty('homepage');
    expect(entry).not.toHaveProperty('share_url');
  });

  it('uses id as unique identifier and resolves displayName ?? name ?? id including locale.<tag>.name', () => {
    const entry = {
      id: 'kimi-code-sprint-board',
      name: 'Sprint Board（冲刺看板）',
      description: 'Minimalist sprint board',
      version: '1.2.0',
      source: './releases/kimi-code-sprint-board-1.2.0.zip',
      locale: {
        'zh-CN': {
          name: '冲刺看板',
          description: '极简冲刺看板',
        },
      },
    };

    const en = normalizeCustomMarketplaceEntry(entry, SUBDIR_MARKETPLACE_URL, 'en-US');
    expect(en).toEqual({
      id: 'kimi-code-sprint-board',
      display_name: 'Sprint Board（冲刺看板）',
      short_description: 'Minimalist sprint board',
      long_description: 'Minimalist sprint board',
      version: '1.2.0',
      install_source: 'https://catalog.example.com/plugins/releases/kimi-code-sprint-board-1.2.0.zip',
    });

    const zh = normalizeCustomMarketplaceEntry(entry, SUBDIR_MARKETPLACE_URL, 'zh-CN');
    expect(zh).toEqual({
      id: 'kimi-code-sprint-board',
      display_name: '冲刺看板',
      short_description: '极简冲刺看板',
      long_description: '极简冲刺看板',
      version: '1.2.0',
      install_source: 'https://catalog.example.com/plugins/releases/kimi-code-sprint-board-1.2.0.zip',
    });
  });

  it('prefers explicit displayName over name and falls back to id when both are omitted', () => {
    const withDisplayName = normalizeCustomMarketplaceEntry(
      {
        id: 'kimi-code-sprint-board',
        name: 'Sprint Board',
        displayName: 'Sprint Board Enterprise',
        source: 'https://releases.example.com/sprint-board.zip',
        locale: {
          'zh-CN': {
            name: '看板简称',
            displayName: '冲刺看板企业版',
          },
        },
      },
      SUBDIR_MARKETPLACE_URL,
      'zh-CN',
    );
    expect(withDisplayName?.id).toBe('kimi-code-sprint-board');
    expect(withDisplayName?.display_name).toBe('冲刺看板企业版');

    const idOnly = normalizeCustomMarketplaceEntry(
      {
        id: 'kimi-code-id-only',
        source: 'https://releases.example.com/id-only.zip',
      },
      SUBDIR_MARKETPLACE_URL,
    );
    expect(idOnly?.id).toBe('kimi-code-id-only');
    expect(idOnly?.display_name).toBe('kimi-code-id-only');
  });

  it('keeps legacy name-only and name+displayName entries backward-compatible in loadCustomMarketplaces', async () => {
    const catalog = await startKimiServices();
    catalog.pluginMarketplace({
      plugins: [
        {
          id: 'kimi-code-sprint-board',
          name: 'Sprint Board',
          source: './sprint-board.zip',
          homepage: 'https://plugins.example.com/sprint-board',
          shareUrl: 'https://plugins.example.com/?install=kimi-code-sprint-board',
          locale: { 'zh-CN': { name: '冲刺看板' } },
        },
        {
          name: 'legacy-plugin',
          displayName: 'Legacy',
          source: 'https://releases.example.com/legacy-plugin.zip',
        },
        {
          name: 'legacy-only',
          source: 'git@git.example.com:acme/legacy-only.git#main',
        },
      ],
    });

    try {
      const url = `${catalog.baseUrl}/plugins/marketplace`;
      const loaded = await loadCustomMarketplaces(
        [{ id: 'acme-team', pluginId: 'kimi-code-team-catalog', title: 'Acme Team', url }],
        'zh-CN',
      );
      expect(loaded).toEqual([
        {
          id: 'acme-team',
          plugin_id: 'kimi-code-team-catalog',
          title: 'Acme Team',
          url,
          entries: [
            {
              id: 'kimi-code-sprint-board',
              display_name: '冲刺看板',
              homepage: 'https://plugins.example.com/sprint-board',
              share_url: 'https://plugins.example.com/?install=kimi-code-sprint-board',
              install_source: `${catalog.baseUrl}/plugins/sprint-board.zip`,
            },
            {
              id: 'legacy-plugin',
              display_name: 'Legacy',
              install_source: 'https://releases.example.com/legacy-plugin.zip',
            },
            {
              id: 'legacy-only',
              display_name: 'legacy-only',
              install_source: 'git@git.example.com:acme/legacy-only.git#main',
            },
          ],
        },
      ]);
      expect(catalog.requests('plugin-marketplace')).toHaveLength(1);
    } finally {
      await catalog.close();
    }
  });

  it('normalizes maintainers and maintainerProfiles with avatar safety checks, 20-item cap, and author fallback', () => {
    const svgAvatar = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=';
    const many = Array.from({ length: 25 }, (_, index) => `maintainer-${index + 1}`);
    const parsed = normalizeCustomMarketplaceEntry(
      {
        id: 'sprint-board',
        source: 'https://plugins.example.com/sprint-board.zip',
        maintainers: [
          ' alice ',
          { name: 'bob', avatar: 'https://avatars.example.com/bob.png' },
          { name: 'carol', avatarUrl: 'javascript:alert(1)' },
          { name: 'dave', avatar_url: 'https://user:secret@avatars.example.com/dave.png' },
          'alice',
          '',
          '   ',
          'x'.repeat(129),
          'bad\nname',
          'bad\u0000name',
          42,
          ...many,
        ],
        maintainerProfiles: [
          { id: 'alice', name: 'alice', displayName: 'Alice', avatarUrl: svgAvatar },
        ],
        author: 'ignored-when-maintainers-present',
      },
      MARKETPLACE_URL,
    );
    expect(parsed?.maintainers).toHaveLength(20);
    expect(parsed?.maintainers?.slice(0, 4)).toEqual(['Alice', 'bob', 'carol', 'dave']);
    expect(parsed?.maintainer_profiles?.slice(0, 4)).toEqual([
      { name: 'Alice', avatar_url: svgAvatar },
      { name: 'bob', avatar_url: 'https://avatars.example.com/bob.png' },
      { name: 'carol' },
      { name: 'dave' },
    ]);

    const profilesOnly = normalizeCustomMarketplaceEntry(
      {
        id: 'profiles-only-plugin',
        source: 'https://plugins.example.com/profiles-only.zip',
        maintainerProfiles: [
          { id: 'u1', name: 'alice', avatarUrl: 'https://avatars.example.com/alice.png' },
          { name: 'bob', avatarUrl: 'data:text/html,<script>alert(1)</script>' },
        ],
      },
      MARKETPLACE_URL,
    );
    expect(profilesOnly?.maintainers).toEqual(['alice', 'bob']);
    expect(profilesOnly?.maintainer_profiles).toEqual([
      { name: 'alice', avatar_url: 'https://avatars.example.com/alice.png' },
      { name: 'bob' },
    ]);

    expect(
      normalizeCustomMarketplaceEntry(
        {
          id: 'string-author-plugin',
          source: 'https://plugins.example.com/string-author.zip',
          author: ' alice ',
        },
        MARKETPLACE_URL,
      ),
    ).toMatchObject({
      maintainers: ['alice'],
      maintainer_profiles: [{ name: 'alice' }],
    });

    expect(
      normalizeCustomMarketplaceEntry(
        {
          id: 'object-author-plugin',
          source: 'https://plugins.example.com/object-author.zip',
          author: { name: ' bob ', email: 'bob@example.com' },
        },
        MARKETPLACE_URL,
      ),
    ).toMatchObject({
      maintainers: ['bob'],
      maintainer_profiles: [{ name: 'bob' }],
    });

    const invalidAuthor = normalizeCustomMarketplaceEntry(
      {
        id: 'invalid-author-plugin',
        source: 'https://plugins.example.com/invalid-author.zip',
        maintainers: ['   ', 'bad\tcontrol'],
        author: { name: 'x'.repeat(129) },
      },
      MARKETPLACE_URL,
    );
    expect(invalidAuthor).not.toHaveProperty('maintainers');
    expect(invalidAuthor).not.toHaveProperty('maintainer_profiles');
  });
});
