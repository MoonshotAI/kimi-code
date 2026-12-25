<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { titled } from '../titleSpacing';
import { Button, Icon, Input, Spinner, Textarea, isImeKeyEvent } from '../../../ui';
import type { AppProjectMemoryEntry } from '../../../core/api';
import { useCoordinatorRequest } from '../../../client/composables';
import { projectsStore } from '../../../client/stores';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';
import { addToMemoryIndex, isMemoryIndexName, MEMORY_INDEX, memoryIndexOf, readNoteText } from '../memoryIndex';
import DraftFoot from './DraftFoot.vue';
import NoteRow from './NoteRow.vue';
import SettingsSection from './SettingsSection.vue';
import { useProjectSettings } from './context';
import { clearDraft, draftOf, setDraft, useDraftText } from './drafts';
import { dayText } from './format';
import { projectActions } from '../../../client/composables/projectActions';

const MAX_LINES = 200;
const MAX_KB = 25;

const { t, locale } = useI18n();
const store = projectsStore();
const { projectId, project, back, foot, error } = useProjectSettings();

const contents = ref<Record<string, { text: string; updatedAt: string }>>({});
const open = ref<string | null>(null);
const creating = ref(false);
const newName = ref('');
const deleting = ref(false);
const removing = ref(false);

const entries = computed(() => project.value?.memory ?? []);
const index = computed(() => memoryIndexOf(entries.value));
const files = computed(() => entries.value.map((entry) => entry.file));
const others = computed(() => entries.value.filter((entry) => !entry.isIndex));
const openEntry = computed(() => [index.value, ...others.value].find((entry) => entry.file === open.value));

const newKey = `${projectId}:new-note`;
const noteKey = (file: string): string => `${projectId}:note:${file}`;

function textOf(entry: AppProjectMemoryEntry): string {
  return contents.value[entry.file]?.text ?? entry.content ?? '';
}

async function read(file: string): Promise<string> {
  const updatedAt = entries.value.find((entry) => entry.file === file)?.updatedAt ?? '';
  const text = await readNoteText(projectId, file, files.value);
  contents.value = { ...contents.value, [file]: { text, updatedAt } };
  return text;
}

watch(
  entries,
  (list) => {
    for (const entry of list) {
      if (entry.content !== undefined) {
        contents.value[entry.file] = { text: entry.content, updatedAt: entry.updatedAt };
      } else if (contents.value[entry.file]?.updatedAt !== entry.updatedAt && entry.size > 0) {
        void read(entry.file).catch(() => undefined);
      } else if (entry.size === 0) {
        contents.value[entry.file] = { text: '', updatedAt: entry.updatedAt };
      }
    }
  },
  { immediate: true },
);

const note = useDraftText({
  target: () => open.value ?? '',
  key: noteKey,
  current: () => (open.value === null ? '' : contents.value[open.value]?.text ?? ''),
  refresh: read,
  save: async (file, text) => {
    const entry = await projectActions().writeMemory(projectId, file, text);
    contents.value = { ...contents.value, [file]: { text, updatedAt: entry.updatedAt } };
  },
});

const newText = computed(() => draftOf(newKey)?.text ?? '');

