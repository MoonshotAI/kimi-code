<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Spinner, Switch } from '../../../ui';
import type {
  AppProjectScriptKind,
  AppProjectScriptState,
  AppProjectWorktreeMode,
  AppProjectWorktreeSettings,
} from '../../../core/api';
import { RevealInFolderKey } from '../../../client/contracts';
import { projectWorktreesStore, projectsStore } from '../../../client/stores';
import ProjectEmpty from '../empty/ProjectEmpty.vue';
import ProjectWorktreesSection from '../ProjectWorktreesSection.vue';
import ScriptEditDialog from '../ScriptEditDialog.vue';
import ScriptReviewDialog from '../ScriptReviewDialog.vue';
import InlinePick from './InlinePick.vue';
import ProjectFolderMenu from '../ProjectFolderMenu.vue';
import { useLocalProjectFolders } from '../useProjectFolders';
import SettingsSection from './SettingsSection.vue';
import { useProjectSettings } from './context';
import { pathText, revealLabelKey } from './format';
import { projectActions } from '../../../client/composables/projectActions';
import { projectWorktreeActions } from '../../../client/composables/projectWorktreeActions';

type ScriptRow = Pick<AppProjectScriptState, 'kind' | 'status' | 'path' | 'changedBy'>;

const MODES: readonly AppProjectWorktreeMode[] = ['never', 'coordinator', 'always'];
const SPARES = [1, 3, 5, 10];
const DAYS = [1, 7, 14, 30];
const WITH_BUTTON = new Set(['nested_in_repo', 'git_missing', 'folder_missing']);

const { t } = useI18n();
const settings = useProjectSettings();
const { projectId, project, overlay, error, patch, pickFolder } = settings;
const knownFolders = useLocalProjectFolders();
const canChooseFolder = computed(() => pickFolder !== undefined || knownFolders.value.length > 0);
const dirMenu = ref<InstanceType<typeof ProjectFolderMenu> | null>(null);
const fixMenu = ref<InstanceType<typeof ProjectFolderMenu> | null>(null);
const store = projectWorktreesStore();
const projects = projectsStore();
const reveal = inject(RevealInFolderKey, undefined);

const loading = ref(true);
const failed = ref(false);
const busy = ref(false);
const dialog = ref<{ what: 'review' | 'edit'; kind: AppProjectScriptKind } | null>(null);

const inventory = computed(() => store.inventoryById[projectId]);
const value = computed<AppProjectWorktreeSettings | undefined>(() =>
  inventory.value === undefined
    ? undefined
    : { ...inventory.value.settings, ...project.value?.worktree, ...overlay.value.worktree },
);
const off = computed(() => {
  const repo = inventory.value?.repo;
  return repo?.unavailableReason ?? (repo?.isRepo === false ? 'not_a_repo' : undefined);
});
const listOff = computed(() => off.value !== undefined && inventory.value?.items.length === 0);
const scripts = computed<ScriptRow[]>(() => {
  const states = store.scriptsById[projectId] ?? [];
  return (['setup', 'cleanup'] as const).map(
    (kind) => states.find((script) => script.kind === kind) ?? { kind, status: 'none', path: '' },
  );
});
const shared = computed(() => {
  const session = project.value?.coordinatorSessionId;
  return session === undefined ? [] : projects.mainFolderUsersBySession[session] ?? [];
});
const folder = computed(() => value.value?.dir ?? inventory.value?.defaultDir);
const outside = computed(() => {
  const parent = folder.value?.replace(/[\\/]+$/, '');
  if (parent === undefined) return 0;
  return (inventory.value?.items ?? []).filter(
    (item) => !item.path.startsWith(`${parent}/`) && !item.path.startsWith(`${parent}\\`),
  ).length;
});

function built(capability: 'scripts' | 'reuse'): boolean {
  return inventory.value?.capabilities.includes(capability) === true;
}

function editLabel(script: ScriptRow): string {
  if (script.status !== 'none') return t('projectWorktrees.scripts.edit');
  return t(script.kind === 'setup' ? 'projectWorktrees.scripts.writeSetup' : 'projectWorktrees.scripts.writeCleanup');
}

function choices(list: readonly number[], current: number): number[] {
  return list.includes(current) ? [...list] : [...list, current].toSorted((a, b) => a - b);
}

