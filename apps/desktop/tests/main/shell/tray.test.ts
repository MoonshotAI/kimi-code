import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { MenuItemConstructorOptions } from 'electron';
import {
  asTrayAttention,
  dockBadgeText,
  trayAttentionItemLabel,
  trayAttentionSummary,
  trayAttentionTitle,
  trayIconPath,
  type TrayAttention,
} from '../../../src/main/shell/tray';

const mocks = vi.hoisted(() => ({
  trackDesktopEvent: vi.fn(),
  setRuntimeLocale: vi.fn(),
  buildFromTemplate: vi.fn((template: unknown) => template),
  traySetContextMenu: vi.fn(),
  dockSetMenu: vi.fn(),
  dockSetBadge: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getAppPath: () => '/app',
    getLocale: () => 'en-US',
    dock: { setMenu: mocks.dockSetMenu, setBadge: mocks.dockSetBadge },
  },
  Menu: { buildFromTemplate: mocks.buildFromTemplate },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => false, setTemplateImage: vi.fn() }),
  },
  Tray: class extends EventEmitter {
    setTitle = vi.fn();
    setToolTip = vi.fn();
    setContextMenu = mocks.traySetContextMenu;
    destroy = vi.fn();
  },
}));

vi.mock('../../../src/main/diagnostics/track', () => ({
  trackDesktopEvent: mocks.trackDesktopEvent,
  setRuntimeLocale: mocks.setRuntimeLocale,
  trySendDesktopEvent: vi.fn(),
}));

Object.defineProperty(process, 'resourcesPath', { value: '/resources' });

function attention(partial: Partial<TrayAttention> = {}): TrayAttention {
  return { unread: 0, approvals: 0, questions: 0, items: [], recentItems: [], ...partial };
}

describe('trayIconPath', () => {
  it('uses the .ico asset on Windows', () => {
    expect(
      trayIconPath({ platform: 'win32', isPackaged: false, resourcesPath: '/res', appPath: '/repo' }),
    ).toBe(join('/repo', 'build', 'tray.ico'));
  });

  it('uses the monochrome template image on macOS (OS re-colors for light/dark menu bar)', () => {
    expect(
      trayIconPath({ platform: 'darwin', isPackaged: false, resourcesPath: '/res', appPath: '/repo' }),
    ).toBe(join('/repo', 'build', 'trayTemplate.png'));
  });

  it('uses the color png on Linux (retina @2x resolved by nativeImage)', () => {
    expect(
      trayIconPath({ platform: 'linux', isPackaged: false, resourcesPath: '/res', appPath: '/repo' }),
    ).toBe(join('/repo', 'build', 'tray.png'));
  });

  it.each(['', '@2x'])('does not ship the macOS template image as the Linux icon (%s)', (scale) => {
    const read = (name: string) => readFileSync(new URL(`../../../build/${name}${scale}.png`, import.meta.url));

    expect(read('tray').equals(read('trayTemplate'))).toBe(false);
  });

  it('resolves under resourcesPath (extraResources) when packaged', () => {
    expect(
      trayIconPath({ platform: 'darwin', isPackaged: true, resourcesPath: '/res', appPath: '/repo' }),
    ).toBe(join('/res', 'build', 'trayTemplate.png'));
  });
});

