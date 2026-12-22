import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { compareCounts } from './ratchet.mjs';
import { countBoundaries, createDiskResolver, extractImports, findRuntimeCycles, formatReport, isCheckedFile, packageOfFile } from './app-boundaries.mjs';

const CHAT_PANE = 'apps/desktop/src/renderer/features/chat/ChatPane.vue';
const MARKDOWN = 'apps/desktop/src/renderer/markdown/Markdown.vue';
const TOAST_TYPES = 'apps/desktop/src/renderer/ui/components/ui/toastTypes.ts';
const SESSIONS_STORE = 'apps/desktop/src/renderer/client/stores/sessions.ts';
const WORKSPACES_STORE = 'apps/desktop/src/renderer/client/stores/workspaces.ts';
const PINIA_STORE = 'apps/desktop/src/renderer/client/stores/pinia.ts';
const MENU = 'apps/desktop/src/main/shell/menu.ts';
const BROWSER_TAB = 'apps/desktop/src/renderer/components/browser/PanelBrowserTab.vue';
const CONVERSATION = 'apps/desktop/src/renderer/components/chat/ConversationPane.vue';
const CLIENT_FACADE = 'apps/desktop/src/renderer/client/client/useKimiWebClient.ts';

function measure(sources) {
  const files = Object.keys(sources).toSorted();
  return countBoundaries({
    files,
    readText: (file) => sources[file],
    resolveTarget: (specifier, fromFile) => {
      if (!specifier.startsWith('.')) {
        const match = /^@moonshot-ai\/(app-[a-z0-9]+)(\/[^'"]*)?$/.exec(specifier);
        if (!match) return undefined;
        const targetPkg = match[1];
        const subpath = match[2]?.slice(1) ?? '';
        const base = subpath === '' ? `apps/desktop/packages/${targetPkg}/src` : `apps/desktop/packages/${targetPkg}/src/${subpath}`;
        const targetFile = [`${base}.ts`, `${base}/index.ts`].find((candidate) => candidate in sources);
        return { targetFile, targetPkg };
      }
      const fromDir = fromFile.split('/').slice(0, -1);
      const parts = [...fromDir, ...specifier.split('/')];
      const normalized = [];
      for (const part of parts) {
        if (part === '' || part === '.') continue;
        if (part === '..') normalized.pop();
        else normalized.push(part);
      }
      const base = normalized.join('/');
      const targetFile = [`${base}.ts`, `${base}.vue`, `${base}/index.ts`, base].find((candidate) => candidate in sources);
      return targetFile === undefined ? undefined : { targetFile, targetPkg: packageOfFile(targetFile) };
    },
  });
}

await test('isCheckedFile scopes the check to Desktop and app-* production sources', () => {
  assert.equal(isCheckedFile(CHAT_PANE), true);
  assert.equal(isCheckedFile('apps/desktop/src/main/browser/browser-view.ts'), true);
  assert.equal(isCheckedFile('apps/desktop/src/renderer/ui/components/ui/Icon.vue'), true);
  assert.equal(isCheckedFile('apps/desktop/src/renderer/client/client/deps.ts'), true);
  assert.equal(isCheckedFile('apps/desktop/src/renderer/client/testing/workspaceRig.ts'), false);
  assert.equal(isCheckedFile('apps/desktop/tests/renderer/client/app-dialogs.test.ts'), false);
  assert.equal(isCheckedFile('apps/desktop/src/renderer/features/chat/historyState.test.ts'), false);
  assert.equal(isCheckedFile('apps/desktop/packages/app-core/src/api/types.d.ts'), false);
  assert.equal(isCheckedFile('apps/desktop/e2e/core-turn.spec.ts'), false);
  assert.equal(isCheckedFile('packages/core/src/loop.ts'), false);
  assert.equal(isCheckedFile('scripts/checks/app-boundaries.mjs'), false);
});

await test('extractImports distinguishes runtime edges from type-only imports and exports', () => {
  const imports = extractImports(
    'apps/desktop/src/renderer/features/a.ts',
    [
      'import type { A } from "./a";',
      'import { type B } from "./b";',
      'import { type C, runC } from "./c";',
      'import def from "./d";',
      'import "./side-effect";',
      'export type { E } from "./e";',
      'export { type F } from "./f";',
      'export { g } from "./g";',
      'export * from "./h";',
      'const lazy = () => import("./i");',
      'export type * from "./j";',
    ].join('\n'),
  );
  assert.deepEqual(imports, [
    { specifier: './a', typeOnly: true },
    { specifier: './b', typeOnly: true },
    { specifier: './c', typeOnly: false },
    { specifier: './d', typeOnly: false },
    { specifier: './side-effect', typeOnly: false },
    { specifier: './e', typeOnly: true },
    { specifier: './f', typeOnly: true },
    { specifier: './g', typeOnly: false },
    { specifier: './h', typeOnly: false },
    { specifier: './i', typeOnly: false },
    { specifier: './j', typeOnly: true },
  ]);
});

await test('extractImports parses .tsx sources and Vue lang="tsx" blocks with JSX syntax', () => {
  const tsx = 'import { helper } from "./helper";\nexport const Chip = () => <span>{helper()}</span>;';
  assert.deepEqual(extractImports('apps/desktop/src/renderer/features/Chip.tsx', tsx), [{ specifier: './helper', typeOnly: false }]);

  const vue = '<script setup lang="tsx">import { helper } from "./helper";\nconst render = () => <div>{helper()}</div>;</script>';
  assert.deepEqual(extractImports(CHAT_PANE, vue), [{ specifier: './helper', typeOnly: false }]);
});

await test('extractImports accepts Vue generic script attributes with > inside quotes', () => {
  const vue = '<script setup lang="ts" generic="T extends Record<string, unknown>">import { helper } from "./helper";\ndefineProps<{ value: T }>();</script>';
  assert.deepEqual(extractImports(CHAT_PANE, vue), [{ specifier: './helper', typeOnly: false }]);
});

await test('packageOfFile maps flattened layer directories to their layer before the generic renderer', () => {
  assert.equal(packageOfFile(CHAT_PANE), 'app-components');
  assert.equal(packageOfFile('apps/desktop/src/renderer/features/index.ts'), 'app-components');
  assert.equal(packageOfFile('apps/desktop/src/renderer/featuresExtra.ts'), 'desktop:renderer');
  assert.equal(packageOfFile(CONVERSATION), 'desktop:renderer');
  assert.equal(packageOfFile(MENU), 'desktop:main');
  assert.equal(packageOfFile('apps/desktop/src/renderer/client/client/deps.ts'), 'app-client');
  assert.equal(packageOfFile('apps/desktop/tests/renderer/features/chatPane.test.ts'), undefined);
});

await test('packageOfFile recognizes app-i18n and enforces its upward boundary while allowing self-imports', () => {
  const file = 'apps/desktop/src/renderer/i18n/createKimiI18n.ts';
  assert.equal(packageOfFile(file), 'app-i18n');
  assert.equal(packageOfFile('apps/desktop/src/renderer/i18n/instance.ts'), 'desktop:renderer');
  const counts = measure({
    [file]: 'import { sessionsStore } from "../client/stores";\nimport { zh } from "./index";',
    'apps/desktop/src/renderer/i18n/index.ts': 'export const zh = 1;',
    'apps/desktop/src/renderer/client/stores/index.ts': 'export const sessionsStore = 1;',
  });
  assert.deepEqual(counts, {
    'upward-package-import': { [file]: 1 },
  });
});

await test('createDiskResolver resolves package roots and ./subpath exports from real manifests', () => {
  const root = resolve(import.meta.dirname, '../..');
  const resolveTarget = createDiskResolver(root);
  assert.deepEqual(resolveTarget('../../client/stores', CHAT_PANE), {
    targetFile: 'apps/desktop/src/renderer/client/stores/index.ts',
    targetPkg: 'app-client',
  });
  assert.deepEqual(resolveTarget('@moonshot-ai/app-core/lib', CHAT_PANE), {
    targetFile: 'apps/desktop/packages/app-core/src/lib/index.ts',
    targetPkg: 'app-core',
  });
  assert.deepEqual(resolveTarget('../../markdown', CHAT_PANE), {
    targetFile: 'apps/desktop/src/renderer/markdown/index.ts',
    targetPkg: 'app-markdown',
  });
  assert.deepEqual(resolveTarget('./tool-calls/toolRegistry', 'apps/desktop/src/renderer/features/chat/ToolCall.vue'), {
    targetFile: 'apps/desktop/src/renderer/features/chat/tool-calls/toolRegistry.ts',
    targetPkg: 'app-components',
  });
});

await test('extractImports reads every Vue script block and ignores template text', () => {
  const vue = [
    '<template><div>import fake from "./template-only"</div></template>',
    '<script lang="ts">import { a } from "./a";</script>',
    '<script setup lang="ts">import { b } from "./b";</script>',
  ].join('\n');
  assert.deepEqual(extractImports(CHAT_PANE, vue), [
    { specifier: './a', typeOnly: false },
    { specifier: './b', typeOnly: false },
  ]);
});

await test('self-package imports and intra-package barrel cycles are allowed', () => {
  const counts = measure({
    [CHAT_PANE]: '<script setup lang="ts">import { helper } from "..";</script>',
    'apps/desktop/src/renderer/features/index.ts': 'export { helper } from "./chat/helper";\nexport { default as ChatPane } from "./chat/ChatPane.vue";',
    'apps/desktop/src/renderer/features/chat/helper.ts': 'export const helper = 1;',
  });
  assert.deepEqual(counts, {});
});

await test('lower-level packages and main/shared processes cannot import upper-level packages', () => {
  const counts = measure({
    [MARKDOWN]: '<script setup lang="ts">import { overlayScrollbarThumb } from "../client/composables";\nimport { Icon } from "../ui";</script>',
    'apps/desktop/src/renderer/client/composables/index.ts': 'export const overlayScrollbarThumb = 1;',
    [TOAST_TYPES]: 'import type { AppNoticeDetail } from "@moonshot-ai/app-core/api";\nimport { copyTextToClipboard } from "@moonshot-ai/app-core/lib";',
    [MENU]: 'import { Composer } from "../../renderer/features";',
    'apps/desktop/src/renderer/features/index.ts': 'export const Composer = 1;',
    'apps/desktop/src/shared/browser-panel-state.ts': 'import type { BrowserPanelSession } from "@moonshot-ai/app-core/browser-panel-state";',
    [CHAT_PANE]: '<script setup lang="ts">import { useKimiWebClient } from "../../client/client";\nimport { formatTokens } from "@moonshot-ai/app-core/lib";</script>',
    'apps/desktop/src/renderer/client/client/index.ts': 'export const useKimiWebClient = 1;',
  });
  assert.deepEqual(counts, {
    'upward-package-import': {
      [MARKDOWN]: 1,
      [TOAST_TYPES]: 1,
      [MENU]: 1,
    },
  });
});

await test('stores cannot import each other, while stores/index.ts, stores/pinia.ts and client readers are exempt', () => {
  const counts = measure({
    [SESSIONS_STORE]: 'import { clientPinia } from "./pinia";\nimport { workspacesStore } from "./workspaces";',
    [WORKSPACES_STORE]: 'export const workspacesStore = () => ({});',
    [PINIA_STORE]: 'export const clientPinia = {};',
    'apps/desktop/src/renderer/client/stores/index.ts': 'export { useSessionsStore } from "./sessions";\nexport { useWorkspacesStore } from "./workspaces";',
    'apps/desktop/src/renderer/client/client/sessionRoute.ts': 'import { sessionsStore } from "../stores/sessions";',
  });
  assert.deepEqual(counts, { 'store-cross-import': { [SESSIONS_STORE]: 1 } });
});

await test('a store importing the stores barrel is allowed as an intra-package cycle', () => {
  const counts = measure({
    [SESSIONS_STORE]: 'import "../stores/index";',
    'apps/desktop/src/renderer/client/stores/index.ts': 'export { useSessionsStore } from "./sessions";',
  });
  assert.deepEqual(counts, {});
});

await test('non-browser Vue components count every direct API call and IPC access site', () => {
  const counts = measure({
    [CONVERSATION]: [
      '<script setup lang="ts">',
      'const api = getKimiWebApi();',
      'const client = getClientApi();',
      'const next = getKimiWebApi();',
      'window.kimiDesktop?.show();',
      'window.kimiDesktop?.hide();',
      '</script>',
    ].join('\n'),
    'apps/desktop/src/renderer/features/chat/AuthMedia.vue': '<script setup lang="ts">await fetch(url); await fetch(other); model.fetch(input); model.getClientApi();</script>',
    [BROWSER_TAB]: '<script setup lang="ts">window.kimiDesktop?.browserFocus(id); fetch(url); getClientApi();</script>',
  });
  assert.deepEqual(counts, {
    'view-direct-api': {
      [CONVERSATION]: 3,
      'apps/desktop/src/renderer/features/chat/AuthMedia.vue': 2,
    },
    'view-direct-ipc': {
      [CONVERSATION]: 2,
    },
  });
});

await test('runtime cycles only count cross-package cycles and ignore type-only back edges', () => {
  const intraPackage = measure({
    'apps/desktop/src/main/a.ts': 'import { b } from "./b"; export const a = () => b();',
    'apps/desktop/src/main/b.ts': 'import { c } from "./c"; export const b = () => c();',
    'apps/desktop/src/main/c.ts': 'import { a } from "./a"; export const c = () => a();',
  });
  assert.deepEqual(intraPackage, {});

  const cyclic = measure({
    'apps/desktop/packages/app-core/src/lib/a.ts': 'import { b } from "../../../../src/renderer/client/client"; export const a = () => b();',
    'apps/desktop/src/renderer/client/client/index.ts': 'export { b } from "./b";',
    'apps/desktop/src/renderer/client/client/b.ts': 'import { ChatPane } from "../../features"; export const b = () => ChatPane;',
    'apps/desktop/src/renderer/features/index.ts': 'export { a as ChatPane } from "@moonshot-ai/app-core/lib/a";',
  });
  assert.deepEqual(cyclic, {
    'runtime-cycle': {
      'apps/desktop/packages/app-core/src/lib/a.ts': 4,
      'apps/desktop/src/renderer/client/client/index.ts': 4,
      'apps/desktop/src/renderer/client/client/b.ts': 4,
      'apps/desktop/src/renderer/features/index.ts': 4,
    },
  });

  const typeOnly = measure({
    'apps/desktop/packages/app-core/src/lib/a.ts': 'import { b } from "../../../../src/renderer/client/client"; export const a = () => b();',
    'apps/desktop/src/renderer/client/client/index.ts': 'import type { a } from "@moonshot-ai/app-core/lib/a"; export const b = () => 1;',
  });
  assert.deepEqual(typeOnly, {});

  const typeStar = measure({
    'apps/desktop/packages/app-core/src/lib/a.ts': 'import { b } from "../../../../src/renderer/client/client"; export const a = () => b();',
    'apps/desktop/src/renderer/client/client/index.ts': 'export type * from "@moonshot-ai/app-core/lib/a"; export const b = () => 1;',
  });
  assert.deepEqual(typeStar, {});
});

await test('the legacy client facade counts its lines and the fields useKimiWebClient returns', () => {
  const counts = measure({
    [CLIENT_FACADE]: [
      'const shared = { d: 4 };',
      'function helper() {',
      '  return { ignored: true };',
      '}',
      'export function useKimiWebClient() {',
      '  return { a: 1, b, c() {}, ...shared };',
      '}',
      '',
    ].join('\n'),
    'apps/desktop/src/renderer/client/client/other.ts': 'export function useKimiWebClient() {\n  return { a: 1 };\n}\n',
  });
  assert.deepEqual(counts, {
    'facade-lines': { [CLIENT_FACADE]: 7 },
    'facade-fields': { [CLIENT_FACADE]: 4 },
  });
  const report = formatReport(compareCounts(counts, { ...counts, 'facade-fields': { [CLIENT_FACADE]: 5 } })).join('\n');
  assert.match(report, /facade-fields in apps\/desktop\/src\/renderer\/client\/client\/useKimiWebClient\.ts: 4 → 5/);
  assert.match(report, /let components destructure that hook/);
});

await test('findRuntimeCycles sorts cycles by size and breaks ties deterministically', () => {
  const edges = new Map([
    ['a.ts', ['b.ts']],
    ['b.ts', ['a.ts']],
    ['c.ts', ['d.ts']],
    ['d.ts', ['e.ts']],
    ['e.ts', ['c.ts']],
  ]);
  assert.deepEqual(findRuntimeCycles(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'], edges), [
    ['c.ts', 'd.ts', 'e.ts'],
    ['a.ts', 'b.ts'],
  ]);
});

await test('formatReport explains new violations and asks to lower the baseline when violations shrink', () => {
  const baseline = { 'store-cross-import': { [SESSIONS_STORE]: 1 } };
  const added = formatReport(compareCounts(baseline, { 'store-cross-import': { [SESSIONS_STORE]: 2 } })).join('\n');
  assert.match(added, /new Desktop \/ app-\* boundary violations/);
  assert.match(added, /store-cross-import in apps\/desktop\/src\/renderer\/client\/stores\/sessions\.ts: 1 → 2/);
  assert.match(added, /compose them in business hooks/);
  const removed = formatReport(compareCounts(baseline, {})).join('\n');
  assert.match(removed, /allows more violations than the code has/);
  assert.match(removed, /app-boundaries\.mjs --update/);
  assert.deepEqual(formatReport(compareCounts(baseline, baseline)), []);
});
