<script setup lang="ts">
import { computed, inject, nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { formatMessageTime } from '../../core/lib';
import { Markdown } from '../../markdown';
import { Icon } from '../../ui';
import { mentionIconSvg } from '../../editor/features/mention';
import { panelApiKey } from '../../client/panel';
import { useProjectPane } from '../../client/composables';
import { projectsStore, sessionsStore } from '../../client/stores';
import type { AppProjectReportPin } from '../../core/api';
import FoldBody from '../projects/FoldBody.vue';
import ThreadMark from '../projects/ThreadMark.vue';
import { threadStatusLabel } from '../projects/threadPresentation';
import { useHistoryState } from './historyState';
import PeerIcon from './PeerIcon.vue';
import { lineText, type ProjectMessageView } from './projectMessageView';
import { useProjectChatContext, useWriterFileLinks } from './projectChatContext';
import { PinScrollKey } from '../../core/contracts';

const props = defineProps<{
  message: ProjectMessageView;
  open: boolean;
  side: 'chat' | 'thread';
  /** The messages of a group: they unfold as lines of their own. */
  reports?: readonly ProjectMessageView[];
  threadTitles?: Readonly<Record<string, string>>;
  highlight?: boolean;
  highlightId?: string;
  linked?: boolean;
  /** Only the line: the text stands right above it already. */
  headOnly?: boolean;
}>();

const emit = defineEmits<{
  toggle: [open: boolean];
  toggleReport: [id: string, open: boolean];
  openPeer: [threadId: string, messageId?: string];
  sendNow: [messageId: string];
}>();
defineSlots<{ default?: () => unknown; attachments?: () => unknown }>();

const { t } = useI18n();
const panelApi = inject(panelApiKey, undefined);

const paneSessionId = computed(() => sessionsStore().activeSessionId ?? undefined);
const pane = useProjectPane(paneSessionId);

function pinnedFolderId(pin: AppProjectReportPin): string | undefined {
  const projectId = sessionsStore().sessions.find((session) => session.id === paneSessionId.value)?.projectId;
  return projectId ? projectsStore().detailById[projectId]?.outcome?.find((item) => item.kind === 'folder' && item.path === pin.path)?.id : undefined;
}

/** Files open in the preview from the line of pins below a report, folders on their page in Details. */
function opensPin(pin: AppProjectReportPin): boolean {
  return pin.kind === 'file' ? panelApi?.openFile !== undefined : pinnedFolderId(pin) !== undefined;
}
function openPin(pin: AppProjectReportPin): void {
  if (pin.kind === 'file') {
    panelApi?.openFile?.({ path: pin.path });
    return;
  }
  const fileId = pinnedFolderId(pin);
  if (fileId !== undefined) pane.showDetails({ section: 'files', fileId, path: '' });
}

const COORDINATOR = 'main';
/** A message longer than this unfolds cut, with "Show more". */
const LONG_TEXT = 6000;
const LONG_LINES = 80;
/** Longer than the fold moves. */
const HOLD_MS = 400;

const peer = computed(() => props.message.peer);
const peerName = computed(() => {
  switch (peer.value.kind) {
    case 'unknown':
      return t('projects.message.preparing');
    case 'coordinator':
      return t('projects.message.coordinator');
    case 'thread':
      return peer.value.title;
    default:
      return t('projects.message.threads', { n: peer.value.count }, peer.value.count);
  }
});
const peerId = computed(() => (peer.value.kind === 'coordinator' ? COORDINATOR : peer.value.kind === 'thread' ? peer.value.threadId : undefined));
const context = useProjectChatContext();
const bodyLinks = useWriterFileLinks(() => (props.message.direction === 'to' ? context.selfId.value : peerId.value));
const canOpenPeer = computed(() => props.linked !== false && peerId.value !== undefined);
const isGroup = computed(() => props.reports !== undefined);
const recipientIds = computed(() => (peer.value.kind === 'threads' && !isGroup.value ? peer.value.threadIds : []));
const queuedIds = computed(() => new Set(props.message.queuedThreadIds ?? []));
const time = computed(() => (props.message.createdAt ? formatMessageTime(props.message.createdAt, t('conversation.yesterday')) : ''));
const directionLabel = computed(() => t(props.message.direction === 'to' ? 'projects.message.to' : 'projects.message.from'));
const preview = computed(() => {
  if (props.reports !== undefined) {
    return props.reports.map(({ peer: sender }) => (sender.kind === 'thread' ? sender.title : '')).filter(Boolean).join(', ');
  }
  return lineText(props.message.preview ?? props.message.body);
});
const stateLabel = computed(() => (props.message.state === undefined ? '' : threadStatusLabel(t, props.message.state)));
const expandable = computed(() => !props.headOnly
  && (isGroup.value || props.message.preview !== undefined || props.message.body !== '' || recipientIds.value.length > 0 || (props.message.report?.pins?.length ?? 0) > 0));

const pinScroll = inject(PinScrollKey, () => {});
const headEl = ref<HTMLElement | null>(null);
const toggledAt = ref<number>();
function toggle(): void {
  if (!expandable.value) return;
  toggledAt.value = performance.now();
  emit('toggle', !props.open);
  void nextTick(() => { if (headEl.value) pinScroll(headEl.value, HOLD_MS); });
}
/** The chat's search goes to a match in the folded text. */
function unfold(event: Event): void {
  if (!expandable.value || props.open) return;
  event.preventDefault();
  emit('toggle', true);
}

const isLong = computed(() => props.message.body.length > LONG_TEXT || props.message.body.split('\n').length > LONG_LINES);
const wholeShown = useHistoryState(`message:${props.message.id}:whole`, false);
const isCut = computed(() => isLong.value && !wholeShown.value && !context.searching.value);

const mention = computed(() => /^@(\S[^\n]*)/.exec(props.message.body) !== null
  ? Object.values(props.threadTitles ?? {})
      .filter((title) => title !== '' && props.message.body.startsWith(`@${title}`))
      .toSorted((a, b) => b.length - a.length)[0]
  : undefined);

// The pill drops the "@" the body starts with; copying keeps the body's own text.
function copyBubble(event: ClipboardEvent): void {
  const selection = window.getSelection();
  const bubble = event.currentTarget as HTMLElement;
  if (event.clipboardData === null || selection === null || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!bubble.contains(range.commonAncestorContainer)) return;
  const copy = range.cloneContents();
  const pill = copy.querySelector<HTMLElement>('.mention-thread');
  if (pill === null) return;
  pill.replaceWith(`@${pill.dataset.mentionName ?? pill.textContent ?? ''}`);
  event.preventDefault();
  event.clipboardData.setData('text/plain', copy.textContent ?? '');
}

function openPeer(): void {
  if (peerId.value !== undefined) emit('openPeer', peerId.value, props.message.id);
}
</script>

<template>
  <div v-if="message.forwarded" class="pm-forwarded" :data-message-id="message.id" :data-block-key="`message:${message.id}`">
    <button type="button" class="pm-label" :disabled="linked === false" @click="emit('openPeer', COORDINATOR, message.id)"><Icon name="tower-forwarded-message" size="sm" />{{ t('projects.message.forwardedFrom') }}</button>
    <div class="pm-bubble" :class="{ 'is-marked': highlight }" @copy="copyBubble"><slot name="attachments" /><template v-if="mention"><span class="mention-pill mention-thread" data-mention-kind="thread" :data-mention-name="mention"><span class="mention-pill-icon" aria-hidden="true" v-html="mentionIconSvg('thread', '', mention)" /><span class="mention-pill-name">{{ mention }}</span></span>{{ message.body.slice(mention.length + 1) }}</template><template v-else>{{ message.body }}</template></div>
    <div v-if="message.queued" class="pm-receipt">
      <span class="pm-queue"><span class="pm-queue-label"><Icon name="tower-queued-message" size="sm" />{{ t('projects.message.queued') }}</span><button type="button" class="pm-now" @click="emit('sendNow', message.id)"><Icon name="tower-send-now" size="sm" />{{ t('projects.message.sendNow') }}</button></span>
    </div>
  </div>
  <div
    v-else
    class="pm"
    :class="{ 'is-open': open && expandable, 'is-report': message.report !== undefined && !isGroup, 'is-group': isGroup, 'is-marked': highlight }"
    :data-message-id="message.id" :data-block-key="`message:${message.id}`"
    :data-side="side"
    :data-direction="message.direction"
    @beforematch="unfold"
  >
    <div ref="headEl" class="pm-head" :class="{ 'is-still': !expandable }" @click="toggle">
      <PeerIcon :agent="peerId" :icon="isGroup ? 'tower-report-landed' : 'tower-message-to-several'" tile />
      <span v-if="peer.kind !== 'unknown'" class="pm-dir">{{ directionLabel }}</span>
      <button v-if="canOpenPeer" type="button" class="pm-name" :data-hint="peerName" @click.stop="openPeer">{{ peerName }}</button>
      <span v-else class="pm-name" :data-hint="peerName">{{ peerName }}</span>
      <span v-if="message.withYourMessage" class="pm-with">{{ t('projects.message.withYourMessage') }}</span>
      <button
        v-if="expandable"
        type="button"
        class="pm-toggle"
        :aria-expanded="open"
        :data-hint="t(open ? 'projects.message.close' : 'projects.message.open')"
        :aria-label="[`${t(open ? 'projects.message.close' : 'projects.message.open')}: ${peerName}`, stateLabel].filter(Boolean).join(', ')"
        @click.stop="toggle"
      ><Icon name="chevron-right" /></button>
      <span class="pm-text" :inert="context.searching.value && expandable || undefined">{{ open ? '' : preview }}</span>
      <span class="pm-end">
        <span v-if="queuedIds.size > 0" class="pm-queue"><span class="pm-queue-label"><Icon name="tower-queued-message" size="sm" />{{ t('projects.message.queuedCount', { n: queuedIds.size }) }}</span></span>
        <span v-else-if="message.queued" class="pm-queue"><span class="pm-queue-label"><Icon name="tower-queued-message" size="sm" />{{ t('projects.message.queued') }}</span><button type="button" class="pm-now" @click.stop="emit('sendNow', message.id)"><Icon name="tower-send-now" size="sm" />{{ t('projects.message.sendNow') }}</button></span>
        <span v-if="message.state" class="pm-state" :class="`is-${message.state}`"><ThreadMark :status="message.state" />{{ stateLabel }}</span>
        <span v-if="time" class="pm-time">{{ time }}</span>
      </span>
    </div>
    <FoldBody v-if="expandable" :open="open" :toggled-at="toggledAt" :keep="context.searching.value">
      <div v-if="reports" class="pm-lines">
        <ProjectMessage
          v-for="item in reports"
          :key="item.id"
          :message="item"
          :open="context.unfolded(item.id) === true"
          :side="side"
          :linked="linked"
          :highlight="highlightId === item.id"
          @toggle="emit('toggleReport', item.id, $event)"
          @open-peer="(threadId, messageId) => emit('openPeer', threadId, messageId)"
          @send-now="emit('sendNow', $event)"
        />
      </div>
      <div v-else class="pm-card">
        <div v-if="recipientIds.length > 0" class="pm-names">
          <template v-for="id in recipientIds" :key="id">
            <PeerIcon :agent="id" />
            <button type="button" class="pm-name" :data-hint="threadTitles?.[id] ?? id" @click="emit('openPeer', id, message.id)">{{ threadTitles?.[id] ?? id }}</button>
            <span class="pm-queue"><span v-if="queuedIds.has(id)" class="pm-queue-label"><Icon name="tower-queued-message" size="sm" />{{ t('projects.message.queued') }}</span></span>
          </template>
        </div>
        <div v-if="$slots.default" class="pm-body"><slot /></div>
        <template v-else-if="message.body">
          <div class="pm-body" :class="{ 'is-cut': isCut }"><Markdown :text="message.body" :open-file="bodyLinks.openFile.value" :resolve-file-path="bodyLinks.resolveFilePath.value" :resolve-image="bodyLinks.resolveImage.value" /></div>
          <button v-if="isLong" type="button" class="pm-more" :aria-expanded="!isCut" @click="wholeShown = !wholeShown">
            {{ t(isCut ? 'projects.message.showMore' : 'projects.message.showLess') }}
          </button>
        </template>
        <div v-if="message.report?.pins?.length" class="pm-pins" role="group" :aria-label="t('projects.message.pinnedFiles')">
          <Icon class="pm-pins-icon" name="tower-pin-file" size="sm" />
          <template v-for="pin in message.report.pins" :key="pin.path"><button v-if="opensPin(pin)" type="button" class="pm-pin" :data-hint="pin.path" :aria-description="pin.path" @click="openPin(pin)">{{ pin.name }}</button><span v-else class="pm-pin" :data-hint="pin.path">{{ pin.name }}</span></template>
        </div>
      </div>
    </FoldBody>
  </div>
</template>

<style scoped>
/* One line for both directions, with the geometry of the tool lines around it: 20px rows,
   a 20px icon column and an 8px gap. The text unfolds below it in an outlined card. */
.pm {
  --pm-column: 20px;
  --pm-gap: var(--space-2);
  container-type: inline-size;
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: var(--pm-column);
}
.pm, .pm-bubble { transition: background-color .5s; }
.pm.is-marked { background: var(--color-accent-soft); }
.pm-head { display: flex; align-items: center; gap: var(--pm-gap); min-width: 0; min-height: var(--pm-column); cursor: pointer; user-select: none; }
.pm-head.is-still { cursor: default; }
.pm-head:not(.is-still):hover { color: var(--color-text); }
.pm button { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.pm-head > .peer-icon { --peer-tile: var(--pm-column); }
.pm .pm-toggle { flex: none; display: flex; align-items: center; height: var(--pm-column); margin-left: calc(4px - var(--pm-gap)); color: var(--color-text-faint); }
.pm-toggle :deep(svg) { width: 12px; height: 12px; transition: transform var(--duration-base) var(--ease-out); }
.is-open > .pm-head > .pm-toggle :deep(svg) { transform: rotate(90deg); }
.pm-dir { flex: none; margin-right: -4px; white-space: nowrap; }
.pm .pm-name { flex: 0 1 auto; min-width: 0; overflow: hidden; color: var(--color-text); text-overflow: ellipsis; white-space: nowrap; }
.pm-head > .pm-name { flex-shrink: 0; max-width: 45%; }
button.pm-name:hover, .pm-label:not(:disabled):hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.pm-with { flex: none; white-space: nowrap; }
.pm-text { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pm-end { flex: none; display: inline-flex; align-items: center; gap: 10px; margin-left: auto; white-space: nowrap; }
.pm-time { color: var(--color-text-muted); }
.pm-state { display: inline-flex; align-items: center; gap: 6px; color: var(--color-text); }
.pm-state.is-failed { color: var(--color-danger); }
.pm-state.is-interrupted { color: var(--color-warning); }
.pm-state.is-waiting_on_you { color: var(--color-accent); }
.pm-card {
  margin: 6px 0 10px calc(var(--pm-column) + var(--pm-gap));
  padding: 10px 14px;
  border: max(var(--p-hairline), 1px) solid var(--color-line-strong);
  border-radius: var(--radius-lg);
  color: var(--color-text);
  line-height: 22px;
}
.pm-lines { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; padding: 4px 0 6px calc(var(--pm-column) + var(--pm-gap)); }
.pm-card > * + * { margin-top: 6px; }
.pm-body { min-width: 0; overflow-wrap: anywhere; }
.pm-body :deep(.md .node-slot.node-slot) { padding-top: 8px; }
.pm-body :deep(.md .node-slot.node-slot:first-of-type) { padding-top: 0; }
.pm-body :deep(p) { line-height: 22px; }
.pm-body.is-cut { max-height: 660px; overflow: hidden; mask-image: linear-gradient(#000 calc(100% - 44px), transparent); }
.pm .pm-more { display: block; color: var(--color-text-muted); font-size: var(--text-sm); line-height: 20px; }
.pm .pm-more:hover { color: var(--color-text); }
/* What the turn pinned: one quiet line of file names below the report. */
.pm-pins { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; color: var(--color-text-muted); font-size: var(--text-sm); line-height: 20px; }
.pm-pins-icon { flex: none; margin-right: -6px; color: var(--color-text-faint); }
.pm .pm-pin { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
button.pm-pin:hover { color: var(--color-text); text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
@container (max-width: 520px) {
  .pm[data-direction='from'] > .pm-head > .pm-dir,
  .pm-head > .pm-with,
  .pm-head:has(.pm-state) > .pm-text,
  .pm-state ~ .pm-time { display: none; }
  .pm-head:has(.pm-state) > .pm-name { flex-shrink: 1; max-width: none; }
  .pm-card { margin-left: 0; }
}
@media (max-width: 640px), (hover: none) {
  .pm-head { min-height: 44px; }
  .pm-head > .pm-toggle { height: 44px; }
  .pm-head > button.pm-name { line-height: 44px; }
  .pm-lines { gap: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .pm, .pm-bubble, .pm-toggle :deep(svg) { transition: none; }
}
.pm-queue { flex: none; display: inline-flex; gap: 10px; color: var(--color-text-muted); font-size: var(--text-sm); }
.pm-queue-label, .pm-queue .pm-now { align-items: center; gap: 4px; }
.pm-queue-label { display: inline-flex; }
.pm-queue :deep(.kw-icon) { flex: none; }
.pm-now { display: none; }
:is(.pm, .pm-forwarded):is(:hover, :focus-within) .pm-now { display: inline-flex; }
.pm-queue .pm-now { padding: 0; border: 0; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
@media (hover: none) {
  .pm-now { display: inline-flex; }
  .pm-queue .pm-now { position: relative; }
  .pm-now::before { content: ''; position: absolute; inset: -11px; }
}
.pm-queue .pm-now:hover { text-decoration: underline; text-underline-offset: 3px; }
.pm-names { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; column-gap: var(--space-2); line-height: 26px; }
.pm-names > .pm-name { justify-self: start; max-width: 100%; }
.pm-forwarded { display: flex; flex-direction: column; align-items: flex-end; max-width: min(568px, 88%); margin-left: auto; color: var(--color-text); font-size: var(--text-base); line-height: var(--leading-normal); }
.pm-label { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 5px; padding: 0; border: 0; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--text-sm); line-height: 20px; cursor: pointer; }
.pm-label:disabled { cursor: default; }
.pm-label:not(:disabled):hover { color: var(--color-text); }
.pm-bubble { padding: 10px 12px; border-radius: var(--radius-lg); background: var(--color-user-bubble-bg); overflow-wrap: anywhere; white-space: pre-wrap; }
.pm-bubble.is-marked { background: var(--color-accent-soft); }
.pm-bubble .mention-pill { max-width: 100%; }
.pm-receipt { margin-top: 5px; line-height: 20px; }
.pm button:focus-visible, .pm-label:focus-visible, .pm-now:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; border-radius: var(--radius-xs); }
</style>
