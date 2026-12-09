/**
 * ProviderManagerComponent — pure-view CRUD UI for the `/provider` command.
 *
 * Single-column layout showing one row per "platform / source":
 *   - each Open Platform login (1 source = 1 provider)
 *   - each Custom Registry connection grouping by `{url, apiKey}`
 *     (1 source = N providers from the same api.json fetch)
 *   - any other configured provider (1 source = 1 provider)
 *   - a synthetic final `[ Add New Platform ]` action row
 * Kimi Code OAuth (`DEFAULT_OAUTH_PROVIDER_NAME`) is intentionally hidden
 * — that account is managed through `/login` / `/logout`, not here.
 *
 * Keyboard:
 *   - ↑ / ↓             move highlight
 *   - ← / → · PgUp/PgDn page
 *   - Enter             on `[ Add New Platform ]` → `onAdd()`
 *   - E                 edit on a source row → `onEdit(providerId)` with the
 *                         row's first provider id (a registry group edits its
 *                         first provider)
 *                         on `[ Add New Platform ]` → ignored
 *   - D                 delete with inline `[y/N]` confirmation
 *                         on a source row → `onDeleteSource(providerIds)`
 *                         on `[ Add New Platform ]` → ignored
 *   - Esc               `onClose()` (outside confirm)
 *
 * The `[y/N]` confirmation is a transient substate handled in-component:
 * while armed, only `y` / `Y` / `n` / `N` / `Esc` are honored and the
 * prompt replaces the footer hint.
 *
 * The component is pure-view: every CRUD side effect is dispatched back
 * through callbacks. The host (`KimiTui`) is responsible for performing
 * the harness / config mutations and then pushing a fresh snapshot via
 * `setOptions`.
 */

import {
  getOpenPlatformById,
  isOpenPlatformId,
  type CustomRegistrySource,
} from '@moonshot-ai/kimi-code-oauth';
import type { ProviderConfig } from '@moonshot-ai/kimi-code-sdk';
import {
  Container,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';

import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import { t } from '#/i18n';
import { getCurrentMark, SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import {
  mouseDispatch,
  ListMouseRouter,
  type ListCursor,
  type ListRowRegion,
} from '#/tui/utils/mouse';
import { centeredPageView, type PageView } from '#/tui/utils/paging';

import { providerDisplayName } from './model-selector';
import { printableChar } from '#/tui/utils/printable-key';

interface ConfirmState {
  readonly label: string;
  readonly providerIds: readonly string[];
}

export interface ProviderManagerOptions {
  /** All currently configured providers (`config.providers`). */
  readonly providers: Record<string, ProviderConfig>;
  /** Provider id of the currently active model. */
  readonly activeProviderId?: string;
  readonly onAdd: () => void;
  /** Edit one provider (`E` on its row). Grouped source rows pass their first
   *  provider id — the form edits a single provider record. */
  readonly onEdit: (providerId: string) => void;
  /** Delete all providers under a source (Open Platform / custom-registry
   *  fetch / standalone). Passed the full provider-id list so the host
   *  doesn't have to re-derive the source grouping. */
  readonly onDeleteSource: (providerIds: readonly string[]) => void;
  readonly onClose: () => void;
  /**
   * Terminal height, when the host can supply it. A source row renders up to
   * two lines (label + base URL), so the fixed page of eight can exceed a
   * short terminal and clip the page line and bottom border; with a height
   * the window shrinks to fit instead. Absent → the fixed page size.
   */
  readonly terminalRows?: () => number;
}

/** Real (non-synthetic) source row. */
interface SourceRow {
  readonly kind: 'source';
  readonly id: string;
  readonly label: string;
  readonly providerIds: readonly string[];
  /** True when one of `providerIds` is the active provider. */
  readonly hasActive: boolean;
  /** Optional base URL extracted from the provider config. */
  readonly baseUrl?: string;
}

/** Synthetic Add New Platform action row pinned to the bottom. */
interface AddRow {
  readonly kind: 'add';
  readonly id: '__add__';
  readonly label: string;
}

type Row = SourceRow | AddRow;

const PAGE_SIZE = 8;

// Narrows a `ProviderConfig` blob to a `CustomRegistrySource` payload.
// Mirrors `readCustomRegistrySource` in `kimi-tui.ts`. We can't import
// that helper because it lives in the host and would create a cyclic
// dependency on the component's container; duplicating ~15 lines is cheap.
function readCustomRegistrySource(provider: unknown): CustomRegistrySource | undefined {
  if (typeof provider !== 'object' || provider === null) return undefined;
  const source = (provider as { readonly source?: unknown }).source;
  if (typeof source !== 'object' || source === null) return undefined;
  const candidate = source as {
    readonly kind?: unknown;
    readonly url?: unknown;
    readonly apiKey?: unknown;
  };
  if (candidate.kind !== 'apiJson') return undefined;
  if (typeof candidate.url !== 'string' || candidate.url.length === 0) return undefined;
  if (typeof candidate.apiKey !== 'string') return undefined;
  return { kind: 'apiJson', url: candidate.url, apiKey: candidate.apiKey };
}

/**
 * Pretty-print a URL for the source-row label. Strips the scheme and
 * truncates obvious api.json suffixes so the row stays narrow. Falls
 * back to the raw URL if parsing fails.
 */
function sourceUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return url;
  }
}