describe('asTrayAttention', () => {
  it('accepts a well-formed payload with attention and recent items', () => {
    expect(
      asTrayAttention({
        unread: 3,
        approvals: 2,
        questions: 1,
        items: [
          { sessionId: 's1', title: '设计新的打包方案', unread: true, approvals: 0, questions: 0 },
          { sessionId: 's2', title: '修复测试', unread: false, approvals: 2, questions: 0 },
        ],
        recentItems: [{ sessionId: 's3', title: '整理文档', workspaceName: 'docs', updatedAt: '2026-12-13T09:00:00.000Z' }],
      }),
    ).toEqual({
      unread: 3,
      approvals: 2,
      questions: 1,
      items: [
        { sessionId: 's1', title: '设计新的打包方案', unread: true, approvals: 0, questions: 0 },
        { sessionId: 's2', title: '修复测试', unread: false, approvals: 2, questions: 0 },
      ],
      recentItems: [{ sessionId: 's3', title: '整理文档', workspaceName: 'docs', updatedAt: '2026-12-13T09:00:00.000Z' }],
    });
  });

  it('floors fractional counts and caps runaway values', () => {
    expect(
      asTrayAttention({
        unread: 2.9,
        approvals: 10000,
        questions: 0,
        items: [
          { sessionId: 's1', title: 't', unread: true, approvals: 1.9, questions: 0 },
        ],
        recentItems: [],
      }),
    ).toEqual({
      unread: 2,
      approvals: 999,
      questions: 0,
      items: [{ sessionId: 's1', title: 't', unread: true, approvals: 1, questions: 0 }],
      recentItems: [],
    });
  });

  it('drops malformed payloads (non-object, missing/wrong/negative fields)', () => {
    expect(asTrayAttention(null)).toBeNull();
    expect(asTrayAttention('3')).toBeNull();
    expect(asTrayAttention({ unread: 1, approvals: 0, questions: 0 })).toBeNull();
    expect(asTrayAttention({ unread: 1, approvals: 0, questions: 0, items: [] })).toBeNull();
    expect(asTrayAttention({ unread: 1, approvals: 0, questions: 0, items: [], recentItems: [{ sessionId: '' }] })).toBeNull();
    expect(asTrayAttention({ unread: 1, approvals: 0, questions: 0, items: 'x', recentItems: [] })).toBeNull();
    expect(asTrayAttention({ unread: 1, approvals: '2', questions: 0, items: [], recentItems: [] })).toBeNull();
    expect(asTrayAttention({ unread: -1, approvals: 0, questions: 0, items: [], recentItems: [] })).toBeNull();
    expect(asTrayAttention({ unread: Number.NaN, approvals: 0, questions: 0, items: [], recentItems: [] })).toBeNull();
  });

  it('drops payloads with malformed items', () => {
    const base = { unread: 1, approvals: 0, questions: 0, recentItems: [] };
    expect(asTrayAttention({ ...base, items: [{ title: 't', unread: true, approvals: 0, questions: 0 }] })).toBeNull();
    expect(
      asTrayAttention({ ...base, items: [{ sessionId: '', title: 't', unread: true, approvals: 0, questions: 0 }] }),
    ).toBeNull();
    expect(
      asTrayAttention({ ...base, items: [{ sessionId: 's1', title: 't', unread: 'yes', approvals: 0, questions: 0 }] }),
    ).toBeNull();
    expect(
      asTrayAttention({ ...base, items: [{ sessionId: 's1', title: 't', unread: true, approvals: -1, questions: 0 }] }),
    ).toBeNull();
    expect(asTrayAttention({ ...base, items: ['s1'] })).toBeNull();
  });
});

describe('trayAttentionTitle', () => {
  it('is the bare grand total', () => {
    expect(trayAttentionTitle(attention({ unread: 3, approvals: 2, questions: 1 }))).toBe('6');
    expect(trayAttentionTitle(attention({ questions: 1 }))).toBe('1');
  });

  it('is empty when nothing pends (icon-only menu bar)', () => {
    expect(trayAttentionTitle(attention())).toBe('');
  });
});

describe('dockBadgeText', () => {
  it('shows the total pending count', () => {
    expect(dockBadgeText(attention({ unread: 1 }))).toBe('1');
    expect(dockBadgeText(attention({ approvals: 2 }))).toBe('2');
    expect(dockBadgeText(attention({ questions: 1 }))).toBe('1');
    expect(dockBadgeText(attention({ unread: 3, approvals: 2, questions: 1 }))).toBe('6');
  });

  it('is empty when nothing needs attention', () => {
    expect(dockBadgeText(attention())).toBe('');
  });
});

