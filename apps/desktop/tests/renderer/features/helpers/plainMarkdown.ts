import { defineComponent, h } from 'vue';

export * from '../../../../src/renderer/markdown/lib/tableSelection';
export * from '../../../../src/renderer/markdown/lib/historyImages';

export const Markdown = defineComponent({
  props: { text: { type: String, default: '' } },
  setup: (props) => () => h('div', props.text.split('\n\n').map((paragraph) => h('p', paragraph))),
});
