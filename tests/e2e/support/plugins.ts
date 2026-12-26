import { zipArchive } from '@moonshot-ai/testkit/fixtures';
import type { ModelRequest } from '@moonshot-ai/testkit/model';

interface PluginArchives {
  pluginArchive(name: string, bytes: Uint8Array): { readonly url: string; readonly sha256: string };
}

export interface MarketplacePlugin {
  readonly id: string;
  readonly displayName: string;
  readonly skill?: { readonly name: string; readonly description: string; readonly body: string };
  readonly apps?: Readonly<Record<string, { readonly url: string }>>;
}

export function publishPlugin(kimi: PluginArchives, plugin: MarketplacePlugin): Readonly<Record<string, unknown>> {
  const version = '1.0.0';
  const { skill, apps } = plugin;
  const mcpServers = apps === undefined ? undefined : Object.fromEntries(Object.entries(apps).map(([name, app]) => [name, { transport: 'http', url: app.url }]));
  const manifest = { name: plugin.id, version, ...(skill === undefined ? {} : { skills: ['./skills'] }), ...(mcpServers === undefined ? {} : { mcpServers }), interface: { displayName: plugin.displayName } };
  const archive = kimi.pluginArchive(
    `${plugin.id}-${version}.zip`,
    zipArchive({
      'kimi.plugin.json': JSON.stringify(manifest),
      ...(skill === undefined ? {} : { [`skills/${skill.name}/SKILL.md`]: `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n${skill.body}\n` }),
    }),
  );
  return {
    id: plugin.id,
    displayName: plugin.displayName,
    version,
    description: `${plugin.displayName} from the E2E marketplace.`,
    source: archive.url,
    sha256sum: archive.sha256,
    platforms: ['macos', 'windows', 'linux'],
    distribution: { category: 'official', region: 'all', defaultInstall: false, weight: 1 },
  };
}

export function offersPluginSkill(sent: ModelRequest | undefined, plugin: MarketplacePlugin): boolean {
  if (sent === undefined) throw new Error(`offersPluginSkill() needs a model request to read, got none for ${plugin.displayName}.`);
  const { skill } = plugin;
  if (skill === undefined) throw new Error(`offersPluginSkill() needs a plugin with a skill, but ${plugin.displayName} has none.`);
  return [sent.view.system, ...sent.texts('user')].some((text) => text.includes(skill.description));
}
