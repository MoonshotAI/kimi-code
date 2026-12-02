<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { Icon, Link, Menu, Tooltip } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

const props = defineProps<{
  command: string;
}>();

const COPIED_MS = 1200;

const { t } = useI18n();
const popover = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleAnchored } = useAnchoredMenu(popover);
const copied = ref(false);
let copiedTimer = 0;

onBeforeUnmount(() => window.clearTimeout(copiedTimer));

async function copyCommand(): Promise<void> {
  if (!await copyTextToClipboard(props.command)) return;
  copied.value = true;
  window.clearTimeout(copiedTimer);
  copiedTimer = window.setTimeout(() => {
    copied.value = false;
  }, COPIED_MS);
}
</script>

<template>
  <span class="dhp-anchor">
    <button
      type="button"
      class="dhp-trigger"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @click.stop="toggleAnchored($event, 'left')"
    >
      <Link variant="muted">{{ t('settings.devices.missingDevice') }}</Link>
    </button>
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open"
        ref="popover"
        class="dhp ui-menu-floating"
        role="dialog"
        :register="false"
        :aria-label="t('settings.devices.missingDevice')"
        :style="menuStyle"
        @click.stop
      >
        <p class="dhp-lead">{{ t('settings.devices.myDevicesHint') }}</p>
        <div class="dhp-steps">
          <span class="dhp-label">{{ t('settings.devices.howToDesktop') }}</span>
          <span class="dhp-text">{{ t('settings.devices.howToDesktopSteps') }}</span>
          <span class="dhp-label">{{ t('settings.devices.howToCli') }}</span>
          <Tooltip :text="t(copied ? 'settings.copied' : 'settings.devices.copyCommand')">
            <button type="button" class="dhp-command" :aria-label="t('settings.devices.copyCommand')" @click="copyCommand">
              <code>{{ command }}</code>
              <Icon :name="copied ? 'check' : 'copy'" size="sm" />
            </button>
          </Tooltip>
        </div>
      </Menu>
    </Transition>
  </span>
</template>

<style scoped>
.dhp-anchor { display: inline-flex; }
.dhp-trigger { padding: 0; border: none; background: none; font-family: var(--font-ui); font-size: var(--text-xs); cursor: pointer; }
.dhp-trigger:focus-visible { outline: none; border-radius: var(--radius-sm); box-shadow: var(--p-focus-ring); }
.dhp.ui-menu {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  box-sizing: border-box;
  width: 360px;
  max-width: calc(100vw - var(--space-4));
  padding: var(--space-3) var(--space-4);
  color: var(--color-text);
  font-family: var(--font-ui);
}
.dhp-lead { margin: 0; font-size: var(--text-sm); line-height: var(--leading-normal); text-wrap: balance; }
.dhp-steps { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: var(--space-2) var(--space-4); font-size: var(--text-xs); }
.dhp-label { font-weight: var(--weight-medium); }
.dhp-text { color: var(--color-text-muted); line-height: var(--leading-normal); word-break: keep-all; overflow-wrap: break-word; }
.dhp-command { display: inline-flex; align-items: center; justify-self: start; gap: var(--space-1-5); height: 24px; padding: 0 var(--space-2); border: var(--p-hairline) solid var(--color-line); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); font: inherit; cursor: pointer; }
.dhp-command:hover { background: var(--color-hover); }
.dhp-command:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.dhp-command code { font-family: var(--font-mono); white-space: nowrap; }
.dhp-command :deep(svg) { color: var(--color-text-faint); }
</style>
