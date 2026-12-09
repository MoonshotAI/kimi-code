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

function fieldElement(label: string): HTMLElement {
  const field = [...document.querySelectorAll<HTMLElement>('.pmt-field')].find((element) =>
    element.textContent?.includes(label),
  );
  if (field === undefined || field === null) throw new Error(`field ${label} not found`);
  return field;
}

function fieldInput(label: string): HTMLInputElement {
  const input = fieldElement(label).querySelector<HTMLInputElement>(
    'input:not([type="checkbox"])',
  );
  if (input === undefined || input === null) throw new Error(`input ${label} not found`);
  return input;
}

async function setField(label: string, value: string): Promise<void> {
  const input = fieldInput(label);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

function checkboxInput(fieldLabel: string, optionLabel: string): HTMLInputElement {
  const option = [...fieldElement(fieldLabel).querySelectorAll<HTMLElement>('.ui-check')].find(
    (element) => element.textContent?.includes(optionLabel),
  );
  const input = option?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (input === undefined || input === null) {
    throw new Error(`checkbox ${optionLabel} in ${fieldLabel} not found`);
  }
  return input;
}

async function toggleCheckbox(fieldLabel: string, optionLabel: string): Promise<void> {
  const input = checkboxInput(fieldLabel, optionLabel);
  input.checked = !input.checked;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await nextTick();
}

async function clickButton(label: string): Promise<void> {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find((element) =>
    element.textContent?.includes(label),
  );
  if (button === undefined || button === null) throw new Error(`button ${label} not found`);
  button.click();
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
      baseUrl: '',
    });

    expect(document.body.textContent).toContain('Advanced');
    expect(document.body.textContent).toContain('Max input');
    expect(document.body.textContent).toContain('Capabilities');
    expect(document.body.textContent).toContain('Thinking efforts');
    expect(document.body.textContent).toContain('Default effort');
    expect(document.body.textContent).toContain('Protocol');
    expect(document.body.textContent).toContain('Endpoint');
  });

  it('shows the default capabilities and default effort state as checked', () => {
    mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use', 'thinking'],
      supportEfforts: [],
      adaptiveThinking: true,
      baseUrl: '',
    });

    expect(checkboxInput('Capabilities', 'Tool use').checked).toBe(true);
    expect(checkboxInput('Capabilities', 'Thinking').checked).toBe(true);
    expect(checkboxInput('Capabilities', 'Image input').checked).toBe(false);
    expect(checkboxInput('Thinking efforts', 'Default (provider decides)').checked).toBe(true);
  });

  it('writes per-model endpoint back to the row', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use'],
      supportEfforts: [],
      adaptiveThinking: true,
      baseUrl: '',
    });

    await setField('Endpoint', 'https://gateway.example/v1');

    expect(rows[0]?.baseUrl).toBe('https://gateway.example/v1');
  });

  it('toggles canonical capabilities and preserves custom values', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use', 'thinking'],
      supportEfforts: [],
      adaptiveThinking: true,
      baseUrl: '',
    });

    await toggleCheckbox('Capabilities', 'Image input');
    await toggleCheckbox('Capabilities', 'PDF input');
    expect(rows[0]?.capabilities).toEqual(['tool_use', 'thinking', 'image_in', 'pdf_in']);

    await setField('Capabilities', 'vision');
    expect(rows[0]?.capabilities).toEqual([
      'tool_use',
      'thinking',
      'image_in',
      'pdf_in',
      'vision',
    ]);
    expect(fieldInput('Capabilities').value).toBe('vision');
  });

  it('keeps a comma-separated custom capability while typing', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use'],
      supportEfforts: [],
      adaptiveThinking: true,
      baseUrl: '',
    });

    await setField('Capabilities', 'vision,');
    expect(rows[0]?.capabilities).toEqual(['tool_use', 'vision']);
    expect(fieldInput('Capabilities').value).toBe('vision,');
  });

  it('toggles effort tiers and returns to Default when they are cleared', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use', 'thinking'],
      supportEfforts: [],
      adaptiveThinking: true,
      baseUrl: '',
    });

    await toggleCheckbox('Thinking efforts', 'High');
    expect(rows[0]?.supportEfforts).toEqual(['high']);

    await toggleCheckbox('Thinking efforts', 'Default (provider decides)');
    expect(rows[0]?.supportEfforts).toEqual([]);
  });

  it('writes suggested tiers only when the button is clicked', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use', 'thinking'],
      supportEfforts: [],
      adaptiveThinking: true,
      baseUrl: '',
    });

    await clickButton('Use suggested tiers');
    expect(rows[0]?.supportEfforts).toEqual(['low', 'medium', 'high']);
  });

  it('keeps custom effort values while typing', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: ['tool_use'],
      supportEfforts: [],
      adaptiveThinking: true,
      baseUrl: '',
    });

    await setField('Thinking efforts', 'very-high');
    expect(rows[0]?.supportEfforts).toEqual(['very-high']);
  });

  it('writes numeric limits and effort names back to the row', async () => {
    const rows = mount({
      model: 'm',
      maxContextSize: '1000',
      displayName: '',
      capabilities: [],
      supportEfforts: [],
      adaptiveThinking: true,
      baseUrl: '',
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
