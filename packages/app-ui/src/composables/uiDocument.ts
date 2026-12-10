import { computed, hasInjectionContext, inject, type InjectionKey, type Ref } from 'vue';

export const UiDocumentKey: InjectionKey<Readonly<Ref<Document>>> = Symbol('ui-document');

export function useUiDocument(): Readonly<Ref<Document>> {
  const current = computed(() => document);
  return hasInjectionContext() ? inject(UiDocumentKey, current) : current;
}
