const KNOWN_COMPAT_SUFFIXES = [
  '/api/claudecode',
  '/api/anthropic',
  '/apps/anthropic',
  '/api/coding',
  '/claudecode',
  '/anthropic',
  '/step_plan',
  '/coding',
  '/claude',
] as const;

function endsWithVersionSegment(url: string): boolean {
  const last = url.slice(url.lastIndexOf('/') + 1);
  return /^v\d+$/.test(last);
}

function stripCompatSuffix(baseUrl: string): string | null {
  for (const suffix of KNOWN_COMPAT_SUFFIXES) {
    if (baseUrl.endsWith(suffix)) return baseUrl.slice(0, baseUrl.length - suffix.length);
  }
  return null;
}

export function buildModelsUrlCandidates(baseUrl: string, type: string): string[] {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed === '' || type === 'vertexai') return [];
  if (type === 'google-genai') return [`${trimmed}/v1beta/models`];

  const candidates: string[] = [];
  if (endsWithVersionSegment(trimmed)) {
    candidates.push(`${trimmed}/models`);
    if (!trimmed.endsWith('/v1')) candidates.push(`${trimmed}/v1/models`);
  } else {
    candidates.push(`${trimmed}/v1/models`);
  }

  const stripped = stripCompatSuffix(trimmed);
  if (stripped !== null) {
    const root = stripped.replace(/\/+$/, '');
    if (root !== '' && root.includes('://')) {
      candidates.push(`${root}/v1/models`);
      candidates.push(`${root}/models`);
    }
  }

  return [...new Set(candidates)];
}
