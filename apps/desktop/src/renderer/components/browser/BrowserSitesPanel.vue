<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, Select } from '../../ui';
import { useConfirmDialog } from '../../client/composables/useConfirmDialog';
import SettingsSubpage from '../../features/settings/SettingsSubpage.vue';
import { BlockState, InlineNotice, SettingsRow, SettingsSection } from '../../features/settings/ui';
import { splitSearchMatches } from '../../lib/highlightMatch';
import { BROWSER_SITE_PERMISSIONS, isBrowserSiteSetting, type BrowserSiteInfo, type BrowserSitePermission } from '../../../shared/browser-sites';
import { isBrowserSiteAutoplay } from '../../../shared/browser-autoplay';
import { isBrowserSiteSound } from '../../../shared/browser-sound';
import { getNativeBrowserBridge } from '../../lib/nativeBrowser';

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const bridge = getNativeBrowserBridge();
const sites = ref<BrowserSiteInfo[]>([]);
const selected = ref<BrowserSiteInfo | null>(null);
const query = ref('');
const busy = ref(false);
const error = ref('');
const options = computed(() => ['ask', 'allow', 'block'].map((value) => ({ value, label: t(`browser.sites.states.${value}`) })));
const autoplayOptions = computed(() => ['default', 'allow', 'block'].map((value) => ({ value, label: t(`browser.sites.autoplayStates.${value}`) })));
const soundOptions = computed(() => ['default', 'on', 'muted'].map((value) => ({ value, label: t(`browser.sites.soundStates.${value}`) })));
const visibleSites = computed(() => sites.value.filter((site) => site.origin.toLowerCase().includes(query.value.trim().toLowerCase())).sort((a, b) => a.origin.localeCompare(b.origin)));

async function refresh(): Promise<void> {
  if (bridge === null) return;
  busy.value = true;
  try { sites.value = await bridge.browserGetSites(); error.value = ''; }
  catch { error.value = t('browser.sites.failed'); }
  finally { busy.value = false; }
}

function backToList(): void {
  if (busy.value) return;
  selected.value = null;
}

async function applySiteUpdate(run: () => Promise<BrowserSiteInfo>): Promise<void> {
  busy.value = true;
  try {
    const updated = await run();
    selected.value = updated;
    sites.value = sites.value.map((site) => site.origin === updated.origin ? updated : site);
    error.value = '';
  } catch { error.value = t('browser.sites.failed'); }
  finally { busy.value = false; }
}

async function setPermission(permission: BrowserSitePermission, value: string): Promise<void> {
  if (bridge === null || selected.value === null || !isBrowserSiteSetting(value)) return;
  const target = bridge;
  const origin = selected.value.origin;
  await applySiteUpdate(() => target.browserSetSitePermission(origin, permission, value));
}

async function setAutoplay(value: string): Promise<void> {
  if (bridge === null || selected.value === null || !isBrowserSiteAutoplay(value)) return;
  const target = bridge;
  const origin = selected.value.origin;
  await applySiteUpdate(() => target.browserSetSiteAutoplay(origin, value));
}

async function setSound(value: string): Promise<void> {
  if (bridge === null || selected.value === null || !isBrowserSiteSound(value)) return;
  const target = bridge;
  const origin = selected.value.origin;
  await applySiteUpdate(() => target.browserSetSiteSound(origin, value));
}

