import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, it } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import Frontmatter from './Frontmatter.vue';

async function render(source: string, locale = 'en'): Promise<string> {
  const app = createSSRApp({ render: () => h(Frontmatter, { source }) });
  app.use(createKimiI18n({ locale }));
  return renderToString(app);
}

describe('Frontmatter', () => {
  it('escapes markup in both structured metadata and raw fallback', async () => {
    for (const source of ['html: <img src=x onerror=alert(1)>', '<img src=x onerror=alert(1)>']) {
      const html = await render(source);
      expect(html).toContain('&lt;img');
      expect(html).not.toContain('<img');
    }
  });
});
