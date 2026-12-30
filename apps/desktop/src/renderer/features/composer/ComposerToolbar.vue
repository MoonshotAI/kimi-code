<script lang="ts">
let composerMenuSequence = 0;
</script>

<script setup lang="ts">
import { useComposerNativeMenuHost } from './nativeMenus';
import { applyModelMenuDraft } from './modelMenuDraft';
import { modelRetirement, modelRetirementNotice } from './modelMenuShared';
import type { NativeMenuItem } from '../../core/nativeMenu';
import { measureNaturalWidth, prepareWithSegments } from '@chenglou/pretext';
import { computed, nextTick, onMounted, onUnmounted, ref, watch, watchEffect } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { MANAGED_KIMI_CODE_PROVIDER_ID, type AppModel, type ThinkingLevel } from '../../core/api';
import type { ModelSelectMenuAction, ModelSelectMenuPayload } from '../../core/modelSelectMenu';
import { useAppearance } from '../../core/composables';
import type { IconName } from '../../ui/icons/icons';
import type { PermissionMode } from '../../core/client/types';
import {
  commitLevel,
  effectiveThinkingLevel,
  effortLabel,
  isThinkingOn,
  levelDeclaredBy,
  providerDisplayName,
  resolveEffortDescription,
  thinkingLevelForModelSwitch,
} from '../../core/lib';
import { useIsMobile, useConversationStatus, useModelProvider, useModelSwitching, useChatGate, useActiveSession, useSessionModes, useSessionPermission } from '../../client/composables';
import { useUiPlugins } from '../../client/plugins';
import { effortSwitchStore, sessionsStore, modelsStore, configStore, modeStore } from '../../client/stores';
import { orderedModelProviders, permissionManualDescKey, providerModelsForMenu, recentModelsForMenu } from '../../client/lib';
import {
  Icon,
  IconButton,
  Menu,
  MenuItem,
  Spinner,
  Tooltip,
  trackMenuSurface,
  useFailedIconUrls,
} from '../../ui';
import ModelSelectMenu from './ModelSelectMenu.vue';
import ModelSelectSheet from './ModelSelectSheet.vue';
import { clampModelMenuMaxHeight } from './modelMenuLayout';
import ComposerContextUsage from './ComposerContextUsage.vue';
import { clampToolbarPopupToViewport, cssPx } from './toolbarPopup';

const props = defineProps<{
  isSideChat: boolean;
  hasUpload: boolean;
  hideContext?: boolean;
  hostSetupId?: string;
  stopButtonVisible: boolean;
  interruptArmed?: boolean;
  starting: boolean;
  canSend: boolean;
  isInsideAddMenu: (target: Node) => boolean;
}>();
const emit = defineEmits<{
  addFiles: [];
  addMenuOpened: [];
  contextOpened: [];
  compact: [];
  hostSetup: [];
  configureModel: [];
  login: [];
  interrupt: [];
  send: [];
}>();

const { t, locale } = useI18n();
const isMobile = useIsMobile();
const providerCatalog = modelsStore();
const { activeSessionId: sessionId } = useActiveSession();
const { chatGateVerdict: gateVerdict } = useChatGate();
const { thinking } = storeToRefs(modeStore());
const { experimentalFlags } = storeToRefs(configStore());
const { swarmMode, towerMode, pluginModes, toggleSwarmMode, toggleTowerMode, togglePluginMode } = useSessionModes();
const { setPermission } = useSessionPermission();
const { models, recentModelIds: recentIds, refreshAllProviders } = useModelProvider();
const { selectModel, saveModelSelection, setSessionModel, setThinking } = useModelSwitching();
const { status } = useConversationStatus();
const { pluginDevMode, togglePluginDevMode, modes: availablePluginModes } = useUiPlugins();
const { hasValidIconUrl, markIconUrlFailed } = useFailedIconUrls();

const towerEnabled = computed(() => experimentalFlags.value['tower'] === true);
const uiPluginsEnabled = computed(() => experimentalFlags.value['ui_plugins'] === true);
const swarmOn = computed(() => swarmMode.value === true);
const towerOn = computed(() => towerMode.value === true);
const pluginDevOn = computed(() => pluginDevMode.value === true);
const activePluginModeChips = computed(() => {
  if (props.isSideChat || !uiPluginsEnabled.value) return [];
  const byKey = new Map(availablePluginModes.value.map((m) => [m.key, m]));
  return pluginModes.value.flatMap((key) => {
    const found = byKey.get(key);
    return found ? [found] : [];
  });
});
const hasModeChips = computed(
  () =>
    !props.isSideChat &&
    (swarmOn.value ||
      (towerOn.value && towerEnabled.value) ||
      (pluginDevOn.value && uiPluginsEnabled.value) ||
      activePluginModeChips.value.length > 0),
);

const sendLabel = computed(() => t('composer.send'));
const dropdownOpen = ref(false);
const permDropdownOpen = ref(false);
const addMenuOpen = ref(false);
type MenuHandle = InstanceType<typeof Menu>;
const toolbarRef = ref<HTMLElement | null>(null);
const permPillRef = ref<HTMLElement | null>(null);
const modelPillRef = ref<HTMLElement | null>(null);
const contextUsage = ref<InstanceType<typeof ComposerContextUsage> | null>(null);
const ctxCardOpen = computed(() => contextUsage.value?.open === true);

function menuElement(menu: MenuHandle | null): HTMLElement | null {
  return menu?.el ?? null;
}

const modelMenuRight = ref('');
const modelMenuStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {};
  if (modelMenuRight.value) style.right = modelMenuRight.value;
  return style;
});

function hasAnyToolbarMenuOpen(): boolean {
  return dropdownOpen.value || permDropdownOpen.value || ctxCardOpen.value || addMenuOpen.value;
}

