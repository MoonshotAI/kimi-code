import { fileURLToPath } from 'node:url';
import { configDefaults } from 'vitest/config';
import { kimiRendererViteConfig } from '@moonshot-ai/vite-preset';
import { KIMI_CORE_VERSION } from './scripts/kimi-core-version.mjs';
import { HOST_COMPAT } from './scripts/pr-preview-compat.mjs';

const appRoot = import.meta.dirname;
const iconsDir = fileURLToPath(
  new URL('./src/renderer/ui/icons/kimi', import.meta.url),
);

const desktopPreset = kimiRendererViteConfig({
  root: fileURLToPath(new URL('./src/renderer', import.meta.url)),
  iconsDir,
});

function layerProject(
  name: string,
  layer: string,
  globalSetup: string[] = [],
  testFiles: string[] = ['**/*.test.ts'],
) {
  const preset = kimiRendererViteConfig({ root: appRoot, iconsDir });
  return {
    root: appRoot,
    plugins: preset.plugins,
    assetsInclude: preset.assetsInclude,
    test: {
      name,
      include: [`tests/renderer/${layer}`, `src/renderer/${layer}`].flatMap((dir) =>
        testFiles.map((pattern) => `${dir}/${pattern}`),
      ),
      setupFiles: [`tests/renderer/${layer}/setup.ts`],
      globalSetup,
      server: { deps: { inline: layer === 'features' ? [/markstream-vue/] : [] } },
    },
  };
}

const layerProjects = [
  layerProject('desktop-features', 'features'),
  layerProject('desktop-client', 'client', ['tests/renderer/client/globalSetup.ts']),
  layerProject('desktop-markdown', 'markdown'),
  layerProject('desktop-editor', 'editor'),
  layerProject('desktop-ui', 'ui'),
  layerProject('desktop-i18n', 'i18n', [], configDefaults.include),
  layerProject('desktop-core', 'core', [], configDefaults.include),
];

export const desktopProjects = [
  {
    root: appRoot,
    plugins: desktopPreset.plugins,
    assetsInclude: desktopPreset.assetsInclude,
    define: {
      __KIMI_CORE_VERSION__: JSON.stringify(KIMI_CORE_VERSION),
      __KIMI_HOST_COMPAT__: JSON.stringify(HOST_COMPAT),
    },
    resolve: {
      alias: {
        'katex/dist/contrib/mhchem': 'katex/contrib/mhchem',
      },
    },
    test: {
      name: 'kimi-code-app',
      environment: 'node',
      include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
      exclude: [...configDefaults.exclude, ...layerProjects.flatMap((project) => project.test.include)],
      globalSetup: ['tests/globalSetup.ts'],
      setupFiles: ['tests/setup.ts'],
      server: {
        deps: {
          inline: [/markstream-vue/],
        },
      },
    },
  },
  ...layerProjects,
];
