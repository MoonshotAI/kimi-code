import { BrowserRequestIdSchema } from './browser-schema';
import { defineBrowserValidator } from './browser-validator';
import { Type, type Static } from 'typebox';

export const BROWSER_TOAST_PAD = 8;
export const BROWSER_TOAST_TOOLTIP_RESERVE = 36;
export const BROWSER_TOAST_MAX_GROUP_ITEMS = 64;
export const BROWSER_TOAST_MAX_ACTIONS = 8;
export const BROWSER_TOAST_MAX_COPY_URL = 4096;
const MAX_TITLE_LEN = 2048;
const MAX_MESSAGE_LEN = 8192;
const MAX_DETAIL_LABEL_LEN = 512;
const MAX_DETAIL_VALUE_LEN = 32_768;
const MAX_DETAILS_COUNT = 64;
const MAX_SHORT_LABEL_LEN = 256;
const MAX_DURATION_MS = 86_400_000;

const ToastKeySchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[A-Za-z0-9:_.-]+$',
});

const ToastPositionSchema = Type.Enum([
  'top-center',
  'top-right',
  'bottom-center',
  'bottom-right',
]);

const ToastVariantSchema = Type.Enum(['info', 'success', 'warning', 'danger']);
const ToastLayoutSchema = Type.Enum(['card', 'bar']);
const ToastLocaleSchema = Type.Enum(['en', 'zh']);

const ToastDetailSchema = Type.Object(
  {
    label: Type.String({ maxLength: MAX_DETAIL_LABEL_LEN }),
    value: Type.String({ maxLength: MAX_DETAIL_VALUE_LEN }),
  },
  { additionalProperties: false },
);

const ToastCopyLinkSchema = Type.Object(
  {
    url: Type.String({ maxLength: BROWSER_TOAST_MAX_COPY_URL }),
    label: Type.String({ maxLength: MAX_SHORT_LABEL_LEN }),
    copiedLabel: Type.String({ maxLength: MAX_SHORT_LABEL_LEN }),
  },
  { additionalProperties: false },
);

const ToastActionLabelSchema = Type.Object(
  {
    label: Type.String({ maxLength: MAX_SHORT_LABEL_LEN }),
  },
  { additionalProperties: false },
);

export const BrowserToastItemSchema = Type.Object(
  {
    key: ToastKeySchema,
    layout: Type.Optional(ToastLayoutSchema),
    variant: Type.Optional(ToastVariantSchema),
    title: Type.Optional(Type.String({ maxLength: MAX_TITLE_LEN })),
    message: Type.Optional(Type.String({ maxLength: MAX_MESSAGE_LEN })),
    details: Type.Optional(Type.Array(ToastDetailSchema, { maxItems: MAX_DETAILS_COUNT })),
    copyLink: Type.Optional(ToastCopyLinkSchema),
    actions: Type.Optional(Type.Array(ToastActionLabelSchema, { maxItems: BROWSER_TOAST_MAX_ACTIONS })),
    duration: Type.Optional(Type.Number({ minimum: 0, maximum: MAX_DURATION_MS })),
    running: Type.Optional(Type.Boolean()),
    dismissLabel: Type.Optional(Type.String({ maxLength: MAX_SHORT_LABEL_LEN })),
  },
  { additionalProperties: false },
);

export const BrowserToastGroupSchema = Type.Object(
  {
    position: ToastPositionSchema,
    items: Type.Array(BrowserToastItemSchema, { maxItems: BROWSER_TOAST_MAX_GROUP_ITEMS }),
  },
  { additionalProperties: false },
);

export const BrowserToastSyncSchema = Type.Object(
  {
    groups: Type.Array(BrowserToastGroupSchema, { maxItems: 4 }),
    dockHeightPx: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
    locale: Type.Optional(ToastLocaleSchema),
  },
  { additionalProperties: false },
);

export const BrowserToastSurfaceConfigSchema = Type.Object(
  {
    revision: BrowserRequestIdSchema,
    position: ToastPositionSchema,
    items: Type.Array(BrowserToastItemSchema, { maxItems: BROWSER_TOAST_MAX_GROUP_ITEMS }),
    viewportWidth: Type.Number({ minimum: 1, maximum: 16384 }),
    viewportHeight: Type.Number({ minimum: 1, maximum: 16384 }),
    dockHeightPx: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
    locale: Type.Optional(ToastLocaleSchema),
    reset: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const BrowserToastMeasuredSchema = Type.Object(
  {
    revision: BrowserRequestIdSchema,
    width: Type.Number({ minimum: 0, maximum: 16384 }),
    height: Type.Number({ minimum: 0, maximum: 16384 }),
    tooltipReserve: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const BrowserToastEventSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('close'),
      key: ToastKeySchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('action'),
      key: ToastKeySchema,
      actionIndex: Type.Integer({ minimum: 0, maximum: 7 }),
    },
    { additionalProperties: false },
  ),
]);

