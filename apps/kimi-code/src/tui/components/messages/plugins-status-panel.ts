import type { PluginInfo, PluginSummary } from '@moonshot-ai/kimi-code-sdk';

import { t, type LocalizedText } from '#/tui/i18n';
import type { ColorToken } from '#/tui/theme';
import {
  PLUGIN_TRUST_NAMES,
  type PluginTrustLabel,
  formatPluginSourceLabel,
  pluginSourceKindName,
  pluginTrustLabel,
} from '../../utils/plugin-source-label';
import type { PanelPart } from './usage-panel';

export interface PluginsListPanelInput {
  readonly plugins: readonly PluginSummary[];
}

const tone =
  (token: ColorToken) =>
  (text: string): PanelPart => ({ text, tone: token });
const muted = tone('textDim');
const value = tone('text');
const success = tone('success');
const primary = tone('primary');
const warning = tone('warning');
const error = tone('error');

const DIAGNOSTIC_SEVERITY: Readonly<
  Record<PluginInfo['diagnostics'][number]['severity'], LocalizedText>
> = {
  error: { en: 'error', zh: '错误' },
  warn: { en: 'warn', zh: '警告' },
  info: { en: 'info', zh: '提示' },
};

export function pluginsListParts(input: PluginsListPanelInput): readonly PanelPart[][] {
  if (input.plugins.length === 0) {
    return [
      [muted(t({ en: 'No plugins installed.', zh: '还没有安装插件。' }))],
      [],
      [value(t({ en: 'Run /plugins to install one.', zh: '运行 /plugins 安装。' }))],
    ];
  }
  const renderTrustBadge = (label: PluginTrustLabel): PanelPart => {
    const badge = `[${t(PLUGIN_TRUST_NAMES[label])}]`;
    if (label === 'managed') return primary(badge);
    if (label === 'official') return success(badge);
    if (label === 'curated') return primary(badge);
    return muted(badge);
  };
  const lines: PanelPart[][] = [];
  for (const plugin of input.plugins) {
    const enabled =
      plugin.managed === true
        ? primary(t(PLUGIN_TRUST_NAMES.managed))
        : enabledText(plugin.enabled);
    const state = plugin.state === 'ok' ? '' : ` [${t({ en: plugin.state, zh: '加载出错' })}]`;
    const version = plugin.version ?? '-';
    lines.push([
      value(plugin.displayName),
      ' (',
      muted(plugin.id),
      ') ',
      muted(version),
      ' ',
      muted(`[${formatPluginSourceLabel(plugin)}]`),
      ' ',
      renderTrustBadge(pluginTrustLabel(plugin)),
      ' | ',
      enabled,
      state,
    ]);
    const mcp =
      plugin.mcpServerCount > 0
        ? t({
            en: ` | ${plugin.enabledMcpServerCount}/${plugin.mcpServerCount} mcp`,
            zh: ` | MCP server：已启用 ${plugin.enabledMcpServerCount}/${plugin.mcpServerCount}`,
          })
        : '';
    const backendLabel =
      plugin.hasBackend === true ? t({ en: ' | backend', zh: ' | 有后端' }) : '';
    lines.push([
      '  ',
      muted(t({ en: 'skills: ', zh: 'Skill 数量：' })),
      value(String(plugin.skillCount)),
      muted(mcp),
      muted(backendLabel),
      ...(plugin.hasErrors
        ? [
            warning(
              t({ en: ' | diagnostics: see /plugins info', zh: ' | 有诊断信息，见 /plugins info' }),
            ),
          ]
        : []),
    ]);
  }
  return lines;
}

export interface PluginsInfoPanelInput {
  readonly info: PluginInfo;
}

