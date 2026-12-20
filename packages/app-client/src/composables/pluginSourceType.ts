export type PluginSourceType = 'http_url' | 'github' | 'git' | 'local_path';

const SCP_GIT_SOURCE_RE = /^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\]):(?!\/\/)[^\s]+$/;

export function classifyPluginSourceType(source: string): PluginSourceType {
  const trimmed = source.trim();
  if (/^(?:git\+)?https?:\/\/(?:www\.)?github\.com\/[^/\s]+\/[^/\s]+/i.test(trimmed)) {
    return 'github';
  }
  if (
    /^(?:git\+ssh|ssh|git):\/\//i.test(trimmed) ||
    /^git\+https?:\/\//i.test(trimmed) ||
    SCP_GIT_SOURCE_RE.test(trimmed)
  ) {
    return 'git';
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const hashIndex = trimmed.indexOf('#');
    const withoutHash = hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex);
    const hash = hashIndex === -1 ? undefined : trimmed.slice(hashIndex + 1);
    if (
      /\/-\/tree\/.+/i.test(withoutHash) ||
      /\.git(?:\/)?(?:\?.*)?$/i.test(withoutHash) ||
      (hash !== undefined && !/^subdir=/i.test(hash) && !/\.zip(?:\?.*)?$/i.test(withoutHash))
    ) {
      return 'git';
    }
    return 'http_url';
  }
  if (/^file:\/\//i.test(trimmed)) {
    const hashIndex = trimmed.indexOf('#');
    const withoutHash = hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex);
    if (/\.git(?:\/)?$/i.test(withoutHash) || hashIndex !== -1) {
      return 'git';
    }
    return 'local_path';
  }
  const hashIndex = trimmed.indexOf('#');
  const localBase = hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex);
  if (
    /\.git$/i.test(localBase) &&
    (localBase.startsWith('/') || /^[A-Za-z]:[\\/]/.test(localBase))
  ) {
    return 'git';
  }
  return 'local_path';
}
