<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { formatMessageTime } from '../../core/lib';
import { Markdown } from '../../markdown';
import { Icon } from '../../ui';
import { mentionIconSvg } from '../../editor/features/mention';
import { panelApiKey } from '../../client/panel';
import { useProjectPane } from '../../client/composables';
import { projectsStore, sessionsStore } from '../../client/stores';
import { PIN_FILE_ID_PREFIX } from '../projects/fileItems';
import type { AppProjectReportPin } from '../../core/api';
import PeerIcon from './PeerIcon.vue';
import { previewText, type ProjectMessageView, type ProjectReportItem } from './projectMessageView';
import { useProjectChatContext, useWriterFileLinks } from './projectChatContext';
import { createCwdAssumedResolver, imageSourceIn } from './turnFilePathIndex';
import { ResolveImageKey } from '../../core/contracts';

const props = defineProps<{
  message: ProjectMessageView;
  open: boolean;
  side: 'chat' | 'thread';
  reports?: readonly ProjectReportItem[];
  openReportIds?: readonly string[];
  threadTitles?: Readonly<Record<string, string>>;
  highlight?: boolean;
  highlightId?: string;
  linked?: boolean;
  /** Only the head: the text stands right above the card already. */
  headOnly?: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
  toggleReport: [id: string];
  openPeer: [threadId: string, messageId?: string];
  sendNow: [messageId: string];
}>();

const { t } = useI18n();
const panelApi = inject(panelApiKey, undefined);

const paneSessionId = computed(() => sessionsStore().activeSessionId ?? undefined);
const pane = useProjectPane(paneSessionId);

