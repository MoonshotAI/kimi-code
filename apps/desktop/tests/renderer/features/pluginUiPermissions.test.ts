import { describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import {
  buildPluginEntryOverview,
  buildPluginHumanSummaryItems,
  formatPluginSourceLabel,
} from '../../../src/renderer/features/plugins/pluginUiPermissions';

describe('plugin entry overview and domain-aggregated permission summaries', () => {
  const zh = createKimiI18n({ locale: 'zh' });
  const en = createKimiI18n({ locale: 'en' });
  const tZh = (key: string, params?: Record<string, unknown>) =>
    zh.global.t(key, params ?? {});
  const tEn = (key: string, params?: Record<string, unknown>) =>
    en.global.t(key, params ?? {});

  it('splits declarative UI entries into a single-line overview without polluting sensitive permissions', () => {
    const entries = buildPluginEntryOverview({
      permissions: {
        scopes: ['commands:register', 'mentions:register', 'tools:register', 'session:read'],
      },
      ui: {
        pages: [{ id: 'board', title: 'Board' }],
        panels: [{ id: 'insp', title: 'Inspector' }],
        sessionCards: [{ id: 'quota', title: 'Quota' }],
        selectionActions: [{ id: 'note', title: 'Add Note' }],
      },
      t: tZh,
    });
    expect(entries).toEqual([
      '左侧页面',
      '右侧分栏',
      '会话卡片',
      '斜杠命令',
      "@ 引用",
      'Agent 工具',
      '划词动作',
    ]);
  });

  it('aggregates session, workspace, network, and sandbox permissions into 2~4 concise domain sentences', () => {
    const items = buildPluginHumanSummaryItems({
      permissions: {
        network: [
          'https://api.example.com/*',
          'https://cdn.example.com',
          'https://auth.example.com',
        ],
        sandbox: ['clipboardRead', 'clipboardWrite', 'openExternal'],
        scopes: [
          'session:read',
          'session:write',
          'session:interactions',
          'workspace:read',
          'workspace:git',
          'workspace:sessions',
          'tools:register',
          'commands:register',
        ],
      },
      ui: {
        pages: [{ id: 'board', title: 'Board' }],
        panels: [{ id: 'insp', title: 'Inspector' }],
      },
      t: tZh,
    });

    expect(items.map((item) => item.label)).toEqual([
      '读取并操作当前会话消息',
      '读取当前项目并创建或管理会话',
      '访问指定网络服务（3 个域名）',
      '读写剪贴板、打开外部链接',
    ]);
    expect(items.find((item) => item.key === 'network')?.title).toBe(
      'api.example.com, cdn.example.com, auth.example.com',
    );
  });

  it('aggregates marketplace sources and formats concise source host labels with full URL hover title', () => {
    const items = buildPluginHumanSummaryItems({
      permissions: { scopes: ['plugins:manage'] },
      ui: {
        marketplaces: [
          { id: 'acme-internal', title: 'Acme Internal', url: 'https://catalog.example.com/marketplace.json' },
          { id: 'acme-lab', title: 'Acme Lab', url: 'https://lab.example.com/index.json' },
        ],
      },
      t: tEn,
    });

    expect(items.map((item) => item.label)).toEqual([
      'Add plugin marketplace source: Acme Internal, Acme Lab',
      'Manage and install plugins',
    ]);

    expect(formatPluginSourceLabel('https://extensions.example.com/packages/kimi-work-0.3.0.zip')).toEqual({
      label: 'extensions.example.com',
      title: 'https://extensions.example.com/packages/kimi-work-0.3.0.zip',
    });
    expect(formatPluginSourceLabel('git@github.com:acme/kimi-board.git')).toEqual({
      label: 'github.com/acme/kimi-board',
      title: 'git@github.com:acme/kimi-board.git',
    });
  });
});
