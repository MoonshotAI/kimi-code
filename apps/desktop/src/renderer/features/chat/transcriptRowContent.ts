import { defineComponent, type PropType, type VNode } from 'vue';

export type RowRenderer = (scope: { item: any; index: number }) => VNode[] | undefined;

export default defineComponent({
  name: 'TranscriptRowContent',
  props: {
    item: { type: null as unknown as PropType<unknown>, required: true },
    index: { type: Number, required: true },
    revision: { type: String, default: '' },
    render: { type: Function as PropType<RowRenderer>, required: true },
  },
  setup(props) {
    return () => props.render({ item: props.item, index: props.index });
  },
});
