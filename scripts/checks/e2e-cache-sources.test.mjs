import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COMMAND_TABLES, CONFIG_MANIFEST, findSources, masked, sourceKey, WIRE_MANIFEST } from './e2e-cache-sources.mjs';

const lines = (...rows) => rows.join('\n');
const [TUI, APP, ACP, VSCODE] = COMMAND_TABLES.map(({ file }) => file);

const repo = {
  'packages/core/src/registry.ts': lines(
    'export interface PolicyRegistry {',
    '  addResolver(resolver: LlmResolver): () => void;',
    '  addRecovery(recovery: LlmRecovery): () => void;',
    '}',
  ),
  'packages/core/src/loop.ts': lines(
    'export function wire(policy: PolicyRegistry, projector: Projector): void {',
    '  policy.addRecovery(credentialRecovery);',
    '  policy.addRecovery(createStructureRecovery(projector));',
    '  policy.addResolver(createToolSelectResolver());',
    '  policy.addResolver({',
    "    id: 'agent-media',",
    '    resolve: async (request, control) => ({ ...request, note: `media ${control.ids.join(")")}` }),',
    '  });',
    '}',
    'export function registerMediaPolicy(policy: PolicyRegistry): () => void {',
    '  return policy.addRecovery({ propose: () => undefined });',
    '}',
  ),
  'packages/core/src/toolSelect.ts': lines(
    'export function createToolSelectResolver(): LlmResolver {',
    "  return { id: 'tool-select', resolve: async (request) => request };",
    '}',
  ),
  'packages/core/src/history.ts': lines(
    'export interface Loop {',
    '  replaceHistory(messages: readonly Message[], reason?: string): boolean;',
    '  initializeHistory(messages: readonly Message[]): Promise<void>;',
    '}',
    'export function restoreLoopJournal(records: readonly WireRecord[]): Snapshot {',
    '  return snapshotOf(records);',
    '}',
    'export class LoopService {',
    '  async initializeHistory(messages: readonly Message[]): Promise<void> {',
    "    if (!this.replaceHistory(messages, 'fork')) throw new Error('rejected');",
    '  }',
    '  restore(): Snapshot {',
    '    return restoreLoopJournal(this.records);',
    '  }',
    '}',
  ),
  'packages/sdk/src/client.ts': lines(
    "const accepted = loop.replaceHistory([], 'clear', () => undefined);",
    "const label = 'loop.replaceHistory(messages, \"ignored\")';",
    "/* loop.replaceHistory(messages, 'ignored'); */",
    "lifecycle.agent(id).initializeHistory(history);",
  ),
  'packages/core/src/history.test.ts': "loop.replaceHistory([], 'test');",
  'packages/core/test/helpers.ts': "loop.replaceHistory([], 'helper');",
  [WIRE_MANIFEST]: lines(
    '// Index (2 record types)',
    '//   context.append_message  (none)  src/agent/contextMemory/contextEvents.ts',
    '//   turn.prompt             turn    src/agent/loop/turnOps.ts',
    '',
    '/**',
  ),
  [CONFIG_MANIFEST]: lines(
    '# Index (2 sections · 1 overlay(s))',
    '#   loopControl  src/agent/loop/configSection.ts',
    '#   thinking     src/features/providerCatalog/config/configSection.ts',
    '#   (overlay) kimiModelEnvOverlay  src/features/providerCatalog/config/envOverlay.ts',
    '',
    '# ####',
  ),
  [TUI]: lines(
    'export const BUILTIN_SLASH_COMMANDS = [',
    "  { name: 'new', aliases: ['clear'] },",
    "  { name: 'compact', aliases: [], argument: { name: 'instructions' } },",
    '] as const satisfies readonly KimiSlashCommand[];',
  ),
  [APP]: lines(
    'export const SLASH_COMMANDS: SlashCommand[] = [',
    "  { name: '/new', desc: 'commands.new.desc', noArgs: true },",
    "  { name: '/clear', desc: 'commands.clear.desc', noArgs: true },",
    '];',
  ),
  [ACP]: lines('export const ACP_BUILTIN_SLASH_COMMANDS = [', "  { name: 'compact', description: 'Compact the context' },", '] as const;'),
  [VSCODE]: lines('const HOST_COMMANDS = new Set([', '  "compact",', '  "reset",', ']);'),
};
const sourcesOf = (files) => findSources(Object.keys(files), (file) => files[file]);
const listed = ({ found }) => found.map((source) => `${sourceKey(source)} @ ${source.where}`);