function pinnedFolderId(pin: AppProjectReportPin): string | undefined {
  const projectId = sessionsStore().sessions.find((session) => session.id === paneSessionId.value)?.projectId;
  const pinned = projectId ? projectsStore().detailById[projectId]?.pins.find((item) => item.kind === 'folder' && item.path === pin.path) : undefined;
  return pinned === undefined ? undefined : `${PIN_FILE_ID_PREFIX}${pinned.id}`;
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
const SHOWN_LINES = 3;
const LINE_HEIGHT = 22;

const peer = computed(() => props.message.peer);
const peerName = computed(() => {
  switch (peer.value.kind) {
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
const resolveImage = inject(ResolveImageKey, undefined);
const reportResolvers = computed(() => new Map((props.reports ?? []).map((item) => {
  const folder = context.folderOf(item.threadId);
  return [item.id, folder === undefined ? undefined : createCwdAssumedResolver(folder)] as const;
})));
const reportImages = computed(() => new Map([...reportResolvers.value].map(([id, resolve]) =>
  [id, resolve === undefined || resolveImage === undefined ? undefined : (src: string) => resolveImage(imageSourceIn(src, resolve))] as const)));
const canOpenPeer = computed(() => props.linked !== false && peerId.value !== undefined);
const isGroup = computed(() => props.reports !== undefined);
const recipientIds = computed(() => (peer.value.kind === 'threads' && !isGroup.value ? peer.value.threadIds : []));
const queuedIds = computed(() => new Set(props.message.queuedThreadIds ?? []));
const namesOpen = ref(false);
const time = computed(() => (props.message.createdAt ? formatMessageTime(props.message.createdAt, t('conversation.yesterday')) : ''));
const directionLabel = computed(() => t(props.message.direction === 'to' ? 'projects.message.to' : 'projects.message.from'));
const finished = computed(() => props.message.report !== undefined || isGroup.value);
const stamp = computed(() => {
  if (!finished.value) return time.value;
  return time.value ? t('projects.message.finishedAt', { time: time.value }) : t('projects.message.finished');
});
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

const bodyRef = ref<HTMLElement | null>(null);
const overflows = ref(false);
const isLong = ref(false);
let observer: ResizeObserver | undefined;

function measure(): void {
  const body = bodyRef.value;
  if (body === null || isGroup.value) return;
  const tall = body.clientHeight === 0
    ? props.message.body.length > 240 || props.message.body.trim().split('\n').length > SHOWN_LINES
    : body.scrollHeight > (props.open ? SHOWN_LINES * LINE_HEIGHT : body.clientHeight) + 1;
  if (props.open) isLong.value = tall;
  else overflows.value = tall;
}

watch(bodyRef, (body) => {
  observer?.disconnect();
  observer = undefined;
  if (body === null) return;
  measure();
  if (typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(measure);
  observer.observe(body);
}, { flush: 'post' });
onBeforeUnmount(() => observer?.disconnect());
watch(() => [props.message.body, props.open], () => void nextTick(measure));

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
    :class="{ 'is-open': open, 'is-report': message.report !== undefined && !isGroup, 'is-group': isGroup, 'is-marked': highlight }"
    :data-message-id="message.id" :data-block-key="`message:${message.id}`"
    :data-side="side"
    :data-direction="message.direction"
  >
    <div class="pm-head">
      <PeerIcon :agent="peerId" :icon="isGroup ? 'tower-report-landed' : 'tower-message-to-several'" tile />
      <span class="pm-dir">{{ directionLabel }}</span>
      <button v-if="canOpenPeer" type="button" class="pm-name" :data-hint="peerName" @click="openPeer">{{ peerName }}</button>
      <button v-else-if="recipientIds.length > 0" type="button" class="pm-name pm-many" :aria-expanded="namesOpen" @click="namesOpen = !namesOpen">
        <span class="pm-many-text">{{ peerName }}</span><Icon name="chevron-right" />
      </button>
      <span v-else class="pm-name" :data-hint="peerName">{{ peerName }}</span>
      <span v-if="message.withYourMessage" class="pm-state">{{ t('projects.message.withYourMessage') }}</span>
      <span class="pm-end">
        <span v-if="queuedIds.size > 0" class="pm-queue"><span class="pm-queue-label"><Icon name="tower-queued-message" size="sm" />{{ t('projects.message.queuedCount', { n: queuedIds.size }) }}</span></span>
        <span v-else-if="message.queued" class="pm-queue"><span class="pm-queue-label"><Icon name="tower-queued-message" size="sm" />{{ t('projects.message.queued') }}</span><button type="button" class="pm-now" @click="emit('sendNow', message.id)"><Icon name="tower-send-now" size="sm" />{{ t('projects.message.sendNow') }}</button></span>
        <span v-if="stamp" class="pm-time">{{ stamp }}</span>
      </span>
    </div>
    <div v-if="namesOpen && recipientIds.length > 0" class="pm-names">
      <template v-for="id in recipientIds" :key="id">
        <PeerIcon :agent="id" />
        <button type="button" class="pm-name" @click="emit('openPeer', id, message.id)">{{ threadTitles?.[id] ?? id }}</button>
        <span class="pm-queue"><span v-if="queuedIds.has(id)" class="pm-queue-label"><Icon name="tower-queued-message" size="sm" />{{ t('projects.message.queued') }}</span></span>
      </template>
    </div>
    <div v-if="reports" class="pm-subs">
      <div v-for="item in reports" :key="item.id" class="pm-sub" :class="{ 'is-open': openReportIds?.includes(item.id), 'is-marked': highlightId === item.id }" :data-message-id="item.id" :data-block-key="`message:${item.id}`">
        <div class="pm-sub-head" @click="emit('toggleReport', item.id)">
          <PeerIcon :agent="item.threadId" tile />
          <button type="button" class="pm-name" :data-hint="item.title" @click.stop="emit('openPeer', item.threadId, item.id)">{{ item.title }}</button>
          <span class="pm-text">{{ openReportIds?.includes(item.id) ? '' : previewText(item.body) }}</span>
          <button
            type="button"
            class="pm-toggle"
            :aria-expanded="openReportIds?.includes(item.id) === true"
            :data-hint="t(openReportIds?.includes(item.id) ? 'projects.message.close' : 'projects.message.open')"
            :aria-label="`${t(openReportIds?.includes(item.id) ? 'projects.message.close' : 'projects.message.open')}: ${item.title}`"
            @click.stop="emit('toggleReport', item.id)"
          ><Icon name="chevron-right" /></button>
        </div>
        <div v-if="openReportIds?.includes(item.id)" class="pm-sub-body">
          <Markdown :text="item.body" :open-file="reportResolvers.get(item.id) && bodyLinks.panelOpenFile" :resolve-file-path="reportResolvers.get(item.id)" :resolve-image="reportImages.get(item.id)" />
          <div v-if="item.pins?.length" class="pm-pins" role="group" :aria-label="t('projects.message.pinnedFiles')">
            <Icon class="pm-pins-icon" name="tower-pin-file" size="sm" />
            <template v-for="pin in item.pins" :key="pin.path"><button v-if="opensPin(pin)" type="button" class="pm-pin" :data-hint="pin.path" :aria-description="pin.path" @click="openPin(pin)">{{ pin.name }}</button><span v-else class="pm-pin" :data-hint="pin.path">{{ pin.name }}</span></template>
          </div>
        </div>
      </div>
    </div>
    <template v-else-if="!headOnly">
      <div ref="bodyRef" class="pm-body" :class="{ 'is-cut': !open }"><Markdown :text="message.body" :open-file="bodyLinks.openFile.value" :resolve-file-path="bodyLinks.resolveFilePath.value" :resolve-image="bodyLinks.resolveImage.value" /></div>
      <button v-if="isLong || overflows" type="button" class="pm-more" :aria-expanded="open" @click="emit('toggle')">
        {{ t(open ? 'projects.message.showLess' : 'projects.message.showMore') }}
      </button>
      <div v-if="message.report?.pins?.length" class="pm-pins" role="group" :aria-label="t('projects.message.pinnedFiles')">
        <Icon class="pm-pins-icon" name="tower-pin-file" size="sm" />
        <template v-for="pin in message.report?.pins" :key="pin.path"><button v-if="opensPin(pin)" type="button" class="pm-pin" :data-hint="pin.path" :aria-description="pin.path" @click="openPin(pin)">{{ pin.name }}</button><span v-else class="pm-pin" :data-hint="pin.path">{{ pin.name }}</span></template>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* One outlined card for both directions: the chat's own background shows, so it
   reads neither as the user's grey bubble nor as a bare tool step. */
.pm {
  position: relative;
  padding: 10px 14px;
  border: max(var(--p-hairline), 1px) solid var(--color-line-strong);
  border-radius: var(--radius-lg);
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 22px;
}
.pm, .pm-sub, .pm-bubble { transition: background-color .5s; }
.pm.is-marked, .pm-sub.is-marked { background: var(--color-accent-soft); }
.pm-head, .pm-sub-head { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.pm-sub-head { cursor: pointer; }
.pm button { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.pm-dir { flex: none; color: var(--color-text-muted); white-space: nowrap; }
.pm-name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-medium); }
.pm .pm-many { display: inline-flex; align-items: center; gap: 4px; }
.pm-many-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.pm-many :deep(svg) { flex: none; width: 12px; height: 12px; color: var(--color-text-faint); }
.pm-many[aria-expanded='true'] :deep(svg) { transform: rotate(90deg); }
button.pm-name:hover, .pm-label:not(:disabled):hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.pm-state { flex: none; color: var(--color-text-muted); white-space: nowrap; }
.pm-end { flex: none; display: inline-flex; align-items: center; gap: 10px; margin-left: auto; padding-left: var(--space-2); white-space: nowrap; }
/* Same face as the time in a reply's action row. */
.pm-time { color: var(--color-text-muted); font-size: var(--text-base); line-height: 20px; }
.pm-body, .pm-subs, .pm-names { margin-top: 6px; }
.pm-body { min-width: 0; overflow-wrap: anywhere; }
.pm-body :deep(.md .node-slot.node-slot) { padding-top: 8px; }
.pm-body :deep(.md .node-slot.node-slot:first-of-type) { padding-top: 0; }
.pm-body :deep(p) { line-height: 22px; }
/* Three whole lines: every piece of the text runs inline at one line height,
   so the clamp never cuts a line in half. */
.pm-body.is-cut { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; max-height: 66px; overflow: hidden; }
.pm-body.is-cut :deep(*) { line-height: 22px; }
.pm-body.is-cut :deep(:is(.md, .markdown-renderer, .node-slot, .node-content, p, ul, ol, li, blockquote, h1, h2, h3, h4, h5, h6, pre, table, tr, td, th, div)) { display: inline; margin: 0; padding: 0; font-size: inherit; }
.pm-body.is-cut :deep(.node-slot + .node-slot)::before,
.pm-body.is-cut :deep(li + li)::before { content: " "; }
.pm .pm-more { display: block; margin-top: 4px; color: var(--color-text-muted); font-size: var(--text-sm); line-height: 20px; }
.pm .pm-more:hover { color: var(--color-text); }
.pm-sub { margin: 0 -6px; padding: 2px 6px; border-radius: var(--radius-sm); }
.pm-sub .peer-icon { --peer-tile: 20px; }
.pm-sub-head > .pm-name { font-weight: 450; }
.pm-text { flex: 1; min-width: 0; overflow: hidden; color: var(--color-text-muted); text-overflow: ellipsis; white-space: nowrap; }
.pm .pm-toggle { flex: none; display: flex; color: var(--color-text-faint); border-radius: var(--radius-xs); }
.pm-toggle :deep(svg) { width: 12px; height: 12px; }
.pm-sub.is-open .pm-toggle { transform: rotate(90deg); }
.pm-sub-body { padding: 2px 0 6px 28px; overflow-wrap: anywhere; }
/* What the turn pinned: one quiet line of file names below the report. */
.pm-pins { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; margin-top: 6px; color: var(--color-text-muted); font-size: var(--text-sm); line-height: 20px; }
.pm-pins-icon { flex: none; margin-right: -6px; color: var(--color-text-faint); }
.pm .pm-pin { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
button.pm-pin:hover { color: var(--color-text); text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
@media (prefers-reduced-motion: reduce) {
  .pm, .pm-sub, .pm-bubble { transition: none; }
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
.pm-names > .pm-name { justify-self: start; max-width: 100%; font-weight: 450; }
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
