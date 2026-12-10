const KIMI_FILE_SCHEME = 'kimi-file://';
const KIMI_FILE_SCHEME_RE = /^kimi-file:\/\//i;
const KIMI_FILE_ID_RE = /^f_[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function isKimiFileUrl(src: string): boolean {
  return KIMI_FILE_SCHEME_RE.test(src);
}

export function parseKimiFileId(src: string): string | null {
  if (!KIMI_FILE_SCHEME_RE.test(src)) return null;
  const rest = src.slice(KIMI_FILE_SCHEME.length);
  const cut = rest.search(/[?#]/);
  const fileId = cut === -1 ? rest : rest.slice(0, cut);
  return KIMI_FILE_ID_RE.test(fileId) ? fileId : null;
}
