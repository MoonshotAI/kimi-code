import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import {
  extractPluginKimiUiClassNames,
  KNOWN_PLUGIN_KIMI_UI_CLASS_NAMES,
} from '@moonshot-ai/agent-core-v2';
import {
  PLUGIN_KIMI_UI_CLASS_NAMES,
  PLUGIN_KIMI_UI_CLASS_SET,
  PLUGIN_KIMI_UI_CSS,
} from '../src/services/plugins/pluginKimiUiCss';
import { PLUGIN_BRIDGE_JS, renderPluginHostHtml } from '../src/services/plugins/pluginBridgeRuntime';

describe('pluginKimiUiCss workbench primitives, whitelist sync, and pickFile contract', () => {
  it('keeps PLUGIN_KIMI_UI_CLASS_NAMES 100% synchronized with KNOWN_PLUGIN_KIMI_UI_CLASS_NAMES in agent-core-v2', () => {
    expect(PLUGIN_KIMI_UI_CLASS_NAMES).toEqual(
      [...KNOWN_PLUGIN_KIMI_UI_CLASS_NAMES].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(extractPluginKimiUiClassNames(PLUGIN_KIMI_UI_CSS)).toEqual(PLUGIN_KIMI_UI_CLASS_NAMES);
    for (const requiredClass of [
      'kc-page',
      'kc-workbench',
      'kc-workbench-rail',
      'kc-workbench-item',
      'kc-workbench-main',
      'kc-workbench-header',
      'kc-workbench-body',
      'kc-page-header',
      'kc-page-header-left',
      'kc-page-title',
      'kc-page-subtitle',
      'kc-page-actions',
      'kc-prose',
      'kc-textarea',
      'kc-kv',
      'kc-kv-row',
      'kc-kv-key',
      'kc-kv-value',
    ]) {
      expect(PLUGIN_KIMI_UI_CLASS_SET.has(requiredClass)).toBe(true);
    }
  });

  it('injects full-bleed frameless workbench rules and horizontal page-header flex rules into host HTML', () => {
    expect(PLUGIN_KIMI_UI_CSS).toContain('--color-border: var(--color-line);');
    expect(PLUGIN_KIMI_UI_CSS).toMatch(/\.kc-workbench\s*\{[\s\S]*?height:\s*100dvh;[\s\S]*?border-radius:\s*0;/);
    expect(PLUGIN_KIMI_UI_CSS).toMatch(/\.kc-workbench-rail\s*\{[\s\S]*?border-right:\s*var\(--p-hairline\)\s+solid\s+var\(--color-border\);/);
    expect(PLUGIN_KIMI_UI_CSS).toMatch(/\.kc-workbench-main\s*\{[\s\S]*?flex:\s*1;[\s\S]*?overflow-y:\s*auto;/);
    expect(PLUGIN_KIMI_UI_CSS).toMatch(/\.kc-header,\s*\.kc-workbench-header,\s*\.kc-page-header\s*\{[\s\S]*?display:\s*flex;[\s\S]*?justify-content:\s*space-between;/);

    const html = renderPluginHostHtml({
      inlineCss: PLUGIN_KIMI_UI_CSS,
      pluginId: 'kimi-code-workbench-demo',
      theme: 'dark',
    });
    expect(html).toContain('.kc-workbench');
    expect(html).toContain('.kc-page-header');
    expect(html).toContain('.kc-prose');
  });

  it('returns { name, mimeType, size, bytes: Uint8Array } without bytesBase64 from ctx.ui.pickFile', async () => {
    const encodedMod = `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`;
    const bridgeMod = (await import(encodedMod)) as {
      createKimiBridge: (
        port: MessagePort,
        env?: Record<string, unknown>,
      ) => {
        ui: {
          pickFile: (opts?: { accept?: string }) => Promise<Record<string, unknown> | null>;
        };
      };
    };

    const channel = new MessageChannel();
    channel.port2.on('message', (msg: Record<string, unknown>) => {
      if (msg['type'] === 'rpc.request' && msg['method'] === 'ui.pickFile') {
        channel.port2.postMessage({
          type: 'rpc.response',
          id: msg['id'],
          ok: true,
          result: {
            name: 'notes.md',
            size: 4,
            type: 'text/markdown',
            text: 'test',
            bytesBase64: Buffer.from('test', 'utf8').toString('base64'),
          },
        });
      }
    });
    channel.port2.start();

    try {
      const ctx = bridgeMod.createKimiBridge(
        channel.port1,
        { pluginId: 'kimi-code-demo', version: '0.1.0' },
      );
      const picked = await ctx.ui.pickFile({ accept: '.md' });
      expect(picked).not.toBeNull();
      expect(picked!['name']).toBe('notes.md');
      expect(picked!['mimeType']).toBe('text/markdown');
      expect(picked!['size']).toBe(4);
      expect(picked!['bytes']).toBeInstanceOf(Uint8Array);
      expect([...(picked!['bytes'] as Uint8Array)]).toEqual([...Buffer.from('test', 'utf8')]);
      expect(Object.hasOwn(picked!, 'bytesBase64')).toBe(false);
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });
});
