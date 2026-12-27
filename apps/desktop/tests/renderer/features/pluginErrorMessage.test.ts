import { createKimiI18n } from '../../../src/renderer/i18n';
import { describe, expect, it } from 'vitest';

import { describeCustomPluginInstallError } from '../../../src/renderer/features/plugins/pluginErrorMessage';

const t = createKimiI18n({ locale: 'zh' }).global.t;

describe('describeCustomPluginInstallError', () => {
  it.each([
    {
      label: 'remote missing manifest',
      source: 'https://github.com/example/custom-plugin',
      raw: 'Cannot install plugin from https://github.com/example/custom-plugin: No manifest at kimi.plugin.json or .kimi-plugin/plugin.json',
      expected: '缺少有效的插件配置（kimi.plugin.json）',
    },
    {
      label: 'local missing manifest',
      source: '/tmp/my-scripts',
      raw: 'Cannot install plugin at /tmp/my-scripts: No manifest at kimi.plugin.json or .kimi-plugin/plugin.json',
      expected: '缺少有效的插件配置（kimi.plugin.json）',
    },
    {
      label: 'invalid manifest name',
      source: '/tmp/my-scripts',
      raw: 'Cannot install plugin at /tmp/my-scripts: "name" must match ^[a-z0-9-]+$ (got "Bad Name")',
      expected: '缺少有效的插件配置（kimi.plugin.json）',
    },
    {
      label: 'corrupt zip archive',
      source: 'https://example.test/broken.zip',
      raw: 'Failed to open zip: End of central directory record signature not found',
      expected: '压缩包已损坏或无法解压，请更换来源后重试',
    },
    {
      label: 'github rate limit',
      source: 'https://github.com/team/kit',
      raw: 'Could not access `team/kit`: HTTP 429 Too Many Requests.',
      expected: '下载失败，请检查网络后重试',
    },
    {
      label: 'download gateway error',
      source: 'https://example.test/pkg.zip',
      raw: 'Failed to download zip: HTTP 502 Bad Gateway',
      expected: '下载失败，请检查网络后重试',
    },
    {
      label: 'daemon network failure',
      source: 'https://example.test/pkg.zip',
      raw: 'Network error calling POST /plugins',
      expected: '下载失败，请检查网络后重试',
    },
    {
      label: 'connection timeout',
      source: 'https://example.test/pkg.zip',
      raw: 'Failed to download plugin package: fetch failed (connect ETIMEDOUT 110.242.68.4:443)',
      expected: '下载失败，请检查网络后重试',
    },
    {
      label: 'disk full',
      source: '/tmp/my-scripts',
      raw: 'ENOSPC: no space left on device, write',
      expected: '安装失败，请稍后重试',
    },
    {
      label: 'corrupt installed.json',
      source: '/tmp/my-scripts',
      raw: 'Plugin state failed to load: Failed to parse /Users/test/.kimi-code/plugins/installed.json: Unexpected token',
      expected: '安装失败，请稍后重试',
    },
    {
      label: 'ssh git address',
      source: 'git@github.com:team/kit.git',
      raw: 'Plugin root must be an absolute path (got "git@github.com:team/kit.git")',
      expected: '未找到该地址，请检查链接或本地路径是否正确',
    },
    {
      label: 'tilde home path',
      source: '~/Downloads/my-scripts',
      raw: 'Plugin root must be an absolute path (got "~/Downloads/my-scripts")',
      expected: '未找到该地址，请检查链接或本地路径是否正确',
    },
    {
      label: 'non-zip web page',
      source: 'https://example.test/docs',
      raw: 'Failed to open zip: End of central directory record signature not found',
      expected: '未找到该地址，请检查链接或本地路径是否正确',
    },
    {
      label: 'missing local path',
      source: '/missing/plugin',
      raw: 'Plugin root does not exist: /missing/plugin',
      expected: '未找到该地址，请检查链接或本地路径是否正确',
    },
    {
      label: 'file instead of directory',
      source: '/tmp/not-a-dir.zip',
      raw: 'Plugin root is not a directory: /tmp/not-a-dir.zip',
      expected: '未找到该地址，请检查链接或本地路径是否正确',
    },
    {
      label: 'inaccessible repository',
      source: 'https://github.com/team/private',
      raw: 'Repository `team/private` not found or not accessible.',
      expected: '未找到该地址，请检查链接或本地路径是否正确',
    },
    {
      label: 'missing branch',
      source: 'https://github.com/team/kit/tree/no-such-branch',
      raw: 'Could not resolve team/kit@no-such-branch: HTTP 404 Not Found.',
      expected: '未找到该地址，请检查链接或本地路径是否正确',
    },
    {
      label: 'managed policy block',
      source: 'https://github.com/team/kit',
      raw: 'Blocked by managed policy: plugin "kit" is not allowed',
      expected: '你的组织不允许安装这个插件',
    },
  ])('maps $label to a short Chinese message', ({ source, raw, expected }) => {
    expect(describeCustomPluginInstallError(raw, source, t)).toBe(expected);
  });
});
