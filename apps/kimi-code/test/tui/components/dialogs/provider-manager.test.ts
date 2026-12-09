import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';

import { type ProviderConfig } from '@moonshot-ai/kimi-code-sdk';
import chalk from 'chalk';

import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import { t } from '#/i18n';
import {
  ProviderManagerComponent,
  type ProviderManagerOptions,
} from '#/tui/components/dialogs/provider-manager';
import { darkColors } from '#/tui/theme/colors';
import { mouse, pastSettlingWindow } from '#test/helpers/mouse';

const PRIMARY = '38;2;79;168;255';
const MUTED = '38;2;107;107;107';
const BOLD = '[1m';
const ESC = String.fromCodePoint(27);

const SGR = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');

function rendered(component: ProviderManagerComponent, width = 120): string {
  return component.render(width).join('\n').replaceAll(SGR, '');
}

function makeComponent(overrides: Partial<ProviderManagerOptions> = {}): ProviderManagerComponent {
  return new ProviderManagerComponent({
    providers: {} as Record<string, ProviderConfig>,
    onAdd: mock(),
    onEdit: mock(),
    onDeleteSource: mock(),
    onClose: mock(),
    ...overrides,
  });
}

function addRowLine(component: ProviderManagerComponent, width = 120): string | undefined {
  return component.render(width).find((line) => line.includes('Add New Platform'));
}

