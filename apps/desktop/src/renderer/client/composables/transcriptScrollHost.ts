import { nextTick, shallowRef, type Ref, type ShallowRef } from 'vue';
import type { TranscriptListHandle, TranscriptScrollHost } from '../../core/contracts';
import type {
  AnchorPath,
  AuxKind,
  LayoutModel,
  NavigateOptions,
  ScrollAdapter,
  ScrollController,
} from '../../core/lib';

type AuxEntry = { kind: AuxKind; el: HTMLElement; id?: string };

export interface TranscriptHostRuntimeOptions {
  model: LayoutModel;
  scroller: Readonly<Ref<HTMLElement | null>>;
  touch?: () => boolean;
}

export interface TranscriptHostRuntime {
  readonly host: TranscriptScrollHost;
  readonly controller: ShallowRef<ScrollController | null>;
  readonly listRoot: () => HTMLElement | null;
  readonly setAdapter: (next: ScrollAdapter | null) => void;
  readonly replayObserved: (target: ScrollController) => void;
  readonly runScroll: () => void;
  readonly refreshListOnChange: (inLayout: boolean) => void;
  readonly applyListLayout: () => void;
}

export function createTranscriptHostRuntime(options: TranscriptHostRuntimeOptions): TranscriptHostRuntime {
  const controller = shallowRef<ScrollController | null>(null);
  const rows = new Map<string, HTMLElement>();
  const aux = new Map<string, AuxEntry>();
  let adapter: ScrollAdapter | null = null;
  let list: TranscriptListHandle | null = null;
  let quiet = false;
  let syncQueued = false;

  function queueSync(): void {
    if (syncQueued) return;
    syncQueued = true;
    void nextTick(() => {
      syncQueued = false;
      controller.value?.sync();
    });
  }

  const host: TranscriptScrollHost = {
    model: options.model,
    scroller: options.scroller,
    controller,
    touch: () => options.touch?.() === true,
    attachList(handle) {
      list = handle;
      return () => {
        if (list !== handle) return;
        list = null;
        host.observeAux('content', null);
      };
    },
    observeRow(key, el) {
      if (el) rows.set(key, el);
      else rows.delete(key);
      controller.value?.observeRow(key, el);
    },
    observeAux(kind, el, id) {
      const slot = id === undefined ? kind : `${kind}:${id}`;
      const previous = aux.get(slot);
      if (previous?.el === el || (!previous && !el)) return;
      if (el) aux.set(slot, { kind, el, id });
      else aux.delete(slot);
      controller.value?.observeAux(kind, el, id);
      if (!el && kind !== 'content') queueSync();
    },
    resolveAnchor(path: AnchorPath) {
      return adapter?.resolveAnchor(path) ?? null;
    },
    navigate(path: AnchorPath, navigateOptions?: NavigateOptions) {
      return controller.value?.navigate(path, navigateOptions) ?? Promise.resolve();
    },
    sync: queueSync,
  };

  return {
    host,
    controller,
    listRoot: () => list?.root ?? null,
    setAdapter(next) {
      adapter = next;
    },
    replayObserved(target) {
      for (const [key, row] of rows) target.observeRow(key, row);
      for (const entry of aux.values()) target.observeAux(entry.kind, entry.el, entry.id);
    },
    runScroll() {
      const current = controller.value;
      if (!current) return;
      quiet = true;
      try {
        current.onScroll();
      } finally {
        quiet = false;
      }
      list?.refresh('scroll');
    },
    refreshListOnChange(inLayout) {
      if (!quiet) list?.refresh('scroll', inLayout);
    },
    applyListLayout() {
      list?.applyLayout();
    },
  };
}
