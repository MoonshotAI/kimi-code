import { Type, type Static } from 'typebox';
import { BrowserBoundsSchema } from './browser';
import { defineBrowserValidator } from './browser-validator';

const Coordinate = Type.Number({ minimum: -100000, maximum: 100000 });
const Handle = Type.Object(
  {
    x: Type.Optional(Type.Enum(['left', 'right'])),
    y: Type.Optional(Type.Enum(['top', 'bottom'])),
  },
  { additionalProperties: false },
);
const State = Type.Enum(['open', 'collapsed']);
const Title = Type.String({ maxLength: 512 });

export const BROWSER_CHAT_LAYER_SESSION_ACTIONS = [
  'unread',
  'fork',
  'reload',
  'pin',
  'restore',
  'archive',
  'export',
  'delete',
] as const;

const Session = Type.Object(
  {
    id: Type.String({ maxLength: 256 }),
    title: Title,
    pinned: Type.Boolean(),
    unread: Type.Boolean(),
    stateTag: Type.Enum(['open', 'done']),
  },
  { additionalProperties: false },
);

const Frame = Type.Object(
  { left: Coordinate, top: Coordinate, width: Coordinate, height: Coordinate },
  { additionalProperties: false },
);

const ViewModel = Type.Object(
  {
    mode: Type.Enum(['card', 'minimizing', 'button']),
    state: State,
    title: Title,
    sessionId: Type.String({ maxLength: 256 }),
    session: Type.Union([Session, Type.Null()]),
    running: Type.Boolean(),
    handles: Type.Array(Handle, { maxItems: 6 }),
    origin: Type.Object({ x: Coordinate, y: Coordinate }, { additionalProperties: false }),
    viewport: Type.Object({ width: Coordinate, height: Coordinate }, { additionalProperties: false }),
    size: Type.Object({ width: Coordinate, height: Coordinate }, { additionalProperties: false }),
    content: Type.Object(
      { width: Coordinate, align: Type.Enum(['left', 'center', 'right']) },
      { additionalProperties: false },
    ),
    frame: Frame,
    parked: Type.Boolean(),
  },
  { additionalProperties: false },
);

const Update = Type.Object(
  {
    visible: Type.Boolean(),
    bounds: BrowserBoundsSchema,
    view: ViewModel,
  },
  { additionalProperties: false },
);

const Point = { x: Coordinate, y: Coordinate };

export const BROWSER_CHAT_LAYER_PANE_ACTIONS = [
  'submit',
  'steer',
  'command',
  'interrupt',
  'continue',
  'steerQueued',
  'pickModel',
  'login',
  'configureModel',
  'openMedia',
  'editMessage',
  'quoteAction',
  'screenshot',
  'selectWorkspace',
  'addWorkspace',
  'openPr',
  'openDiff',
  'activateTab',
  'openTab',
  'showTabs',
  'togglePin',
  'panel.openFile',
  'panel.openAgent',
  'panel.openContext',
  'panel.openTurnDiff',
  'panel.openCompaction',
  'panel.openDiff',
  'panel.openBtw',
  'panel.openTerm',
  'panel.togglePanel',
] as const;

export const BROWSER_CHAT_LAYER_PANE_COMMANDS = [
  'loadComposerForEdit',
  'insertComposerQuote',
  'insertComposerPathMention',
  'insertScreenshotAnnotation',
  'addComposerFiles',
  'clearComposerAfterDispatch',
  'focusComposer',
  'notifyUndone',
  'selectAllRegion',
  'focusGoal',
  'closeDockPanel',
  'restoreScroll',
] as const;

const Args = Type.Array(Type.Unknown(), { maxItems: 6 });

const Command = Type.Object(
  { method: Type.Enum([...BROWSER_CHAT_LAYER_PANE_COMMANDS]), args: Args },
  { additionalProperties: false },
);

const ScrollOffset = Type.Number({ minimum: -1000000, maximum: 1000000 });
const RowKey = Type.String({ maxLength: 512 });
const ScrollSnapshot = Type.Union([
  Type.Object({ mode: Type.Literal('follow') }, { additionalProperties: false }),
  Type.Object(
    {
      mode: Type.Literal('anchored'),
      anchor: Type.Object(
        { row: RowKey, block: Type.Optional(RowKey), child: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000000 })) },
        { additionalProperties: false },
      ),
      offset: ScrollOffset,
      rowOffset: Type.Optional(ScrollOffset),
    },
    { additionalProperties: false },
  ),
]);