await test('reads every kind of source from product code, the manifests and the command tables', () => {
  const sources = sourcesOf(repo);
  assert.deepEqual(sources.problems, []);
  assert.deepEqual(listed(sources), [
    'recovery credentialRecovery @ packages/core/src/loop.ts:2',
    'recovery createStructureRecovery @ packages/core/src/loop.ts:3',
    'resolver tool-select @ packages/core/src/loop.ts:4',
    'resolver agent-media @ packages/core/src/loop.ts:5',
    'recovery registerMediaPolicy @ packages/core/src/loop.ts:11',
    'rebuild replaceHistory fork in packages/core/src/history.ts @ packages/core/src/history.ts:10',
    'rebuild restoreLoopJournal in packages/core/src/history.ts @ packages/core/src/history.ts:13',
    'rebuild replaceHistory clear in packages/sdk/src/client.ts @ packages/sdk/src/client.ts:1',
    'rebuild initializeHistory in packages/sdk/src/client.ts @ packages/sdk/src/client.ts:4',
    `record context.append_message @ ${WIRE_MANIFEST}`,
    `record turn.prompt @ ${WIRE_MANIFEST}`,
    `config loopControl @ ${CONFIG_MANIFEST}`,
    `config thinking @ ${CONFIG_MANIFEST}`,
    'command new @ on TUI, Desktop and Web',
    'command compact @ on TUI, ACP, VS Code',
    'command clear @ on Desktop and Web',
    'command reset @ on VS Code',
  ]);
});

await test('reports a registration it cannot name instead of skipping it', () => {
  const sources = sourcesOf({
    ...repo,
    'packages/core/src/loop.ts': lines(
      'export function wire(policy: PolicyRegistry): void {',
      '  policy.addResolver(resolverFromConfig);',
      '  policy.addResolver({ resolve: async (request) => request });',
      '  loop.replaceHistory(messages, reason);',
      '}',
    ),
    [WIRE_MANIFEST]: lines('// Index (3 record types)', '//   turn.prompt  turn  src/agent/loop/turnOps.ts'),
    [CONFIG_MANIFEST]: '# Config Section Manifest',
    [APP]: lines('export const SLASH_COMMANDS: SlashCommand[] = [', "  { name: '/new' },", '  { desc: "commands.clear.desc" },', '];'),
    [ACP]: undefined,
    [VSCODE]: lines('const HOST_COMMANDS = new Set([', '  "compact",', '  `reset`,', ']);'),
  });
  assert.deepEqual(sources.problems, [
    'cannot read the id of the resolver added at packages/core/src/loop.ts:2; pass an object with an id string, or a call to a function that returns one',
    'cannot read the id of the resolver added at packages/core/src/loop.ts:3; pass an object with an id string, or a call to a function that returns one',
    'cannot read why replaceHistory() is called at packages/core/src/loop.ts:4; pass the reason as a string literal',
    `${WIRE_MANIFEST}: the index says 3 record types but lists 1`,
    `cannot find the index of ${CONFIG_MANIFEST}`,
    `cannot read the slash commands of Desktop and Web from SLASH_COMMANDS in ${APP}`,
    `cannot read the slash commands of ACP from ACP_BUILTIN_SLASH_COMMANDS in ${ACP}`,
    `cannot read the slash commands of VS Code from HOST_COMMANDS in ${VSCODE}`,
  ]);
});

await test('blanks strings, templates and comments but keeps every offset', () => {
  const source = "f('a(', `b${g({ c: '}' })}`, /* ( */ d) // )\nnext";
  assert.equal(masked(source), `f('  ', \`${' '.repeat(17)}\`,         d)     \nnext`);
  assert.equal(masked(source).length, source.length);
});
