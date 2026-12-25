import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { toOneByteSource } from '../../scripts/native/startup-assets.mjs';

const PROGRAM = String.raw`
const 名字 = 'name';
[
  '中文 “引号” é',
  "👍🏽 \\中 \中 \\\中",
  ${'`模板 ${1 + 1} \\n —`'},
  名字,
  /^[一-龥]+$/.test('汉字'),
  /^[👍-👏]$/u.test('👎'),
  /^\p{Emoji}…$/v.test('👍…'),
  new RegExp(/[，。]/.source).test('。'),
]; // 注释
`;

describe('toOneByteSource', () => {
  it('keeps what a program evaluates to while leaving only one-byte characters', () => {
    const converted = toOneByteSource(PROGRAM);

    expect(converted).not.toMatch(/[^\x00-\xFF]/);
    expect(JSON.stringify(runInNewContext(converted))).toBe(JSON.stringify(runInNewContext(PROGRAM)));
  });

  it('refuses raw templates, whose text would change', () => {
    expect(() => toOneByteSource('String.raw`中`')).toThrow('String.raw');
  });
});
