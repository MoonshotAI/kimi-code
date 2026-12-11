<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { unzipSync, strFromU8 } from 'fflate';
import { v4 as randomUUID } from 'uuid';
import { useI18n } from 'vue-i18n';
import { Dialog, Icon } from '@moonshot-ai/app-ui';
import { PluginsPanel } from '@moonshot-ai/app-components';
import {
  frontmatterMetadata,
  splitFrontmatter,
} from '@moonshot-ai/app-markdown';
import {
  useMcpAuthorization,
  usePlugins,
  type PluginViewModel,
} from '@moonshot-ai/app-client/composables';
import type {
  AppMcpAuthState,
  AppPluginCapabilities,
} from '@moonshot-ai/app-core/api';
import { connectEventsIfNeeded } from '@moonshot-ai/app-client/client';
import {
  securitiesCategories,
  securitiesPlugins,
  securitiesTaskPrompt,
  type SecuritiesSkill,
} from './catalog';
import { useSecurities } from './useSecurities';

const emit = defineEmits<{
  prompt: [skill: SecuritiesSkill, text: string];
  plugin: [title: string, text: string];
  back: [];
}>();
const { locale } = useI18n();
const { rows, state, refresh, loadPluginCapabilities } = usePlugins({ locale });
const authorization = useMcpAuthorization();
const pluginCapabilities = ref<Record<string, AppPluginCapabilities>>({});
const capabilityErrors = ref<Record<string, string>>({});
const authorizationError = ref('');
const { skills, installed, install, uninstall, upload, error } =
  useSecurities();
const tab = ref<'plugins' | 'skills'>('plugins');
const scope = ref('all');
const query = ref('');
const category = ref('all');
const selectedSkill = ref<SecuritiesSkill>();
const selectedPlugin = ref<(typeof securitiesPlugins)[number]>();
const selectedPluginRow = computed(() =>
  selectedPlugin.value ? pluginRow(selectedPlugin.value) : undefined,
);
const selectedPluginError = computed(
  () =>
    authorizationError.value ||
    (selectedPluginRow.value &&
      capabilityErrors.value[selectedPluginRow.value.id]),
);
const manageOpen = ref(false);
const uploadOpen = ref(false);
const uploadTitle = ref('');
const uploadDescription = ref('');
const uploadContent = ref('');
const uploadCategory = ref(securitiesCategories[0]!);
const uploadFilename = ref('');
const uploadError = ref('');
const uploading = ref(false);
let uploadGeneration = 0;
const notice = ref('');

onMounted(() => {
  connectEventsIfNeeded();
  void refresh(true);
});

const securitiesPluginRows = computed(() =>
  rows.value.filter((row) =>
    securitiesPlugins.some((plugin) =>
      plugin.match.some((name) =>
        [
          row.id,
          row.catalogEntry?.id,
          row.installedPlugin?.id,
          row.displayName,
        ].includes(name),
      ),
    ),
  ),
);

watch(
  () =>
    securitiesPluginRows.value
      .filter((row) => row.installedPlugin?.enabled)
      .map((row) => `${row.id}:${row.installedPlugin?.version}`)
      .join('\n'),
  async (_, __, cleanup) => {
    let cancelled = false;
    cleanup(() => {
      cancelled = true;
    });
    authorizationError.value = '';
    try {
      await authorization.refresh();
      const candidates = securitiesPluginRows.value.filter(
        (row) => row.installedPlugin?.enabled,
      );
      const results = await Promise.allSettled(
        candidates.map((row) => loadPluginCapabilities(row, 'installed')),
      );
      if (cancelled) return;
      pluginCapabilities.value = {};
      capabilityErrors.value = {};
      results.forEach((result, index) => {
        const id = candidates[index]!.id;
        if (result.status === 'fulfilled')
          pluginCapabilities.value[id] = result.value;
        else
          capabilityErrors.value[id] =
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason);
      });
    } catch (failure) {
      if (!cancelled)
        authorizationError.value =
          failure instanceof Error ? failure.message : String(failure);
    }
  },
  { immediate: true },
);