async function requestClearData(): Promise<void> {
  if (bridge === null || selected.value === null || busy.value) return;
  const origin = selected.value.origin;
  let updated: BrowserSiteInfo | undefined;
  try {
    await confirm({
      title: t('browser.sites.deleteData'),
      message: t('browser.sites.clearMessage', { origin }),
      confirmLabel: t('browser.sites.deleteData'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
      action: async () => { updated = await bridge.browserClearSiteData(origin); },
    });
  } catch {
    error.value = t('browser.sites.failed');
    return;
  }
  if (updated === undefined) return;
  const cleared = updated;
  selected.value = cleared;
  sites.value = sites.value.map((site) => site.origin === cleared.origin ? cleared : site);
  error.value = '';
}

onMounted(() => void refresh());
</script>

<template>
  <section class="browser-sites">
    <SettingsSubpage
      v-if="selected"
      :parent-title="t('browser.sites.title')"
      :title="selected.origin"
      @back="backToList"
    >
      <SettingsSection>
        <SettingsRow :label="t('browser.sites.autoplay')">
          <template #trail>
            <div class="select-wrap">
              <Select size="sm" menu-align="end" :disabled="busy" :model-value="selected.autoplay ?? 'default'" :options="autoplayOptions" :aria-label="t('browser.sites.autoplay')" @update:model-value="setAutoplay" />
            </div>
          </template>
        </SettingsRow>
        <SettingsRow :label="t('browser.sites.sound')">
          <template #trail>
            <div class="select-wrap">
              <Select size="sm" menu-align="end" :disabled="busy" :model-value="selected.sound ?? 'default'" :options="soundOptions" :aria-label="t('browser.sites.sound')" @update:model-value="setSound" />
            </div>
          </template>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection :title="t('browser.sites.permissionsGroup')">
        <SettingsRow v-for="permission in BROWSER_SITE_PERMISSIONS" :key="permission" :label="t(`browser.sites.permissions.${permission}`)">
          <template #trail>
            <div class="select-wrap">
              <Select size="sm" menu-align="end" :disabled="busy" :model-value="selected.permissions[permission] ?? 'ask'" :options="options" :aria-label="t(`browser.sites.permissions.${permission}`)" @update:model-value="(value) => setPermission(permission, value)" />
            </div>
          </template>
        </SettingsRow>
        <InlineNotice v-if="error" tone="error" class="browser-sites-notice">{{ error }}</InlineNotice>
      </SettingsSection>
      <SettingsSection class="browser-sites-data">
        <SettingsRow :label="t('browser.sites.cookies', { count: selected.cookieCount })">
          <template #trail>
            <Button variant="secondary" danger size="xs" :disabled="busy" @click="requestClearData">{{ t('browser.sites.deleteData') }}</Button>
          </template>
        </SettingsRow>
      </SettingsSection>
    </SettingsSubpage>
    <template v-else>
      <div class="browser-sites-toolbar">
        <slot name="nav" />
        <label class="settings-search-field">
          <Icon name="search" size="md" />
          <input v-model="query" class="settings-search-input browser-sites-search" type="search" :aria-label="t('browser.sites.search')" :placeholder="t('browser.sites.search')" />
        </label>
      </div>
      <InlineNotice v-if="error" tone="error" class="browser-sites-list-notice">{{ error }}</InlineNotice>
      <BlockState v-if="!busy && visibleSites.length === 0" state="empty" :title="t('browser.sites.empty')" />
      <SettingsSection v-else-if="visibleSites.length > 0">
        <SettingsRow
          v-for="site in visibleSites"
          :key="site.origin"
          variant="two-line"
          interactive
          :disabled="busy"
          :data-settings-subpage-origin="site.origin"
          @click="selected = site"
        >
          <div class="browser-sites-origin">
            <span v-for="(segment, index) in splitSearchMatches(site.origin, query)" :key="index" :class="{ 'browser-sites-match': segment.match }">{{ segment.text }}</span>
          </div>
          <div class="browser-sites-cookies">{{ t('browser.sites.cookies', { count: site.cookieCount }) }}</div>
          <template #trail>
            <Icon name="chevron-right" size="sm" class="browser-sites-chevron" />
          </template>
        </SettingsRow>
      </SettingsSection>
    </template>
  </section>
</template>

<style scoped src="../../features/settings/search-field.css"></style>
<style scoped>
.browser-sites {
  min-width: 0;
  padding-bottom: var(--space-4);
}
.browser-sites-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--space-8);
  margin-bottom: var(--space-3);
}
.browser-sites-list-notice {
  margin-bottom: var(--space-3);
}
.browser-sites-notice {
  box-sizing: border-box;
  min-height: 42px;
  padding: var(--space-3) 0;
}
.browser-sites .settings-section.browser-sites-data {
  margin-top: var(--space-4);
}
.browser-sites-origin {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.browser-sites-match {
  color: var(--color-accent);
}
.browser-sites-cookies {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  white-space: nowrap;
}
.browser-sites-chevron {
  color: var(--color-text-faint);
}
.select-wrap {
  min-width: 0;
}
</style>
