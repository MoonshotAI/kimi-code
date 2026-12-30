import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { solidPng } from '@moonshot-ai/testkit/fixtures';
import { PNG } from 'pngjs';

import { seed, type Session } from './fixture';

export const imageCount = 7;
export const lastLine = 'Final review complete.';

export function screenshot(index: number): Buffer {
  const image = new PNG({ width: 1936, height: 1048 });
  image.data.fill(210 + index);
  let state = 101 + index;
  for (let i = 0; i < image.data.length; i += 4) {
    if (i < image.width * 495 * 4) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      image.data[i] = state >>> 24;
      image.data[i + 1] = (state >>> 16) & 255;
      image.data[i + 2] = (state >>> 8) & 255;
    }
    image.data[i + 3] = 255;
  }
  return PNG.sync.write(image, { colorType: 2, deflateLevel: 2, filterType: 0 });
}

export function screenshots(heavy: boolean) {
  return Array.from({ length: imageCount }, (_, i) => heavy ? screenshot(i) : solidPng(1936, 1048, [i, 0, 0, 255]));
}

export async function review(session: Session, files: readonly Buffer[]) {
  const directory = join(session.home.workspace, 'shots');
  await mkdir(directory);
  await Promise.all(files.map((data, i) => writeFile(join(directory, `screen-${i}.png`), data)));
  const sections = Array.from({ length: 24 }, (_, i) => [
    `### Module ${i + 1}`,
    'Check the navigation, spacing, sidebar labels and order of controls. Verify the focus indicator and the keyboard shortcut at narrow widths.',
    ...(i < files.length ? [`![Screenshot ${i}](shots/screen-${i}.png)`] : []),
  ].join('\n\n'));
  return seed(session, 'Review the layout', [...sections, lastLine].join('\n\n'));
}