const Event = Type.Union([
  Type.Object(
    { type: Type.Literal('drag-start'), ...Point, offsetX: Coordinate, offsetY: Coordinate },
    { additionalProperties: false },
  ),
  Type.Object({ type: Type.Literal('resize-start'), ...Point, handle: Handle }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('pointer-move'), ...Point }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('pointer-hit'), hit: Type.Boolean() }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('press') }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('pointer-end'), ...Point, cancelled: Type.Boolean() }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('set-state'), state: State }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('minimize') }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('restore') }, { additionalProperties: false }),
  Type.Object(
    { type: Type.Literal('content-height'), height: Type.Number({ minimum: 0, maximum: 16384 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal('pane-action'), name: Type.Enum([...BROWSER_CHAT_LAYER_PANE_ACTIONS]), args: Args },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal('session-action'), action: Type.Enum([...BROWSER_CHAT_LAYER_SESSION_ACTIONS]) },
    { additionalProperties: false },
  ),
  Type.Object({ type: Type.Literal('session-rename'), title: Title }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('menu-open'), open: Type.Boolean() }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('covered'), covered: Type.Boolean() }, { additionalProperties: false }),
  Type.Object(
    { type: Type.Literal('scroll'), sessionId: Type.String({ maxLength: 256 }), snapshot: ScrollSnapshot },
    { additionalProperties: false },
  ),
  Type.Object({ type: Type.Literal('presented') }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('layout-stale') }, { additionalProperties: false }),
  Type.Object(
    { type: Type.Literal('pane-state'), composerEmpty: Type.Boolean(), insertable: Type.Boolean(), popupOpen: Type.Boolean() },
    { additionalProperties: false },
  ),
]);

export type BrowserChatLayerViewModel = Static<typeof ViewModel>;
export type BrowserChatLayerUpdate = Static<typeof Update>;
export type BrowserChatLayerEvent = Static<typeof Event>;
export type BrowserChatLayerCommand = Static<typeof Command>;
export type BrowserChatLayerPaneAction = (typeof BROWSER_CHAT_LAYER_PANE_ACTIONS)[number];
export type BrowserChatLayerSessionAction = (typeof BROWSER_CHAT_LAYER_SESSION_ACTIONS)[number];
export type BrowserChatLayerSessionView = Static<typeof Session>;
export type BrowserChatLayerFrame = Static<typeof Frame>;
export type BrowserChatLayerPaneCommand = (typeof BROWSER_CHAT_LAYER_PANE_COMMANDS)[number];

const FAVICON_URL_MAX = 8192;
const FAVICON_DATA_MAX = 262144;
const FAVICONS_MAX = 200;
const Favicons = Type.Array(
  Type.Object({ url: Type.String({ maxLength: FAVICON_URL_MAX }), favicon: Type.String({ maxLength: FAVICON_DATA_MAX }) }, { additionalProperties: false }),
  { maxItems: FAVICONS_MAX },
);

export type BrowserChatLayerFavicons = Static<typeof Favicons>;

export function browserChatLayerFavicons(history: readonly { url: string; favicon?: string }[]): BrowserChatLayerFavicons {
  return history.flatMap((entry) => (
    entry.favicon && entry.favicon.length <= FAVICON_DATA_MAX && entry.url.length <= FAVICON_URL_MAX
      ? [{ url: entry.url, favicon: entry.favicon }]
      : []
  )).slice(0, FAVICONS_MAX);
}

export const browserValidators = {
  ChatLayerUpdate: defineBrowserValidator(Update),
  ChatLayerViewModel: defineBrowserValidator(ViewModel),
  ChatLayerEvent: defineBrowserValidator(Event),
  ChatLayerCommand: defineBrowserValidator(Command),
  ChatLayerFavicons: defineBrowserValidator(Favicons),
};

export function asBrowserChatLayerFavicons(value: unknown): BrowserChatLayerFavicons | null {
  return browserValidators.ChatLayerFavicons.Check(value) ? value : null;
}

export function asBrowserChatLayerUpdate(value: unknown): BrowserChatLayerUpdate | null {
  return browserValidators.ChatLayerUpdate.Check(value) ? value : null;
}

export function isBrowserChatLayerViewModel(value: unknown): value is BrowserChatLayerViewModel {
  return browserValidators.ChatLayerViewModel.Check(value);
}

export function asBrowserChatLayerEvent(value: unknown): BrowserChatLayerEvent | null {
  return browserValidators.ChatLayerEvent.Check(value) ? value : null;
}

export function asBrowserChatLayerCommand(value: unknown): BrowserChatLayerCommand | null {
  return browserValidators.ChatLayerCommand.Check(value) ? value : null;
}
