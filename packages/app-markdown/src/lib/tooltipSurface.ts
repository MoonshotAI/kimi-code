import { effectScope, watch } from 'vue';
import { anyMenuOpen, ensurePointerTracking } from '@moonshot-ai/app-ui';

export function mountTooltipSurface(options: {
  started: boolean;
  styleId: string;
  styleText: string;
  bubbleClass: string;
  onPointerMove: (event: PointerEvent) => void;
  onMouseout: (event: MouseEvent) => void;
  onFocusin: (event: FocusEvent) => void;
  onFocusout: (event: FocusEvent) => void;
  hide: () => void;
}): HTMLDivElement | null {
  if (options.started || typeof document === 'undefined') return null;
  ensurePointerTracking();
  if (!document.getElementById(options.styleId)) {
    const style = document.createElement('style');
    style.id = options.styleId;
    style.textContent = options.styleText;
    document.head.appendChild(style);
  }
  const bubble = document.createElement('div');
  bubble.className = `ui-tip-surface ${options.bubbleClass}`;
  bubble.classList.add('ui-tip-surface', options.bubbleClass);
  bubble.setAttribute('aria-hidden', 'true');

  document.addEventListener('pointermove', options.onPointerMove, { passive: true });
  document.addEventListener('mouseout', options.onMouseout);
  document.addEventListener('focusin', options.onFocusin);
  document.addEventListener('focusout', options.onFocusout);
  window.addEventListener('resize', options.hide);
  effectScope(true).run(() => {
    watch(anyMenuOpen, (open) => {
      if (open) options.hide();
    });
  });
  return bubble;
}
