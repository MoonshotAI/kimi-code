import { onMounted, onUnmounted, ref, type Ref } from 'vue';

export interface UseFileDropOptions {
  onDrop: (event: DragEvent) => void;
  enabled?: () => boolean;
  accept?: (event: DragEvent) => boolean;
  dropEffect?: DataTransfer['dropEffect'];
  stopPropagation?: boolean;
}

export interface UseFileDrop {
  isDragging: Ref<boolean>;
  reset: () => void;
  onDragEnter: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent) => void;
}

export function hasDraggedFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

export function useFileDrop(options: UseFileDropOptions): UseFileDrop {
  const isDragging = ref(false);
  let depth = 0;

  function accepts(event: DragEvent): boolean {
    if (options.enabled?.() === false) return false;
    return (options.accept ?? hasDraggedFiles)(event);
  }

  function claim(event: DragEvent): void {
    event.preventDefault();
    if (options.stopPropagation === true) event.stopPropagation();
  }

  function reset(): void {
    depth = 0;
    isDragging.value = false;
  }

  function onDragEnter(event: DragEvent): void {
    if (!accepts(event)) return;
    claim(event);
    depth += 1;
    isDragging.value = true;
  }

  function onDragOver(event: DragEvent): void {
    if (!accepts(event)) return;
    claim(event);
    if (options.dropEffect !== undefined && event.dataTransfer) {
      event.dataTransfer.dropEffect = options.dropEffect;
    }
    depth = Math.max(1, depth);
    isDragging.value = true;
  }

  function onDragLeave(): void {
    if (depth === 0) return;
    depth -= 1;
    if (depth === 0) isDragging.value = false;
  }

  function onDrop(event: DragEvent): void {
    reset();
    options.onDrop(event);
  }

  onMounted(() => {
    window.addEventListener('dragend', reset);
    window.addEventListener('drop', reset);
  });

  onUnmounted(() => {
    window.removeEventListener('dragend', reset);
    window.removeEventListener('drop', reset);
  });

  return { isDragging, reset, onDragEnter, onDragOver, onDragLeave, onDrop };
}
