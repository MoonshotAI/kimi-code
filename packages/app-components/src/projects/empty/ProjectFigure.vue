<script setup lang="ts">
import { computed, useId } from 'vue';
import { figureMarkup, figureViewBox, type FigureName } from './figures';

const props = defineProps<{ name: FigureName; moving?: boolean }>();

const id = `project-figure-${useId()}`;
const markup = computed(() => figureMarkup(props.name, id));
</script>

<template>
  <svg
    class="project-figure"
    :class="[`is-${name}`, { 'is-moving': moving }]"
    :viewBox="figureViewBox(name)"
    :data-figure="name"
    aria-hidden="true"
    v-html="markup"
  />
</template>

<style src="./figures.css"></style>