function toggleDropdown(targetSid?: string): void {
  const opening = nativeModelMenu?.available && !isMobile.value && modelPillRef.value !== null
    ? !nativeModelMenu.open.value
    : !dropdownOpen.value;
  if (opening) void refreshAllProviders();
  if (nativeModelMenu?.available && !isMobile.value && modelPillRef.value !== null) {
    closePermDropdown();
    contextUsage.value?.close();
    closeAddMenu();
    if (opening) prepareModelMenu(targetSid);
    nativeModelMenu.toggle(modelPillRef.value, { initialFocus: 'first-item' });
    return;
  }
  if (opening) prepareModelMenu(targetSid);
  dropdownOpen.value = opening;
  if (opening) {
    if (!isMobile.value) {
      updateModelMenuPosition();
      document.addEventListener('click', onDocClick, true);
    }
    permDropdownOpen.value = false;
    contextUsage.value?.close();
    addMenuOpen.value = false;
  } else if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function closeDropdown(): void {
  nativeModelMenu?.close();
  dropdownOpen.value = false;
  if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function togglePermDropdown(): void {
  if (nativePermissionMenu?.available && !isMobile.value && permPillRef.value !== null) {
    closeDropdown();
    contextUsage.value?.close();
    closeAddMenu();
    nativePermissionMenu.toggle(permPillRef.value, { initialFocus: 'first-item' });
    return;
  }
  permDropdownOpen.value = !permDropdownOpen.value;
  if (permDropdownOpen.value) {
    updatePermissionMenuPosition();
    dropdownOpen.value = false;
    contextUsage.value?.close();
    addMenuOpen.value = false;
    document.addEventListener('click', onDocClick, true);
  } else if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function closePermDropdown(): void {
  nativePermissionMenu?.close();
  permDropdownOpen.value = false;
  if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function toggleAddMenu(): void {
  addMenuOpen.value = !addMenuOpen.value;
  if (addMenuOpen.value) {
    closeDropdown();
    closePermDropdown();
    contextUsage.value?.close();
    emit('addMenuOpened');
    document.addEventListener('click', onDocClick, true);
  } else if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function closeAddMenu(): void {
  addMenuOpen.value = false;
  if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function onDocClick(e: MouseEvent): void {
  const target = e.target as Node;
  const insideToolbar = toolbarRef.value?.contains(target) ?? false;
  const insideAddMenu = props.isInsideAddMenu(target);
  const insideCtxSheet = target instanceof Element && target.closest('.m-ctx-sheet-body') !== null;
  if (!insideToolbar && !insideAddMenu && !insideCtxSheet) {
    closeDropdown();
    closePermDropdown();
    contextUsage.value?.close();
    closeAddMenu();
  }
}

function releaseDocumentClick(): void {
  if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function onContextOpened(): void {
  closeDropdown();
  closePermDropdown();
  addMenuOpen.value = false;
  emit('contextOpened');
  document.addEventListener('click', onDocClick, true);
}

function closeTopMenu(): boolean {
  if (addMenuOpen.value) closeAddMenu();
  else if (dropdownOpen.value) closeDropdown();
  else if (permDropdownOpen.value) closePermDropdown();
  else if (ctxCardOpen.value) contextUsage.value?.close();
  else return false;
  return true;
}

function closeMenus(): void {
  closeAddMenu();
  closeDropdown();
  closePermDropdown();
  contextUsage.value?.close();
}

onUnmounted(() => {
  document.removeEventListener('click', onDocClick, true);
});

const currentModel = computed(() =>
  models.value?.find((m) => m.id === status.value?.modelId),
);
const thinkingLevel = computed(() => effectiveThinkingLevel(currentModel.value, thinking.value));

function formatThinkingSuffix(model: AppModel | undefined, level: ThinkingLevel): string {
  if (!isThinkingOn(level)) return '';
  const hasEfforts = (model?.supportEfforts?.length ?? 0) > 0;
  if (hasEfforts && level !== 'on') return t('composer.thinkingSuffixEffort', { level: effortLabel(level) });
  return t('composer.thinkingSuffix');
}

const thinkingSuffix = computed(() => formatThinkingSuffix(currentModel.value, thinkingLevel.value));

const permModes = computed<{ mode: PermissionMode; icon: IconName; color: string; labelKey: string; descKey: string }[]>(() => [
  { mode: 'manual', icon: 'hand', color: 'var(--color-text)', labelKey: 'status.permissionManual', descKey: permissionManualDescKey() },
  { mode: 'yolo', icon: 'shield-question', color: 'var(--color-warning)', labelKey: 'status.permissionYolo', descKey: 'status.permissionYoloDesc' },
  { mode: 'auto', icon: 'full-access', color: 'var(--color-danger)', labelKey: 'status.permissionAuto', descKey: 'status.permissionAutoDesc' },
]);

const menuMeasureRef = ref<HTMLElement | null>(null);
const permissionDescriptionWidth = ref('');
const permissionMenuLeft = ref('');
const permissionMenuMaxWidth = ref('');
const permissionMenuMaxHeight = ref('');
const permMenuDropDown = ref(false);
function menuDescStyle(width: string): Record<string, string> {
  const style: Record<string, string> = {};
  if (width) style['--composer-menu-desc-width'] = width;
  return style;
}
const permissionMenuStyle = computed<Record<string, string>>(() => ({
  ...menuDescStyle(permissionDescriptionWidth.value),
  ...(permissionMenuLeft.value ? { left: permissionMenuLeft.value } : {}),
  ...(permissionMenuMaxWidth.value ? { maxWidth: permissionMenuMaxWidth.value } : {}),
  ...(permissionMenuMaxHeight.value ? { maxHeight: permissionMenuMaxHeight.value } : {}),
}));

function updatePermissionMenuPosition(): void {
  const anchor = permPillRef.value;
  const toolbar = toolbarRef.value;
  if (!anchor || !toolbar) {
    permissionMenuLeft.value = '';
    return;
  }
  permissionMenuLeft.value = `${Math.max(0, Math.round(anchor.getBoundingClientRect().left - toolbar.getBoundingClientRect().left))}px`;
}

function updateModelMenuPosition(): void {
  const anchor = modelPillRef.value;
  const toolbar = toolbarRef.value;
  if (!anchor || !toolbar) {
    modelMenuRight.value = '';
    return;
  }
  const anchorRect = anchor.getBoundingClientRect();
  modelMenuRight.value = `${Math.max(0, Math.round(toolbar.getBoundingClientRect().right - anchorRect.right))}px`;
  const viewportTop = window.visualViewport?.offsetTop ?? 0;
  webModelMenuMaxHeight.value = clampModelMenuMaxHeight(anchorRect.top - viewportTop);
}
let menuMeasureFrame: number | null = null;

function canvasFont(style: CSSStyleDeclaration): string {
  return `${style.fontStyle || 'normal'} ${style.fontWeight || '400'} ${style.fontSize} ${style.fontFamily}`;
}

function letterSpacingPx(style: CSSStyleDeclaration): number {
  return style.letterSpacing === 'normal' ? 0 : cssPx(style.letterSpacing);
}

function measureTextWidth(text: string, style: CSSStyleDeclaration): number {
  if (!text) return 0;
  const prepared = prepareWithSegments(text, canvasFont(style), {
    letterSpacing: letterSpacingPx(style),
  });
  return measureNaturalWidth(prepared);
}

function measureMenuDescriptions(): void {
  const probe = menuMeasureRef.value?.querySelector<HTMLElement>('.pd-desc');
  if (!probe) return;
  const style = getComputedStyle(probe);
  const permissionWidth = Math.max(
    0,
    ...permModes.value.map((opt) => measureTextWidth(t(opt.descKey), style)),
  );
  permissionDescriptionWidth.value = permissionWidth > 0 ? `${Math.ceil(permissionWidth)}px` : '';
}

function scheduleMenuDescriptionMeasure(): void {
  if (typeof window === 'undefined') return;
  if (menuMeasureFrame !== null) {
    window.cancelAnimationFrame(menuMeasureFrame);
  }
  void nextTick(() => {
    menuMeasureFrame = window.requestAnimationFrame(() => {
      menuMeasureFrame = null;
      measureMenuDescriptions();
    });
  });
}

watch(
  [locale, permModes],
  scheduleMenuDescriptionMeasure,
  { immediate: true },
);

onMounted(() => {
  scheduleMenuDescriptionMeasure();
  void document.fonts?.ready.then(scheduleMenuDescriptionMeasure);
});

onUnmounted(() => {
  if (menuMeasureFrame !== null) {
    window.cancelAnimationFrame(menuMeasureFrame);
    menuMeasureFrame = null;
  }
});

function choosePermission(mode: PermissionMode): void {
  setPermission(mode);
  closePermDropdown();
}

const permInfo = computed(() => permModes.value.find((p) => p.mode === status.value?.permission));
const permLabel = computed(() => (permInfo.value ? t(permInfo.value.labelKey) : ''));
const permIcon = computed<IconName>(() => permInfo.value?.icon ?? 'hand');

const toolbarLabelsCollapsed = ref(false);
const modelPillCollapsed = ref(false);
const modelPillGone = ref(false);
const mpNameRef = ref<HTMLElement | null>(null);
const toolbarRightRef = ref<HTMLElement | null>(null);
let labelsCollapsedAt = 0;
let modelCollapsedAt = 0;
let modelGoneAt = 0;

function toolbarCollapseTokens(): { valveFloor: number; expandMargin: number } {
  const style = toolbarRef.value ? getComputedStyle(toolbarRef.value) : null;
  return {
    valveFloor: style ? lengthToken(style, '--composer-valve-floor', 56) : 56,
    expandMargin: style ? lengthToken(style, '--composer-valve-expand-margin', 48) : 48,
  };
}

function rightClusterOverflows(right: HTMLElement): boolean {
  const boxLeft = right.getBoundingClientRect().left;
  for (const el of right.querySelectorAll('.ctx-group, .model-pill, .stop, .send')) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.left < boxLeft - 1) return true;
  }
  return false;
}

function lengthToken(style: CSSStyleDeclaration, name: string, fallback: number): number {
  const raw = style.getPropertyValue(name).trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return raw.endsWith('em') ? value * parseFloat(style.fontSize) : value;
}

function textCrushed(el: HTMLElement): boolean {
  return (
    el.scrollWidth > el.clientWidth + 1 ||
    (el.clientWidth === 0 && (el.textContent?.length ?? 0) > 0)
  );
}

function measureToolbarCollapse(): void {
  if (isMobile.value) {
    if (modelPillCollapsed.value) modelPillCollapsed.value = false;
    if (toolbarLabelsCollapsed.value) toolbarLabelsCollapsed.value = false;
    if (modelPillGone.value) modelPillGone.value = false;
    return;
  }
  const toolbar = toolbarRef.value;
  if (!toolbar) return;
  const { valveFloor, expandMargin } = toolbarCollapseTokens();
  const width = toolbar.getBoundingClientRect().width;
  const right = toolbarRightRef.value;

  if (modelPillGone.value) {
    if (width > modelGoneAt + expandMargin) {
      modelPillGone.value = false;
      void nextTick(measureToolbarCollapse);
    }
    return;
  }
  if (modelPillCollapsed.value) {
    if (width > modelCollapsedAt + expandMargin) {
      modelPillCollapsed.value = false;
      void nextTick(measureToolbarCollapse);
      return;
    }
    if (right && rightClusterOverflows(right)) {
      modelGoneAt = width;
      modelPillGone.value = true;
      if (dropdownOpen.value) closeDropdown();
      void nextTick(measureToolbarCollapse);
    }
    return;
  }
  if (toolbarLabelsCollapsed.value && width > labelsCollapsedAt + expandMargin) {
    toolbarLabelsCollapsed.value = false;
    void nextTick(measureToolbarCollapse);
    return;
  }

  const nameEl = mpNameRef.value;
  const valveExhausted =
    nameEl !== null &&
    textCrushed(nameEl) &&
    nameEl.getBoundingClientRect().width < valveFloor;
  if (!valveExhausted) return;
  if (!toolbarLabelsCollapsed.value) {
    labelsCollapsedAt = width;
    toolbarLabelsCollapsed.value = true;
  } else {
    modelCollapsedAt = width;
    modelPillCollapsed.value = true;
  }
  void nextTick(measureToolbarCollapse);
}

let toolbarLabelObserver: ResizeObserver | null = null;
onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !toolbarRef.value) return;
  toolbarLabelObserver = new ResizeObserver(measureToolbarCollapse);
  toolbarLabelObserver.observe(toolbarRef.value);
});
onUnmounted(() => {
  toolbarLabelObserver?.disconnect();
  toolbarLabelObserver = null;
});
const { fontScale } = useAppearance();

const currentProvider = computed(() => currentModel.value?.provider ?? '');
const menuProvider = ref('');
const recentModelsSnapshot = ref<AppModel[]>([]);
const providerModelsSnapshot = ref<AppModel[]>([]);
const webModelMenuMaxHeight = ref(480);
const modelDropdownRef = ref<InstanceType<typeof ModelSelectMenu> | null>(null);
trackMenuSurface(dropdownOpen, modelDropdownRef);
const menuDraftModelId = ref<string | undefined>(status.value?.modelId);
const menuDraftEffortSegment = ref<string>();
let menuSelectionPicked = false;
let menuDraftPending = false;
let menuOpenedSessionId: string | null | undefined;
let menuTargetSessionId: string | null | undefined;
let menuAnchorModelId: string | undefined;
let menuOpenedInSheet = false;
let discardMenuDraftOnClose = false;

const menuModel = computed(() =>
  models.value?.find((model) => model.id === menuDraftModelId.value) ?? currentModel.value,
);
const menuDefaultThinkingLevel = computed(() =>
  effectiveThinkingLevel(
    menuModel.value,
    thinkingLevelForModelSwitch(
      menuModel.value,
      menuTargetSessionId === sessionId.value ? thinking.value : undefined,
      menuTargetSessionId !== sessionId.value || menuModel.value?.id !== currentModel.value?.id,
    ),
  ),
);
const menuThinkingLevel = computed(() =>
  menuDraftEffortSegment.value === undefined
    ? menuDefaultThinkingLevel.value
    : commitLevel(menuModel.value, menuDraftEffortSegment.value),
);

const previewingCurrentSession = computed(
  () => dropdownOpen.value && menuOpenedSessionId === sessionId.value && menuTargetSessionId === sessionId.value,
);
const pillModelLabel = computed(() => {
  if (previewingCurrentSession.value && menuModel.value !== undefined) {
    return menuModel.value.displayName || menuModel.value.model;
  }
  return status.value?.model ?? '';
});
const pillThinkingSuffix = computed(() =>
  previewingCurrentSession.value
    ? formatThinkingSuffix(menuModel.value, menuThinkingLevel.value)
    : thinkingSuffix.value,
);
const modelIconLabel = computed(() => `${pillModelLabel.value}${pillThinkingSuffix.value}`);
const pillRetirementNotice = computed(() => {
  const model = previewingCurrentSession.value && menuModel.value !== undefined ? menuModel.value : currentModel.value;
  const retirement = model === undefined ? undefined : modelRetirement(model, models.value ?? [], locale.value);
  return retirement === undefined ? undefined : modelRetirementNotice(retirement, t);
});
const modelPillTooltip = computed(() => {
  if (dropdownOpen.value) return null;
  const notice = pillRetirementNotice.value;
  if (!modelPillCollapsed.value) return notice ?? null;
  return notice === undefined ? modelIconLabel.value : `${modelIconLabel.value}\n${notice}`;
});

watch(
  [
    permLabel,
    swarmOn,
    towerOn,
    pluginDevOn,
    () => activePluginModeChips.value.map((m) => `${m.key}:${m.title}`).join(','),
    pillThinkingSuffix,
    pillModelLabel,
    pillRetirementNotice,
    () => props.stopButtonVisible,
    gateVerdict,
    () => props.hostSetupId,
    () => models.value?.length,
    fontScale,
    locale,
  ],
  () => {
    if (toolbarLabelsCollapsed.value) toolbarLabelsCollapsed.value = false;
    if (modelPillCollapsed.value) modelPillCollapsed.value = false;
    if (modelPillGone.value) modelPillGone.value = false;
    void nextTick(measureToolbarCollapse);
  },
);
onMounted(() => {
  void document.fonts?.ready.then(measureToolbarCollapse);
});

const menuProviders = computed(() =>
  orderedModelProviders(models.value ?? []).map((id) => ({ id, label: providerDisplayName(id, t, providerCatalog.activeProviders) })),
);

function syncModelMenuSnapshots(catalog: readonly AppModel[], anchorModelId: string | undefined): void {
  recentModelsSnapshot.value = recentModelsForMenu(catalog, recentIds.value ?? [], anchorModelId);
  providerModelsSnapshot.value = menuProvider.value
    ? providerModelsForMenu(catalog, menuProvider.value, anchorModelId)
    : [];
}

function prepareModelMenu(targetSid?: string): void {
  commitModelMenuDraft();
  const catalog = models.value ?? [];
  menuOpenedSessionId = sessionId.value;
  menuTargetSessionId = typeof targetSid === 'string' ? targetSid : sessionId.value;
  menuOpenedInSheet = isMobile.value;
  discardMenuDraftOnClose = false;
  const isBackgroundTarget =
    menuTargetSessionId !== null && menuTargetSessionId !== undefined && menuTargetSessionId !== sessionId.value;
  const initialModelId = isBackgroundTarget
    ? sessionsStore().sessions.find((session) => session.id === menuTargetSessionId)?.model
    : status.value?.modelId;
  const initialModel = catalog.find((model) => model.id === initialModelId);
  menuAnchorModelId = initialModelId;
  menuDraftModelId.value = initialModelId;
  menuDraftEffortSegment.value = undefined;
  menuSelectionPicked = false;
  menuDraftPending = true;
  menuProvider.value = initialModel?.provider || currentProvider.value || orderedModelProviders(catalog)[0] || '';
  syncModelMenuSnapshots(catalog, initialModelId);
}

watch(models, (catalog) => {
  if (!dropdownOpen.value) return;
  const nextCatalog = catalog ?? [];
  if (menuProvider.value === '' || !nextCatalog.some((model) => model.provider === menuProvider.value)) {
    menuProvider.value =
      nextCatalog.find((model) => model.id === menuAnchorModelId)?.provider ||
      currentProvider.value ||
      orderedModelProviders(nextCatalog)[0] ||
      '';
  }
  const draftModel =
    menuDraftModelId.value === undefined
      ? undefined
      : nextCatalog.find((model) => model.id === menuDraftModelId.value);
  if (menuDraftModelId.value !== undefined && draftModel === undefined) {
    menuDraftModelId.value = nextCatalog.some((model) => model.id === menuAnchorModelId)
      ? menuAnchorModelId
      : undefined;
    menuDraftEffortSegment.value = undefined;
  } else if (
    menuDraftEffortSegment.value !== undefined &&
    !levelDeclaredBy(draftModel, menuDraftEffortSegment.value)
  ) {
    menuDraftEffortSegment.value = undefined;
  }
  syncModelMenuSnapshots(nextCatalog, menuAnchorModelId);
});

const menuEffortDescriptions = computed<Record<string, string>>(() => {
  if (menuModel.value?.provider !== MANAGED_KIMI_CODE_PROVIDER_ID) return {};
  const config = effortSwitchStore().config;
  if (config?.descriptions?.enable !== true) return {};
  const lang = locale.value === 'zh' ? 'zh' : 'en';
  const descriptions: Record<string, string> = {};
  for (const effort of Object.keys(config.descriptions.items)) {
    const text = resolveEffortDescription(config, effort, lang);
    if (text !== undefined) descriptions[effort] = text;
  }
  return descriptions;
});

const modelSelectMenuPayload = computed<ModelSelectMenuPayload>(() => ({
  models: models.value ?? [],
  recentModels: recentModelsSnapshot.value,
  providerModels: providerModelsSnapshot.value,
  providers: menuProviders.value,
  activeProvider: menuProvider.value,
  activeProviderLabel: providerDisplayName(menuProvider.value, t, providerCatalog.activeProviders),
  ...(menuModel.value?.id === undefined ? {} : { currentModelId: menuModel.value.id }),
  ...(menuThinkingLevel.value === undefined ? {} : { currentEffort: menuThinkingLevel.value }),
  effortDescriptions: menuEffortDescriptions.value,
}));

function onModelSelectAction(action: ModelSelectMenuAction): void {
  const catalog = models.value ?? [];
  if (action.type === 'select-provider') {
    if (!catalog.some((model) => model.provider === action.providerId)) return;
    menuProvider.value = action.providerId;
    providerModelsSnapshot.value = providerModelsForMenu(catalog, action.providerId, menuDraftModelId.value);
    return;
  }
  if (action.type === 'select-effort') {
    if (!levelDeclaredBy(menuModel.value, action.effort)) return;
    menuDraftEffortSegment.value = action.effort;
    menuSelectionPicked = true;
    return;
  }
  if (action.type === 'select-option') return;
  const selected = catalog.find((model) => model.id === action.modelId);
  if (selected === undefined) return;
  menuSelectionPicked = true;
  if (selected.id !== menuDraftModelId.value) menuDraftEffortSegment.value = undefined;
  menuDraftModelId.value = selected.id;
  if (action.effort !== undefined) {
    menuDraftEffortSegment.value = levelDeclaredBy(selected, action.effort) ? action.effort : undefined;
  }
  if (action.fromSearch === true) {
    menuProvider.value = selected.provider;
    providerModelsSnapshot.value = providerModelsForMenu(catalog, selected.provider, selected.id);
  }
}

function commitModelMenuDraft(): void {
  if (!menuDraftPending) return;
  menuDraftPending = false;
  if (discardMenuDraftOnClose) {
    discardMenuDraftOnClose = false;
    return;
  }
  const modelId = menuDraftModelId.value;
  const targetSid = menuTargetSessionId;
  if (modelId === undefined || sessionId.value !== menuOpenedSessionId) return;
  if (targetSid !== null && targetSid !== undefined && targetSid !== sessionId.value) {
    if (menuThinkingLevel.value !== undefined) void setSessionModel(targetSid, modelId, menuThinkingLevel.value);
    return;
  }
  const effort =
    menuDraftEffortSegment.value !== undefined && menuThinkingLevel.value !== menuDefaultThinkingLevel.value
      ? menuThinkingLevel.value
      : undefined;
  void applyModelMenuDraft(
    { modelId, ...(effort === undefined ? {} : { effort }), picked: menuSelectionPicked },
    {
      currentModelId: status.value?.modelId,
      currentSessionId: sessionId.value,
      getCurrentModelId: () => status.value?.modelId,
      getCurrentSessionId: () => sessionId.value,
      selectModel: (id) => selectModel(id),
      setThinking: (level) => setThinking(level),
      saveSelection: (id) => saveModelSelection(id),
    },
  );
}

function dismissModelMenu(): void {
  discardMenuDraftOnClose = true;
  closeDropdown();
}

const showSignIn = computed(() => gateVerdict.value === 'login');
const showPickModel = computed(() => gateVerdict.value === 'pick-model');
const showConfigureModel = computed(() => gateVerdict.value === 'configure-model');

const permDropdownRef = ref<MenuHandle | null>(null);

function clampModelMenuToViewport(): void {
  updateModelMenuPosition();
}

function clampPermissionMenuToViewport(): void {
  clampToolbarPopupToViewport({
    toolbar: toolbarRef.value,
    menu: menuElement(permDropdownRef.value),
    anchor: permPillRef.value,
    align: 'left',
    setOffset: (value) => { permissionMenuLeft.value = value; },
    setMaxWidth: (value) => { permissionMenuMaxWidth.value = value; },
    setMaxHeight: (value) => { permissionMenuMaxHeight.value = value; },
    setDropDown: (value) => { permMenuDropDown.value = value; },
  });
}

function onViewportResize(): void {
  if (!isMobile.value && !nativeModelMenu?.open.value) closeDropdown();
  if (!nativePermissionMenu?.open.value) closePermDropdown();
  contextUsage.value?.close();
}

function addModelMenuViewportListeners(): void {
  window.addEventListener('resize', onViewportResize);
  window.visualViewport?.addEventListener('resize', onViewportResize);
}

function removeModelMenuViewportListeners(): void {
  window.removeEventListener('resize', onViewportResize);
  window.visualViewport?.removeEventListener('resize', onViewportResize);
}

watch([dropdownOpen, permDropdownOpen, ctxCardOpen], ([modelOpen, permOpen, ctxOpen]) => {
  if (modelOpen || permOpen || ctxOpen) addModelMenuViewportListeners();
  else removeModelMenuViewportListeners();
});

watch(dropdownOpen, async (open) => {
  if (!open || isMobile.value) return;
  updateModelMenuPosition();
  await nextTick();
  modelDropdownRef.value?.el?.focus();
});

watch(permDropdownOpen, async (open) => {
  if (!open) return;
  permMenuDropDown.value = false;
  permissionMenuMaxWidth.value = '';
  permissionMenuMaxHeight.value = '';
  await nextTick();
  clampPermissionMenuToViewport();
});

watch(
  [
    pillThinkingSuffix,
    permissionDescriptionWidth,
    pillModelLabel,
    () => models.value?.length,
    () => recentModelsSnapshot.value.length,
    locale,
    fontScale,
  ],
  () => {
    if (dropdownOpen.value && !isMobile.value) void nextTick(clampModelMenuToViewport);
    if (permDropdownOpen.value) void nextTick(clampPermissionMenuToViewport);
  },
);

onUnmounted(() => {
  removeModelMenuViewportListeners();
});

const nativeMenuHost = useComposerNativeMenuHost();
const nativeMenuId = `composer-${++composerMenuSequence}`;
const nativePermissionItems = computed<NativeMenuItem[]>(() => permModes.value.map(option => ({
  kind: 'item', id: option.mode, label: t(option.labelKey), description: t(option.descKey), icon: option.icon,
  selected: option.mode === status.value?.permission,
  ...(option.mode === 'manual' ? {} : { tone: option.mode === 'auto' ? 'danger' as const : 'warning' as const }),
})));
const nativePermissionMenu = nativeMenuHost?.register({
  id: `${nativeMenuId}-permission`, width: 220, autoWidth: true, placement: 'top-start',
  items: () => nativePermissionItems.value,
  onSelect: id => { if (permModes.value.some(option => option.mode === id)) choosePermission(id as PermissionMode); },
});
const nativeModelMenu = nativeMenuHost?.register({
  id: `${nativeMenuId}-models`, width: 240, maxHeight: 480, placement: 'top-end',
  items: () => [],
  modelMenu: () => modelSelectMenuPayload.value,
  onSelect: () => {},
  onModelAction: onModelSelectAction,
  onClose: (payload) => { if (payload.reason !== 'escape') commitModelMenuDraft(); else menuDraftPending = false; },
});
if (nativePermissionMenu !== undefined) watch(nativePermissionMenu.open, open => { permDropdownOpen.value = open; });
if (nativeModelMenu !== undefined) watch(nativeModelMenu.open, open => { dropdownOpen.value = open; });
watch(permDropdownOpen, open => { if (!open) nativePermissionMenu?.close(); });
watch(dropdownOpen, (open, wasOpen) => {
  if (open) return;
  nativeModelMenu?.close();
  if (wasOpen && (!nativeModelMenu?.available || menuOpenedInSheet)) commitModelMenuDraft();
});
watch(() => status.value?.modelId, (modelId) => {
  if (!dropdownOpen.value) menuDraftModelId.value = modelId;
});
watchEffect(() => { if (nativePermissionMenu?.open.value) nativePermissionMenu.refresh(); });
watchEffect(() => { if (nativeModelMenu?.open.value) nativeModelMenu.refresh(); });
watch(sessionId, () => { closeDropdown(); closePermDropdown(); });

defineExpose({
  anyMenuOpen: computed(hasAnyToolbarMenuOpen),
  addMenuOpen,
  openModelMenu: (targetSid?: string) => { if (!dropdownOpen.value) toggleDropdown(targetSid); },
  closeAddMenu,
  closeTopMenu,
  closeMenus,
});
</script>

<template>
  <div ref="toolbarRef" class="toolbar" :class="{ 'labels-collapsed': toolbarLabelsCollapsed }">
    <div ref="menuMeasureRef" class="menu-measure" aria-hidden="true">
      <span class="pd-desc" />
    </div>

    <div class="toolbar-left">
      <IconButton
        v-if="isSideChat && hasUpload"
        class="composer-attach"
        size="md"
        :label="t('composer.addFilesDesc')"
        :tooltip="t('composer.addFilesDesc')"
        @mousedown.prevent
        @click.stop="emit('addFiles')"
      >
        <Icon name="attachment" />
      </IconButton>
      <IconButton
        v-else-if="!isSideChat"
        class="composer-attach"
        size="md"
        :label="t('composer.addMenu')"
        :tooltip="t('composer.addMenu')"
        aria-haspopup="menu"
        :aria-expanded="addMenuOpen"
        @mousedown.prevent
        @click.stop="toggleAddMenu"
      >
        <Icon name="plus" />
      </IconButton>

      <Tooltip v-if="status && !isSideChat" :text="toolbarLabelsCollapsed ? permLabel : null">
        <span
          ref="permPillRef"
          class="perm-pill"
          :class="['perm-' + status.permission, { open: permDropdownOpen }]"
          role="button"
          tabindex="0"
          :aria-label="permLabel"
          @click.stop="togglePermDropdown"
          @keydown.enter="togglePermDropdown"
          @keydown.space.prevent="togglePermDropdown"
        >
          <Icon class="perm-pill-icon" :name="permIcon" size="md" />
          <span class="perm-pill-label">{{ permLabel }}</span>
        </span>
      </Tooltip>

      <Transition name="ui-menu-pop">
        <Menu
          v-if="permDropdownOpen && status && (!nativePermissionMenu?.available || isMobile)"
          ref="permDropdownRef"
          class="perm-dropdown"
          :class="{ 'flip-down': permMenuDropDown }"
          :style="permissionMenuStyle"
          @click.stop
        >
          <MenuItem
            v-for="opt in permModes"
            :key="opt.mode"
            class="pd-row"
            :class="{ 'is-current': opt.mode === status.permission }"
            :active="opt.mode === status.permission"
            role="menuitemradio"
            :aria-checked="opt.mode === status.permission"
            @click="choosePermission(opt.mode)"
          >
            <span class="pd-icon"><Icon :name="opt.icon" size="md" :style="{ color: opt.color }" /></span>
            <span class="pd-info">
              <span class="pd-name" :style="{ color: opt.color }">{{ t(opt.labelKey) }}</span>
              <span class="pd-desc">{{ t(opt.descKey) }}</span>
            </span>
            <span class="pd-check"><Icon v-if="opt.mode === status.permission" name="check" size="sm" style="color: var(--color-accent)" /></span>
          </MenuItem>
        </Menu>
      </Transition>

      <div v-if="hasModeChips" class="mode-chips">
        <span v-if="swarmOn && !isSideChat" class="swarm-chip">
          <Tooltip :text="t('status.swarmTooltip')">
            <Icon class="swarm-ic" name="sparkles" size="md" />
            <span class="swarm-label">{{ t('status.swarmLabel') }}</span>
          </Tooltip>
          <IconButton
            class="swarm-x"
            size="sm"
            :label="t('status.swarmDismiss')"
            :tooltip="t('status.swarmDismiss')"
            @mousedown.prevent
            @click.stop="void toggleSwarmMode()"
          >
            <Icon name="close" size="sm" />
          </IconButton>
        </span>

        <span v-if="towerOn && towerEnabled && !isSideChat" class="tower-chip">
          <Icon class="tower-ic" name="tower" size="md" />
          <span class="tower-label">{{ t('status.towerLabel') }}</span>
          <IconButton
            class="tower-x"
            size="sm"
            :label="t('status.towerDismiss')"
            :tooltip="t('status.towerDismiss')"
            @mousedown.prevent
            @click.stop="void toggleTowerMode()"
          >
            <Icon name="close" size="sm" />
          </IconButton>
        </span>

        <span v-if="pluginDevOn && uiPluginsEnabled && !isSideChat" class="plugin-dev-chip">
          <Tooltip :text="t('status.pluginDevTooltip')">
            <Icon class="plugin-dev-ic" name="plugin" size="md" />
            <span class="plugin-dev-label">{{ t('status.pluginDevLabel') }}</span>
          </Tooltip>
          <IconButton
            class="plugin-dev-x"
            size="sm"
            :label="t('status.pluginDevDismiss')"
            :tooltip="t('status.pluginDevDismiss')"
            @mousedown.prevent
            @click.stop="togglePluginDevMode()"
          >
            <Icon name="close" size="sm" />
          </IconButton>
        </span>

        <span
          v-for="modeChip in activePluginModeChips"
          :key="modeChip.key"
          class="plugin-mode-chip"
          :data-plugin-mode="modeChip.key"
        >
          <Tooltip :text="modeChip.description || modeChip.title">
            <img
              v-if="hasValidIconUrl(`chip-lead:${modeChip.key}`, modeChip.iconDataUri)"
              :src="modeChip.iconDataUri"
              alt=""
              class="plugin-mode-ic plugin-mode-ic-img"
              @error="markIconUrlFailed(`chip-lead:${modeChip.key}`, modeChip.iconDataUri)"
            />
            <Icon v-else class="plugin-mode-ic" :name="modeChip.icon" size="md" />
            <span class="plugin-mode-label">{{ modeChip.title }}</span>
          </Tooltip>
          <Tooltip :text="modeChip.pluginDisplayName">
            <span
              class="plugin-mode-brand"
              :title="modeChip.pluginDisplayName"
              data-plugin-mode-brand
            >
              <img
                v-if="hasValidIconUrl(`chip-brand:${modeChip.key}`, modeChip.pluginIconDataUri)"
                :src="modeChip.pluginIconDataUri"
                alt=""
                class="plugin-mode-brand-img"
                @error="markIconUrlFailed(`chip-brand:${modeChip.key}`, modeChip.pluginIconDataUri)"
              />
              <Icon v-else class="plugin-mode-brand-ic" :name="modeChip.pluginIcon" size="sm" />
            </span>
          </Tooltip>
          <IconButton
            class="plugin-mode-x"
            size="sm"
            :label="t('status.pluginModeDismiss', { title: modeChip.title })"
            :tooltip="t('status.pluginModeDismiss', { title: modeChip.title })"
            @mousedown.prevent
            @click.stop="togglePluginMode(modeChip.key)"
          >
            <Icon name="close" size="sm" />
          </IconButton>
        </span>
      </div>
    </div>

    <div ref="toolbarRightRef" class="toolbar-right">
      <ComposerContextUsage
        v-if="status && !isSideChat"
        ref="contextUsage"
        :toolbar="toolbarRef"
        :hidden="hideContext"
        :other-menu-open="dropdownOpen || permDropdownOpen || addMenuOpen"
        @opened="onContextOpened"
        @closed="releaseDocumentClick"
        @compact="emit('compact')"
      />

      <Tooltip v-if="status && !isSideChat && hostSetupId" :text="modelPillCollapsed ? t('login.configureHostModelsAction') : null">
      <button
        type="button"
        class="model-pill login-pill"
        :class="{ 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
        :aria-label="modelPillCollapsed ? t('login.configureHostModelsAction') : undefined"
        @click.stop="emit('hostSetup')"
      >
        <Icon v-if="modelPillCollapsed" name="bolt" size="md" />
        <template v-else>
          <Icon name="bolt" size="sm" />
          <span ref="mpNameRef" class="mp-name">{{ t('login.configureHostModelsAction') }}</span>
        </template>
      </button>
      </Tooltip>
      <Tooltip v-else-if="status && !isSideChat && (gateVerdict === 'ok' || (gateVerdict === 'upgrade' && currentModel))" :text="modelPillTooltip">
      <button
        ref="modelPillRef"
        type="button"
        class="model-pill"
        :class="{ open: dropdownOpen, 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
        :aria-haspopup="isMobile ? 'dialog' : 'menu'"
        :aria-expanded="dropdownOpen"
        :aria-label="modelPillCollapsed ? modelIconLabel : undefined"
        @click.stop="toggleDropdown()"
      >
        <Icon v-if="modelPillCollapsed" :name="pillRetirementNotice === undefined ? 'model' : 'alert-triangle'" size="md" :class="{ 'mp-retiring': pillRetirementNotice !== undefined }" />
        <template v-else>
          <Icon v-if="pillRetirementNotice !== undefined" name="alert-triangle" size="sm" class="mp-retiring" />
          <span ref="mpNameRef" class="mp-name">{{ pillModelLabel }}</span>
          <span v-if="pillThinkingSuffix" class="think-suffix">{{ pillThinkingSuffix }}</span>
          <Icon class="cv" name="chevron-down" size="sm" />
        </template>
      </button>
      </Tooltip>
      <Tooltip v-else-if="status && !isSideChat && (showPickModel || (gateVerdict === 'upgrade' && !currentModel))" :text="modelPillCollapsed ? t('login.pickModelAction') : null">
      <button
        ref="modelPillRef"
        type="button"
        class="model-pill"
        :class="{ open: dropdownOpen, 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
        :aria-haspopup="isMobile ? 'dialog' : 'menu'"
        :aria-expanded="dropdownOpen"
        :aria-label="modelPillCollapsed ? t('login.pickModelAction') : undefined"
        @click.stop="toggleDropdown()"
      >
        <Icon v-if="modelPillCollapsed" name="model" size="md" />
        <template v-else>
          <Icon name="model" size="sm" />
          <span ref="mpNameRef" class="mp-name">{{ t('login.pickModelAction') }}</span>
          <Icon class="cv" name="chevron-down" size="sm" />
        </template>
      </button>
      </Tooltip>
      <Tooltip v-else-if="status && !isSideChat && showConfigureModel" :text="modelPillCollapsed ? t('login.configureModelsAction') : null">
      <button
        type="button"
        class="model-pill login-pill"
        :class="{ 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
        :aria-label="modelPillCollapsed ? t('login.configureModelsAction') : undefined"
        @click.stop="emit('configureModel')"
      >
        <Icon v-if="modelPillCollapsed" name="bolt" size="md" />
        <template v-else>
          <Icon name="bolt" size="sm" />
          <span ref="mpNameRef" class="mp-name">{{ t('login.configureModelsAction') }}</span>
        </template>
      </button>
      </Tooltip>
      <!-- Signed out / no models — the pill slot becomes the sign-in entry
           (deep-links into the settings account tab). It plays the model
           pill's role in the collapse: its name is the same valve, and it
           sheds to its bare icon (then yields entirely) on the same stages. -->
      <Tooltip v-else-if="status && !isSideChat && showSignIn" :text="modelPillCollapsed ? t('login.action') : null">
      <button
        type="button"
        class="model-pill login-pill"
        :class="{ 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
        :aria-label="modelPillCollapsed ? t('login.action') : undefined"
        @click.stop="emit('login')"
      >
        <Icon v-if="modelPillCollapsed" name="log-in" size="md" />
        <template v-else>
          <Icon name="log-in" size="sm" />
          <span ref="mpNameRef" class="mp-name">{{ t('login.action') }}</span>
        </template>
      </button>
      </Tooltip>
      <Tooltip v-if="stopButtonVisible" :text="t(interruptArmed ? 'composer.interruptConfirm' : 'composer.interruptTitle')">
        <button
          class="stop"
          :class="{ 'is-armed': interruptArmed }"
          :aria-label="t(interruptArmed ? 'composer.interruptConfirm' : 'composer.interrupt')"
          @click="emit('interrupt')"
        >
          <span v-if="interruptArmed" class="stop-esc" aria-hidden="true">ESC</span>
          <Icon v-else name="stop" size="sm" />
        </button>
      </Tooltip>
      <Tooltip :text="sendLabel">
      <button
        class="send"
        :class="{ 'is-starting': starting }"
        :aria-label="sendLabel"
        :disabled="starting || !canSend"
        @click="emit('send')"
      >
        <Spinner v-if="starting" size="sm" />
        <Icon v-else name="send" size="sm" />
      </button>
      </Tooltip>
    </div>

    <Transition name="ui-menu-pop">
      <ModelSelectMenu
        v-if="dropdownOpen && status && !nativeModelMenu?.available && !isMobile"
        ref="modelDropdownRef"
        class="model-dropdown"
        :style="modelMenuStyle"
        :payload="modelSelectMenuPayload"
        :max-height="webModelMenuMaxHeight"
        @click.stop
        @action="onModelSelectAction"
        @dismiss="dismissModelMenu"
      />
    </Transition>

    <Teleport to="body">
      <ModelSelectSheet
        v-if="status && isMobile"
        :model-value="dropdownOpen"
        :payload="modelSelectMenuPayload"
        @update:model-value="(open) => { if (!open) closeDropdown(); }"
        @action="onModelSelectAction"
        @dismiss="dismissModelMenu"
      />
    </Teleport>
  </div>
</template>

<style scoped>
.model-pill.model-gone { display: none; }

.composer-attach {
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  border-radius: var(--radius-full);
  flex: none;
}

.send {
  width: var(--composer-send-size);
  height: var(--composer-send-size);
  border-radius: var(--radius-full);
  background: var(--color-send-bg);
  color: var(--color-send-icon);
  border: none;
  box-shadow: var(--shadow-send);
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-slow) var(--ease-out), transform var(--duration-fast) var(--ease-out), box-shadow var(--duration-slow) var(--ease-out);
  position: relative;
}

.send:hover:not(:disabled) {
  background: var(--color-send-bg-hover);
  box-shadow: var(--shadow-send-hover);
}

.send:active {
  transform: scale(0.92);
}

.send:disabled {
  cursor: not-allowed;
  background: var(--color-send-bg-disabled);
  color: var(--color-send-icon-disabled);
  opacity: var(--opacity-send-disabled);
}

.send:disabled:active {
  transform: none;
}

.send.is-starting:disabled {
  background: var(--color-send-bg);
  color: var(--color-send-icon);
}
.send.is-starting :deep(.ui-spinner) {
  color: var(--color-send-icon);
}

.send svg {
  flex: none;
  width: var(--composer-send-icon-size);
  height: var(--composer-send-icon-size);
}

.stop {
  width: var(--composer-send-size);
  height: var(--composer-send-size);
  border-radius: var(--radius-full);
  background: var(--color-subtle);
  color: var(--color-stop-glyph);
  border: none;
  box-shadow: var(--shadow-xs);
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.16s ease, color 0.16s ease, transform 0.12s ease;
}
.stop.is-armed {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}
.stop:hover {
  background: var(--color-danger);
  color: var(--color-text-on-accent);
}
.stop:active {
  transform: scale(0.92);
}
.stop svg {
  flex: none;
  width: var(--composer-send-icon-size);
  height: var(--composer-send-icon-size);
}
.stop-esc {
  font-family: var(--font-ui);
  font-size: 12px;
  font-weight: var(--weight-semibold);
  letter-spacing: 0.02em;
  line-height: 1;
  transform: scale(0.72);
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-1) var(--composer-control-inset) var(--composer-control-inset);
  position: relative;
}
@container (width < 220px) {
  .toolbar {
    flex-wrap: wrap;
  }
}