/**
 * Group providers into source rows + append the synthetic add-row.
 * The grouping rules:
 *   - `DEFAULT_OAUTH_PROVIDER_NAME` → skipped (managed via /logout).
 *   - Open Platform id (`isOpenPlatformId(id)`) → 1 source per provider,
 *     label = `OpenPlatformDefinition.name`.
 *   - `cfg.source.kind === 'apiJson'` → one source per `{url, apiKey}`
 *     pair, label = hostname + pathname.
 *   - Anything else → 1 source per provider, label = provider id.
 */
function buildRows(opts: ProviderManagerOptions): readonly Row[] {
  const sources: SourceRow[] = [];

  // Map from `${url}${apiKey}` → index into `sources`, so we can
  // append further providers into the same group.
  const customRegistryIndex = new Map<string, number>();

  for (const [id, cfg] of Object.entries(opts.providers)) {
    if (id === DEFAULT_OAUTH_PROVIDER_NAME) continue;

    const isActive = id === opts.activeProviderId;

    if (isOpenPlatformId(id)) {
      const platform = getOpenPlatformById(id);
      sources.push({
        kind: 'source',
        id: `open:${id}`,
        label: platform?.name ?? id,
        providerIds: [id],
        hasActive: isActive,
      });
      continue;
    }

    const baseUrl =
      typeof cfg === 'object' && cfg !== null && 'baseUrl' in cfg && typeof cfg.baseUrl === 'string'
        ? cfg.baseUrl
        : undefined;

    const customSource = readCustomRegistrySource(cfg);
    if (customSource !== undefined) {
      // NUL separator keeps `url="…/to" + key="ken"` from colliding with
      // `url="…/t" + key="oken"` — merged groups would delete each other's
      // providers on removal.
      const key = `${customSource.url}\u0000${customSource.apiKey}`;
      const existingIdx = customRegistryIndex.get(key);
      if (existingIdx !== undefined) {
        const existing = sources[existingIdx];
        if (existing !== undefined && existing.kind === 'source') {
          sources[existingIdx] = {
            kind: 'source',
            id: existing.id,
            label: existing.label,
            providerIds: [...existing.providerIds, id],
            hasActive: existing.hasActive || isActive,
            baseUrl: existing.baseUrl,
          };
        }
        continue;
      }
      customRegistryIndex.set(key, sources.length);
      sources.push({
        kind: 'source',
        id: `custom:${key}`,
        label: sourceUrlLabel(customSource.url),
        providerIds: [id],
        hasActive: isActive,
        baseUrl,
      });
      continue;
    }

    sources.push({
      kind: 'source',
      id: `provider:${id}`,
      label: providerDisplayName(id, opts.providers),
      providerIds: [id],
      hasActive: isActive,
      baseUrl,
    });
  }

  return [
    ...sources,
    { kind: 'add', id: '__add__', label: t('tui.dialogs.providerManager.addRowLabel') },
  ];
}

export class ProviderManagerComponent extends Container implements Focusable {
  focused = false;
  // Pages the provider rows itself with arrow columns and PageUp/PageDown.
  readonly ownsViewportKeys = true;
  readonly ownsViewportSearchKey = true;
  private opts: ProviderManagerOptions;
  private rows: readonly Row[];
  private selectedIndex: number;
  private confirm: ConfirmState | undefined;
  private readonly mouse: ListMouseRouter<Row>;

  constructor(opts: ProviderManagerOptions) {
    super();
    this.opts = opts;
    this.rows = buildRows(opts);
    const activeIdx = opts.activeProviderId
      ? this.rows.findIndex(
          (row) => row.kind === 'source' && row.providerIds.includes(opts.activeProviderId ?? ''),
        )
      : -1;
    this.selectedIndex = Math.max(activeIdx, 0);
    this.confirm = undefined;
    this.mouse = new ListMouseRouter(this.cursor, (row) => this.pickRow(row), {
      isFocused: () => this.focused,
    });
  }