export function pluginsInfoParts(input: PluginsInfoPanelInput): readonly PanelPart[][] {
  const { info } = input;
  const trustLine = ((): PanelPart[] => {
    const label = pluginTrustLabel(info);
    const trust = muted(t({ en: 'Trust:  ', zh: '信任级别：' }));
    const name = t(PLUGIN_TRUST_NAMES[label]);
    if (label === 'managed') {
      return [
        trust,
        primary(name),
        muted(t({ en: ' (organization-managed, read-only)', zh: '（只读）' })),
      ];
    }
    if (label === 'official') {
      return [
        trust,
        success(name),
        muted(t({ en: ' (Kimi-built and -maintained)', zh: '（Kimi 开发和维护）' })),
      ];
    }
    if (label === 'curated') {
      return [
        trust,
        primary(name),
        muted(t({ en: ' (Kimi-reviewed, upstream-maintained)', zh: '（Kimi 审核，由上游维护）' })),
      ];
    }
    return [trust, muted(name)];
  })();
  const lines: PanelPart[][] = [
    [
      value(info.displayName),
      ' (',
      muted(info.id),
      ')',
      ...(info.version === undefined || info.version === '' ? [] : [' ', muted(info.version)]),
    ],
    [
      muted(t({ en: 'Status: ', zh: '状态：    ' })),
      enabledText(info.enabled),
      ' | ',
      muted(t({ en: 'state: ', zh: '加载：' })),
      stateText(info.state),
    ],
    trustLine,
    [muted(t({ en: 'Source: ', zh: '来源：    ' })), value(pluginSourceKindName(info.source))],
    [muted(t({ en: 'Root:   ', zh: '根目录：  ' })), value(info.root)],
  ];
  if (info.source === 'github' && info.github !== undefined) {
    const refLabel = `${info.github.ref.kind}:${info.github.ref.value}`;
    lines.push([
      muted(t({ en: 'GitHub: ', zh: 'GitHub 仓库：' })),
      value(`${info.github.owner}/${info.github.repo}`),
      ' ',
      muted(`@${refLabel}`),
    ]);
    if (info.github.installedSha !== undefined) {
      lines.push([
        muted(t({ en: 'Installed SHA: ', zh: '已安装的 SHA：' })),
        value(info.github.installedSha),
      ]);
    }
  }
  if (info.originalSource !== undefined) {
    lines.push([
      muted(t({ en: 'Original source: ', zh: '原始来源：' })),
      value(info.originalSource),
    ]);
  }
  lines.push([muted(t({ en: 'Installed at: ', zh: '安装时间：' })), value(info.installedAt)]);
  if (info.updatedAt !== undefined && info.updatedAt !== info.installedAt) {
    lines.push([muted(t({ en: 'Last updated: ', zh: '更新时间：' })), value(info.updatedAt)]);
  }
  if (info.manifestPath !== undefined) {
    lines.push([
      muted(t({ en: 'Manifest: ', zh: '清单：' })),
      value(info.manifestPath),
      ...(info.manifestKind !== undefined ? [' ', muted(`(${info.manifestKind})`)] : []),
    ]);
  }
  if (info.shadowedManifestPath !== undefined) {
    lines.push([
      muted(t({ en: 'Shadowed: ', zh: '被覆盖的清单：' })),
      value(info.shadowedManifestPath),
    ]);
  }
  const sessionStartSkill = info.manifest?.sessionStart?.skill;
  if (sessionStartSkill !== undefined) {
    lines.push([
      muted(t({ en: 'Session start: ', zh: '会话启动时加载：' })),
      value(sessionStartSkill),
    ]);
  }
  if (info.manifest?.skillInstructions !== undefined) {
    lines.push([
      muted(t({ en: 'Skill instructions: ', zh: 'Skill 附带说明：' })),
      value(t({ en: 'present', zh: '有' })),
    ]);
  }
  lines.push([]);
  lines.push([
    value(
      t({
        en: `Skills (${info.manifest?.skills?.length ?? 0}):`,
        zh: `Skill（${info.manifest?.skills?.length ?? 0} 个）：`,
      }),
    ),
  ]);
  for (const dir of info.manifest?.skills ?? []) lines.push(['  ', muted('-'), ' ', value(dir)]);

  if (info.backend !== undefined) {
    lines.push([]);
    lines.push([value(t({ en: 'Backend:', zh: '后端：' }))]);
    const backendStatus = enabledText(info.backend.enabled);
    lines.push(['  ', muted('-'), ' ', value(info.backend.entry), ' ', backendStatus]);
    if (info.backend.envKeys !== undefined && info.backend.envKeys.length > 0) {
      lines.push([
        '    ',
        muted(t({ en: 'env: ', zh: '环境变量：' })),
        value(info.backend.envKeys.join(', ')),
      ]);
    }
  }

  if (info.mcpServers.length > 0) {
    lines.push([]);
    lines.push([
      value(
        t({
          en: `MCP servers (${info.enabledMcpServerCount}/${info.mcpServerCount} enabled):`,
          zh: `MCP server（已启用 ${info.enabledMcpServerCount}/${info.mcpServerCount}）：`,
        }),
      ),
    ]);
    lines.push([
      muted(
        info.managed === true
          ? t({
              en: '  Managed by your organization; MCP servers cannot be toggled.',
              zh: '  由你的组织管理，不能启用或停用 MCP server。',
            })
          : t({
              en: `  Enabled by default; disable with /plugins mcp disable ${info.id} <server>.`,
              zh: `  默认启用，运行 /plugins mcp disable ${info.id} <server> 停用。`,
            }),
      ),
    ]);
    for (const server of info.mcpServers) {
      lines.push([
        '  ',
        muted('-'),
        ' ',
        value(server.name),
        ' ',
        enabledText(server.enabled),
        ' ',
        muted(`(${server.runtimeName})`),
      ]);
      if (server.transport === 'stdio') {
        const args = server.args !== undefined && server.args.length > 0 ? ` ${server.args.join(' ')}` : '';
        lines.push([
          '    ',
          muted(t({ en: 'command: ', zh: '命令：' })),
          value(`${server.command ?? ''}${args}`.trim()),
        ]);
        if (server.cwd !== undefined) {
          lines.push(['    ', muted(t({ en: 'cwd: ', zh: '工作目录：' })), value(server.cwd)]);
        }
        if (server.envKeys !== undefined && server.envKeys.length > 0) {
          lines.push([
            '    ',
            muted(t({ en: 'env: ', zh: '环境变量：' })),
            value(server.envKeys.join(', ')),
          ]);
        }
      } else {
        lines.push(['    ', muted(t({ en: 'url: ', zh: '地址：' })), value(server.url ?? '')]);
        if (server.headerKeys !== undefined && server.headerKeys.length > 0) {
          lines.push([
            '    ',
            muted(t({ en: 'headers: ', zh: '请求头：' })),
            value(server.headerKeys.join(', ')),
          ]);
        }
      }
    }
  }

  const iface = info.manifest?.interface;
  if (iface !== undefined) {
    lines.push([]);
    lines.push([value(t({ en: 'Display:', zh: '简介：' }))]);
    if (iface.shortDescription !== undefined) lines.push(['  ', muted('-'), ' ', value(iface.shortDescription)]);
    if (iface.developerName !== undefined) {
      lines.push([
        '  ',
        muted('-'),
        ' ',
        value(t({ en: `by ${iface.developerName}`, zh: `作者：${iface.developerName}` })),
      ]);
    }
    if (iface.websiteURL !== undefined) lines.push(['  ', muted('-'), ' ', value(iface.websiteURL)]);
  }

  if (info.manifest?.keywords !== undefined && info.manifest.keywords.length > 0) {
    lines.push([]);
    const keywords = info.manifest.keywords.join(', ');
    lines.push([muted(t({ en: `Keywords: ${keywords}`, zh: `关键词：${keywords}` }))]);
  }

  if (info.diagnostics.length > 0) {
    lines.push([]);
    lines.push([value(t({ en: 'Diagnostics:', zh: '诊断信息：' }))]);
    for (const d of info.diagnostics) {
      const paint = d.severity === 'error' ? error : d.severity === 'warn' ? warning : muted;
      lines.push(['  ', paint(`[${t(DIAGNOSTIC_SEVERITY[d.severity])}]`), ' ', value(d.message)]);
    }
  }
  return lines;
}

function enabledText(enabled: boolean): PanelPart {
  return enabled
    ? success(t({ en: 'enabled', zh: '已启用' }))
    : muted(t({ en: 'disabled', zh: '已停用' }));
}

function stateText(state: PluginInfo['state']): PanelPart {
  return state === 'ok'
    ? success(t({ en: state, zh: '正常' }))
    : error(t({ en: state, zh: '出错' }));
}