const categories = computed(() =>
  tab.value === 'skills'
    ? securitiesCategories
    : [...new Set(securitiesPlugins.map((item) => item.category))],
);
const visibleSkills = computed(() =>
  skills.value.filter(
    (skill) =>
      (scope.value === 'all' ||
        (scope.value === 'org' && skill.source === 'org') ||
        (scope.value === 'mine' && installed.value.includes(skill.id))) &&
      (category.value === 'all' || skill.category === category.value) &&
      [skill.title, skill.description, skill.publisher, skill.category]
        .join(' ')
        .toLocaleLowerCase()
        .includes(query.value.trim().toLocaleLowerCase()),
  ),
);
const featured = computed(() =>
  visibleSkills.value.filter((skill) => skill.featured),
);
const visiblePlugins = computed(() =>
  securitiesPlugins.filter(
    (plugin) =>
      (category.value === 'all' || plugin.category === category.value) &&
      [plugin.title, plugin.description, plugin.category]
        .join(' ')
        .toLocaleLowerCase()
        .includes(query.value.trim().toLocaleLowerCase()),
  ),
);
const scopeLabel = computed(
  () => ({ all: '全部技能', org: '机构技能', mine: '我的技能' }[scope.value]),
);
const scopeDescription = computed(
  () =>
    ({
      all: '从研究到客户服务，找到适合这项工作的技能。',
      org: '机构预置的工作方法，按统一口径开展证券办公。',
      mine: '管理自己安装和上传的技能。',
    }[scope.value]),
);

function pluginRow(
  plugin: (typeof securitiesPlugins)[number],
): PluginViewModel | undefined {
  return rows.value.find((row) =>
    plugin.match.some((name) =>
      [
        row.id,
        row.catalogEntry?.id,
        row.installedPlugin?.id,
        row.displayName,
      ].includes(name),
    ),
  );
}

function pluginStatus(plugin: (typeof securitiesPlugins)[number]): string {
  if (plugin.id === 'documents') return '可添加材料';
  if (state.loading && !state.loaded) return '正在读取状态…';
  if (state.error) return '状态读取失败';
  const row = pluginRow(plugin);
  if (!row?.installedPlugin) return '未连接';
  if (
    row.capabilityUnavailable ||
    row.capability?.supported === false ||
    row.installedPlugin.state === 'error' ||
    row.installedPlugin.hasErrors
  )
    return '不可用 · 查看原因';
  if (!row.installedPlugin.enabled) return '未启用';
  if (capabilityErrors.value[row.id]) return '不可用 · 查看原因';
  const capabilities = pluginCapabilities.value[row.id];
  if (!capabilities || authorizationError.value) return '授权状态待核对';
  const servers = capabilities.mcpServers.filter((server) => server.enabled);
  if (!servers.length)
    return capabilities.mcpServers.length ? '数据服务未启用' : '已启用';
  const statuses = servers.map(
    (server) => authorization.states[server.runtimeName]?.status,
  );
  if (statuses.includes('unavailable')) return '授权状态不可用';
  if (statuses.includes('oauth-expired')) return '授权已过期';
  if (statuses.includes('oauth-required')) return '未授权';
  if (statuses.some((status) => status === undefined)) return '授权状态待核对';
  const labels: Record<AppMcpAuthState, string> = {
    unavailable: '授权状态不可用',
    'oauth-expired': '授权已过期',
    'oauth-required': '未授权',
    'oauth-authorized': '已授权',
    'bearer-token': '已配置凭据',
    'not-applicable': '已启用 · 无需授权',
  };
  return labels[
    statuses.find((status) => status !== 'not-applicable') ?? 'not-applicable'
  ];
}