.menu-measure {
  position: absolute;
  width: max-content;
  height: 0;
  overflow: hidden;
  visibility: hidden;
  pointer-events: none;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
}
.toolbar-left { flex: none; overflow: hidden; }
.toolbar-right {
  flex: 1 1 auto;
  justify-content: flex-end;
}
.mode-chips {
  display: contents;
}

.perm-pill,
.swarm-chip,
.tower-chip,
.plugin-dev-chip,
.plugin-mode-chip,
.model-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: var(--composer-control-size);
  padding: 0 var(--space-3);
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: background var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out);
}
.perm-pill {
  font-size: var(--text-sm);
}
.perm-pill::after,
.swarm-chip::after,
.tower-chip::after,
.plugin-dev-chip::after,
.plugin-mode-chip::after,
.model-pill::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: var(--radius-full);
  background: var(--color-hover);
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
  pointer-events: none;
}
.perm-pill:hover::after,
.swarm-chip:hover::after,
.tower-chip:hover::after,
.plugin-dev-chip:hover::after,
.plugin-mode-chip:hover::after,
.model-pill:hover::after {
  opacity: 1;
}
.perm-pill.open,
.model-pill.open {
  background: var(--color-accent-soft);
}
.swarm-chip,
.tower-chip,
.plugin-dev-chip,
.plugin-mode-chip {
  cursor: default;
}
.swarm-x,
.tower-x,
.plugin-dev-x,
.plugin-mode-x {
  margin-right: calc(var(--composer-control-size) / 2 - var(--space-3) - var(--icon-button-sm) / 2);
  color: inherit;
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
}
.swarm-chip .swarm-x,
.tower-chip .tower-x,
.plugin-dev-chip .plugin-dev-x,
.plugin-mode-chip .plugin-mode-x {
  border-radius: var(--radius-full);
}
.swarm-chip:hover .swarm-x,
.swarm-x:focus-visible,
.tower-chip:hover .tower-x,
.tower-x:focus-visible,
.plugin-dev-chip:hover .plugin-dev-x,
.plugin-dev-x:focus-visible,
.plugin-mode-chip:hover .plugin-mode-x,
.plugin-mode-x:focus-visible {
  opacity: 1;
}
@media (hover: none) {
  .toolbar-left {
    padding-right: var(--space-2);
  }
  .swarm-chip,
  .tower-chip,
  .plugin-dev-chip,
  .plugin-mode-chip {
    margin-right: calc((var(--touch-target-min) - var(--icon-button-sm)) / 2 - var(--space-1));
  }
  .swarm-x,
  .tower-x,
  .plugin-dev-x,
  .plugin-mode-x {
    opacity: 1;
    position: relative;
  }
  .swarm-x::before,
  .tower-x::before,
  .plugin-dev-x::before,
  .plugin-mode-x::before {
    content: '';
    position: absolute;
    inset: calc(-1 * (var(--touch-target-min) - var(--icon-button-sm)) / 2);
  }
}

