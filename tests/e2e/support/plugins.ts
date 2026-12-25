import { zipArchive } from '@moonshot-ai/testkit/fixtures';
import type { ModelRequest } from '@moonshot-ai/testkit/model';

interface PluginArchives {
  pluginArchive(name: string, bytes: Uint8Array): { readonly url: string; readonly sha256: string };
}

export interface MarketplacePlugin {
  readonly id: string;
  readonly displayName: string;
  readonly skill?: { readonly name: string; readonly description: string; readonly body: string };
  readonly extension?: { readonly manifest: Readonly<Record<string, unknown>>; readonly script: string };
  readonly apps?: Readonly<Record<string, { readonly url: string }>>;
}

export function publishPlugin(kimi: PluginArchives, plugin: MarketplacePlugin): Readonly<Record<string, unknown>> {
  const version = '1.0.0';
  const { skill, apps, extension } = plugin;
  const mcpServers = apps === undefined ? undefined : Object.fromEntries(Object.entries(apps).map(([name, app]) => [name, { transport: 'http', url: app.url }]));
  const manifest = { name: plugin.id, version, ...(skill === undefined ? {} : { skills: ['./skills'] }), ...(mcpServers === undefined ? {} : { mcpServers }), interface: { displayName: plugin.displayName }, ...(extension === undefined ? {} : { apiVersion: 1, main: './dist/index.js', ...extension.manifest }) };
  const archive = kimi.pluginArchive(
    `${plugin.id}-${version}.zip`,
    zipArchive({
      'kimi.plugin.json': JSON.stringify(manifest),
      ...(extension === undefined ? {} : { 'dist/index.js': extension.script }),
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

const RELEASE_BOARD_SCRIPT = `export function activate(ctx) {
  ctx.subscriptions.push(ctx.ui.registerPage({
    id: 'board',
    title: 'Release Board',
    async mount(el) {
      const planned = document.createElement('p');
      const button = (name, act) => {
        const made = document.createElement('button');
        made.type = 'button';
        made.textContent = name;
        made.addEventListener('click', () => void act());
        return made;
      };
      const show = async () => {
        planned.textContent = 'Releases planned: ' + ((await ctx.storage.get('planned')) ?? 0);
      };
      await show();
      el.append(
        planned,
        button('Plan a release', async () => {
          await ctx.storage.set('planned', ((await ctx.storage.get('planned')) ?? 0) + 1);
          await show();
        }),
        button('Ask Kimi for notes', () => ctx.session.sendPrompt('Write the release notes.').catch(() => undefined)),
      );
    },
  }));
}
`;

export const RELEASE_BOARD = {
  id: 'release-board',
  displayName: 'Release Board',
  extension: {
    manifest: { pages: [{ id: 'board', title: 'Release Board' }], permissions: { scopes: ['session:write'] } },
    script: RELEASE_BOARD_SCRIPT,
  },
} satisfies MarketplacePlugin;

export const RELEASE_BOARD_GRANTS = ['Add "Release Board" page to the left navigation rail', 'Fill drafts, send prompts, or control current session'] as const;