function usePlugin(plugin: (typeof securitiesPlugins)[number]): void {
  emit(
    'plugin',
    plugin.title,
    `请使用「${plugin.title}」处理这项工作。\n\n需要补充的输入包括${plugin.input}。请先确认任务目标与资料范围，并检查连接、启用和授权状态。缺少资料、连接或权限时，说明原因并引导补充。仅根据实际取得的数据回答，保留来源和日期。`,
  );
  selectedPlugin.value = undefined;
}

function selectTab(next: 'plugins' | 'skills'): void {
  tab.value = next;
  category.value = 'all';
  query.value = '';
}

function navigateTabs(event: KeyboardEvent): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next =
    event.key === 'Home'
      ? 'plugins'
      : event.key === 'End'
      ? 'skills'
      : tab.value === 'plugins'
      ? 'skills'
      : 'plugins';
  selectTab(next);
  void nextTick(() =>
    document.getElementById(`securities-tab-${next}`)?.focus(),
  );
}

function installSkill(skill: SecuritiesSkill): void {
  if (install(skill.id))
    notice.value = `已安装「${skill.title}」，可在对话中使用。`;
}

function useSkill(skill: SecuritiesSkill): void {
  emit(
    'prompt',
    skill,
    securitiesTaskPrompt(skill, { company: '', period: '', materials: '' }),
  );
  selectedSkill.value = undefined;
}

function openUpload(): void {
  uploadGeneration++;
  uploading.value = false;
  uploadTitle.value = '';
  uploadDescription.value = '';
  uploadContent.value = '';
  uploadCategory.value = securitiesCategories[0]!;
  uploadFilename.value = '';
  uploadError.value = '';
  uploadOpen.value = true;
}

async function readUpload(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const generation = ++uploadGeneration;
  uploading.value = true;
  uploadError.value = '';
  uploadContent.value = '';
  uploadFilename.value = '';
  try {
    if (!/\.(md|zip)$/i.test(file.name))
      throw new Error('请选择 SKILL.md 或 ZIP 技能包。');
    if (file.size > 5 * 1024 * 1024) throw new Error('技能文件不能超过 5 MB。');
    let content: string;
    if (/\.zip$/i.test(file.name)) {
      const archive = unzipSync(new Uint8Array(await file.arrayBuffer()), {
        filter: (entry) => {
          if (
            entry.name
              .replaceAll('\\', '/')
              .split('/')
              .at(-1)
              ?.toLowerCase() !== 'skill.md'
          )
            return false;
          if (entry.originalSize > 1024 * 1024)
            throw new Error('ZIP 中的 SKILL.md 不能超过 1 MB。');
          return true;
        },
      });
      const entries = Object.values(archive);
      if (entries.length !== 1 || !entries[0])
        throw new Error('ZIP 技能包中应包含一份 SKILL.md，请检查后重新上传。');
      content = strFromU8(entries[0]);
    } else {
      if (file.size > 1024 * 1024) throw new Error('SKILL.md 不能超过 1 MB。');
      content = await file.text();
    }
    if (generation !== uploadGeneration) return;
    const { frontmatter, body } = splitFrontmatter(
      content.replace(/^\uFEFF/, ''),
    );
    const text = body.trim();
    if (!text) throw new Error('技能文件为空，请检查后重新上传。');
    const metadata =
      frontmatter === null ? null : frontmatterMetadata(frontmatter);
    uploadContent.value = text;
    uploadFilename.value = file.name;
    uploadTitle.value = (
      metadata?.find(({ key }) => key === 'name')?.value.trim() ||
      text.match(/^#\s+(.+)$/m)?.[1]?.trim() ||
      file.name.replace(/\.(md|zip)$/i, '')
    ).slice(0, 80);
    uploadDescription.value = (
      metadata?.find(({ key }) => key === 'description')?.value.trim() ||
      text
        .split(/\r?\n/)
        .find((line) => line.trim() && !/^\s*#/.test(line))
        ?.trim() ||
      ''
    ).slice(0, 500);
  } catch (failure) {
    if (generation === uploadGeneration)
      uploadError.value =
        failure instanceof Error ? failure.message : String(failure);
  } finally {
    if (generation === uploadGeneration) uploading.value = false;
  }
}

function saveUpload(): void {
  if (
    !uploadTitle.value.trim() ||
    !uploadDescription.value.trim() ||
    !uploadContent.value.trim() ||
    uploading.value
  )
    return;
  const title = uploadTitle.value.trim();
  if (
    skills.value.some(
      (skill) =>
        skill.source === 'mine' &&
        skill.title.toLocaleLowerCase() === title.toLocaleLowerCase(),
    )
  ) {
    uploadError.value = '已有同名技能，请修改名称后安装。';
    return;
  }
  const skill: SecuritiesSkill = {
    id: `uploaded-${randomUUID()}`,
    title,
    description: uploadDescription.value.trim(),
    category: uploadCategory.value,
    symbol: title.slice(0, 1),
    source: 'mine',
    publisher: '我的上传',
    date: new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
    }).format(new Date()),
    input: '技能说明中要求的资料',
    output: '技能说明中约定的可编辑产物',
    prompt: uploadContent.value.trim(),
  };
  if (!upload(skill)) return;
  uploadGeneration++;
  uploadOpen.value = false;
  scope.value = 'mine';
  category.value = 'all';
  query.value = '';
  notice.value = `已上传并安装「${skill.title}」。`;
}
</script>