describe('trayAttentionSummary', () => {
  it('joins the per-kind breakdown in a stable order (zh)', () => {
    expect(trayAttentionSummary(attention({ unread: 3, approvals: 2, questions: 1 }), 'zh')).toBe(
      '3 条未读 · 2 个待批准 · 1 个待回答',
    );
  });

  it('joins the per-kind breakdown in English', () => {
    expect(trayAttentionSummary(attention({ unread: 3, approvals: 2, questions: 1 }), 'en')).toBe(
      '3 unread · 2 to approve · 1 to answer',
    );
  });

  it('omits kinds with a zero count', () => {
    expect(trayAttentionSummary(attention({ approvals: 2 }), 'zh')).toBe('2 个待批准');
    expect(trayAttentionSummary(attention({ approvals: 2 }), 'en')).toBe('2 to approve');
  });

  it('is empty when nothing pends (no menu header, plain tooltip)', () => {
    expect(trayAttentionSummary(attention(), 'zh')).toBe('');
  });

  it('keeps the menu bar title and Dock badge equal to the sum of the tooltip summary parts', () => {
    const value = attention({
      unread: 1,
      approvals: 2,
      questions: 1,
      items: [
        { sessionId: 's1', title: '跑完了没看', unread: true, approvals: 0, questions: 0 },
        { sessionId: 's2', title: '等待授权', unread: false, approvals: 2, questions: 0 },
        { sessionId: 's3', title: '等待回答', unread: false, approvals: 0, questions: 1 },
      ],
    });
    const itemSum = value.items.reduce(
      (sum, item) => sum + (item.unread ? 1 : 0) + item.approvals + item.questions,
      0,
    );
    expect(trayAttentionSummary(value, 'zh')).toBe('1 条未读 · 2 个待批准 · 1 个待回答');
    expect(trayAttentionTitle(value)).toBe(String(itemSum));
    expect(dockBadgeText(value)).toBe(String(itemSum));
    expect(trayAttentionItemLabel(value.items[2]!, 'zh')).toBe('等待回答 · 1 待回答');
  });
});

describe('trayAttentionItemLabel', () => {
  it('marks unread-only sessions explicitly', () => {
    expect(
      trayAttentionItemLabel({ sessionId: 's1', title: '设计新的打包方案', unread: true, approvals: 0, questions: 0 }, 'zh'),
    ).toBe('设计新的打包方案 · 未读');
  });

  it('appends the attention kinds after the title (zh and en)', () => {
    const item = { sessionId: 's1', title: '评估计划', unread: true, approvals: 1, questions: 3 };
    expect(trayAttentionItemLabel(item, 'zh')).toBe('评估计划 · 未读 · 1 待批准 · 3 待回答');
    expect(trayAttentionItemLabel(item, 'en')).toBe('评估计划 · Unread · 1 to approve · 3 to answer');
    expect(
      trayAttentionItemLabel({ sessionId: 's1', title: '评估计划', unread: false, approvals: 2, questions: 0 }, 'zh'),
    ).toBe('评估计划 · 2 待批准');
  });

  it('collapses whitespace/newlines and truncates long titles', () => {
    expect(
      trayAttentionItemLabel({ sessionId: 's1', title: '  多行\n标题\t整理 ', unread: true, approvals: 0, questions: 0 }, 'zh'),
    ).toBe('多行 标题 整理 · 未读');
    const title = '这是一个非常长的会话标题'.repeat(4);
    const long = trayAttentionItemLabel({ sessionId: 's1', title, unread: true, approvals: 0, questions: 0 }, 'zh');
    expect(long).toBe(`${title.slice(0, 32)}… · 未读`);
  });

  it('falls back to a localized unnamed-session placeholder for an empty title', () => {
    const item = { sessionId: 's1', title: '   ', unread: true, approvals: 0, questions: 0 };
    expect(trayAttentionItemLabel(item, 'zh')).toBe('未命名会话 · 未读');
    expect(trayAttentionItemLabel(item, 'en')).toBe('Untitled session · Unread');
  });
});

