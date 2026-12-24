import type { View, WebContents, WebContentsView } from 'electron';

export interface ContentViewContainer {
  readonly children: readonly View[];
  addChildView(view: View, index?: number): void;
  removeChildView(view: View): void;
}

export interface WindowViewStackHost {
  readonly contentView: ContentViewContainer;
  readonly hostView?: View;
  readonly webContents?: WebContents;
  isDestroyed(): boolean;
}

function contentsOf(view: View): WebContents | undefined {
  return (view as Partial<WebContentsView>).webContents;
}

function anchoredViews(current: readonly View[], desired: readonly View[]): Set<View> {
  const rank = new Map<View, number>();
  desired.forEach((view, index) => rank.set(view, index));
  const present = current.filter((view) => rank.has(view));
  const count = present.length;
  if (count === 0) return new Set();
  const lengths = Array.from({ length: count }, () => 1);
  const previous = Array.from({ length: count }, () => -1);
  let bestEnd = 0;
  for (let i = 1; i < count; i++) {
    const rankI = rank.get(present[i]!)!;
    for (let j = 0; j < i; j++) {
      if (rank.get(present[j]!)! < rankI && lengths[j]! + 1 > lengths[i]!) {
        lengths[i] = lengths[j]! + 1;
        previous[i] = j;
      }
    }
    if (lengths[i]! > lengths[bestEnd]!) bestEnd = i;
  }
  const anchored = new Set<View>();
  for (let cursor = bestEnd; cursor !== -1; cursor = previous[cursor]!) {
    anchored.add(present[cursor]!);
  }
  return anchored;
}

export class WindowViewStack {
  private hostView: View | null = null;
  private readonly pageViews: View[] = [];
  private controlView: View | null = null;
  private controlTarget: WebContents | null = null;
  private toastViews: View[] = [];
  private overlayView: View | null = null;
  private occluded = false;

  constructor(private readonly host: WindowViewStackHost) {}

  private isHostChild(child: View): boolean {
    if (this.hostView !== null) return child === this.hostView;
    if (this.host.hostView !== undefined) return child === this.host.hostView;
    const hostContents = this.host.webContents;
    return hostContents !== undefined && contentsOf(child) === hostContents;
  }

  private removeFromContentView(view: View): void {
    if (this.host.isDestroyed()) return;
    if (this.host.contentView.children.includes(view)) {
      this.host.contentView.removeChildView(view);
    }
  }

  setHostView(view: View): void {
    if (this.hostView !== null && this.hostView !== view) {
      this.removeFromContentView(this.hostView);
    }
    this.hostView = view;
    this.sync();
  }

  attachPage(view: View): void {
    if (!this.pageViews.includes(view)) {
      this.pageViews.unshift(view);
    }
    this.sync();
  }

  detachPage(view: View): void {
    const index = this.pageViews.indexOf(view);
    if (index !== -1) this.pageViews.splice(index, 1);
    this.removeFromContentView(view);
    this.sync();
  }

  hasPage(view: View): boolean {
    return this.pageViews.includes(view) && this.host.contentView.children.includes(view);
  }

  setControlView(view: View | null, targetContents: WebContents | null = null): void {
    if (this.controlView !== null && this.controlView !== view) {
      this.removeFromContentView(this.controlView);
    }
    this.controlView = view;
    this.controlTarget = view === null ? null : targetContents;
    this.sync();
  }

  removeControlView(view: View): void {
    if (this.controlView === view) {
      this.setControlView(null);
      return;
    }
    this.removeFromContentView(view);
  }

  setToastViews(views: readonly View[]): void {
    const nextSet = new Set(views);
    for (const previous of this.toastViews) {
      if (!nextSet.has(previous)) this.removeFromContentView(previous);
    }
    this.toastViews = [...nextSet];
    this.sync();
  }

  removeToastView(view: View): void {
    const index = this.toastViews.indexOf(view);
    if (index !== -1) this.toastViews.splice(index, 1);
    this.removeFromContentView(view);
    this.sync();
  }

  setOverlayView(view: View | null): void {
    if (this.overlayView !== null && this.overlayView !== view) {
      this.removeFromContentView(this.overlayView);
    }
    this.overlayView = view;
    this.sync();
  }

  removeOverlayView(view: View): void {
    if (this.overlayView === view) {
      this.setOverlayView(null);
      return;
    }
    this.removeFromContentView(view);
  }

  setOccluded(occluded: boolean): void {
    if (this.occluded === occluded) return;
    this.occluded = occluded;
    this.sync();
  }

  isOccluded(): boolean {
    return this.occluded;
  }

  ownsVisibleChildFocus(focused: WebContents | null): boolean {
    if (focused === null || this.host.isDestroyed()) return false;
    if (this.host.webContents !== undefined && focused === this.host.webContents) return false;
    return this.host.contentView.children.some(
      (child) =>
        !this.isHostChild(child) &&
        !this.toastViews.includes(child) &&
        contentsOf(child) === focused &&
        child.getVisible(),
    );
  }

  desiredOrder(): View[] {
    const managed = new Set<View>();
    if (this.hostView !== null) managed.add(this.hostView);
    for (const page of this.pageViews) managed.add(page);
    if (this.controlView !== null) managed.add(this.controlView);
    for (const toast of this.toastViews) managed.add(toast);
    if (this.overlayView !== null) managed.add(this.overlayView);

    const unmanagedHosts: View[] = [];
    const unmanagedTargetPages: View[] = [];
    const unmanagedOverlays: View[] = [];
    for (const child of this.host.contentView.children) {
      if (managed.has(child)) continue;
      if (this.isHostChild(child)) unmanagedHosts.push(child);
      else if (this.controlTarget !== null && contentsOf(child) === this.controlTarget) unmanagedTargetPages.push(child);
      else unmanagedOverlays.push(child);
    }

    const hosts = this.hostView !== null ? [this.hostView] : unmanagedHosts;
    const pages = [...this.pageViews, ...unmanagedTargetPages];
    const controls = this.controlView !== null ? [this.controlView] : [];
    const toasts = [...this.toastViews];
    const overlays = [...unmanagedOverlays, ...(this.overlayView !== null ? [this.overlayView] : [])];

    return this.occluded
      ? [...pages, ...controls, ...hosts, ...toasts, ...overlays]
      : [...hosts, ...pages, ...controls, ...toasts, ...overlays];
  }

  sync(): void {
    if (this.host.isDestroyed()) return;
    const desired = this.desiredOrder();
    const current = this.host.contentView.children;
    if (current.length === desired.length && current.every((view, index) => view === desired[index])) {
      return;
    }
    const anchored = anchoredViews(current, desired);
    for (let i = 0; i < desired.length; i++) {
      const view = desired[i]!;
      if (anchored.has(view)) continue;
      const without = this.host.contentView.children.filter((candidate) => candidate !== view);
      const targetIndex = i === 0 ? 0 : without.indexOf(desired[i - 1]!) + 1;
      if (targetIndex >= without.length) this.host.contentView.addChildView(view);
      else this.host.contentView.addChildView(view, targetIndex);
      anchored.add(view);
    }
  }
}

const windowStacks = new WeakMap<WindowViewStackHost, WindowViewStack>();

export function windowViewStack(host: WindowViewStackHost): WindowViewStack {
  const existing = windowStacks.get(host);
  if (existing !== undefined) return existing;
  const created = new WindowViewStack(host);
  windowStacks.set(host, created);
  return created;
}
