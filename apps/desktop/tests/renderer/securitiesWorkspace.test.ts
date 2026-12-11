// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import type { PluginViewModel } from '@moonshot-ai/app-client/composables';
import { strToU8, zipSync } from 'fflate';

const fakes = vi.hoisted(() => ({
  client: null as unknown,
  plugins: null as unknown,
  authorization: null as unknown,
  files: vi.fn(),
}));
vi.mock('@moonshot-ai/app-client/client', () => ({
  useKimiWebClient: () => fakes.client,
  connectEventsIfNeeded: vi.fn(),
  getClientApi: () => ({ listWorkspaceDirectory: fakes.files }),
}));
vi.mock('@moonshot-ai/app-client/composables', () => ({
  usePlugins: () => fakes.plugins,
  useMcpAuthorization: () => fakes.authorization,
}));
vi.mock('@moonshot-ai/app-components', async () => ({
  WorkspaceRecentSessions: (
    await import(
      '../../../../packages/app-components/src/chat/WorkspaceRecentSessions.vue'
    )
  ).default,
  PluginsPanel: {
    props: ['initialPluginId'],
    setup: (props: { initialPluginId?: string }) => () =>
      h(
        'div',
        { 'data-plugin-details': props.initialPluginId },
        '插件授权与安装',
      ),
  },
}));

import Home from '../../src/renderer/components/securities/SecuritiesHome.vue';
import Capabilities from '../../src/renderer/components/securities/SecuritiesCapabilities.vue';
import { useSecurities } from '../../src/renderer/components/securities/useSecurities';

let app: App | undefined;
let host: HTMLElement;
const client = {
  mainView: ref('chat'),
  activeWorkspaceId: ref('research-workspace'),
  visibleWorkspace: ref({
    id: 'research-workspace',
    name: '研究工作台',
    root: 'D:\\example\\research',
  }),
  workspacesView: ref([
    { id: 'research-workspace', name: '研究工作台' },
    { id: 'wealth-workspace', name: '客户服务工作台' },
  ]),
  recentSessionsForWorkspace: vi.fn(() => [
    { id: 'recent-session', title: '行业跟踪', time: '刚刚' },
  ]),
  openWorkspaceDraft: vi.fn(() => true),
  selectSession: vi.fn(),
};
const rows = ref<PluginViewModel[]>([]);
const state = reactive({
  loaded: true,
  loading: false,
  error: null as string | null,
});
const authorizationStates = reactive<Record<string, { status: string }>>({});
const loadPluginCapabilities = vi.fn(async () => ({
  skills: [],
  mcpServers: [{ runtimeName: 'market-server', enabled: true }],
}));