export type BrowserToastPosition = Static<typeof ToastPositionSchema>;
export type BrowserToastItem = Static<typeof BrowserToastItemSchema>;
export type BrowserToastGroup = Static<typeof BrowserToastGroupSchema>;
export type BrowserToastSync = Static<typeof BrowserToastSyncSchema>;
export type BrowserToastSurfaceConfig = Static<typeof BrowserToastSurfaceConfigSchema>;
export type BrowserToastMeasured = Static<typeof BrowserToastMeasuredSchema>;
export type BrowserToastEvent = Static<typeof BrowserToastEventSchema>;

export interface BrowserToastRendererBridge {
  ready: () => void;
  measured: (payload: BrowserToastMeasured) => void;
  emitEvent: (payload: BrowserToastEvent) => void;
  writeClipboardText: (text: string) => Promise<boolean>;
  onConfig: (cb: (config: BrowserToastSurfaceConfig) => void) => () => void;
}

export const browserValidators = {
  sync: defineBrowserValidator(BrowserToastSyncSchema),
  surfaceConfig: defineBrowserValidator(BrowserToastSurfaceConfigSchema),
  measured: defineBrowserValidator(BrowserToastMeasuredSchema),
  event: defineBrowserValidator(BrowserToastEventSchema),
};

export function asBrowserToastSync(value: unknown): BrowserToastSync | null {
  return browserValidators.sync.Parse(value);
}

export function isBrowserToastSurfaceConfig(value: unknown): value is BrowserToastSurfaceConfig {
  return browserValidators.surfaceConfig.Check(value);
}

export function asBrowserToastMeasured(value: unknown): BrowserToastMeasured | null {
  const parsed = browserValidators.measured.Parse(value);
  if (parsed === null || !Number.isFinite(parsed.width) || !Number.isFinite(parsed.height)) return null;
  return {
    revision: parsed.revision,
    width: Math.ceil(parsed.width),
    height: Math.ceil(parsed.height),
    ...(parsed.tooltipReserve === undefined ? {} : { tooltipReserve: parsed.tooltipReserve }),
  };
}

export function asBrowserToastEvent(value: unknown): BrowserToastEvent | null {
  return browserValidators.event.Parse(value);
}

export function clampBrowserToastText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const cut = Math.max(0, maxLength - 1);
  const prevCode = cut > 0 ? value.charCodeAt(cut - 1) : 0;
  const safeEnd = prevCode >= 0xd800 && prevCode <= 0xdbff ? cut - 1 : cut;
  return `${value.slice(0, safeEnd)}…`;
}

export interface BrowserToastRawOptions {
  layout?: 'card' | 'bar';
  variant?: 'info' | 'success' | 'warning' | 'danger';
  title?: string;
  message?: string;
  details?: ReadonlyArray<{ label: string; value: string }>;
  copyLink?: { url: string; label: string; copiedLabel: string };
  actions?: ReadonlyArray<{ label: string }>;
  duration?: number;
  running?: boolean;
  dismissLabel?: string;
}

export function normalizeBrowserToastItem(key: string, options: BrowserToastRawOptions): BrowserToastItem {
  let normalizedDuration: number | undefined;
  if (typeof options.duration === 'number' && !Number.isNaN(options.duration)) {
    normalizedDuration = Number.isFinite(options.duration)
      ? Math.min(MAX_DURATION_MS, Math.max(0, options.duration))
      : 0;
  }
  return {
    key,
    ...(options.layout === undefined ? {} : { layout: options.layout }),
    ...(options.variant === undefined ? {} : { variant: options.variant }),
    ...(options.title === undefined ? {} : { title: clampBrowserToastText(options.title, MAX_TITLE_LEN) }),
    ...(options.message === undefined ? {} : { message: clampBrowserToastText(options.message, MAX_MESSAGE_LEN) }),
    ...(options.details === undefined
      ? {}
      : {
          details: options.details.slice(0, MAX_DETAILS_COUNT).map((d) => ({
            label: clampBrowserToastText(d.label, MAX_DETAIL_LABEL_LEN),
            value: clampBrowserToastText(d.value, MAX_DETAIL_VALUE_LEN),
          })),
        }),
    ...(options.copyLink === undefined || options.copyLink.url.length > BROWSER_TOAST_MAX_COPY_URL
      ? {}
      : {
          copyLink: {
            url: options.copyLink.url,
            label: clampBrowserToastText(options.copyLink.label, MAX_SHORT_LABEL_LEN),
            copiedLabel: clampBrowserToastText(options.copyLink.copiedLabel, MAX_SHORT_LABEL_LEN),
          },
        }),
    ...(options.actions === undefined
      ? {}
      : {
          actions: options.actions.slice(0, BROWSER_TOAST_MAX_ACTIONS).map((a) => ({
            label: clampBrowserToastText(a.label, MAX_SHORT_LABEL_LEN),
          })),
        }),
    ...(normalizedDuration === undefined ? {} : { duration: normalizedDuration }),
    ...(options.running === undefined ? {} : { running: options.running }),
    ...(options.dismissLabel === undefined
      ? {}
      : { dismissLabel: clampBrowserToastText(options.dismissLabel, MAX_SHORT_LABEL_LEN) }),
  };
}
