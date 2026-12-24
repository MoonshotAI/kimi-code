import { describe, expect, it } from 'vitest';

import { normalizeCustomMarketplaceEntry } from '../../src/services/plugins/customMarketplaces';

const MARKETPLACE_URL = 'https://plugins.example.com/marketplace.json';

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
});
