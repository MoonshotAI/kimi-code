// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { ModelRow } from '@moonshot-ai/app-core/lib';

import ProviderModelTable from '../src/settings/ProviderModelTable.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

function mount(row: ModelRow) {
  const rows = reactive([row]);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(ProviderModelTable, { modelValue: rows }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return rows;
}

function fieldInput(label: string): HTMLInputElement {
  const field = [...document.querySelectorAll<HTMLElement>('.pmt-field')].find((element) =>
    element.textContent?.includes(label),
  );
  const input = field?.querySelector<HTMLInputElement>('input');
  if (input === undefined || input === null) throw new Error(`input ${label} not found`);
  return input;
}

async function setField(label: string, value: string): Promise<void> {
  const input = fieldInput(label);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

describe('ProviderModelTable advanced fields', () => {
  it('renders the advanced section with the model capability fields', () => {
    mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use', 'thinking'],
      supportEfforts: [],
      adaptiveThinking: true,
    });

    expect(document.body.textContent).toContain('Advanced');
    expect(document.body.textContent).toContain('Max input');
    expect(document.body.textContent).toContain('Capabilities');
    expect(document.body.textContent).toContain('Thinking efforts');
    expect(document.body.textContent).toContain('Default effort');
    expect(document.body.textContent).toContain('Protocol');
  });

  it('writes parsed capability and effort lists back to the row', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use'],
      supportEfforts: [],
      adaptiveThinking: true,
    });

    await setField('Capabilities', 'tool_use, vision, thinking');
    await setField('Thinking efforts', 'low, high');

    expect(rows[0]?.capabilities).toEqual(['tool_use', 'vision', 'thinking']);
    expect(rows[0]?.supportEfforts).toEqual(['low', 'high']);
  });

  it('lets a comma-separated list be typed without normalizing away the separator', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use'],
      supportEfforts: [],
      adaptiveThinking: true,
    });

    await setField('Capabilities', 'tool_use,');
    expect(rows[0]?.capabilities).toEqual(['tool_use']);
    expect(fieldInput('Capabilities').value).toBe('tool_use,');
  });

  it('writes numeric limits and effort names back to the row', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: [],
      supportEfforts: [],
      adaptiveThinking: true,
    });

    await setField('Max input', '8000');
    await setField('Max output', '4096');
    await setField('Default effort', 'medium');
    await setField('Off effort', 'none');

    expect(rows[0]).toMatchObject({
      maxInputSize: 8000,
      maxOutputSize: 4096,
      defaultEffort: 'medium',
      offEffort: 'none',
    });
  });
});