<template>
  <section class="securities-capabilities">
    <div class="securities-topbar">
      <span>华泰研序 <span class="separator">/</span> 插件</span
      ><button class="btn" type="button" @click="emit('back')">
        回到对话 →
      </button>
    </div>
    <div class="page-content skills-page">
      <header class="capability-heading">
        <h1>插件</h1>
        <button
          v-if="tab === 'skills'"
          class="btn primary skill-upload-button"
          type="button"
          @click="openUpload"
        >
          <Icon name="plus" size="sm" aria-hidden="true" /> 上传技能</button
        ><label v-else class="skill-search plugin-search"
          ><Icon name="search" size="sm" /><input
            v-model="query"
            type="search"
            aria-label="搜索插件"
            placeholder="搜索插件名称或用途"
        /></label>
      </header>
      <div
        class="capability-sheets"
        role="tablist"
        aria-label="插件与技能"
        @keydown="navigateTabs"
      >
        <button
          v-for="item in (['plugins', 'skills'] as const)"
          :id="`securities-tab-${item}`"
          :key="item"
          type="button"
          role="tab"
          :aria-selected="tab === item"
          :aria-controls="`securities-panel-${item}`"
          :tabindex="tab === item ? 0 : -1"
          :class="{ active: tab === item }"
          @click="selectTab(item)"
        >
          {{ item === 'plugins' ? '插件' : '技能' }}
        </button>
      </div>
      <section
        :id="`securities-panel-${tab}`"
        role="tabpanel"
        :aria-labelledby="`securities-tab-${tab}`"
      >
        <div v-if="tab === 'skills'" class="skills-toolbar">
          <nav class="skill-scopes" aria-label="技能范围">
            <button
              v-for="item in [
                { id: 'all', label: '全部' },
                { id: 'org', label: '机构' },
                { id: 'mine', label: '我的' },
              ]"
              :key="item.id"
              type="button"
              :class="{ active: scope === item.id }"
              :aria-pressed="scope === item.id"
              @click="scope = item.id"
            >
              <svg viewBox="0 0 24 26" aria-hidden="true">
                <path
                  v-if="item.id === 'all'"
                  d="m3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 18l9 5 9-5"
                />
                <path
                  v-else-if="item.id === 'org'"
                  d="M5 21V5l10-2v18M15 10h4v11M3 21h18M8 8h3M8 12h3M8 16h3"
                />
                <template v-else>
                  <circle cx="12" cy="7" r="4" />
                  <path d="M4 21v-3a8 8 0 0 1 16 0v3H4Z" />
                </template></svg
              >{{ item.label }}
            </button>
          </nav>
          <label class="skill-search"
            ><Icon name="search" size="sm" /><input
              v-model="query"
              type="search"
              aria-label="搜索技能"
              placeholder="搜索技能名称、描述或发布者"
          /></label>
        </div>
        <div class="skill-filter-row">
          <span>{{ tab === 'skills' ? '证券分类' : '用途分类' }}</span>
          <div
            class="skill-categories"
            role="group"
            :aria-label="tab === 'skills' ? '证券技能分类' : '插件用途分类'"
          >
            <button
              v-for="item in ['all', ...categories]"
              :key="item"
              type="button"
              :class="{ active: category === item }"
              :aria-pressed="category === item"
              @click="category = item"
            >
              {{ item === 'all' ? '全部分类' : item }}
            </button>
          </div>
        </div>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <p v-if="notice" class="notice" role="status">{{ notice }}</p>
        <template v-if="tab === 'plugins'">
          <div class="skill-section-heading">
            <div>
              <h2>{{ category === 'all' ? '数据与工具' : category }}</h2>
              <p>连接证券办公中需要的数据与资料</p>
            </div>
            <span class="skill-result-count" role="status"
              >{{ visiblePlugins.length }} 个插件</span
            >
          </div>
          <p v-if="state.error" class="error" role="alert">
            {{ state.error }}
            <button class="link-button" type="button" @click="refresh(true)">
              重新读取
            </button>
          </p>
          <div class="plugin-catalog-grid">
            <article
              v-for="plugin in visiblePlugins"
              :key="plugin.id"
              class="plugin-catalog-card"
            >
              <span class="plugin-catalog-icon" aria-hidden="true">{{
                plugin.symbol
              }}</span>
              <div>
                <div class="plugin-catalog-title">
                  <h3>{{ plugin.title }}</h3>
                  <span class="plugin-category-label">{{
                    plugin.category
                  }}</span>
                </div>
                <p>{{ plugin.description }}</p>
                <div class="plugin-catalog-footer">
                  <span class="plugin-connection">{{
                    pluginStatus(plugin)
                  }}</span
                  ><button
                    class="link-button"
                    type="button"
                    @click="selectedPlugin = plugin"
                  >
                    查看详情 ↗
                  </button>
                </div>
              </div>
            </article>
          </div>
          <div v-if="!visiblePlugins.length" class="skill-empty">
            <h3>没有找到匹配的插件</h3>
            <p>试试其他名称或分类。</p>
            <button
              class="btn"
              type="button"
              @click="
                category = 'all';
                query = '';
              "
            >
              查看所有插件
            </button>
          </div>
          <p class="skills-page-note">
            真实数据与账号权限需单独接入。<button
              class="link-button"
              type="button"
              @click="manageOpen = true"
            >
              管理插件与授权 ↗
            </button>
          </p>
        </template>
        <template v-else>
          <section
            v-for="section in [
              {
                id: 'featured',
                title: '精选',
                description: '为证券日常工作挑选的实用技能',
                items: featured,
              },
              {
                id: 'catalog',
                title: scopeLabel,
                description: scopeDescription,
                items: visibleSkills,
              },
            ]"
            v-show="section.id !== 'featured' || section.items.length"
            :key="section.id"
            :class="
              section.id === 'featured' ? 'skill-featured' : 'skill-catalog'
            "
          >
            <div class="skill-section-heading">
              <div>
                <h2>{{ section.title }}</h2>
                <p>{{ section.description }}</p>
              </div>
              <span class="skill-result-count" role="status"
                >{{ section.items.length }}
                {{ section.id === 'featured' ? '项推荐' : '个技能' }}</span
              >
            </div>
            <div class="skill-grid">
              <article
                v-for="skill in section.items"
                :key="skill.id"
                class="skill-card"
                :class="{ 'skill-card-featured': section.id === 'featured' }"
              >
                <button
                  class="skill-card-main"
                  type="button"
                  :aria-label="`查看${skill.title}详情`"
                  @click="selectedSkill = skill"
                >
                  <div class="skill-card-title">
                    <span class="skill-symbol">{{ skill.symbol }}</span>
                    <h3>{{ skill.title }}</h3>
                    <span v-if="section.id === 'featured'" class="skill-badge"
                      >精选</span
                    >
                  </div>
                  <p>{{ skill.description }}</p>
                  <div class="skill-meta">
                    <span>{{ skill.publisher }}</span
                    ><span class="skill-meta-date">{{ skill.date }} 更新</span>
                  </div>
                </button>
                <div class="skill-card-footer">
                  <span class="skill-category-label">{{ skill.category }}</span
                  ><template v-if="installed.includes(skill.id)"
                    ><span class="skill-installed">已安装</span
                    ><button
                      class="skill-use"
                      type="button"
                      @click="useSkill(skill)"
                    >
                      使用技能 ↗
                    </button></template
                  ><button
                    v-else
                    class="skill-install"
                    type="button"
                    @click="installSkill(skill)"
                  >
                    <Icon name="plus" size="sm" aria-hidden="true" /> 安装
                  </button>
                </div>
              </article>
            </div>
          </section>
          <div v-if="!visibleSkills.length" class="skill-empty">
            <h3>
              {{
                scope === 'mine' && !query
                  ? '还没有安装技能'
                  : '没有找到匹配的技能'
              }}
            </h3>
            <p>从目录安装技能，或上传自己的 SKILL.md 和 ZIP 技能包。</p>
            <button
              class="btn"
              type="button"
              @click="
                scope = 'all';
                category = 'all';
                query = '';
              "
            >
              浏览全部技能
            </button>
          </div>
          <p class="skills-page-note">
            预置工作方法 · 已安装技能保存在当前浏览器，使用时带入可编辑对话
          </p>
        </template>
      </section>
    </div>
    <Dialog
      v-if="selectedSkill"
      :open="true"
      :title="selectedSkill.title"
      size="md"
      @close="selectedSkill = undefined"
      ><div class="skill-detail-meta">
        <span>{{
          selectedSkill.source === 'org'
            ? '机构预置'
            : selectedSkill.source === 'mine'
            ? '我的上传'
            : '通用模板'
        }}</span
        ><span>{{ selectedSkill.category }}</span
        ><span>{{ selectedSkill.publisher }}</span
        ><span v-if="installed.includes(selectedSkill.id)">已安装</span>
      </div>
      <p class="detail-description">{{ selectedSkill.description }}</p>
      <dl class="skill-detail-spec">
        <dt>需要准备</dt>
        <dd>{{ selectedSkill.input }}</dd>
        <dt>预期产物</dt>
        <dd>{{ selectedSkill.output }}</dd>
        <dt>适用岗位</dt>
        <dd>
          {{
            selectedSkill.role === 'wealth'
              ? '投资顾问'
              : selectedSkill.role === 'research'
              ? '证券分析师'
              : '证券办公相关岗位'
          }}
        </dd>
      </dl>
      <p class="detail-description">
        使用时可补充公司、日期和材料范围再发送。缺少资料或授权时，会先引导补充。
      </p>
      <template #foot
        ><template v-if="installed.includes(selectedSkill.id)"
          ><button
            class="btn"
            type="button"
            @click="uninstall(selectedSkill.id)"
          >
            卸载</button
          ><button
            class="btn primary"
            type="button"
            @click="useSkill(selectedSkill)"
          >
            使用技能
          </button></template
        ><template v-else
          ><button class="btn" type="button" @click="selectedSkill = undefined">
            关闭</button
          ><button
            class="btn primary"
            type="button"
            @click="installSkill(selectedSkill)"
          >
            安装技能
          </button></template
        ></template
      ></Dialog
    >
    <Dialog
      v-if="selectedPlugin"
      :open="true"
      :title="selectedPlugin.title"
      size="lg"
      @close="selectedPlugin = undefined"
      ><p class="detail-description">{{ selectedPlugin.description }}</p>
      <dl class="skill-detail-spec">
        <dt>连接状态</dt>
        <dd>{{ pluginStatus(selectedPlugin) }}</dd>
        <dt>需要准备</dt>
        <dd>{{ selectedPlugin.input }}</dd>
        <dt>适用岗位</dt>
        <dd>证券分析师、投资顾问</dd>
      </dl>
      <p class="detail-description">{{ selectedPlugin.detail }}</p>
      <p v-if="selectedPluginError" class="error" role="alert">
        {{ selectedPluginError }}
      </p>
      <PluginsPanel
        v-if="selectedPluginRow"
        :initial-plugin-id="selectedPluginRow.id"
      /><template #foot
        ><button class="btn" type="button" @click="selectedPlugin = undefined">
          关闭</button
        ><button
          class="btn primary"
          type="button"
          @click="usePlugin(selectedPlugin)"
        >
          在对话中使用</button
        ><button
          v-if="!selectedPluginRow"
          class="btn primary"
          type="button"
          @click="
            selectedPlugin = undefined;
            manageOpen = true;
          "
        >
          配置插件与授权
        </button></template
      ></Dialog
    >
    <Dialog
      v-if="manageOpen"
      :open="true"
      title="管理插件与授权"
      size="lg"
      @close="manageOpen = false"
      ><PluginsPanel
    /></Dialog>
    <Dialog
      v-if="uploadOpen"
      :open="true"
      title="上传技能"
      size="md"
      initial-focus="input"
      @close="
        uploadOpen = false;
        uploadGeneration++;
      "
      ><form
        id="securities-upload-form"
        class="upload-form"
        @submit.prevent="saveUpload"
      >
        <label class="skill-upload-drop"
          ><Icon name="arrow-up" size="lg" aria-hidden="true" /><strong
            >选择技能文件</strong
          ><small>SKILL.md / .md / .zip · 最大 5 MB</small
          ><input
            type="file"
            accept=".md,.zip,text/markdown,application/zip"
            aria-label="选择技能文件"
            @change="readUpload"
        /></label>
        <p class="skill-upload-feedback" role="status">
          {{
            uploading
              ? '正在读取技能说明…'
              : uploadFilename
              ? `已读取 ${uploadFilename}，可修改名称、描述与分类后安装。`
              : '文件只在当前浏览器中读取。'
          }}
        </p>
        <p v-if="uploadError" class="error" role="alert">{{ uploadError }}</p>
        <template v-if="uploadContent"
          ><label
            >技能名称<input
              v-model="uploadTitle"
              maxlength="80"
              required /></label
          ><label
            >技能描述<textarea
              v-model="uploadDescription"
              rows="3"
              maxlength="500"
              required
            />
          </label>
          <label
            >证券分类<select v-model="uploadCategory">
              <option v-for="item in securitiesCategories" :key="item">
                {{ item }}
              </option>
            </select></label
          >
          <details>
            <summary>查看与编辑技能说明</summary>
            <label
              >技能说明<textarea
                v-model="uploadContent"
                rows="7"
                maxlength="100000"
                required
              />
            </label></details
        ></template>
        <p class="detail-description">
          技能说明会随任务带入对话。ZIP 会提取其中的一份 SKILL.md
          作为工作方法，脚本和附件需另行配置。
        </p>
      </form>
      <template #foot
        ><button
          class="btn"
          type="button"
          @click="
            uploadOpen = false;
            uploadGeneration++;
          "
        >
          取消</button
        ><button
          class="btn primary"
          type="submit"
          form="securities-upload-form"
          :disabled="
            uploading ||
            !uploadTitle.trim() ||
            !uploadDescription.trim() ||
            !uploadContent.trim()
          "
        >
          安装到我的技能
        </button></template
      ></Dialog
    >
  </section>
</template>

<style scoped src="./securities.css"></style>
