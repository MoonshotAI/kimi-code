import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { kimiRendererViteConfig } from '@moonshot-ai/vite-preset';

const preset = kimiRendererViteConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  iconsDir: fileURLToPath(
    new URL('./src/icons/kimi', import.meta.resolve('@moonshot-ai/app-ui/package.json')),
  ),
});

export default defineConfig({
  define: {
    __KIMI_DOCUMENT_PREVIEW_ASSET_PATH__: JSON.stringify('document-preview/pdfjs-test/'),
  },
  plugins: preset.plugins,
  assetsInclude: preset.assetsInclude,
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
  },
});