describe('tray telemetry', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function importTray(): Promise<typeof import('../../../src/main/shell/tray')> {
    return import('../../../src/main/shell/tray');
  }

  function fakeActions(): {
    showMainWindow: ReturnType<typeof vi.fn<() => void>>;
    newChat: ReturnType<typeof vi.fn<() => void>>;
    openSession: ReturnType<typeof vi.fn<(sessionId: string) => void>>;
    reloadWindow: ReturnType<typeof vi.fn<() => void>>;
    exportDiagnostics: ReturnType<typeof vi.fn<(locale: 'en' | 'zh') => void>>;
    openLogsFolder: ReturnType<typeof vi.fn<() => void>>;
    quit: ReturnType<typeof vi.fn<() => void>>;
    forceQuit: ReturnType<typeof vi.fn<() => void>>;
  } {
    return {
      showMainWindow: vi.fn<() => void>(),
      newChat: vi.fn<() => void>(),
      openSession: vi.fn<(sessionId: string) => void>(),
      reloadWindow: vi.fn<() => void>(),
      exportDiagnostics: vi.fn<(locale: 'en' | 'zh') => void>(),
      openLogsFolder: vi.fn<() => void>(),
      quit: vi.fn<() => void>(),
      forceQuit: vi.fn<() => void>(),
    };
  }

  function lastTemplate(): MenuItemConstructorOptions[] {
    const template = mocks.traySetContextMenu.mock.calls.at(-1)?.[0];
    expect(template, 'tray menu was (re)built').toBeDefined();
    return template as MenuItemConstructorOptions[];
  }

  function clickItem(item: MenuItemConstructorOptions | undefined): void {
    expect(item, 'menu item exists').toBeDefined();
    (item?.click as (() => void) | undefined)?.();
  }

  it('shows the main window on both click and double-click on Windows', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32', resourcesPath: process.resourcesPath });
    const { createTray } = await importTray();
    const actions = fakeActions();
    const tray = createTray(actions)!;
    tray.emit('click');
    expect(actions.showMainWindow).toHaveBeenCalledOnce();
    tray.emit('double-click');
    expect(actions.showMainWindow).toHaveBeenCalledTimes(2);
  });

  it('tracks open-session clicks from the attention entries, with the pending total', async () => {
    const { createTray, setTrayAttention } = await importTray();
    const actions = fakeActions();
    createTray(actions);
    setTrayAttention(
      attention({
        unread: 3,
        items: [{ sessionId: 's1', title: 'Fix tests', unread: true, approvals: 0, questions: 0 }],
      }),
    );
    clickItem(lastTemplate().find((item) => item.label === 'Fix tests · Unread'));
    expect(actions.openSession).toHaveBeenCalledWith('s1');
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('tray_action', {
      action: 'open-session',
      pending_count: 3,
    });
  });

  it('builds tray and macOS Dock menus with unread, recent, and new-session actions, keeping the PR preview Dock menu intact', async () => {
    const { setPrPreviewRuntimeContext } = await import('../../../src/main/release/pr-preview-runtime');
    vi.stubGlobal('process', { ...process, platform: 'darwin', resourcesPath: process.resourcesPath });
    const { createTray, setTrayAttention, setTrayLocale } = await importTray();
    const actions = fakeActions();
    const tray = createTray(actions)!;
    setTrayLocale('zh');
    setTrayAttention(
      attention({
        unread: 1,
        items: [{ sessionId: 's1', title: '设计 Dock 菜单', unread: true, approvals: 0, questions: 0 }],
        recentItems: [
          { sessionId: 's2', title: '修复登录态过期', workspaceName: 'kimi-code', updatedAt: '2026-12-13T09:00:00.000Z' },
          { sessionId: 's3', title: '整理发布说明', workspaceName: '', updatedAt: '2026-12-13T08:00:00.000Z' },
        ],
      }),
    );

    const trayTemplate = (tray.setContextMenu as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as MenuItemConstructorOptions[];
    const trayLabels = trayTemplate.map((item) => item.label ?? item.type);
    expect(trayLabels).toEqual([
      '未读 / 待处理',
      '设计 Dock 菜单 · 未读',
      'separator',
      '最近会话',
      '修复登录态过期 · kimi-code',
      '整理发布说明',
      'separator',
      '新建会话',
      '打开 Kimi Code',
      '重新加载界面',
      'separator',
      '导出诊断信息…',
      '打开日志文件夹',
      'separator',
      '退出',
      '强制退出',
    ]);
    clickItem(trayTemplate.find((item) => item.label === '修复登录态过期 · kimi-code'));
    expect(actions.openSession).toHaveBeenCalledWith('s2');
    clickItem(trayTemplate.find((item) => item.label === '新建会话'));
    expect(actions.newChat).toHaveBeenCalledOnce();

    const dockTemplate = mocks.dockSetMenu.mock.calls.at(-1)?.[0] as MenuItemConstructorOptions[];
    expect(dockTemplate.map((item) => item.label ?? item.type)).toEqual(trayLabels.slice(0, 9));
    expect(mocks.dockSetMenu).toHaveBeenCalledTimes(3);

    setPrPreviewRuntimeContext({ active: { pr: 1 } } as never);
    try {
      setTrayAttention(attention());
      expect(mocks.dockSetMenu).toHaveBeenCalledTimes(3);
    } finally {
      setPrPreviewRuntimeContext(undefined);
    }
  });

  it('names the app explicitly in both locales', async () => {
    const { createTray, setTrayLocale } = await importTray();
    const actions = fakeActions();
    createTray(actions);
    setTrayLocale('zh');
    clickItem(lastTemplate().find((item) => item.label === '打开 Kimi Code'));
    setTrayLocale('en');
    clickItem(lastTemplate().find((item) => item.label === 'Open Kimi Code'));
    expect(actions.showMainWindow).toHaveBeenCalledTimes(2);
  });

  it('tracks show-window and quit with the pending total', async () => {
    const { createTray, setTrayAttention } = await importTray();
    const actions = fakeActions();
    createTray(actions);
    setTrayAttention(attention({ unread: 2, approvals: 1 }));
    const template = lastTemplate();
    clickItem(template.find((item) => item.label === 'Open Kimi Code'));
    expect(actions.showMainWindow).toHaveBeenCalledOnce();
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('tray_action', {
      action: 'show-window',
      pending_count: 3,
    });
    clickItem(template.find((item) => item.label === 'Quit'));
    expect(actions.quit).toHaveBeenCalledOnce();
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('tray_action', {
      action: 'quit',
      pending_count: 3,
    });
  });

  it('offers reload, diagnostics export, logs folder and force quit in the tray locale', async () => {
    const { createTray, setTrayLocale, setTrayAttention } = await importTray();
    const actions = fakeActions();
    createTray(actions);
    setTrayLocale('zh');
    setTrayAttention(attention({ unread: 1 }));
    const template = lastTemplate();
    const labels = template.map((item) => item.label ?? item.type);
    expect(labels.slice(-7)).toEqual([
      '重新加载界面',
      'separator',
      '导出诊断信息…',
      '打开日志文件夹',
      'separator',
      '退出',
      '强制退出',
    ]);
    clickItem(template.find((item) => item.label === '重新加载界面'));
    expect(actions.reloadWindow).toHaveBeenCalledOnce();
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('tray_action', {
      action: 'reload-window',
      pending_count: 1,
    });
    clickItem(template.find((item) => item.label === '导出诊断信息…'));
    expect(actions.exportDiagnostics).toHaveBeenCalledWith('zh');
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('tray_action', {
      action: 'export-diagnostics',
      pending_count: 1,
    });
    clickItem(template.find((item) => item.label === '打开日志文件夹'));
    expect(actions.openLogsFolder).toHaveBeenCalledOnce();
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('tray_action', {
      action: 'open-logs-folder',
      pending_count: 1,
    });
    clickItem(template.find((item) => item.label === '强制退出'));
    expect(actions.forceQuit).toHaveBeenCalledOnce();
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('tray_action', {
      action: 'force-quit',
      pending_count: 1,
    });
  });

  it('reports a zero pending count when nothing needs attention', async () => {
    const { createTray } = await importTray();
    const actions = fakeActions();
    createTray(actions);
    clickItem(lastTemplate().find((item) => item.label === 'Open Kimi Code'));
    expect(mocks.trackDesktopEvent).toHaveBeenCalledWith('tray_action', {
      action: 'show-window',
      pending_count: 0,
    });
  });
});