async function load(): Promise<void> {
  loading.value = true;
  failed.value = false;
  try {
    await projectWorktreeActions().load(projectId);
    const session = project.value?.coordinatorSessionId;
    await Promise.all([
      built('scripts') ? projectWorktreeActions().loadScripts(projectId) : undefined,
      session === undefined ? undefined : projectActions().loadSessionThreads(session, { background: true }),
    ]);
  } catch (failure) {
    if (inventory.value === undefined) failed.value = true;
    else error.value = failure;
  } finally {
    loading.value = false;
  }
}

async function save(change: Partial<AppProjectWorktreeSettings>): Promise<void> {
  if (await patch({ worktree: change })) await projectWorktreeActions().load(projectId).catch(() => undefined);
}

async function run(work: () => Promise<unknown>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await work();
  } catch (failure) {
    error.value = failure;
  } finally {
    busy.value = false;
  }
}

/** Without a path, asks with the system's folder dialog. */
function changeFolder(chosen?: string): Promise<void> {
  return run(async () => {
    const path = chosen ?? (await pickFolder?.());
    if (path) await save({ dir: path });
  });
}

function onFix(event: MouseEvent): void {
  if (off.value === 'nested_in_repo' || off.value === 'folder_missing') fixMenu.value?.toggle(event);
  else void fix();
}

/** Without a path, a missing or nested folder is asked for with the system's folder dialog. */
function fix(chosen?: string): Promise<void> {
  return run(async () => {
    if (off.value === 'git_missing') {
      settings.installGit();
      return;
    }
    if (off.value === 'not_a_repo') await projectWorktreeActions().initRepo(projectId);
    else {
      const path = chosen ?? (await pickFolder?.());
      if (!path || !(await patch({ workspacePath: path }))) return;
    }
    await projectWorktreeActions().load(projectId);
  });
}

