import { resolve } from 'node:path';

const appRoot = import.meta.dirname;
const srcAlias = { find: '@', replacement: resolve(appRoot, 'src') };
const setupFiles = ['test/setup.ts'];

const SAME_CELLS_OTHER_BYTES =
  'asserts the bytes TuiAltScreen writes for the current search match, ESC[1;7m<match>ESC[22;27m; TuiDomScreen closes that style with ESC[0m and puts the same cells on screen';
const NO_COMPONENT_OVERLAYS =
  'carries an overlay of components into the fullscreen host, which TuiDomScreen does not draw: the app shows its panels there as Popovers';
const PIN_MEASURED_BY_LINE_HEIGHTS =
  'spies on userMessageLineHeights, which TuiAltScreen measures the pinned message with; TuiDomScreen takes the rows each line of the message shows from the message it lays out';
const PIN_FITTED_BY_LAYOUT_PASSES =
  'counts the layout passes TuiAltScreen takes to fit the pinned message in; TuiDomScreen pins it from the scroll event of the frame, which leaves one pass';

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
          'test/tui/fullscreen-layout.test.ts > fullscreen layout > updates the candidate position and wrapping after a width change':
            PIN_MEASURED_BY_LINE_HEIGHTS,
          'test/tui/fullscreen-layout.test.ts > fullscreen layout > commits the resumed pill in one frame without moving the follow position during correction':
            PIN_FITTED_BY_LAYOUT_PASSES,
          'test/tui/tui-renderer.test.ts > TuiRendererSession > migrates nonCapturing overlays without blocking and blocks on capturing or search overlays':
            NO_COMPONENT_OVERLAYS,
          'test/tui/tui-renderer.test.ts > TuiRendererSession > keeps search overlay above a same-anchor nonCapturing HUD when switchMode is blocked':
            NO_COMPONENT_OVERLAYS,
          'test/tui/tui-renderer.test.ts > TuiRendererSession > preserves focus on a focused nonCapturing overlay across switchMode and restores preFocus on unfocus':
            NO_COMPONENT_OVERLAYS,
        },
      },
    },
  },
];
