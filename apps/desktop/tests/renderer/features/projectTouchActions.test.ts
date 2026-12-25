import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const source = fileURLToPath(new URL('../../../src/renderer/features/', import.meta.url));
const files = [
  ...readdirSync(`${source}projects`, { recursive: true, encoding: 'utf8' }).map((name) => `projects/${name}`),
  'sidebar/ProjectRows.vue',
  'chat/ActivityLine.vue',
  'chat/ProjectMessage.vue',
  'chat/ProjectMessageTurn.vue',
  'chat/QuestionStrip.vue',
].filter((name) => /\.(vue|css)$/.test(name));

const REVEALS_ON_HOVER = /:hover[^{}]*\{[^}]*(?:opacity: 1|display: (?!none)|visibility: visible)/;
const TOUCH_BLOCK = /@media \(hover: none\) \{(?:[^{}]*\{[^}]*\})+\s*\}/g;

function touchStyles(file: string): string {
  return (readFileSync(`${source}${file}`, 'utf8').match(TOUCH_BLOCK) ?? []).join('\n');
}

describe('actions of the Projects screens without a mouse', () => {
  const revealing = files.filter((file) => REVEALS_ON_HOVER.test(readFileSync(`${source}${file}`, 'utf8')));

  it('finds the files that reveal something on hover', () => {
    expect(revealing).toContain('projects/ThreadRow.vue');
    expect(revealing).toContain('chat/ProjectMessage.vue');
  });

  it.each(revealing)('%s also shows it where there is no hover', (file) => {
    expect(touchStyles(file)).not.toBe('');
  });

  it.each([
    ['chat/ProjectMessage.vue', '.pm-now'],
    ['chat/ChatPane.vue', '.u-forward-now'],
    ['projects/ThreadRow.vue', '.thread-row-more'],
    ['projects/details-common.css', '.dt-acts'],
    ['projects/FileTile.vue', '.file-tile-acts'],
    ['sidebar/ProjectRows.vue', '.project-acts'],
  ])('%s keeps %s visible on a touch screen', (file, selector) => {
    expect(touchStyles(file)).toContain(selector);
  });
});
