<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { figureMarkup, figureOf, figureViewBox, type EmptyKind } from './figures';
import { useFigureMotion } from './figureMotion';

const props = withDefaults(defineProps<{ kind: EmptyKind; moving?: boolean }>(), { moving: undefined });

const id = `project-figure-${useId()}`;
const root = ref<SVGSVGElement | null>(null);
const name = computed(() => figureOf(props.kind));
const markup = computed(() => figureMarkup(name.value, id));
const { moving: own } = useFigureMotion(root, () => false);
</script>

<template>
  <svg
    ref="root"
    class="project-figure"
    :class="[`is-${name}`, { 'is-moving': moving ?? own }]"
    :viewBox="figureViewBox(name)"
    :data-figure="name"
    aria-hidden="true"
    v-html="markup"
  />
</template>

<style src="./figures.css"></style>
