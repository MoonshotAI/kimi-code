import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue';
import { PREVIEW_CHAT_WINDOW_NAME, type PreviewChatBridge } from '../../shared/preview-chat';

export function useNativePreviewChat(active: Ref<boolean>, anchor: Ref<HTMLElement | null>): Ref<HTMLElement | null> {
  const host = shallowRef<HTMLElement | null>(null);
  const popup = shallowRef<Window | null>(null);
  const ready = ref(false);
  const bridge = (window as { kimiDesktop?: PreviewChatBridge }).kimiDesktop;
  const enabled = computed(() => active.value && bridge?.previewChatSupported === true);
  let dispose = (): void => {};

  watch(enabled, async (value) => {
    if (!value) {
      ready.value = false;
      await nextTick();
      if (!enabled.value) await bridge?.previewChatSetVisible(false);
      return;
    }
    if (popup.value === null || popup.value.closed) {
      dispose();
      const child = window.open('about:blank', PREVIEW_CHAT_WINDOW_NAME);
      if (child === null) throw new Error('Unable to open the preview chat window');
      popup.value = child;
      const doc = child.document;
      const base = doc.createElement('base');
      base.href = document.baseURI;
      doc.head.append(base);
      const copiedStyles = doc.createElement('div');
      doc.head.append(copiedStyles);
      const copyStyles = (): void => {
        copiedStyles.replaceChildren(...[...document.querySelectorAll('style, link[rel="stylesheet"]')].map(node => node.cloneNode(true)));
      };
      copyStyles();
      const styleObserver = new MutationObserver(copyStyles);
      styleObserver.observe(document.head, { subtree: true, childList: true, characterData: true, attributes: true });
      const copyAppearance = (): void => {
        for (const attribute of document.documentElement.attributes) doc.documentElement.setAttribute(attribute.name, attribute.value);
        doc.documentElement.classList.remove('browser-see-through');
        doc.documentElement.style.background = 'transparent';
        doc.documentElement.style.setProperty('--preview-chat-viewport-height', `${window.innerHeight}px`);
      };
      copyAppearance();
      const appearanceObserver = new MutationObserver(copyAppearance);
      appearanceObserver.observe(document.documentElement, { attributes: true });
      doc.body.style.cssText = 'margin:0;background:transparent;overflow:hidden';
      const target = doc.createElement('div');
      target.className = 'native-preview-chat-host';
      target.style.cssText = 'position:absolute;bottom:16px;left:50%;transform:translateX(-50%);display:flex;justify-content:center';
      doc.body.append(target);
      host.value = target;
      let frame = 0;
      let previousBounds = '';
      const measure = async (): Promise<void> => {
        frame = 0;
        if (!enabled.value || child.closed || anchor.value === null) return;
        const panel = anchor.value.getBoundingClientRect();
        const width = `${Math.max(0, Math.min(760, panel.width - 32))}px`;
        if (target.style.width !== width) target.style.width = width;
        const viewportHeight = `${window.innerHeight}px`;
        if (doc.documentElement.style.getPropertyValue('--preview-chat-viewport-height') !== viewportHeight) doc.documentElement.style.setProperty('--preview-chat-viewport-height', viewportHeight);
        const surface = target.querySelector<HTMLElement>('[data-preview-chat-open="true"]') ?? target.querySelector<HTMLElement>('.preview-chat-launcher');
        if (surface === null) return;
        const rect = surface.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const bounds = {
          x: Math.round(panel.x + (panel.width - rect.width - 32) / 2),
          y: Math.round(Math.max(panel.y, panel.bottom - rect.height - 32)),
          width: Math.ceil(rect.width + 32),
          height: Math.ceil(Math.min(panel.height, rect.height + 32)),
        };
        const key = JSON.stringify(bounds);
        if (key !== previousBounds) {
          previousBounds = key;
          await bridge?.previewChatSetBounds(bounds);
        }
        if (enabled.value) await bridge?.previewChatSetVisible(true);
      };
      const schedule = (): void => {
        if (!frame) frame = requestAnimationFrame(() => { void measure(); });
      };
      const contentObserver = new MutationObserver(schedule);
      contentObserver.observe(target, { subtree: true, childList: true, attributes: true, characterData: true });
      const resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(target);
      const stopAnchor = watch(anchor, (element, previous) => {
        if (previous) resizeObserver.unobserve(previous);
        if (element) resizeObserver.observe(element);
        schedule();
      }, { immediate: true });
      const stopActive = watch(enabled, schedule);
      window.addEventListener('resize', schedule);
      child.addEventListener('resize', schedule);
      dispose = () => {
        cancelAnimationFrame(frame);
        styleObserver.disconnect();
        appearanceObserver.disconnect();
        contentObserver.disconnect();
        resizeObserver.disconnect();
        stopAnchor();
        stopActive();
        window.removeEventListener('resize', schedule);
        child.removeEventListener('resize', schedule);
      };
    }
    if (enabled.value) ready.value = true;
  }, { immediate: true });

  onBeforeUnmount(() => {
    ready.value = false;
    dispose();
    void nextTick(() => bridge?.previewChatClose());
  });

  return computed(() => enabled.value && ready.value ? host.value : null);
}