.perm-pill.perm-manual {
  color: var(--color-text-muted);
}
.perm-pill.perm-yolo {
  color: var(--color-warning);
}
.perm-pill.perm-auto {
  color: var(--color-danger);
}
.perm-pill-icon {
  flex: none;
}

.perm-pill,
.swarm-chip,
.tower-chip,
.plugin-dev-chip,
.plugin-mode-chip {
  flex: none;
  padding-left: var(--space-2);
}
.swarm-ic,
.swarm-x,
.tower-ic,
.tower-x,
.plugin-dev-ic,
.plugin-dev-x,
.plugin-mode-ic,
.plugin-mode-x {
  flex: none;
}
.plugin-mode-ic-img {
  width: var(--p-ic-md);
  height: var(--p-ic-md);
  object-fit: contain;
  display: block;
}

.labels-collapsed .perm-pill {
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  padding: 0;
  justify-content: center;
  flex: none;
}
.labels-collapsed .perm-pill-label { display: none; }
.labels-collapsed .swarm-chip,
.labels-collapsed .tower-chip,
.labels-collapsed .plugin-dev-chip,
.labels-collapsed .plugin-mode-chip {
  position: relative;
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  padding: 0;
  justify-content: center;
  flex: none;
}
.labels-collapsed .swarm-label,
.labels-collapsed .tower-label,
.labels-collapsed .plugin-dev-label,
.labels-collapsed .plugin-mode-label,
.labels-collapsed .plugin-mode-brand { display: none; }

