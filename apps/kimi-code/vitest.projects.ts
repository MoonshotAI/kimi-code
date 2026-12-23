import { resolve } from 'node:path';

const appRoot = import.meta.dirname;
const srcAlias = { find: '@', replacement: resolve(appRoot, 'src') };
const setupFiles = ['test/setup.ts'];

const SAME_CELLS_OTHER_BYTES =
  'asserts the bytes TuiAltScreen writes for the current search match, ESC[1;7m<match>ESC[22;27m; TuiDomScreen closes that style with ESC[0m and puts the same cells on screen';

export const kimiCodeProjects = [
  {
    root: appRoot,
    resolve: { alias: [srcAlias] },
    test: {
      name: 'cli',
      include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
      setupFiles,
    },
  },
  {
    root: appRoot,
    resolve: {
      alias: [
        {
          find: /^@moonshot-ai\/pi-tui$/,
          replacement: resolve(appRoot, '../../packages/pi-tui/test/dom-host-index.ts'),
        },
        srcAlias,
      ],
    },
    test: {
      name: 'cli-tui-dom',
      include: ['test/tui/**/*.test.ts', 'test/tui/**/*.test.tsx'],
      setupFiles: [...setupFiles, 'test/setup-tui-dom.ts'],
      provide: {
        tuiDomSkips: {
          'test/tui/fullscreen-layout.test.ts > fullscreen layout > summarizes only the current message, jumps to its start, and searches the original text':
            SAME_CELLS_OTHER_BYTES,
          'test/tui/fullscreen-layout.test.ts > fullscreen layout > searches only the transcript and highlights the original first line where the pill would appear':
            SAME_CELLS_OTHER_BYTES,
        },
      },
    },
  },
];
