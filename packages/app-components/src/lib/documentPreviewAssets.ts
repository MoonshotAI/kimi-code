declare const __KIMI_DOCUMENT_PREVIEW_ASSET_PATH__: string;

export function resolveDocumentPreviewAssetRoot(moduleUrl: string, baseUrl: URL, isProduction: boolean): URL {
  const appRoot = isProduction ? new URL('../', moduleUrl) : baseUrl;
  return new URL(__KIMI_DOCUMENT_PREVIEW_ASSET_PATH__, appRoot);
}