.plugin-mode-brand {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  flex: none;
  color: var(--color-text-muted);
  opacity: 0.85;
}
.plugin-mode-brand-ic {
  width: 13px;
  height: 13px;
}
.plugin-mode-brand-img {
  width: 13px;
  height: 13px;
  border-radius: 3px;
  object-fit: contain;
  display: block;
}
.labels-collapsed .swarm-ic,
.labels-collapsed .tower-ic,
.labels-collapsed .plugin-dev-ic,
.labels-collapsed .plugin-mode-ic { transition: opacity var(--duration-base) var(--ease-out); }
.labels-collapsed .swarm-chip:hover .swarm-ic,
.labels-collapsed .tower-chip:hover .tower-ic,
.labels-collapsed .plugin-dev-chip:hover .plugin-dev-ic,
.labels-collapsed .plugin-mode-chip:hover .plugin-mode-ic { opacity: 0; }
.labels-collapsed .swarm-x,
.labels-collapsed .tower-x,
.labels-collapsed .plugin-dev-x,
.labels-collapsed .plugin-mode-x {
  position: absolute;
  inset: 0;
  width: auto;
  height: auto;
  margin-right: 0;
}
@media (hover: none) {
  .labels-collapsed .swarm-chip,
  .labels-collapsed .tower-chip,
  .labels-collapsed .plugin-dev-chip,
  .labels-collapsed .plugin-mode-chip {
    width: var(--touch-target-min);
    height: var(--touch-target-min);
  }
  .labels-collapsed .swarm-chip:hover .swarm-ic,
  .labels-collapsed .tower-chip:hover .tower-ic,
  .labels-collapsed .plugin-dev-chip:hover .plugin-dev-ic,
  .labels-collapsed .plugin-mode-chip:hover .plugin-mode-ic { opacity: 1; }
  .labels-collapsed .swarm-x,
  .labels-collapsed .tower-x,
  .labels-collapsed .plugin-dev-x,
  .labels-collapsed .plugin-mode-x {
    inset: 0;
    width: auto;
    height: auto;
    opacity: 1;
    background: transparent;
  }
  .labels-collapsed .swarm-x::before,
  .labels-collapsed .tower-x::before,
  .labels-collapsed .plugin-dev-x::before,
  .labels-collapsed .plugin-mode-x::before {
    inset: auto;
    top: 0;
    right: 0;
    width: var(--p-ic-md);
    height: var(--p-ic-md);
    border-radius: var(--radius-full);
    background: var(--color-selected);
  }
  .labels-collapsed .swarm-x :deep(svg),
  .labels-collapsed .tower-x :deep(svg),
  .labels-collapsed .plugin-dev-x :deep(svg),
  .labels-collapsed .plugin-mode-x :deep(svg) {
    position: absolute;
    top: calc(var(--space-1-5) / 2);
    right: calc(var(--space-1-5) / 2);
    width: calc(var(--p-ic-md) - var(--space-1-5));
    height: calc(var(--p-ic-md) - var(--space-1-5));
  }
}

