import { computed, ref } from 'vue';

export const openDialogCount = ref(0);

export const openSheetCount = ref(0);

const dialogStack = ref<symbol[]>([]);
const topmostDialogs = new Set<symbol>();

export const topDialogId = computed(() => dialogStack.value[dialogStack.value.length - 1]);

export function dialogStackIndex(id: symbol): number {
  return dialogStack.value.lastIndexOf(id);
}

export function pushDialog(id: symbol, topmost = false): void {
  const next = [...dialogStack.value];
  if (topmost) {
    topmostDialogs.add(id);
    next.push(id);
  } else {
    const firstTopmost = next.findIndex((entry) => topmostDialogs.has(entry));
    next.splice(firstTopmost < 0 ? next.length : firstTopmost, 0, id);
  }
  dialogStack.value = next;
  openDialogCount.value += 1;
}

export function removeDialog(id: symbol): void {
  const index = dialogStack.value.lastIndexOf(id);
  if (index < 0) return;
  const next = [...dialogStack.value];
  next.splice(index, 1);
  dialogStack.value = next;
  if (!next.includes(id)) topmostDialogs.delete(id);
  openDialogCount.value = Math.max(0, openDialogCount.value - 1);
}
