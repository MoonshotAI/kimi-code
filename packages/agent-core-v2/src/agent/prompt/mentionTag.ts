export interface MentionTag {
  readonly uri: string;
  readonly name?: string;
  readonly text?: string;
}

const RESOURCE_TAG = /^<resource uri="([^"]*)">([\s\S]*)<\/resource>$/;
const RESOURCE_LINK_TAG = /^<resource_link uri="([^"]*)" name="([^"]*)" \/>$/;

export function resourceTag(uri: string, text: string): string {
  return `<resource uri="${escapeAttribute(uri)}">${text}</resource>`;
}

export function resourceLinkTag(uri: string, name: string): string {
  return `<resource_link uri="${escapeAttribute(uri)}" name="${escapeAttribute(name)}" />`;
}

export function matchSingleMentionTag(text: string): MentionTag | undefined {
  const resource = RESOURCE_TAG.exec(text);
  if (resource !== null) return { uri: unescapeAttribute(resource[1]!), text: resource[2]! };
  const link = RESOURCE_LINK_TAG.exec(text);
  if (link !== null) return { uri: unescapeAttribute(link[1]!), name: unescapeAttribute(link[2]!) };
  return undefined;
}

export function mentionLabel(mention: MentionTag): string {
  return `@${mention.name || lastPathSegment(mention.uri)}`;
}

function lastPathSegment(uri: string): string {
  const segment = uri.replace(/[?#].*$/s, '').replace(/\/+$/, '').split('/').at(-1);
  if (segment === undefined || segment === '') return uri;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function unescapeAttribute(value: string): string {
  return value
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}