  /** The cursor the mouse router drives; the rows are rebuilt on every refresh. */
  private readonly cursor: ListCursor<Row> = {
    items: () => this.rows,
    selectedIndex: () => this.selectedIndex,
    pageCount: () => this.page().pageCount,
    moveTo: (index) => {
      this.selectedIndex = Math.max(0, Math.min(this.rows.length - 1, index));
      this.invalidate();
    },
    page: (direction) => {
      this.selectedIndex = Math.max(
        0,
        Math.min(this.rows.length - 1, this.selectedIndex + direction * this.pageSize()),
      );
      this.invalidate();
    },
  };

  /** What Enter does on a row: only the synthetic add-row has an action. */
  private pickRow(row: Row): void {
    if (this.confirm !== undefined) return;
    if (row.kind === 'add') this.opts.onAdd();
  }

  /**
   * Replace the props the component renders against. Existing selection
   * is preserved when possible (by id or first provider id) so deletions
   * don't visually jump. Any in-flight `[y/N]` substate is cleared because
   * the underlying target may have changed.
   */
  setOptions(next: ProviderManagerOptions): void {
    const previousSelected = this.rows[this.selectedIndex];
    const previousSelectedId = previousSelected?.id;
    const previousFirstProviderId =
      previousSelected?.kind === 'source' ? previousSelected.providerIds[0] : undefined;

    this.opts = next;
    this.rows = buildRows(next);
    this.confirm = undefined;

    let newIdx = -1;
    if (previousSelectedId !== undefined) {
      newIdx = this.rows.findIndex((row) => row.id === previousSelectedId);
    }
    if (newIdx < 0 && previousFirstProviderId !== undefined) {
      newIdx = this.rows.findIndex(
        (row) => row.kind === 'source' && row.providerIds.includes(previousFirstProviderId),
      );
    }
    if (newIdx < 0) {
      newIdx = Math.min(this.selectedIndex, Math.max(0, this.rows.length - 1));
    }
    this.selectedIndex = newIdx;
    this.invalidate();
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    return mouseDispatch(this, event, this.mouse.handleMouse(event));
  }

  /**
   * Rows per window: {@link PAGE_SIZE} normally, shrunk when the host reports
   * a terminal too short for a full page of (possibly two-line) rows.
   * Overhead besides the rows: top border, title, hint, blank, blank, page
   * line (or the confirm line that replaces it) and the bottom border.
   */
  private pageSize(): number {
    const terminalRows = this.opts.terminalRows?.();
    if (terminalRows === undefined || !Number.isFinite(terminalRows) || terminalRows <= 0) {
      return PAGE_SIZE;
    }
    const hasTwoLineRow = this.rows.some(
      (row) => row.kind === 'source' && row.baseUrl !== undefined && row.baseUrl.length > 0,
    );
    const lineBudget = Math.max(1, Math.floor(terminalRows) - 7);
    return Math.min(PAGE_SIZE, Math.max(1, Math.floor(lineBudget / (hasTwoLineRow ? 2 : 1))));
  }

  /**
   * The slice of {@link rows} the list renders, centered on the selection so
   * scrolling keeps the highlighted row mid-window; the synthetic add-row is
   * one of them. The page label still counts page-sized chunks.
   */
  private page(): PageView {
    return centeredPageView(this.rows.length, this.selectedIndex, this.pageSize());
  }

  handleInput(data: string): void {
    if (this.confirm !== undefined) {
      this.handleConfirmInput(data);
      return;
    }

    if (matchesKey(data, Key.escape)) {
      this.opts.onClose();
      return;
    }

    const rows = this.rows;

    if (matchesKey(data, Key.up)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.down)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.min(rows.length - 1, this.selectedIndex + 1);
      this.invalidate();
      return;
    }

