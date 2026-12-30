<script setup lang="ts">
import type { TurnAttachment } from '../../core/client/types';
import { attachmentIconSvg } from '../../editor/features/attachment';
import { truncateMentionName } from '../../editor/features/mention';

defineProps<{ attachments: readonly TurnAttachment[] }>();
</script>

<template>
  <div class="u-atts">
    <template v-for="(att, ai) in attachments" :key="ai">
      <button
        v-if="att.url !== ''"
        type="button"
        class="attachment-pill attachment-file"
        :data-attachment-id="att.fileId ?? att.name ?? ''"
        data-attachment-kind="file"
        :data-attachment-name="att.name ?? ''"
        :data-attachment-url="att.url"
        :data-attachment-file-id="att.fileId"
        :data-attachment-media-type="att.mediaType"
        :data-attachment-size="att.size"
        :aria-label="att.name"
      ><span class="attachment-pill-icon" aria-hidden="true" v-html="attachmentIconSvg()" /><span class="attachment-pill-name">{{ truncateMentionName(att.name ?? '') }}</span></button>
      <span
        v-else
        class="attachment-pill attachment-file"
        :data-attachment-id="att.fileId ?? att.name ?? ''"
        data-attachment-kind="file"
        :data-attachment-name="att.name ?? ''"
        :data-attachment-file-id="att.fileId"
        :data-attachment-media-type="att.mediaType"
        :data-attachment-size="att.size"
        :aria-label="att.name"
      ><span class="attachment-pill-icon" aria-hidden="true" v-html="attachmentIconSvg()" /><span class="attachment-pill-name">{{ truncateMentionName(att.name ?? '') }}</span></span>
    </template>
  </div>
</template>

<style scoped>
.u-atts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  margin-bottom: var(--space-2);
}
.u-atts button.attachment-pill {
  appearance: none;
  border: none;
  background: none;
  padding-block: 0;
  font-family: inherit;
  font-size: inherit;
}
</style>
