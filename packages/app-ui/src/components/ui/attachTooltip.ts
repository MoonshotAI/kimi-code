import { h, render } from 'vue';
import TooltipBubble from './TooltipBubble.vue';

export function attachTooltip(target: HTMLElement, text: string): () => void {
  const container = document.createElement('div');
  render(h(TooltipBubble, { target, text }), container);
  return () => render(null, container);
}