beforeEach(() => {
  fakes.client = client;
  fakes.plugins = {
    state,
    rows,
    refresh: vi.fn(async () => {}),
    loadPluginCapabilities,
  };
  fakes.authorization = {
    states: authorizationStates,
    refresh: vi.fn(async () => {}),
  };
  rows.value = [];
  fakes.files.mockReset().mockResolvedValue({ items: [], truncated: false });
  loadPluginCapabilities.mockReset().mockResolvedValue({
    skills: [],
    mcpServers: [{ runtimeName: 'market-server', enabled: true }],
  });
  state.error = null;
  delete authorizationStates['market-server'];
  const securities = useSecurities();
  securities.selectRole('research');
  for (const id of securities.installed.value) securities.uninstall(id);
  securities.bindWorkspace('research-workspace');
  client.openWorkspaceDraft.mockClear();
  client.selectSession.mockClear();
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

async function mount(
  component: typeof Home | typeof Capabilities,
  props: Record<string, unknown> = {},
): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(component, props).use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
  await nextTick();
}

function button(text: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}

describe('证券办公入口', () => {
  it('按更新时间展示当前工作台文稿，点击后打开真实文件', async () => {
    fakes.files.mockResolvedValue({
      items: [
        {
          kind: 'file',
          name: '已有资料.pdf',
          path: '已有资料.pdf',
          modifiedAt: '2026-12-09T08:00:00Z',
        },
      ],
      childrenByPath: {
        outputs: [
          {
            kind: 'file',
            name: '晨会简报.md',
            path: 'outputs/晨会简报.md',
            modifiedAt: '2026-12-11T08:00:00Z',
          },
        ],
      },
      truncated: false,
    });
    const file = vi.fn();
    const files = vi.fn();
    await mount(Home, { onFile: file, onFiles: files });
    await vi.waitFor(() =>
      expect(host.querySelectorAll('.recent-files button')).toHaveLength(2),
    );
    expect(fakes.files).toHaveBeenCalledWith('research-workspace', {
      depth: 2,
    });
    const latest = host.querySelector<HTMLButtonElement>(
      '.recent-files button',
    )!;
    expect(latest.textContent).toContain('晨会简报.md');
    latest.click();
    expect(file).toHaveBeenCalledWith(
      'D:\\example\\research\\outputs\\晨会简报.md',
    );
    button('全部文件与产物 ↗').click();
    expect(files).toHaveBeenCalledOnce();
  });

  it('点击岗位推荐立即发起对应工作台任务', async () => {
    const prompt = vi.fn();
    await mount(Home, { onPrompt: prompt });
    const morning = host.querySelector<HTMLButtonElement>(
      '.home-recommendation',
    )!;
    expect(morning.textContent).toContain('晨会简报');
    morning.click();
    await nextTick();
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      id: 'morning',
      role: 'research',
    });
    expect(prompt.mock.calls[0]?.[1]).toContain('请先确认关注证券');
    expect(prompt.mock.calls[0]?.[1]).toContain('可编辑的晨会简报');
    expect(prompt.mock.calls[0]?.[1]).toContain('仅使用实际取得的数据');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    button('投资顾问').click();
    await nextTick();
    expect(host.textContent).toContain('智能客户回访');
    expect(host.textContent).toContain('客户账户解释');
    expect(host.textContent).not.toContain('研究报告检查');
    host.querySelector<HTMLButtonElement>('.wrs-row')!.click();
    expect(client.selectSession).toHaveBeenCalledWith('recent-session');
  });

  it('为岗位选择工作台并在切换回来时恢复该工作台', async () => {
    await mount(Home);
    button('投资顾问').click();
    await nextTick();
    const picker = host.querySelector<HTMLSelectElement>(
      '[aria-label="岗位工作台"]',
    )!;
    picker.value = 'wealth-workspace';
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    expect(client.openWorkspaceDraft).toHaveBeenLastCalledWith(
      'wealth-workspace',
    );
    expect(useSecurities().workspaceByRole.value.wealth).toBe(
      'wealth-workspace',
    );
    button('证券分析师').click();
    await nextTick();
    expect(client.openWorkspaceDraft).toHaveBeenLastCalledWith(
      'research-workspace',
    );
    button('投资顾问').click();
    await nextTick();
    expect(client.openWorkspaceDraft).toHaveBeenLastCalledWith(
      'wealth-workspace',
    );
  });

  it('搜索、安装技能并从详情在对话中启动同一任务', async () => {
    const prompt = vi.fn();
    await mount(Capabilities, { onPrompt: prompt });
    button('技能').click();
    await nextTick();
    const search = host.querySelector<HTMLInputElement>(
      '[aria-label="搜索技能"]',
    )!;
    search.value = '账户';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    const card = host.querySelector<HTMLElement>('.skill-catalog .skill-card')!;
    expect(card.textContent).toContain('客户账户解释');
    button('安装', card).click();
    await nextTick();
    expect(card.textContent).toContain('已安装');
    card.querySelector<HTMLButtonElement>('.skill-card-main')!.click();
    await nextTick();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('获授权的账户与资金记录');
    button('使用技能', dialog).click();
    await nextTick();
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      id: 'account',
      role: 'wealth',
    });
    expect(prompt.mock.calls[0]?.[1]).toContain('客户可读的账户变化说明');
    expect(
      JSON.parse(localStorage.getItem('kimi-web.securities')!).installed,
    ).toContain('account');
  });

  it('显示真实授权状态并进入已有插件授权界面', async () => {
    rows.value = [
      {
        id: 'kimi-datasource',
        displayName: 'Kimi Datasource',
        installedPlugin: {
          id: 'data-plugin',
          enabled: true,
          state: 'ok',
          hasErrors: false,
        },
        capabilityUnavailable: false,
      } as PluginViewModel,
    ];
    authorizationStates['market-server'] = { status: 'oauth-required' };
    await mount(Capabilities);
    await vi.waitFor(() => expect(host.textContent).toContain('未授权'));
    const plugin = host.querySelector<HTMLElement>('.plugin-catalog-card')!;
    button('查看详情 ↗', plugin).click();
    await nextTick();
    expect(
      document.querySelector('[data-plugin-details="kimi-datasource"]'),
    ).not.toBeNull();
    authorizationStates['market-server'] = { status: 'oauth-authorized' };
    await nextTick();
    expect(plugin.textContent).toContain('已授权');
    expect(host.textContent).not.toContain('样例已配置');
  });

  it.each([
    ['oauth-expired', '授权已过期'],
    ['oauth-required', '未授权'],
    ['unavailable', '授权状态不可用'],
    ['bearer-token', '已配置凭据'],
    ['not-applicable', '已启用 · 无需授权'],
    [undefined, '授权状态待核对'],
  ])('准确显示插件授权状态 %s', async (status, label) => {
    rows.value = [
      {
        id: 'kimi-datasource',
        displayName: 'Kimi Datasource',
        installedPlugin: {
          id: 'kimi-datasource',
          enabled: true,
          state: 'ok',
          hasErrors: false,
        },
      } as PluginViewModel,
    ];
    if (status) authorizationStates['market-server'] = { status };
    await mount(Capabilities);
    await vi.waitFor(() =>
      expect(host.querySelector('.plugin-catalog-card')?.textContent).toContain(
        label,
      ),
    );
    expect(
      host.querySelector('.plugin-catalog-card')?.textContent,
    ).not.toContain('已授权');
  });

  it('数据服务被禁用时显示未启用状态', async () => {
    rows.value = [
      {
        id: 'kimi-datasource',
        displayName: 'Kimi Datasource',
        installedPlugin: {
          id: 'kimi-datasource',
          enabled: true,
          state: 'ok',
          hasErrors: false,
        },
      } as PluginViewModel,
    ];
    loadPluginCapabilities.mockResolvedValue({
      skills: [],
      mcpServers: [{ runtimeName: 'market-server', enabled: false }],
    });
    authorizationStates['market-server'] = { status: 'oauth-authorized' };
    await mount(Capabilities);
    await vi.waitFor(() =>
      expect(host.querySelector('.plugin-catalog-card')?.textContent).toContain(
        '数据服务未启用',
      ),
    );
  });

  it('未连接的数据插件说明所需配置，搜索无结果时可以恢复目录', async () => {
    await mount(Capabilities);
    expect(host.textContent).toContain('未连接');
    const search = host.querySelector<HTMLInputElement>(
      '[aria-label="搜索插件"]',
    )!;
    search.value = '不存在的插件';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(host.textContent).toContain('没有找到匹配的插件');
    button('查看所有插件').click();
    await nextTick();
    expect(host.querySelectorAll('.plugin-catalog-card')).toHaveLength(6);
  });

  it('把插件的输入要求和连接检查带入对话', async () => {
    const plugin = vi.fn();
    await mount(Capabilities, { onPlugin: plugin });
    const card = [...host.querySelectorAll('.plugin-catalog-card')].find(
      (item) => item.textContent?.includes('公司公告'),
    )!;
    button('查看详情 ↗', card).click();
    await nextTick();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('未连接');
    button('在对话中使用', dialog).click();
    expect(plugin).toHaveBeenCalledWith(
      '公司公告',
      expect.stringContaining('公司或证券代码、公告类型与时间范围'),
    );
    expect(plugin.mock.calls[0]?.[1]).toContain('检查连接、启用和授权状态');
  });

  it.each(['md', 'zip'])(
    '上传 %s 技能后可以在我的技能中使用',
    async (extension) => {
      const prompt = vi.fn();
      await mount(Capabilities, { onPrompt: prompt });
      button('技能').click();
      await nextTick();
      button('上传技能').click();
      await nextTick();
      const content = '# 工作方法\n\n整理提供的材料，保留原始出处。';
      const source = `---\r\nname: 工作方法\r\ndescription: 整理材料并保留出处\r\n---\r\n${content}`;
      const bytes =
        extension === 'zip'
          ? zipSync({
              'example/SKILL.md': new Uint8Array(strToU8(source)),
              'example/run.sh': new Uint8Array(strToU8('exit 1')),
            })
          : strToU8(source);
      const file = new File([new Uint8Array(bytes)], `SKILL.${extension}`);
      Object.defineProperties(file, {
        text: { value: async () => source },
        arrayBuffer: { value: async () => bytes.slice().buffer },
      });
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="选择技能文件"]',
      )!;
      Object.defineProperty(input, 'files', { value: [file] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.waitFor(() => {
        expect(
          document.querySelector('[role="dialog"] .error')?.textContent ?? '',
        ).toBe('');
        expect(
          document.querySelector<HTMLTextAreaElement>('details textarea')
            ?.value,
        ).toBe(content);
      });
      const dialog = document.querySelector('[role="dialog"]')!;
      const fields = [
        dialog.querySelector<HTMLInputElement>('input:not([type="file"])')!,
        dialog.querySelector<HTMLTextAreaElement>('textarea')!,
      ];
      expect(fields.map(({ value }) => value)).toEqual([
        '工作方法',
        '整理材料并保留出处',
      ]);
      for (const [index, value] of [
        `上传技能 ${extension}`,
        '整理本地材料',
      ].entries()) {
        fields[index]!.value = value;
        fields[index]!.dispatchEvent(new Event('input', { bubbles: true }));
      }
      dialog
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      await nextTick();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      const card = [
        ...host.querySelectorAll<HTMLElement>('.skill-catalog .skill-card'),
      ].find((item) => item.textContent?.includes(`上传技能 ${extension}`))!;
      expect(card.textContent).toContain('已安装');
      button('使用技能 ↗', card).click();
      expect(prompt.mock.calls[0]?.[1]).toContain(content);
      expect(prompt.mock.calls[0]?.[1]).not.toContain('exit 1');
    },
  );

  it('上传无技能说明的 ZIP 时显示可修正的错误', async () => {
    await mount(Capabilities);
    button('技能').click();
    await nextTick();
    button('上传技能').click();
    await nextTick();
    const bytes = zipSync({ 'README.md': new Uint8Array(strToU8('example')) });
    const file = new File([new Uint8Array(bytes)], 'invalid.zip');
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => bytes.slice().buffer,
    });
    const input = document.querySelector<HTMLInputElement>(
      '[aria-label="选择技能文件"]',
    )!;
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        '应包含一份 SKILL.md',
      ),
    );
    expect(button('安装到我的技能').disabled).toBe(true);
  });
});
