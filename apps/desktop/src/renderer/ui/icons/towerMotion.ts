import { defineComponent, h, inject, onMounted, ref, type Component, type InjectionKey } from 'vue';
import { TOWER_MOTION, type TowerMotionSpec } from './towerMotionShapes';
import './towerMotion.css';

export interface TowerLineGate {
  claim(line: string, icon: string): boolean;
}

export const TowerLineGateKey: InjectionKey<TowerLineGate> = Symbol('TowerLineGate');

const HOST = 'button, a[href], summary, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="treeitem"]';
const STROKE = 'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';

function settled(svg: SVGSVGElement): Promise<unknown> {
  const animations = typeof svg.getAnimations === 'function' ? svg.getAnimations({ subtree: true }) : [];
  return Promise.allSettled(animations.map((animation) => animation.finished));
}

function play(svg: SVGSVGElement): void {
  if (svg.hasAttribute('data-tm-play')) return;
  svg.setAttribute('data-tm-play', '');
  void settled(svg).then(() => svg.removeAttribute('data-tm-play'));
}

function playIn(host: Element): void {
  for (const svg of host.querySelectorAll<SVGSVGElement>('svg.tm[data-tm="act"]')) {
    if (svg.closest(HOST) === host) play(svg);
  }
}

function onPointerOver(event: PointerEvent): void {
  const from = event.relatedTarget instanceof Node ? event.relatedTarget : null;
  let host = event.target instanceof Element ? event.target.closest(HOST) : null;
  while (host) {
    if (from === null || !host.contains(from)) playIn(host);
    host = host.parentElement?.closest(HOST) ?? null;
  }
}

function onFocusIn(event: FocusEvent): void {
  const target = event.target;
  if (!(target instanceof Element) || !target.matches(':focus-visible')) return;
  const host = target.closest(HOST);
  if (host) playIn(host);
}

let listening = false;
function listen(): void {
  if (listening || typeof document === 'undefined') return;
  listening = true;
  document.addEventListener('pointerover', onPointerOver, { capture: true, passive: true });
  document.addEventListener('focusin', onFocusIn, { capture: true, passive: true });
}

function lineKey(svg: Element): string | null {
  return svg.closest('[data-scroll-anchor-id]')?.getAttribute('data-scroll-anchor-id')
    ?? svg.closest('[data-row-key]')?.getAttribute('data-row-key')
    ?? null;
}

function settle(svg: SVGSVGElement, name: string, spec: TowerMotionSpec, gate: TowerLineGate | null): void {
  const host = svg.closest(HOST);
  if (gate && spec.draw && !host) {
    const key = lineKey(svg);
    if (key !== null && gate.claim(key, name)) {
      svg.setAttribute('data-tm', 'draw');
      void settled(svg).then(() => svg.removeAttribute('data-tm'));
    }
    return;
  }
  if (spec.act) {
    svg.setAttribute('data-tm', 'act');
    listen();
  }
}

function stillInner(svg: string): string {
  return /<svg\b[^>]*>([\s\S]*)<\/svg>\s*$/.exec(svg)?.[1] ?? '';
}

function motionIcon(name: string, svg: string, spec: TowerMotionSpec): Component {
  const markup = `<g class="tm-s">${stillInner(svg)}</g>`
    + (spec.parts ? `<g class="tm-p" ${STROKE}>${spec.parts}</g>` : '')
    + (spec.draw ? `<g class="tm-d" ${STROKE}>${spec.draw}</g>` : '');
  return defineComponent({
    name: 'TowerMotionIcon',
    setup(_, { attrs }) {
      const gate = inject(TowerLineGateKey, null);
      const root = ref<SVGSVGElement | null>(null);
      onMounted(() => {
        if (root.value && !spec.loop) settle(root.value, name, spec, gate);
      });
      return () => {
        const loop = spec.loop === true && (spec.whileRunning !== true || attrs['data-running'] !== undefined);
        return h('svg', {
          ref: root,
          xmlns: 'http://www.w3.org/2000/svg',
          viewBox: '0 0 24 24',
          fill: 'none',
          class: ['tm', `tm-${name}`, { 'tm-loop': loop }],
          innerHTML: markup,
        });
      };
    },
  });
}

export function withTowerMotion<T extends Record<string, { component: Component; svg: string }>>(icons: T): T {
  const out = { ...icons };
  for (const [name, spec] of Object.entries(TOWER_MOTION)) {
    const entry = out[name];
    if (entry) (out as Record<string, { component: Component; svg: string }>)[name] = { ...entry, component: motionIcon(name, entry.svg, spec) };
  }
  return out;
}