.model-pill {
  gap: var(--space-1);
  line-height: var(--leading-normal);
  overflow: hidden;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 320px;
  transition:
    background var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out),
    transform var(--duration-fast) var(--ease-out);
}
.model-pill:active {
  transform: scale(0.97);
}
.model-pill:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.model-pill .mp-name {
  flex: 0 8 auto;
  font-weight: var(--weight-medium);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.model-pill .think-suffix {
  color: var(--color-accent);
  font-weight: var(--weight-medium);
  flex: none;
}
.model-pill .mp-retiring {
  color: var(--color-text-muted);
  flex: none;
}
.model-pill .cv {
  color: var(--color-text-quaternary);
  flex: none;
  transition:
    transform var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out);
}
.model-pill:hover .cv,
.model-pill.open .cv {
  color: var(--color-text-muted);
}
.model-pill.open .cv {
  transform: rotate(180deg);
}

.model-pill.icon-only {
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  padding: 0;
  justify-content: center;
  flex: none;
}

.model-pill.login-pill {
  color: var(--color-accent);
}
.model-pill.login-pill .mp-name {
  color: var(--color-accent);
}

.model-dropdown {
  position: absolute;
  bottom: calc(100% + var(--space-2));
  right: calc(var(--composer-control-inset) + var(--composer-send-size) + var(--space-1));
  z-index: var(--z-dropdown);
  transform-origin: bottom right;
}

