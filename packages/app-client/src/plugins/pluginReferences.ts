import { mayContainPluginLink, parsePluginDeepLink } from '@moonshot-ai/app-core/lib';
import { parseMentionLinks } from '@moonshot-ai/app-composer/model';

export const PLUGIN_RESOLVE_CONTEXT_TIMEOUT_MS = 1500;

export type PluginMentionContextResolver = (
  pluginId: string,
  itemId: string,
  timeoutMs?: number,
) => Promise<string>;

let registeredResolver: PluginMentionContextResolver | null = null;

export function registerPluginMentionContextResolver(
  resolver: PluginMentionContextResolver | null,
): void {
  registeredResolver = resolver;
}

export type SelectedPluginAgentProfileResolver = () =>
  | { readonly profileName: string; readonly defaultModel?: string }
  | undefined;

let registeredAgentProfileResolver: SelectedPluginAgentProfileResolver | null = null;

export function registerSelectedPluginAgentProfileResolver(
  resolver: SelectedPluginAgentProfileResolver | null,
): void {
  registeredAgentProfileResolver = resolver;
}

export function resolveSelectedPluginAgentProfile():
  | { readonly profileName: string; readonly defaultModel?: string }
  | undefined {
  return registeredAgentProfileResolver?.();
}

export interface ReferencedPluginItem {
  readonly pluginId: string;
  readonly itemId: string;
  readonly label: string;
  readonly context: string;
}

function xmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function xmlBody(value: string): string {
  return value.replaceAll('</plugin_item>', '<\\/plugin_item>');
}

export function extractPluginMentions(
  text: string,
): Array<{ pluginId: string; itemId: string; label: string; rawUrl: string }> {
  if (!mayContainPluginLink(text)) return [];
  const seen = new Set<string>();
  const out: Array<{ pluginId: string; itemId: string; label: string; rawUrl: string }> = [];
  for (const { attrs, rawDest } of parseMentionLinks(text)) {
    if (attrs.kind !== 'plugin') continue;
    const parsed = parsePluginDeepLink(rawDest || attrs.path);
    if (!parsed || !parsed.itemId) continue;
    const dedup = `${parsed.pluginId}\0${parsed.itemId}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    out.push({
      pluginId: parsed.pluginId,
      itemId: parsed.itemId,
      label: attrs.name,
      rawUrl: parsed.rawUrl,
    });
  }
  return out;
}

export function renderReferencedPluginItems(items: readonly ReferencedPluginItem[]): string {
  const blocks = items.map(
    (item) =>
      `<plugin_item plugin="${xmlAttr(item.pluginId)}" id="${xmlAttr(item.itemId)}" label="${xmlAttr(item.label)}">\n${xmlBody(item.context)}\n</plugin_item>`,
  );
  return ['<referenced_plugin_items>', ...blocks, '</referenced_plugin_items>'].join('\n');
}

export function hasUnresolvedPluginReferences(
  text: string,
  resolver: PluginMentionContextResolver | null = registeredResolver,
): boolean {
  return resolver !== null && mayContainPluginLink(text) && extractPluginMentions(text).length > 0;
}

export async function resolvePromptPluginReferences(
  text: string,
  timeoutMs = PLUGIN_RESOLVE_CONTEXT_TIMEOUT_MS,
  resolver: PluginMentionContextResolver | null = registeredResolver,
): Promise<ReferencedPluginItem[]> {
  const mentions = extractPluginMentions(text);
  if (mentions.length === 0 || resolver === null) return [];
  const settled = await Promise.all(
    mentions.map(async (mention): Promise<ReferencedPluginItem | null> => {
      const context = await resolver(mention.pluginId, mention.itemId, timeoutMs);
      if (!context) return null;
      return {
        pluginId: mention.pluginId,
        itemId: mention.itemId,
        label: mention.label,
        context,
      };
    }),
  );
  return settled.filter((item): item is ReferencedPluginItem => item !== null);
}

export function appendReferencedPluginItems(
  text: string,
  items: readonly ReferencedPluginItem[],
): string {
  if (items.length === 0) return text;
  return `${text}\n\n${renderReferencedPluginItems(items)}`;
}
