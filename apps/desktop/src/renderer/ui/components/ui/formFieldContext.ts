import { computed, inject, useAttrs, type ComputedRef, type InjectionKey } from 'vue';

export interface FormFieldContext {
  controlId: string;
  messageId: string;
  describedBy: ComputedRef<string | undefined>;
  invalid: ComputedRef<boolean>;
}

export const FormFieldContextKey: InjectionKey<FormFieldContext> = Symbol('kimi-form-field');

export function useFormFieldControl(error: () => boolean | undefined): {
  field: FormFieldContext | undefined;
  invalid: ComputedRef<boolean>;
  describedBy: ComputedRef<string | undefined>;
} {
  const attrs = useAttrs();
  const field = inject(FormFieldContextKey, undefined);
  const invalid = computed(() =>
    Boolean(error())
    || field?.invalid.value === true
    || attrs['aria-invalid'] === true
    || attrs['aria-invalid'] === 'true',
  );
  const describedBy = computed(() => {
    const ids = [attrs['aria-describedby'], field?.describedBy.value].filter(
      (value): value is string => typeof value === 'string' && value !== '',
    );
    return ids.length > 0 ? [...new Set(ids)].join(' ') : undefined;
  });
  return { field, invalid, describedBy };
}