.model-dropdown,
.perm-dropdown {
  --menu-pop-shift: 2px;
}
.perm-dropdown.flip-down {
  --menu-pop-shift: -2px;
}

.perm-dropdown {
  position: absolute;
  bottom: calc(100% + var(--space-1));
  left: var(--composer-control-inset);
  z-index: var(--z-dropdown);
  min-width: min(220px, 100%);
  width: max-content;
  max-width: 100%;
  box-sizing: border-box;
  padding: var(--space-1);
  gap: 1px;
  transform-origin: bottom left;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.perm-dropdown.flip-down {
  top: calc(100% + var(--space-1));
  bottom: auto;
  transform-origin: top left;
}

.pd-row {
  display: grid;
  grid-template-columns: var(--p-ic-md) minmax(0, var(--composer-menu-desc-width, max-content)) var(--p-ic-sm);
  column-gap: 7px;
  row-gap: 2px;
  align-items: start;
  padding: 6px 7px;
  border-radius: var(--radius-dropdown-row);
}
.pd-row.is-current { background: var(--color-hover); }

.pd-icon {
  grid-column: 1;
  grid-row: 1;
  width: var(--p-ic-md);
  min-height: 1lh;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: var(--leading-tight);
}
.pd-row .pd-icon :deep(svg) {
  width: var(--p-ic-md);
  height: var(--p-ic-md);
  color: inherit;
}

.pd-check {
  grid-column: 3;
  grid-row: 1;
  width: var(--p-ic-sm);
  min-height: 1lh;
  color: var(--color-accent);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: var(--leading-tight);
}
.pd-row .pd-check :deep(svg) {
  width: var(--p-ic-sm);
  height: var(--p-ic-sm);
  color: inherit;
}

.pd-info {
  display: contents;
}

.pd-name {
  grid-column: 2;
  grid-row: 1;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: var(--leading-tight);
}

.pd-desc {
  grid-column: 2;
  grid-row: 2;
  width: var(--composer-menu-desc-width, auto);
  max-width: 100%;
  overflow-wrap: break-word;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-caption);
  color: var(--color-text-faint);
  line-height: var(--leading-tight);
}

