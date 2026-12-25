<script setup lang="ts">
import { Icon, Tooltip } from '../../ui';
import './pluginsRow.css';

defineProps<{ text: string }>();
</script>

<template>
  <Tooltip :text="text" placement="bottom" arrow>
    <span class="ext-override-info" tabindex="0" :aria-label="text">
      <Icon name="info" size="sm" />
    </span>
  </Tooltip>
</template>
