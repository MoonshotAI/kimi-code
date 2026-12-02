export const MIN_NATIVE_NODE_VERSION = '24.16.0';

function parseVersion(version) {
  return version.replace(/^v/, '').split('.').map(Number);
}

export function nodeVersionAtLeast(version, minimum) {
  const actual = parseVersion(version);
  const wanted = parseVersion(minimum);
  for (let index = 0; index < wanted.length; index += 1) {
    const difference = (actual[index] ?? 0) - wanted[index];
    if (difference !== 0) return difference > 0;
  }
  return true;
}

export function nativeNodeVersionProblem(version) {
  if (nodeVersionAtLeast(version, MIN_NATIVE_NODE_VERSION)) return undefined;
  return `Kimi Code native SEA build requires Node.js >=${MIN_NATIVE_NODE_VERSION}, current ${version.replace(/^v/, '')}. Older Node.js releases embed a libuv that crashes on Windows when it opens TCP connections.`;
}