describe('ProviderManagerComponent', () => {
  let previousLevel: typeof chalk.level;
  beforeAll(() => {
    previousLevel = chalk.level;
    chalk.level = 3;
  });
  afterAll(() => {
    chalk.level = previousLevel;
  });

  it('renders [ Add New Platform ] in the brand color, never muted, when not selected', () => {
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test' },
      } as unknown as Record<string, ProviderConfig>,
      activeProviderId: 'acme',
    });
    const line = addRowLine(component);
    expect(line).toBeDefined();
    expect(line).toContain(PRIMARY);
    expect(line).not.toContain(MUTED);
  });

  it('bolds [ Add New Platform ] when it is the selected row', () => {
    const component = makeComponent();
    const line = addRowLine(component);
    expect(line).toBeDefined();
    expect(line).toContain(BOLD);
    expect(line).toContain(PRIMARY);
  });

  it('marks the active provider with the shared "← current" marker, not a bullet', () => {
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test' },
      } as unknown as Record<string, ProviderConfig>,
      activeProviderId: 'acme',
    });
    const plain = component
      .render(120)
      .join('\n')
      .replaceAll(/\[[0-9;]*m/g, '');
    expect(plain).toContain('← current');
    expect(plain).not.toContain('●');
  });

  it('uses the same header shape as the model dialog (one top border, title, hint, no inner border)', () => {
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test' },
      } as unknown as Record<string, ProviderConfig>,
      activeProviderId: 'acme',
    });
    const lines = component.render(120).map((l) => l.replaceAll(SGR, ''));
    const isBorder = (l: string | undefined): boolean => /^─+$/.test((l ?? '').trim());

    const titleIdx = lines.findIndex((l) => l.includes('Providers'));
    expect(titleIdx).toBeGreaterThanOrEqual(0);
    expect(isBorder(lines[titleIdx + 1])).toBe(false);
    expect(lines[titleIdx + 1]).toContain('navigate');
    expect(lines[titleIdx + 1]).toContain('Esc cancel');
    expect(lines[titleIdx + 2]).toBe('');
    expect(lines.filter(isBorder).length).toBe(2);
  });

  it('deletes the highlighted provider via the D key with a y/N confirm', () => {
    const onDeleteSource = mock();
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test' },
      } as unknown as Record<string, ProviderConfig>,
      activeProviderId: 'acme',
      onDeleteSource,
    });
    component.handleInput('D');
    expect(rendered(component)).toContain('[y/N]');
    component.handleInput('y');
    expect(onDeleteSource).toHaveBeenCalledWith(['acme']);
  });

  it('labels a provider and its delete confirmation with its display name, deleting it by key', () => {
    const onDeleteSource = mock();
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test', displayName: 'Acme Gateway' },
      } as unknown as Record<string, ProviderConfig>,
      onDeleteSource,
    });
    expect(rendered(component)).toContain('Acme Gateway');
    component.handleInput('D');
    expect(rendered(component)).toContain('Delete platform "Acme Gateway"?');
    component.handleInput('y');
    expect(onDeleteSource).toHaveBeenCalledWith(['acme']);
  });

  it('closes on Esc', () => {
    const onClose = mock();
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test' },
      } as unknown as Record<string, ProviderConfig>,
      onClose,
    });
    component.handleInput(ESC);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('edits the highlighted provider via the E key', () => {
    const onEdit = mock();
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test' },
      } as unknown as Record<string, ProviderConfig>,
      activeProviderId: 'acme',
      onEdit,
    });

    component.handleInput('E');

    expect(onEdit).toHaveBeenCalledWith('acme');
  });

  it('edits the first provider of a grouped registry source row', () => {
    const onEdit = mock();
    const component = makeComponent({
      providers: {
        alpha: {
          baseUrl: 'https://reg.test',
          source: { kind: 'apiJson', url: 'https://reg.test/api.json', apiKey: '' },
        },
        beta: {
          baseUrl: 'https://reg.test',
          source: { kind: 'apiJson', url: 'https://reg.test/api.json', apiKey: '' },
        },
      } as unknown as Record<string, ProviderConfig>,
      onEdit,
    });

    component.handleInput('E');

    expect(onEdit).toHaveBeenCalledWith('alpha');
  });

  it('ignores E on the [ Add New Platform ] row and lists the key in the hint', () => {
    const onEdit = mock();
    const component = makeComponent({ onEdit });

    component.handleInput('E');
    expect(onEdit).not.toHaveBeenCalled();

    const hint = t('tui.dialogs.providerManager.headerHint');
    expect(hint).toContain('E edit');
    const lines = component.render(120).map((line) => line.replaceAll(SGR, ''));
    expect(lines[2]).toContain(hint);
  });

  it('keeps the selected provider in the middle of the window while scrolling a long list', () => {
    const providers: Record<string, ProviderConfig> = {};
    for (let i = 1; i <= 24; i++) providers[`p${String(i).padStart(2, '0')}`] = { type: 'openai' };
    const component = makeComponent({
      providers: providers as unknown as Record<string, ProviderConfig>,
    });
    const DOWN = `${ESC}[B`;
    for (let i = 0; i < 15; i++) component.handleInput(DOWN); // select p16

    const lines = component.render(120).map((l) => l.replaceAll(SGR, ''));
    const rowLines = lines.filter((line) => /p\d\d/.test(line));
    const selectedSlot = rowLines.findIndex((line) => line.includes('❯'));
    expect(rowLines).toHaveLength(8);
    expect(rowLines[selectedSlot]).toContain('p16');
    // Centered-ish, not pinned to the bottom edge of a page-aligned slice.
    expect(selectedSlot).toBeGreaterThanOrEqual(3);
    expect(selectedSlot).toBeLessThanOrEqual(5);
    // Rows above the window exist and are announced by the page indicator.
    expect(rendered(component)).not.toContain('p01');
  });

  it('shrinks the window to fit a short terminal instead of clipping the footer', () => {
    const providers: Record<string, ProviderConfig> = {};
    for (let i = 1; i <= 24; i++) {
      providers[`p${String(i).padStart(2, '0')}`] = {
        type: 'openai',
        baseUrl: 'https://example.com',
      };
    }
    const component = makeComponent({
      providers: providers as unknown as Record<string, ProviderConfig>,
      terminalRows: () => 14,
    });

    const lines = component.render(120);
    expect(lines.length).toBeLessThanOrEqual(14);
    expect(lines.map((l) => l.replaceAll(SGR, '')).at(-1)).toContain('─');
  });

  it('never lists the managed OAuth account, so no key can reach it', () => {
    // `/logout` owns that provider, and the delete path has no branch for it:
    // were it a row, `D` would offer a second way to remove an account the user
    // never configured here.
    const onEdit = mock();
    const onDeleteSource = mock();
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test' },
        [DEFAULT_OAUTH_PROVIDER_NAME]: { oauth: { storage: 'file', key: 'managed' } },
      } as unknown as Record<string, ProviderConfig>,
      onEdit,
      onDeleteSource,
    });

    const out = rendered(component);
    expect(out).toContain('acme');
    expect(out).not.toContain(DEFAULT_OAUTH_PROVIDER_NAME);

    component.handleInput('E');
    expect(onEdit).toHaveBeenCalledWith('acme');
    component.handleInput('D');
    component.handleInput('y');
    expect(onDeleteSource).toHaveBeenCalledWith(['acme']);
  });
});

describe('ProviderManagerComponent — mouse', () => {
  it('highlights the row under the pointer', () => {
    const component = makeComponent({
      providers: {
        acme: { baseUrl: 'https://acme.test' },
        bravo: { baseUrl: 'https://bravo.test' },
      } as unknown as Record<string, ProviderConfig>,
    });
    pastSettlingWindow();
    component.focused = true;
    const rows = component.render(120).map((line) => line.replaceAll(SGR, ''));
    const row = rows.findIndex((line) => line.includes('bravo'));
    expect(row).toBeGreaterThan(0);

    const moved = component.handleMouse(mouse('move', row));
    expect(moved?.handled).toBe(true);
    expect(moved?.render).toBe(true);
    expect(component.render(120).join('\n').replaceAll(SGR, '')).toContain('❯');
  });
});
