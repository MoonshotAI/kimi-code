declare const __KIMI_CODE_BUILT_IN_CATALOG__: string | undefined;

export function builtInModelsDevJson(): string | undefined {
  return typeof __KIMI_CODE_BUILT_IN_CATALOG__ === 'string'
    ? __KIMI_CODE_BUILT_IN_CATALOG__
    : undefined;
}