function firstLine(text: string): string {
  const line = text.split('\n').find((item) => item.trim() !== '') ?? '';
  return line.replace(/^[#\s-]+/, '');
}

function tooLong(name: string, text: string): string {
  const lines = text.split('\n').length;
  if (lines > MAX_LINES) return titled(t, 'projectSettings.memory.tooManyLines', { name, n: lines });
  const kb = new TextEncoder().encode(text).length / 1024;
  return kb > MAX_KB ? titled(t, 'projectSettings.memory.tooLarge', { name, n: Math.round(kb) }) : '';
}

const askedAt = ref<Record<string, string> | null>(null);
const changed = computed(
  () =>
    new Set(
      askedAt.value === null
        ? []
        : entries.value.filter((entry) => askedAt.value?.[entry.file] !== entry.updatedAt).map((entry) => entry.file),
    ),
);

function when(entry: AppProjectMemoryEntry): string {
  return entry.size === 0 ? '' : dayText(entry.updatedAt, locale.value, t);
}

const noteHint = computed(() => {
  const entry = openEntry.value;
  if (entry === undefined) return '';
  if (entry.isIndex) return t('projectSettings.memory.indexHint');
  const day = when(entry);
  if (day === t('projectSettings.day.today')) return t('projectSettings.memory.changedToday');
  if (day === t('projectSettings.day.yesterday')) return t('projectSettings.memory.changedYesterday');
  return t('projectSettings.memory.changedOn', { day });
});

const root = ref<HTMLElement | null>(null);

async function focus(selector: string): Promise<void> {
  await nextTick();
  root.value?.querySelector<HTMLElement>(selector)?.focus();
}

function openNote(file: string): void {
  open.value = file;
  void read(file).catch((failure: unknown) => { if (open.value === file) error.value = failure; });
  void focus('textarea');
}

function addNote(): void {
  creating.value = true;
  void focus('input');
}

function leave(): void {
  const file = open.value;
  open.value = null;
  creating.value = false;
  error.value = null;
  void focus(file === null ? '[data-action="add"]' : `[data-note="${CSS.escape(file)}"]`);
}

function fileName(): string {
  let name = newName.value.trim().replaceAll(/[\\/]+/g, '-').replaceAll(/\s+/g, '-').replace(/^\.+/, '');
  if (!/\.md$/i.test(name)) name += '.md';
  if (isMemoryIndexName(name)) return MEMORY_INDEX;
  const base = name.slice(0, -3);
  const taken = new Set(entries.value.map((entry) => entry.file.toLowerCase()));
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base}-${n}.md`;
  return name;
}

const namesIndex = computed(() => fileName() === MEMORY_INDEX);
const creatingNote = ref(false);
const createFailure = ref<unknown>(null);

async function create(): Promise<void> {
  if (creatingNote.value) return;
  const name = fileName();
  const text = newText.value;
  creatingNote.value = true;
  createFailure.value = null;
  try {
    if (name === MEMORY_INDEX) {
      const outcome = await addToMemoryIndex(projectId, text, files.value);
      if (outcome === 'unsaved') await read(name);
      else contents.value = { ...contents.value, [name]: { text, updatedAt: '' } };
    } else {
      await projectActions().writeMemory(projectId, name, text);
      contents.value = { ...contents.value, [name]: { text, updatedAt: '' } };
    }
    if (newText.value === text) {
      clearDraft(newKey);
      newName.value = '';
    }
    if (creating.value) {
      creating.value = false;
      open.value = name;
    }
  } catch (failure) {
    createFailure.value = failure;
  } finally {
    creatingNote.value = false;
  }
}

async function remove(): Promise<void> {
  const file = open.value;
  if (file === null) return;
  removing.value = true;
  try {
    await projectActions().deleteMemory(projectId, file);
    clearDraft(noteKey(file));
    deleting.value = false;
    if (open.value === file) leave();
  } catch (failure) {
    deleting.value = false;
    error.value = failure;
  } finally {
    removing.value = false;
  }
}

const ask = ref('');
const asking = ref(false);
const askStatus = ref('');
const coordinator = computed(() => project.value?.coordinatorSessionId);
const { running: coordinatorRunning, ask: askCoordinator } = useCoordinatorRequest(coordinator);

async function send(): Promise<void> {
  const text = ask.value.trim();
  if (text === '' || asking.value || coordinator.value === undefined) return;
  asking.value = true;
  askStatus.value = '';
  askedAt.value = Object.fromEntries(entries.value.map((entry) => [entry.file, entry.updatedAt]));
  try {
    await askCoordinator(t('projectSettings.memory.askPrompt', { text }));
    if (ask.value.trim() === text) ask.value = '';
  } catch (failure) {
    asking.value = false;
    askStatus.value = t('projectSettings.memory.askFailed', {
      detail: failure instanceof Error ? failure.message : String(failure),
    });
  }
}

watch(coordinatorRunning, (running, before) => {
  if (!asking.value || running || !before) return;
  asking.value = false;
  if (changed.value.size === 0) askStatus.value = t('projectSettings.memory.nothingChanged');
});
watch(changed, (files) => {
  if (files.size === 0) return;
  askStatus.value = '';
  if (!coordinatorRunning.value) asking.value = false;
});

onMounted(() => void projectActions().loadProject(projectId, { background: true }));

function onEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  void send();
}

defineExpose({
  onEscape: () => {
    if (open.value === null && !creating.value) return false;
    leave();
    return true;
  },
});
</script>

<template>
  <Teleport v-if="back && (open !== null || creating)" :to="back">
    <button type="button" class="back" @click="leave">
      <Icon name="arrow-left" size="sm" />{{ t('projectSettings.memory.back') }}
    </button>
  </Teleport>

  <div ref="root" class="page">
    <SettingsSection v-if="open !== null" :title="open" :hint="noteHint" grow>
      <Textarea
        class="editor"
        spellcheck="false"
        :resize="false"
        :model-value="note.text.value"
        :aria-label="open"
        :placeholder="t('projectSettings.memory.notePlaceholder')"
        @update:model-value="note.input"
      />
      <p class="ps-hint note-under">{{ openEntry?.isIndex ? tooLong(open, note.text.value) : '' }}</p>
      <DraftFoot
        :dirty="note.dirty.value"
        :conflict="note.conflict.value"
        :saving="note.saving.value"
        :saved="note.saved.value"
        :failure="note.failure.value"
        @save="note.save"
      >
        <Button v-if="!openEntry?.isIndex" variant="secondary" danger @click="deleting = true">
          {{ t('projectSettings.memory.delete') }}
        </Button>
      </DraftFoot>
    </SettingsSection>

    <SettingsSection v-else-if="creating" grow>
      <label class="field">
        <span>{{ t('projectSettings.memory.noteName') }}</span>
        <Input v-model="newName" size="sm" :placeholder="t('projectSettings.memory.noteNamePlaceholder')" />
      </label>
      <Textarea
        class="editor"
        spellcheck="false"
        :resize="false"
        :model-value="newText"
        :aria-label="t('projectSettings.memory.note')"
        :placeholder="t('projectSettings.memory.notePlaceholder')"
        @update:model-value="setDraft(newKey, $event, '')"
      />
      <DraftFoot
        :dirty="newName.trim() !== '' && (newText.trim() !== '' || namesIndex)"
        :saving="creatingNote"
        :failure="createFailure"
        @save="create"
      />
    </SettingsSection>

    <template v-else>
      <SettingsSection :title="t('projectSettings.memory.readByAll')" :note="tooLong(MEMORY_INDEX, textOf(index))">
        <div class="ps-group">
          <NoteRow
            :file="index.file"
            :first-line="firstLine(textOf(index))"
            :when="when(index)"
            :unsaved="draftOf(noteKey(index.file)) !== undefined"
            :changed="changed.has(index.file)"
            @click="openNote(index.file)"
          />
        </div>
      </SettingsSection>
      <SettingsSection :title="t('projectSettings.memory.otherNotes')" :hint="t('projectSettings.memory.otherNotesHint')">
        <template #side>
          <Button class="ps-small-button" variant="secondary" data-action="add" @click="addNote">
            {{ t('projectSettings.memory.addNote') }}
          </Button>
        </template>
        <div class="ps-group">
          <div v-if="others.length === 0" class="ps-none">{{ t('projectSettings.memory.noNotes') }}</div>
          <NoteRow
            v-for="entry in others"
            :key="entry.file"
            :file="entry.file"
            :first-line="firstLine(textOf(entry))"
            :when="when(entry)"
            :unsaved="draftOf(noteKey(entry.file)) !== undefined"
            :changed="changed.has(entry.file)"
            @click="openNote(entry.file)"
          />
        </div>
      </SettingsSection>
    </template>
  </div>

  <Teleport v-if="foot && open === null && !creating" :to="foot">
    <div class="ask">
      <p class="ps-hint" role="status">
        <template v-if="asking"><Spinner size="xs" />{{ t('projectSettings.memory.asking') }}</template>
        <template v-else>{{ coordinator === undefined ? t('projectSettings.memory.noCoordinator') : askStatus }}</template>
      </p>
      <div class="ask-box">
        <input
          v-model="ask"
          :disabled="coordinator === undefined"
          :aria-label="t('projectSettings.memory.ask')"
          :placeholder="t('projectSettings.memory.ask')"
          @keydown.enter="onEnter"
        />
        <button
          type="button"
          class="send"
          :aria-label="t('projectSettings.memory.send')"
          :data-hint="t('projectSettings.memory.send')"
          :disabled="ask.trim() === '' || asking || coordinator === undefined"
          @click="send"
        >
          <Icon name="tower-ask-coordinator" size="lg" />
        </button>
      </div>
    </div>
  </Teleport>

  <ConfirmDialog
    v-if="deleting && open !== null"
    :open="true"
    :title="t('projectSettings.memory.deleteTitle', { name: open })"
    :message="t('projectSettings.memory.deleteText')"
    :confirm-label="t('projectSettings.memory.deleteNote')"
    :cancel-label="t('projectSettings.cancel')"
    :loading="removing"
    initial-focus="cancel"
    @confirm="remove"
    @cancel="deleting = false"
  />
</template>

<style scoped src="./settings.css"></style>
<style scoped>
.page { display: contents; }
.back { display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 var(--space-2) 0 6px; border: 0; border-radius: var(--radius-sm); background: none; color: var(--color-text-muted); font: inherit; cursor: pointer; }
.back:hover { background: var(--color-hover); color: var(--color-text); }
.back:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.editor { flex: 1; display: block; min-height: 240px; padding: 10px var(--space-3); font-family: var(--font-mono); font-variant-ligatures: none; font-size: 13px; line-height: 22px; tab-size: 2; }
.note-under { margin: var(--space-2) 2px 0; }
.note-under:empty { display: none; }
.field { display: block; margin-bottom: var(--space-3); }
.field > span { display: block; margin-bottom: 6px; font-weight: var(--weight-medium); line-height: var(--leading-tight); color: var(--color-text-muted); }
.ask { padding: var(--space-1) 32px var(--space-6); }
.ask p { display: flex; align-items: center; gap: var(--space-2); min-height: 18px; margin: 0 0 var(--space-2) 2px; }
.ask-box { display: flex; align-items: center; gap: var(--space-2); height: 46px; padding: 0 7px 0 14px; border: var(--p-hairline) solid var(--color-composer-line); border-radius: 14px; background: var(--color-composer-bg); box-shadow: var(--shadow-input); }
.ask-box:focus-within { border-color: var(--color-composer-focus-line); }
.ask-box input { flex: 1; min-width: 0; padding: 0; border: 0; outline: 0; background: none; color: var(--color-text); font: inherit; font-size: var(--text-base); }
.ask-box input::placeholder { color: var(--color-text-faint); }
.send { flex: none; display: flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; background: var(--color-send-bg); color: var(--color-send-icon); cursor: pointer; }
.send:disabled { background: var(--color-send-bg-disabled); color: var(--color-send-icon-disabled); cursor: default; }
.send:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.send :deep(svg) { width: var(--composer-send-icon-size); height: var(--composer-send-icon-size); }
</style>
