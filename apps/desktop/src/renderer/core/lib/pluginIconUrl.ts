export const PLUGIN_ICON_MAX_RAW_BYTES = 256 * 1024;
export const PLUGIN_ICON_DATA_URI_MAX_LENGTH =
  Math.ceil(PLUGIN_ICON_MAX_RAW_BYTES / 3) * 4 + 64;

const SAFE_PLUGIN_DATA_IMAGE_SRC_RE =
  /^data:image\/(?:svg\+xml|png|jpeg|jpg|gif|webp|avif|x-icon|vnd\.microsoft\.icon);(?:base64,[A-Za-z0-9+/=]+|utf8,.+)$/i;

export function isSafePluginDataImageUri(value: string): boolean {
  return (
    value.startsWith('data:') &&
    value.length <= PLUGIN_ICON_DATA_URI_MAX_LENGTH &&
    SAFE_PLUGIN_DATA_IMAGE_SRC_RE.test(value)
  );
}

export function isSafePluginImageUrl(value: string): boolean {
  if (value.startsWith('data:')) {
    return isSafePluginDataImageUri(value);
  }
  if (
    value.startsWith('/api/') ||
    (value.startsWith('/') && !value.startsWith('//') && value.includes('/api/v1/plugin-assets/')) ||
    value.startsWith('blob:')
  ) {
    return true;
  }
  if (value.startsWith('https://') || value.startsWith('http://')) {
    try {
      const parsed = new URL(value);
      return (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        parsed.username === '' &&
        parsed.password === '' &&
        parsed.hostname !== ''
      );
    } catch {
      return false;
    }
  }
  return false;
}