    if (matchesKey(data, Key.left) || matchesKey(data, Key.pageUp)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.max(0, this.selectedIndex - this.pageSize());
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.right) || matchesKey(data, Key.pageDown)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.min(rows.length - 1, this.selectedIndex + this.pageSize());
      this.invalidate();
      return;
    }

    if (matchesKey(data, Key.enter)) {
      const selected = rows[this.selectedIndex];
      if (selected?.kind === 'add') {
        this.opts.onAdd();
      }
      return;
    }

    // Delete / edit the highlighted provider with the D / E keys.
    const ch = printableChar(data);
    if (ch === 'd' || ch === 'D') {
      this.armDeleteConfirm();
      return;
    }
    if (ch === 'e' || ch === 'E') {
      this.armEdit();
    }
  }

  private armEdit(): void {
    const selected = this.rows[this.selectedIndex];
    if (selected === undefined || selected.kind === 'add') return;
    const providerId = selected.providerIds[0];
    if (providerId === undefined) return;
    this.opts.onEdit(providerId);
  }

  private armDeleteConfirm(): void {
    const selected = this.rows[this.selectedIndex];
    if (selected === undefined || selected.kind === 'add') return;
    const ids = selected.providerIds;
    const prompt =
      ids.length === 1
        ? t('tui.dialogs.providerManager.deleteConfirmSingle', { label: selected.label })
        : t('tui.dialogs.providerManager.deleteConfirmMultiple', {
            label: selected.label,
            count: ids.length,
          });
    this.confirm = {
      label: prompt,
      providerIds: ids,
    };
    this.invalidate();
  }

  private handleConfirmInput(data: string): void {
    const k = printableChar(data);
    if (matchesKey(data, Key.escape) || k === 'n' || k === 'N') {
      this.confirm = undefined;
      this.invalidate();
      return;
    }
    if (k === 'y' || k === 'Y') {
      const confirm = this.confirm;
      this.confirm = undefined;
      this.invalidate();
      if (confirm === undefined) return;
      this.opts.onDeleteSource(confirm.providerIds);
      return;
    }
    // Any other key while in the confirm substate is ignored.
  }

  override render(width: number): string[] {
    const lines: string[] = [];

    // Header shape mirrors the model dialog (see model-selector.ts): a single
    // top border, the title, the keymap hint, then a blank line. No inner
    // border under the title.
    const border = currentTheme.fg('primary', '─'.repeat(width));
    lines.push(border);
    lines.push(currentTheme.boldFg('primary', ` ${t('tui.dialogs.providerManager.title')}`));
    lines.push(currentTheme.fg('textMuted', ` ${t('tui.dialogs.providerManager.headerHint')}`));
    lines.push('');

    const rows = this.rows;
    if (rows.length === 0) {
      lines.push(currentTheme.fg('textMuted', `  ${t('tui.dialogs.providerManager.empty')}`));
    } else {
      const view = this.page();
      const regions: ListRowRegion[] = [];
      for (let i = view.start; i < view.end; i++) {
        const row = rows[i];
        if (row === undefined) continue;
        const start = lines.length;
        for (const line of renderRow(row, { isSelected: i === this.selectedIndex, width })) {
          lines.push(line);
        }
        regions.push({ start, end: lines.length, index: i });
      }
      this.mouse.setRegions(regions);
    }

    lines.push('');

    if (this.confirm !== undefined) {
      lines.push(this.renderConfirmLine(width));
    } else {
      const view = this.page();
      if (view.pageCount > 1) {
        lines.push(
          currentTheme.fg(
            'textMuted',
            ` ${t('tui.dialogs.providerManager.page', { page: view.page + 1, pageCount: view.pageCount })}`,
          ),
        );
      }
    }

    lines.push(border);
    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderConfirmLine(width: number): string {
    const confirm = this.confirm;
    const prompt = confirm?.label ?? '';
    const styled = currentTheme.boldFg('warning', `  ${prompt} [y/N]`);
    return truncateToWidth(styled, width, '…');
  }
}

function renderRow(row: Row, ctx: { isSelected: boolean; width: number }): string[] {
  const { isSelected, width } = ctx;
  const pointer = isSelected ? SELECT_POINTER : ' ';
  const pointerStyle = (text: string) =>
    isSelected ? currentTheme.fg('primary', text) : currentTheme.fg('textDim', text);
  // The synthetic "Add New Platform" row is an action/CTA: keep it in the brand
  // color so it never reads as disabled, and bold it when selected (matching
  // the other rows' selected treatment).
  const labelStyle = (text: string) =>
    isSelected
      ? currentTheme.boldFg('primary', text)
      : row.kind === 'add'
        ? currentTheme.fg('primary', text)
        : currentTheme.fg('text', text);

  // The active provider is flagged with a trailing "← current" (success),
  // matching the model selector's current-item marker — see .agents/skills/write-tui/DESIGN.md.
  const isActive = row.kind === 'source' && row.hasActive;
  const marker = isActive ? ` ${getCurrentMark()}` : '';

  // Reserve 2 leading spaces + 2 for the pointer + room for the marker.
  const labelWidth = Math.max(0, width - 4 - visibleWidth(marker));
  const labelText = truncateToWidth(row.label, labelWidth, '…');
  let line = `  ${pointerStyle(`${pointer} `)}${labelStyle(labelText)}`;
  if (isActive) line += currentTheme.fg('success', marker);

  const lines: string[] = [line];

  if (row.kind === 'source' && row.baseUrl !== undefined && row.baseUrl.length > 0) {
    const urlText = truncateToWidth(row.baseUrl, Math.max(0, width - 6), '…');
    lines.push(currentTheme.fg('textMuted', `      ${urlText}`));
  }

  return lines;
}
