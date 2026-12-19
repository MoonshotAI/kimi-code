import { computed, nextTick, shallowReactive, watchEffect, type Ref } from 'vue';
import { effectiveFontPrefs, quoteFontFamily, useFontPrefs, useIsDark } from '@moonshot-ai/app-core/composables';
import { readTerminalTheme, TERMINAL_MINIMUM_CONTRAST_RATIO } from '@moonshot-ai/app-ui';
import type { TerminalInstance } from './terminalInstances';
import { useTerminalScreenReader } from './useTerminalScreenReader';

const TERMINAL_FONT =
  'ui-monospace, "SF Mono", SFMono-Regular, Menlo, "Cascadia Mono", Consolas, "Symbols Nerd Font Mono", "MesloLGS NF", "MesloLGS Nerd Font Mono", "JetBrainsMono Nerd Font Mono", "Hack Nerd Font Mono", "FiraCode Nerd Font Mono", monospace';

function tokenPx(name: string, fallback: number): number {
  if (typeof document === 'undefined') return fallback;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;';
  probe.style.fontSize = `var(${name})`;
  document.body.appendChild(probe);
  const px = Number.parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  return Number.isFinite(px) && px > 0 ? px : fallback;
}

export function terminalFonts() {
  const { fontPrefs } = useFontPrefs();
  const terminalPrefs = computed(() => effectiveFontPrefs(fontPrefs.value, 'terminal'));
  function terminalFontFamily(): string {
    const families = terminalPrefs.value.families;
    if (families.length === 0) return TERMINAL_FONT;
    return `${families.map(quoteFontFamily).join(', ')}, ${TERMINAL_FONT}`;
  }

  function terminalFontSize(): number {
    return terminalPrefs.value.size ?? tokenPx('--md-b2', 13);
  }

  return { terminalPrefs, terminalFontFamily, terminalFontSize };
}

export async function loadTerminal() {
  const [{ Terminal: XTermCtor }, { FitAddon: FitAddonCtor }, { WebLinksAddon: WebLinksAddonCtor }, { WebglAddon: WebglAddonCtor }] =
    await Promise.all([
      import('@xterm/xterm'),
      import('@xterm/addon-fit'),
      import('@xterm/addon-web-links'),
      import('@xterm/addon-webgl'),
    ]);
  try {
    await document.fonts?.ready;
  } catch {}
  return (host: HTMLElement): TerminalInstance => {
    const { terminalScreenReader } = useTerminalScreenReader();
    const { terminalFontFamily, terminalFontSize } = terminalFonts();
    const next = new XTermCtor({
      cursorBlink: true,
      convertEol: true,
      fontFamily: terminalFontFamily(),
      fontSize: terminalFontSize(),
      lineHeight: 1.1,
      letterSpacing: 0,
      scrollback: 4000,
      screenReaderMode: terminalScreenReader.value,
      minimumContrastRatio: TERMINAL_MINIMUM_CONTRAST_RATIO,
      theme: readTerminalTheme(useIsDark().value),
    });
    const fit = new FitAddonCtor();
    next.loadAddon(fit);
    next.loadAddon(
      new WebLinksAddonCtor((_event, uri) => {
        window.open(uri, '_blank', 'noopener');
      }),
    );
    try {
      next.open(host);
    } catch (error) {
      next.dispose();
      throw error;
    }
    try {
      const webgl = new WebglAddonCtor();
      webgl.onContextLoss(() => webgl.dispose());
      next.loadAddon(webgl);
    } catch {}
    return { term: next, fit };
  };
}

type Target = 'tabs' | 'panelTabs';
interface Area {
  element: HTMLElement;
  reserved: number;
}
const areas = shallowReactive(new Map<Target, Area>());

export function useTerminalArea(target: Target, host: Ref<HTMLElement | null>, unavailable: () => boolean | undefined, inset?: Ref<number>): void {
  watchEffect((onCleanup) => {
    if (!host.value || unavailable()) return;
    areas.set(target, { element: host.value, reserved: inset?.value ?? 0 });
    onCleanup(() => { areas.delete(target); });
  }, { flush: 'post' });
}

export interface TerminalGrid {
  cols: number;
  rows: number;
  instance?: TerminalInstance;
}

async function waitForArea(target: Target, valid: () => boolean): Promise<Area | null> {
  let stop: (() => void) | undefined;
  try {
    return await new Promise<Area | null>((resolve) => {
      stop = watchEffect((onCleanup) => {
        if (!valid()) return resolve(null);
        const area = areas.get(target);
        if (!area) return;
        const { element, reserved } = area;
        const ready = () => element.clientWidth > 0 && element.clientHeight > reserved;
        if (ready()) return resolve(area);
        const observer = new ResizeObserver(() => {
          if (ready()) resolve(area);
        });
        observer.observe(element);
        onCleanup(() => observer.disconnect());
      }, { flush: 'post' });
    });
  } finally {
    stop?.();
  }
}

export async function prepareTerminal(target: Target, valid: () => boolean): Promise<TerminalGrid | null> {
  const open = await loadTerminal();
  await nextTick();
  const area = await waitForArea(target, valid);
  if (!area || !valid()) return null;

  const host = document.createElement('div');
  host.className = 'terminal-startup';
  host.inert = true;
  host.style.cssText = 'position:fixed;visibility:hidden;overflow:hidden;inset:0 auto auto 0';
  host.style.width = `${area.element.clientWidth}px`;
  host.style.height = `${area.element.clientHeight - area.reserved}px`;
  area.element.appendChild(host);
  let instance: TerminalInstance | undefined;
  try {
    instance = open(host);
    const size = instance.fit.proposeDimensions();
    if (!size || !Number.isInteger(size.cols) || !Number.isInteger(size.rows) || size.cols < 1 || size.rows < 1) throw new Error('Cannot measure terminal cells');
    instance.term.resize(size.cols, size.rows);
    return { ...size, instance };
  } catch (error) {
    instance?.term.dispose();
    throw error;
  } finally {
    host.remove();
  }
}