function onRadioKeydown(event: KeyboardEvent, index: number): void {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
  if (step === undefined) return;
  event.preventDefault();
  const next = MODES[(index + step + MODES.length) % MODES.length]!;
  void save({ mode: next });
  (event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus();
}

onMounted(load);
</script>

<template>
  <div v-if="inventory === undefined || value === undefined" class="state">
    <template v-if="failed && !loading">
      <span>{{ t('projectWorktrees.loadFailed') }}</span>
      <Button variant="secondary" @click="load">{{ t('projectWorktrees.retry') }}</Button>
    </template>
    <template v-else><Spinner size="sm" /><span>{{ t('projectWorktrees.loading') }}</span></template>
  </div>
  <template v-else>
    <div v-if="off" class="ps-group off" :data-off="off">
      <ProjectEmpty v-if="off === 'not_a_repo'" class="ps-empty" kind="norepo" :busy="busy" @act="fix" />
      <div v-else class="line">
        <div class="ps-main">
          <div class="label">{{ t(`projectWorktrees.off.${off}`) }}</div>
          <i18n-t :keypath="`projectWorktrees.off.${off}Text`" tag="div" class="ps-hint" scope="global">
            <template #path><code class="ps-code">{{ pathText(inventory.repo.repoRoot ?? '') }}</code></template>
          </i18n-t>
        </div>
        <Button
          v-if="WITH_BUTTON.has(off)"
          class="ps-small-button"
          :loading="busy"
          :disabled="(off === 'nested_in_repo' || off === 'folder_missing') && !canChooseFolder"
          @click="onFix"
        >
          {{ t(`projectWorktrees.off.${off}Button`) }}
        </Button>
        <ProjectFolderMenu
          ref="fixMenu"
          :current="project?.workspacePath"
          :label="t(`projectWorktrees.off.${off}Button`)"
          :can-add="pickFolder !== undefined"
          @choose="fix"
          @add="fix()"
        />
      </div>
    </div>

    <div class="sections" :class="{ 'is-off': off }" :inert="off !== undefined || undefined">
      <SettingsSection :title="t('projectWorktrees.mode.title')" :hint="off ? undefined : t('projectWorktrees.mode.hint')">
        <div class="ps-group">
          <div role="radiogroup" :aria-label="t('projectWorktrees.mode.title')" class="modes">
            <button
              v-for="(mode, index) in MODES"
              :key="mode"
              type="button"
              class="line mode"
              role="radio"
              :data-mode="mode"
              :aria-checked="value.mode === mode"
              :tabindex="value.mode === mode ? 0 : -1"
              @click="save({ mode })"
              @keydown="onRadioKeydown($event, index)"
            >
              <span class="radio" :class="{ 'is-on': value.mode === mode }" />
              <span class="ps-main">
                <span class="label">{{ t(`projectWorktrees.mode.${mode}`) }}</span>
                <span class="ps-hint">{{ t(`projectWorktrees.mode.${mode}Hint`) }}</span>
              </span>
            </button>
          </div>
        </div>
        <p v-if="!off && shared.length > 0" class="ps-hint ps-under shared" data-shared>
          {{ t('projectWorktrees.shared.now') }}
          <template v-for="(user, index) in shared.slice(0, 3)" :key="user.threadId"
            >{{ index > 0 ? t('projectWorktrees.shared.separator') : '' }}<button type="button" class="shared-name" @click="settings.openThread(user.threadId)">{{ user.title }}</button></template
          ><template v-if="shared.length > 3">{{ t('projectWorktrees.shared.more', { n: shared.length - 3 }) }}</template>
        </p>
      </SettingsSection>

      <SettingsSection :title="t('projectWorktrees.scripts.title')" :note="t('projectWorktrees.scripts.note')">
        <div class="ps-group">
          <div v-for="script in scripts" :key="script.kind" class="line" :data-script="script.kind">
            <div class="ps-main">
              <div class="label named">
                {{ t(`projectWorktrees.scripts.${script.kind}`) }}
                <span v-if="!built('scripts')" class="ps-status">{{ t('projectWorktrees.notBuilt') }}</span>
                <span v-else-if="script.status === 'needs_review'" class="ps-status is-you">
                  {{ script.changedBy ? t('projectWorktrees.scripts.changedBy', { title: script.changedBy.title }) : t('projectWorktrees.scripts.changed') }}
                </span>
                <span v-else class="ps-status">{{ t(`projectWorktrees.scripts.${script.status}`) }}</span>
              </div>
              <div class="ps-hint">{{ t(`projectWorktrees.scripts.${script.kind}When`) }}</div>
              <div v-if="script.path" class="ps-hint ps-mono path" :title="script.path">{{ pathText(script.path) }}</div>
            </div>
            <Button
              v-if="script.status === 'needs_review'"
              class="ps-small-button ps-row-button"
              variant="secondary"
              icon="tower-review-script"
              :disabled="!built('scripts')"
              @click="dialog = { what: 'review', kind: script.kind }"
            >
              {{ t('projectWorktrees.scripts.review') }}
            </Button>
            <span class="icons">
              <IconButton
                size="sm"
                data-action="edit"
                :disabled="!built('scripts')"
                :label="editLabel(script)"
                :tooltip="editLabel(script)"
                @click="dialog = { what: 'edit', kind: script.kind }"
              >
                <Icon :name="script.status === 'none' ? 'plus' : 'pencil'" size="sm" />
              </IconButton>
              <IconButton
                size="sm"
                :disabled="script.status === 'none' || reveal === undefined"
                :label="t(revealLabelKey())"
                :tooltip="t(revealLabelKey())"
                @click="reveal?.(script.path)"
              >
                <Icon name="folder-jump" size="sm" />
              </IconButton>
            </span>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection :title="t('projectWorktrees.folder.title')">
        <div class="ps-group">
          <div class="line" data-folder>
            <div class="ps-main">
              <div class="label">{{ t('projectWorktrees.folder.label') }}</div>
              <div v-if="folder" class="ps-hint ps-mono path" :title="folder">{{ pathText(folder) }}</div>
              <div v-else class="ps-hint">{{ t('projectWorktrees.folder.default') }}</div>
              <div class="ps-hint">
                {{ outside > 0 ? t('projectWorktrees.folder.stay', { n: outside }, outside) : t('projectWorktrees.folder.note') }}
              </div>
            </div>
            <Button
              class="ps-small-button ps-row-button"
              variant="secondary"
              :disabled="!canChooseFolder || busy"
              aria-haspopup="dialog"
              :aria-expanded="dirMenu?.open === true"
              @click="dirMenu?.toggle($event)"
            >
              {{ t('projectWorktrees.folder.change') }}
            </Button>
            <ProjectFolderMenu
              ref="dirMenu"
              :current="folder"
              :label="t('projectWorktrees.folder.change')"
              :can-add="pickFolder !== undefined"
              @choose="changeFolder"
              @add="changeFolder()"
            />
          </div>
          <div class="line" data-reuse>
            <div class="ps-main">
              <div class="label named">
                {{ t('projectWorktrees.folder.reuse') }}
                <span v-if="!built('reuse')" class="ps-status">{{ t('projectWorktrees.notBuilt') }}</span>
              </div>
              <div class="ps-hint">
                {{ t('projectWorktrees.folder.keepBefore') }}
                <InlinePick
                  :model-value="value.maxSpares"
                  :options="choices(SPARES, value.maxSpares).map((n) => ({ value: n, label: String(n) }))"
                  :label="t('projectWorktrees.folder.keepLabel')"
                  :disabled="!built('reuse')"
                  @update:model-value="save({ maxSpares: $event })"
                />
                {{ t('projectWorktrees.folder.keepBetween') }}
                <InlinePick
                  :model-value="value.spareTtlDays"
                  :options="choices(DAYS, value.spareTtlDays).map((n) => ({ value: n, label: t('projectWorktrees.days', { n }, n) }))"
                  :label="t('projectWorktrees.folder.daysLabel')"
                  :disabled="!built('reuse')"
                  @update:model-value="save({ spareTtlDays: $event })"
                />
              </div>
            </div>
            <Switch
              :model-value="value.reuse"
              :disabled="!built('reuse')"
              :label="t('projectWorktrees.folder.reuse')"
              @update:model-value="save({ reuse: $event })"
            />
          </div>
        </div>
      </SettingsSection>
    </div>
    <div class="sections" :class="{ 'is-off': listOff }" :inert="listOff || undefined">
      <ProjectWorktreesSection :project-id="projectId" @open-thread="settings.openThread" @view-changes="settings.viewChanges" />
    </div>
  </template>

  <ScriptReviewDialog v-if="dialog?.what === 'review'" :project-id="projectId" :kind="dialog.kind" @close="dialog = null" />
  <ScriptEditDialog v-if="dialog?.what === 'edit'" :project-id="projectId" :kind="dialog.kind" @close="dialog = null" />
</template>

<style scoped src="./settings.css"></style>
<style scoped>
.state { flex: 1; display: flex; align-items: center; justify-content: center; gap: var(--space-3); color: var(--color-text-muted); }
.sections { flex: none; display: flex; flex-direction: column; }
.sections + .sections :deep(.section:first-child) { padding-top: var(--space-4); }
.sections.is-off { opacity: 0.42; user-select: none; }
.off { flex: none; margin-bottom: var(--space-5); }
.line { display: flex; align-items: center; gap: var(--space-3); width: 100%; min-height: 52px; padding: 10px var(--space-4); }
.label { display: block; font-size: var(--text-sm); font-weight: var(--weight-option-label); line-height: 20px; color: var(--color-text); }
.named { display: flex; align-items: center; gap: 10px; }
.mode { border-width: 0; background: none; font: inherit; text-align: left; cursor: pointer; }
.mode + .mode { border-top: var(--p-hairline) solid var(--color-line); }
.mode:hover { background: var(--color-hover); }
.mode:first-child { border-radius: var(--radius-xl) var(--radius-xl) 0 0; }
.mode:focus-visible { outline: none; box-shadow: inset var(--p-focus-ring); }
.mode .ps-hint { display: block; }
.radio { flex: none; width: 16px; height: 16px; border: 1px solid var(--color-text-faint); border-radius: 50%; background: var(--color-surface-raised); }
.radio.is-on { border: 5px solid var(--color-accent); }
.shared-name { padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.shared-name:hover { color: var(--color-text); text-decoration: underline; text-underline-offset: 2px; }
.shared-name:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; border-radius: 2px; }
.path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.icons { flex: none; display: flex; margin-right: -6px; }
.icons :deep(.ui-icon-button svg) { width: 14px; height: 14px; }
</style>