@media (max-width: 640px) {
  .send,
  .stop {
    width: var(--composer-send-size);
    height: var(--composer-send-size);
    min-width: var(--composer-send-size);
    padding: 0;
    border-radius: var(--radius-full);
    font-size: 0;
    align-self: flex-end;
    position: relative;
  }

  .model-dropdown {
    right: var(--composer-control-inset);
    left: auto;
  }
  .model-pill,
  .attach-btn {
    font-size: var(--text-base);
  }
  .toolbar {
    gap: 6px;
    min-width: 0;
  }
  .toolbar-left,
  .toolbar-right {
    min-width: 0;
  }
  .model-pill {
    max-width: min(52vw, 220px);
  }
  .model-pill .mp-name {
    max-width: min(40vw, 170px);
  }
  .pd-name {
    font-size: var(--text-base);
  }
  .pd-desc {
    font-size: var(--text-xs);
  }
}

@media (max-width: 640px) and (hover: none) {
  .send,
  .stop,
  .attach-btn,
  .model-pill {
    position: relative;
  }
  .send::before,
  .stop::before,
  .attach-btn::before,
  .model-pill::before {
    content: "";
    position: absolute;
    inset: -6px;
  }
  .perm-pill {
    height: var(--touch-target-min);
  }
  .labels-collapsed .perm-pill {
    width: var(--touch-target-min);
    height: var(--touch-target-min);
  }
}
</style>
