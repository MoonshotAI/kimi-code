
import { z } from 'zod';

import { ACTION_INVOKED_IDS, SHORTCUT_ACTION_IDS } from './action-ids';

const shortStringSchema = z.string().min(1).max(64);
const extensionPluginFailureReasonSchema = z.enum([
  'unauthorized',
  'network_error',
  'not_found',
  'invalid_source',
  'invalid_package',
  'unsupported_platform',
  'catalog_changed',
  'other',
]);
const extensionMcpFailureReasonSchema = z.enum([
  'invalid_config',
  'auth_failed',
  'network_or_timeout',
  'protocol_error',
  'other',
]);
const extensionSourceTypeSchema = z.enum(['http_url', 'github', 'local_path', 'http', 'sse', 'stdio']);
const extensionErrorCodeSchema = z.number().int().nonnegative();

const clampedCountSchema = z.number().int().nonnegative().transform((value) => Math.min(value, 1_000_000));
const clampedPerfMsSchema = z.number().int().nonnegative().transform((value) => Math.min(value, 86_400_000));

const optionalCappedStringSchema = z.string().max(64).optional().catch(undefined);
const optionalBooleanSchema = z.boolean().optional().catch(undefined);
const optionalDurationSchema = z.number().int().nonnegative().max(3_600_000).optional().catch(undefined);

const settingsSourcePanel = {
  source_panel: z.enum(['settings', 'mobile_settings', 'update_prompt', 'user_menu']).optional().catch(undefined),
};

const forcedUpgradeProperties = {
  client: z.literal('desktop'),
  current_version: shortStringSchema,
  minimum_version: shortStringSchema,
  target_version: optionalCappedStringSchema,
  channel: z.enum(['latest', 'canary', 'stable']),
};

const feedbackClientErrorProperties = {
  error_class: optionalCappedStringSchema,
  error_code: optionalCappedStringSchema,
  http_status: z.number().int().min(100).max(599).optional().catch(undefined),
};

const shortcutBindingChangedPropertiesSchema = z.discriminatedUnion('op', [
  z.object({
    action: z.enum(SHORTCUT_ACTION_IDS),
    op: z.enum(['assign', 'reset', 'clear']),
    had_conflict: optionalBooleanSchema,
  }),
  z.object({
    action: z.literal('*'),
    op: z.literal('reset_all'),
    had_conflict: optionalBooleanSchema,
  }),
]);

const fontModeSchema = z.enum(['same', 'system', 'kimi', 'custom']);

const worktreeAvailabilitySchema = z.enum(['available', 'loading', 'not_git_repo', 'remote_host', 'check_failed']);

const worktreeUnavailableReasonSchema = z.enum([
  'loading',
  'remote_host',
  'not_git_repo',
  'repo_subdirectory',
  'invalid_git_metadata',
  'empty_repo',
  'git_unavailable',
  'git_check_failed',
  'repo_check_failed',
  'request_failed',
]);

const settingsChangedPropertiesSchema = z.discriminatedUnion('key', [
  z.object({ key: z.literal('language'), value: z.enum(['en', 'zh']), ...settingsSourcePanel }),
  z.object({ key: z.literal('theme'), value: z.enum(['system', 'light', 'dark']), ...settingsSourcePanel }),
  z.object({ key: z.literal('font-size'), value: z.enum(['small', 'medium', 'large', 'xlarge']), ...settingsSourcePanel }),
  z.object({ key: z.literal('vibrancy'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('prevent-system-sleep'), value: z.enum(['allow-sleep', 'prevent-app-suspension', 'prevent-display-sleep']), ...settingsSourcePanel }),
  z.object({ key: z.literal('prevent-lid-sleep'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('notifications'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('open-in-default'), value: shortStringSchema, ...settingsSourcePanel }),
  z.object({ key: z.literal('dock-icon'), value: z.enum(['light', 'dark']), ...settingsSourcePanel }),
  z.object({ key: z.literal('sidebar-multi-tab'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('session-mentions'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('context-inspector'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('beta-features'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('notify-user'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('prompt-prediction'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('tower'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('auto-review'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('ui-plugins'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('native-title-bar'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('update-auto-download'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-autoplay'), value: z.enum(['allow', 'block']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-sound'), value: z.enum(['on', 'muted']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-agent-control'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-subagent-control'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-search-engine'), value: z.enum(['google', 'bing', 'duckduckgo', 'baidu']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-ask-where-to-save'), value: z.enum(['on', 'off']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-agent-download-location'), value: z.enum(['default', 'custom']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-agent-download-limit'), value: z.enum(['100mb', '500mb', '1gb', '5gb', 'unlimited']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-default-zoom'), value: z.enum(['75', '90', '100', '110', '125', '150']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-user-agent'), value: z.enum(['default', 'custom']), ...settingsSourcePanel }),
  z.object({ key: z.literal('browser-user-agent-presets'), value: z.enum(['added', 'removed']), ...settingsSourcePanel }),
  z.object({ key: z.literal('font-ui'), value: fontModeSchema, ...settingsSourcePanel }),
  z.object({ key: z.literal('font-transcript'), value: fontModeSchema, ...settingsSourcePanel }),
  z.object({ key: z.literal('font-code'), value: fontModeSchema, ...settingsSourcePanel }),
  z.object({ key: z.literal('font-terminal'), value: fontModeSchema, ...settingsSourcePanel }),
  z.object({ key: z.literal('font-terminal-size'), value: z.union([z.literal('default'), z.string().regex(/^(9|[12]\d|3[0-2])$/)]), ...settingsSourcePanel }),
  z.object({ key: z.literal('running-send-mode'), value: z.enum(['steer', 'queue']), ...settingsSourcePanel }),
  z.object({
    key: z.literal('browser-tab-title'),
    value: z.enum(['workspace-session', 'session-workspace', 'workspace', 'session', 'none']),
    ...settingsSourcePanel,
  }),
]);

export const rendererTrackEventSchema = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('action_invoked'),
    properties: z.object({
      action: z.enum(ACTION_INVOKED_IDS),
      source: z.enum(['shortcut', 'menu', 'button']),
    }),
  }),
  z.object({
    event: z.literal('update_prompt_shown'),
    properties: z.object({
      version: optionalCappedStringSchema,
      channel: z.enum(['latest', 'canary', 'stable']).optional().catch(undefined),
    }),
  }),
  z.object({
    event: z.literal('update_prompt_action'),
    properties: z.object({
      action: z.enum(['skip', 'download', 'restart', 'retry', 'open-installer']),
      version: optionalCappedStringSchema,
      channel: z.enum(['latest', 'canary', 'stable']).optional().catch(undefined),
    }),
  }),
  z.object({
    event: z.literal('cli_session_import_notice_shown'),
    properties: z.object({}),
  }),
  z.object({
    event: z.literal('cli_session_import_notice_action'),
    properties: z.object({
      action: z.enum(['acknowledge', 'dismiss']),
    }),
  }),
  z.object({
    event: z.literal('cli_session_import_dialog_opened'),
    properties: z.object({
      source: z.enum(['sidebar_menu']),
      candidate_count_bucket: z.enum(['0', '1-3', '4-10', '11-30', '31+']),
    }),
  }),
  z.object({
    event: z.literal('cli_session_import_completed'),
    properties: z.object({
      selected_count_bucket: z.enum(['0', '1-3', '4-10', '11-30', '31+']),
      succeeded_count_bucket: z.enum(['0', '1-3', '4-10', '11-30', '31+']),
      failed_count_bucket: z.enum(['0', '1-3', '4-10', '11-30', '31+']),
    }),
  }),
  z.object({
    event: z.literal('desktop_announcement'),
    properties: z.object({
      action: z.enum(['shown', 'click', 'close']),
      announcement_id: z.string().min(1).max(128),
      button_action: optionalCappedStringSchema,
      close_method: z.enum(['button', 'dismiss']).optional().catch(undefined),
    }),
  }),
  z.object({
    event: z.literal('forced_upgrade_prompt_shown'),
    properties: z.object(forcedUpgradeProperties),
  }),
  z.object({
    event: z.literal('forced_upgrade_action'),
    properties: z.object({
      ...forcedUpgradeProperties,
      action: z.enum(['upgrade', 'skip', 'retry', 'restart']),
      trigger: z.enum(['initial', 'error']),
      attempt: z.number().int().nonnegative(),
      waited_ms: optionalDurationSchema,
      error_stage: z.enum(['check', 'download', 'install']).optional().catch(undefined),
    }),
  }),
  z.object({
    event: z.literal('forced_upgrade_state_changed'),
    properties: z.object({
      ...forcedUpgradeProperties,
      from_state: z.enum(['idle', 'prompt', 'checking', 'downloading', 'downloaded', 'installing', 'error', 'skipped']),
      to_state: z.enum(['checking', 'downloading', 'downloaded', 'installing', 'error']),
      error_stage: z.enum(['check', 'download', 'install']).optional().catch(undefined),
      error_class: optionalCappedStringSchema,
      attempt: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    event: z.literal('occupied_prompt_shown'),
    properties: z.object({
      holder_client: optionalCappedStringSchema,
      opener_client: z.enum(['web', 'desktop']),
    }),
  }),
  z.object({
    event: z.literal('occupied_choice'),
    properties: z.object({
      choice: z.enum(['retry', 'takeover', 'cancel']),
    }),
  }),
  z.object({
    event: z.literal('session_stale_shown'),
    properties: z.object({
      opener_client: z.enum(['web', 'desktop']),
    }),
  }),
  z.object({
    event: z.literal('onboarding_step'),
    properties: z.object({
      step: z.enum(['preferences', 'login']),
      skipped: optionalBooleanSchema,
      step_index: z.number().int().nonnegative(),
      total_steps: z.number().int().min(1),
      duration_ms: optionalDurationSchema,
    }),
  }),
  z.object({
    event: z.literal('onboarding_completed'),
    properties: z.object({
      total_duration_ms: z.number().int().nonnegative().max(3_600_000),
    }),
  }),
  z.object({
    event: z.literal('onboarding_abandoned'),
    properties: z.object({
      last_step: z.enum(['preferences', 'login']),
      total_duration_ms: z.number().int().nonnegative().max(3_600_000),
    }),
  }),
  z.object({
    event: z.literal('oauth_login_step'),
    properties: z.object({
      stage: z.enum(['starting', 'device-code', 'success', 'denied', 'expired', 'error']),
      ok: optionalBooleanSchema,
      method: z.enum(['oauth', 'api_key', 'none']),
      duration_ms: optionalDurationSchema,
      error_class: z.enum(['start_failed', 'poll_failed', 'expired', 'cancelled', 'denied']).optional().catch(undefined),
    }),
  }),
  z.object({
    event: z.literal('shortcut_binding_changed'),
    properties: shortcutBindingChangedPropertiesSchema,
  }),
  z.object({
    event: z.literal('settings_changed'),
    properties: settingsChangedPropertiesSchema,
  }),
  z.object({
    event: z.literal('native_feature_used'),
    properties: z.object({
      feature: z.enum(['workspace_drop', 'workspace_picker', 'open_in']),
    }),
  }),
  z.object({
    event: z.literal('approval_decision'),
    properties: z.object({
      decision: z.enum([
        'approve',
        'approveSession',
        'reject',
        'approvePlan',
        'approveOption',
        'revisePlan',
        'rejectAndExit',
      ]),
      via: z.enum(['button', 'number-key', 'shortcut-key']),
      request_id: optionalCappedStringSchema,
    }),
  }),
  z.object({
    event: z.literal('session_menu_action'),
    properties: z.object({
      action: z.enum([
        'copyAll',
        'copyFinalSummary',
        'copySessionId',
        'copySessionLink',
        'pin',
        'unpin',
        'rename',
        'fork',
        'export',
        'archive',
        'restore',
        'reload',
        'openChanges',
        'openPr',
        'togglePanel',
      ]),
    }),
  }),
  z.object({
    event: z.literal('session_reload_result'),
    properties: z.object({
      result: z.enum(['success', 'busy', 'archived', 'error']),
    }),
  }),
  z.object({
    event: z.literal('session_emoji_changed'),
    properties: z.object({
      action: z.enum(['set', 'remove', 'random']),
      via: z.enum(['menu', 'icon']),
    }),
  }),
  z.object({
    event: z.literal('attachment_added'),
    properties: z.object({
      via: z.enum(['drop', 'click', 'paste']),
      kind: z.enum(['image', 'video', 'file']).optional().catch(undefined),
      size_bucket: z.enum(['<1mb', '1-10mb', '10-50mb', '50mb+']),
      count: z.number().int().min(1).max(100),
    }),
  }),
  z.object({
    event: z.literal('ui_element_toggled'),
    properties: z.object({
      element: z.enum(['thinking_block', 'tool_call']),
      expanded: z.boolean(),
      sample_rate: z.literal(1),
    }),
  }),
  z.object({
    event: z.literal('session_created'),
    properties: z.object({
      kind: z.enum(['new', 'resumed']),
      source: z.enum([
        'sidebar',
        'shortcut',
        'menu',
        'jump_list',
        'tray',
        'notification',
        'search',
        'slash_command',
        'mention',
        'deep_link',
      ]),
      is_worktree: optionalBooleanSchema,
      worktree_origin: z.enum(['product', 'external']).optional().catch(undefined),
    }),
  }),
  z.object({
    event: z.literal('worktree_remove_finished'),
    properties: z.object({
      trigger: z.enum(['manage_panel', 'delete_session', 'cli_exit', 'cli_panel']),
      outcome: z.enum(['removed', 'kept', 'kept_in_use', 'failed', 'cancelled']),
      batch_count: clampedCountSchema,
      delete_branch: z.boolean(),
      duration_ms: clampedPerfMsSchema,
      worktree_origin: z.enum(['product', 'external']).optional().catch(undefined),
      has_uncommitted: optionalBooleanSchema,
      unpushed_commits_bucket: z.enum(['0', '1-5', '6-20', '20+']).optional().catch(undefined),
      failure_reason: z.enum(['in_use', 'session_busy', 'unknown']).optional().catch(undefined),
      error_code: z.number().int().optional().catch(undefined),
    }),
  }),
  z.object({
    event: z.literal('worktree_entry_selected'),
    properties: z.object({
      source: z.enum(['new_session_picker', 'cli_flag', 'slash_command']),
      available: z.boolean(),
      availability: worktreeAvailabilitySchema.optional().catch(undefined),
      unavailable_reason: worktreeUnavailableReasonSchema.optional().catch(undefined),
    }),
  }),
  z.object({
    event: z.literal('worktree_entry_selector_opened'),
    properties: z.object({
      current_environment: z.enum(['local', 'worktree']),
      worktree_available: z.boolean(),
      availability: worktreeAvailabilitySchema,
      unavailable_reason: worktreeUnavailableReasonSchema.optional().catch(undefined),
      has_cached_check: optionalBooleanSchema,
    }),
  }),
  z.object({
    event: z.literal('worktree_manage_viewed'),
    properties: z.object({
      project_count: clampedCountSchema,
      worktree_count: clampedCountSchema,
      total_size_bucket: z.enum(['<100mb', '100mb-1gb', '1-5gb', '5gb+']),
      disk_reminder_shown: z.boolean(),
    }),
  }),
  z.object({
    event: z.literal('worktree_artifact_opened'),
    properties: z.object({
      target: z.enum(['changes', 'pr']),
      source: z.enum(['info_panel', 'session_row']),
      outcome: z.enum(['ok', 'error']),
    }),
  }),
  z.object({
    event: z.literal('notification_shown'),
    properties: z.object({ kind: z.enum(['turn_complete', 'question', 'approval']) }),
  }),
  z.object({
    event: z.literal('notification_clicked'),
    properties: z.object({ kind: z.enum(['turn_complete', 'question', 'approval']) }),
  }),
  z.object({
    event: z.literal('search_opened'),
    properties: z.object({}),
  }),
  z.object({
    event: z.literal('search_executed'),
    properties: z.object({
      scope: z.literal('current_session'),
      result_count_bucket: z.enum(['0', '1-10', '11-50', '50+']),
    }),
  }),
  z.object({
    event: z.literal('logout'),
    properties: z.object({}),
  }),
  z.object({
    event: z.literal('identity_switch'),
    properties: z.object({
      from_type: z.enum(['personal', 'enterprise']),
      to_type: z.enum(['personal', 'enterprise']),
      enterprise_id: z.string().max(128),
    }),
  }),
  z.object({
    event: z.literal('plan_usage_card_viewed'),
    properties: z.object({ usage_bucket: z.enum(['ok', 'warn', 'danger']) }),
  }),
  z.object({
    event: z.literal('upgrade_clicked'),
    properties: z.object({}),
  }),
  z.object({
    event: z.literal('telemetry_consent_changed'),
    properties: z.object({ enabled: z.boolean() }),
  }),
  z.object({
    event: z.literal('renderer_error'),
    properties: z.object({
      error_class: shortStringSchema,
      source: z.enum(['window', 'rejection', 'vue']).optional(),
      fingerprint: shortStringSchema.optional(),
      top_frame: shortStringSchema.optional(),
      phase: z.enum(['boot', 'running']).optional(),
    }),
  }),
  z.object({
    event: z.literal('connection_lost'),
    properties: z.object({}),
  }),
  z.object({
    event: z.literal('connection_restored'),
    properties: z.object({ duration_ms: z.number().int().nonnegative().max(86_400_000) }),
  }),
  z.object({
    event: z.literal('workspace_added'),
    properties: z.object({ workspace_count: z.number().int().nonnegative().max(1000) }),
  }),
  z.object({
    event: z.literal('workspace_created'),
    properties: z.object({ roots_count: z.number().int().min(1).max(64) }),
  }),
  z.object({
    event: z.literal('workspace_dir_added'),
    properties: z.object({ source: z.enum(['registry', 'project-config']) }),
  }),
  z.object({
    event: z.literal('workspace_dir_removed'),
    properties: z.object({ source: z.enum(['registry', 'project-config']) }),
  }),
  z.object({
    event: z.literal('workspace_removed'),
    properties: z.object({
      workspace_count: z.number().int().nonnegative().max(1000),
      kind: z.enum(['wd', 'wm']),
    }),
  }),
  z.object({
    event: z.literal('file_tree_root_switched'),
    properties: z.object({}),
  }),
  z.object({
    event: z.literal('remote_control_action'),
    properties: z.discriminatedUnion('action', [
      z.object({
        action: z.literal('enable'),
        outcome: z.enum(['ok', 'error', 'conflict', 'login_required']),
      }),
      z.object({ action: z.literal('disable'), outcome: z.enum(['ok', 'error']) }),
      z.object({ action: z.literal('takeover'), outcome: z.enum(['ok', 'error', 'cancelled']) }),
      z.object({
        action: z.literal('copy_link'),
        source: z.enum(['panel', 'conflict_dialog']),
        outcome: z.enum(['ok', 'error']),
      }),
      z.object({ action: z.literal('open_link'), source: z.enum(['panel', 'conflict_dialog']) }),
      z.object({ action: z.literal('refresh_devices') }),
      z.object({ action: z.literal('rename'), outcome: z.enum(['ok', 'error', 'cancelled']) }),
      z.object({
        action: z.literal('deactivate'),
        outcome: z.enum(['ok', 'error', 'cancelled']),
        target: z.enum(['current_device', 'other_device']),
      }),
      z.object({
        action: z.literal('delete'),
        outcome: z.enum(['ok', 'error', 'cancelled']),
        target: z.enum(['current_device', 'other_device']),
      }),
    ]),
  }),
  z.object({
    event: z.literal('session_busy_longtasks'),
    properties: z.object({
      session_id: shortStringSchema,
      longtask_count: clampedCountSchema,
      longtask_total_ms: clampedPerfMsSchema,
      longtask_max_ms: clampedPerfMsSchema,
      busy_duration_ms: clampedPerfMsSchema,
    }),
  }),
  z.object({
    event: z.literal('session_open_timing'),
    properties: z.object({
      session_id: shortStringSchema,
      duration_ms: clampedPerfMsSchema,
      cached: z.boolean(),
    }),
  }),
  z.object({
    event: z.literal('prediction_shown'),
    properties: z.object({
      prediction_id: shortStringSchema,
      turn_id: z.number().int().nonnegative(),
      duration_ms: clampedPerfMsSchema,
      prediction_chars: clampedCountSchema,
    }),
  }),
  z.object({
    event: z.literal('prediction_accepted'),
    properties: z.object({
      prediction_id: shortStringSchema,
      turn_id: z.number().int().nonnegative(),
      duration_ms: clampedPerfMsSchema,
      prediction_chars: clampedCountSchema,
      key: z.enum(['tab', 'right']),
    }),
  }),
  z.object({
    event: z.literal('prediction_submitted'),
    properties: z.object({
      prediction_id: shortStringSchema,
      turn_id: z.number().int().nonnegative(),
      duration_ms: clampedPerfMsSchema,
      prediction_chars: clampedCountSchema,
      edited: z.boolean(),
    }),
  }),
  z.object({
    event: z.literal('webbridge_guide_show'),
    properties: z.object({
      plugin_id: z.literal('kimi-webbridge'),
      entry: z.enum(['install', 'detail', 'status_badge']),
    }),
  }),
  z.object({
    event: z.literal('webbridge_guide_click'),
    properties: z.object({
      plugin_id: z.literal('kimi-webbridge'),
      action: z.enum(['chrome', 'edge', 'later', 'done']),
      connected: z.boolean(),
    }),
  }),
  z.object({
    event: z.literal('webbridge_connect_result'),
    properties: z.object({
      plugin_id: z.literal('kimi-webbridge'),
      connected: z.boolean(),
      duration_ms: optionalDurationSchema,
    }),
  }),
  z.object({
    event: z.literal('cu_permission_click'),
    properties: z.object({
      plugin_id: z.literal('kimi-cu'),
      entry: z.enum(['install', 'detail', 'status_badge']),
    }),
  }),
  z.object({
    event: z.literal('cu_permission_result'),
    properties: z.object({
      plugin_id: z.literal('kimi-cu'),
      accessibility_granted: z.boolean(),
      screen_granted: z.boolean(),
      result: z.enum(['granted', 'partial', 'cancelled']),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_viewed'),
    properties: z.object({
      source: z.enum(['sidebar', 'settings']),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_tab_switched'),
    properties: z.object({
      level: z.enum(['primary', 'secondary']),
      target_tab: z.enum(['market', 'installed', 'plugin', 'skill', 'mcp']),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_scope_filtered'),
    properties: z.object({
      tab: z.enum(['skill', 'mcp']),
      scope: z.enum(['global', 'project']),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_detail_viewed'),
    properties: z.object({
      object_type: z.enum(['plugin', 'skill']),
      target_id: shortStringSchema,
      origin: z.enum(['marketplace', 'custom', 'builtin']),
      source: z.enum(['market', 'installed']),
    }),
  }),
  z.object({
    event: z.literal('plugin_install_gate_view'),
    properties: z.object({
      plugin_id: shortStringSchema,
      gate_type: z.enum(['login_required', 'quota_ok', 'upgrade_required']),
    }),
  }),
  z.object({
    event: z.literal('plugin_install_gate_click'),
    properties: z.object({
      plugin_id: shortStringSchema,
      gate_type: z.enum(['login_required', 'quota_ok', 'upgrade_required']),
      action: z.enum(['login', 'upgrade', 'install', 'cancel']),
    }),
  }),
  z.object({
    event: z.literal('plugin_install_finished'),
    properties: z.object({
      plugin_id: shortStringSchema,
      channel: z.enum(['official', 'featured']),
      outcome: z.enum(['ok', 'error']),
      failure_reason: extensionPluginFailureReasonSchema.optional(),
      error_code: extensionErrorCodeSchema.optional(),
    }),
  }),
  z.object({
    event: z.literal('plugin_update_finished'),
    properties: z.object({
      plugin_id: shortStringSchema,
      origin: z.enum(['marketplace', 'custom']),
      outcome: z.enum(['ok', 'error']),
      failure_reason: extensionPluginFailureReasonSchema.optional(),
      error_code: extensionErrorCodeSchema.optional(),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_custom_add_view'),
    properties: z.object({
      object_type: z.enum(['plugin', 'mcp']),
      entry: z.enum(['plus_menu', 'top_button', 'empty_state']),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_custom_add_submit'),
    properties: z.object({
      object_type: z.enum(['plugin', 'mcp']),
      source_type: extensionSourceTypeSchema,
    }),
  }),
  z.object({
    event: z.literal('extension_manage_custom_add_finished'),
    properties: z.object({
      object_type: z.enum(['plugin', 'mcp']),
      source_type: extensionSourceTypeSchema,
      outcome: z.enum(['ok', 'error', 'cancelled']),
      failure_reason: z.union([extensionPluginFailureReasonSchema, extensionMcpFailureReasonSchema]).optional(),
      error_code: extensionErrorCodeSchema.optional(),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_oauth_finished'),
    properties: z.object({
      object_type: z.enum(['plugin', 'mcp']),
      entry: z.enum(['status_badge', 'detail_button']),
      target_id: shortStringSchema,
      origin: z.enum(['marketplace', 'custom']),
      outcome: z.enum(['ok', 'error', 'cancelled']),
      failure_reason: z.enum(['timeout', 'denied', 'exchange_failed', 'other']).optional(),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_item_action'),
    properties: z.object({
      object_type: z.enum(['plugin', 'skill', 'mcp']),
      target_id: shortStringSchema,
      origin: z.enum(['custom', 'marketplace', 'plugin', 'builtin']),
      action: z.enum(['remove', 'enable', 'disable']),
      outcome: z.enum(['ok', 'error']),
    }),
  }),
  z.object({
    event: z.literal('extension_manage_mcp_test_finished'),
    properties: z.object({
      mode: z.enum(['create', 'edit']),
      source_type: extensionSourceTypeSchema,
      outcome: z.enum(['ok', 'error']),
      server_count: clampedCountSchema,
      duration_ms: clampedPerfMsSchema,
    }),
  }),
  z.object({
    event: z.literal('extension_manage_overwrite_dialog'),
    properties: z.object({
      target_type: z.enum(['plugin', 'mcp', 'project_conflict']),
      action: z.enum(['view', 'confirm', 'cancel']),
    }),
  }),
  z.object({
    event: z.literal('feedback_submit_result'),
    properties: z.object({
      kind: z.enum(['global', 'turn_details']),
      outcome: z.enum(['succeeded', 'failed', 'aborted']),
      duration_ms: clampedPerfMsSchema,
      upload_session: z.boolean(),
      upload_logs: optionalBooleanSchema,
      media_count: clampedCountSchema.optional().catch(undefined),
      feedback_id: z.number().int().positive().optional().catch(undefined),
      session_id: shortStringSchema.optional().catch(undefined),
      host_kind: z.enum(['local', 'ssh', 'none']).optional().catch(undefined),
      ...feedbackClientErrorProperties,
    }),
  }),
  z.object({
    event: z.literal('feedback_attachment_upload'),
    properties: z.object({
      emitter: z.literal('client'),
      attachment_kind: z.enum(['session', 'diagnostics', 'media']),
      stage: z.enum(['validation', 'authorize', 'collect', 'upload']),
      outcome: z.enum(['succeeded', 'failed', 'aborted', 'skipped', 'validation_rejected']),
      duration_ms: clampedPerfMsSchema,
      feedback_id: z.number().int().positive().optional().catch(undefined),
      upload_id: z.number().int().positive().optional().catch(undefined),
      attempt: z.enum(['initial', 'retry']),
      session_id: shortStringSchema.optional().catch(undefined),
      host_kind: z.enum(['local', 'ssh']).optional().catch(undefined),
      media_kind: z.enum(['image', 'video']).optional().catch(undefined),
      size_bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
      ...feedbackClientErrorProperties,
    }),
  }),
  z.object({
    event: z.literal('global_feedback_dialog'),
    properties: z.discriminatedUnion('action', [
      z.object({
        action: z.literal('blocked'),
        source: z.enum(['user_menu', 'sidebar', 'command', 'menu']),
        host_kind: z.enum(['local', 'ssh', 'none']),
        session_id: shortStringSchema.optional().catch(undefined),
      }),
      z.object({
        action: z.literal('opened'),
        source: z.enum(['user_menu', 'sidebar', 'command', 'menu']),
        restored_draft: z.boolean(),
        host_kind: z.enum(['local', 'ssh', 'none']),
        session_id: shortStringSchema.optional().catch(undefined),
      }),
      z.object({
        action: z.literal('closed'),
        source: z.enum(['user_menu', 'sidebar', 'command', 'menu']),
        outcome: z.enum(['submitted', 'abandoned']),
        category: z.enum(['bug', 'suggestion', 'other']),
        has_text: z.boolean(),
        over_limit: z.boolean(),
        media_count: clampedCountSchema,
        upload_session: z.boolean(),
        upload_logs: z.boolean(),
        feedback_id: z.number().int().positive().optional().catch(undefined),
        session_id: shortStringSchema.optional().catch(undefined),
        host_kind: z.enum(['local', 'ssh', 'none']),
      }),
    ]),
  }),
  z.object({
    event: z.literal('reply_feedback_action'),
    properties: z.object({
      action: z.enum(['up', 'down', 'cancel']),
      outcome: z.enum(['succeeded', 'failed', 'blocked', 'aborted']),
      duration_ms: clampedPerfMsSchema,
      feedback_id: z.number().int().positive().optional().catch(undefined),
      session_id: shortStringSchema,
      turn_id: shortStringSchema,
      reply_id: shortStringSchema,
      host_kind: z.enum(['local', 'ssh']),
      ...feedbackClientErrorProperties,
    }),
  }),
  z.object({
    event: z.literal('reply_feedback_popover_closed'),
    properties: z.object({
      outcome: z.enum(['submitted', 'abandoned']),
      close_reason: z.enum([
        'submitted',
        'cancelled_rating',
        'switched_session',
        'left_chat',
        'opened_dialog',
        'dismissed',
        'error',
        'account_switched',
        'unmounted',
      ]),
      has_draft: z.boolean(),
      reason_count: clampedCountSchema,
      has_text: z.boolean(),
      over_limit: z.boolean(),
      form_source: z.enum(['remote', 'builtin', 'loading']),
      feedback_id: z.number().int().positive().optional().catch(undefined),
      session_id: shortStringSchema,
      turn_id: shortStringSchema,
      reply_id: shortStringSchema,
      host_kind: z.enum(['local', 'ssh']),
    }),
  }),
]);

export type RendererTrackEvent = z.infer<typeof rendererTrackEventSchema>;
export type RendererEventName = RendererTrackEvent['event'];
export type RendererEventPayloads = {
  [Event in RendererTrackEvent as Event['event']]: Event['properties'];
};

export type ActionInvokedEvent = RendererEventPayloads['action_invoked'];
export type UpdatePromptShownEvent = RendererEventPayloads['update_prompt_shown'];
export type UpdatePromptActionEvent = RendererEventPayloads['update_prompt_action'];
export type OccupiedPromptShownEvent = RendererEventPayloads['occupied_prompt_shown'];
export type OccupiedChoiceEvent = RendererEventPayloads['occupied_choice'];
export type SessionStaleShownEvent = RendererEventPayloads['session_stale_shown'];
export type OnboardingStepEvent = RendererEventPayloads['onboarding_step'];
export type OauthLoginStepEvent = RendererEventPayloads['oauth_login_step'];
export type ShortcutBindingChangedEvent = RendererEventPayloads['shortcut_binding_changed'];
export type SettingsChangedEvent = RendererEventPayloads['settings_changed'];
export type NativeFeatureUsedEvent = RendererEventPayloads['native_feature_used'];
export type ApprovalDecisionEvent = RendererEventPayloads['approval_decision'];
export type ApprovalDecisionName = ApprovalDecisionEvent['decision'];
export type SessionMenuActionEvent = RendererEventPayloads['session_menu_action'];
export type SessionReloadResultEvent = RendererEventPayloads['session_reload_result'];
export type SessionEmojiChangedEvent = RendererEventPayloads['session_emoji_changed'];
export type AttachmentAddedEvent = RendererEventPayloads['attachment_added'];
export type UiElementToggledEvent = RendererEventPayloads['ui_element_toggled'];
export type SessionCreatedEvent = RendererEventPayloads['session_created'];
export type SessionCreatedSource = SessionCreatedEvent['source'];
export type NotificationKindEvent = RendererEventPayloads['notification_shown'];
export type OnboardingCompletedEvent = RendererEventPayloads['onboarding_completed'];
export type OnboardingAbandonedEvent = RendererEventPayloads['onboarding_abandoned'];
export type SearchExecutedEvent = RendererEventPayloads['search_executed'];
export type IdentitySwitchEvent = RendererEventPayloads['identity_switch'];
export type PlanUsageCardViewedEvent = RendererEventPayloads['plan_usage_card_viewed'];
export type TelemetryConsentChangedEvent = RendererEventPayloads['telemetry_consent_changed'];
export type RendererErrorEvent = RendererEventPayloads['renderer_error'];
export type ConnectionRestoredEvent = RendererEventPayloads['connection_restored'];
export type WorkspaceCountEvent = RendererEventPayloads['workspace_added'];
export type WorkspaceCreatedEvent = RendererEventPayloads['workspace_created'];
export type WorkspaceDirChangedEvent = RendererEventPayloads['workspace_dir_added'];
export type WorkspaceRemovedEvent = RendererEventPayloads['workspace_removed'];
export type RemoteControlActionEvent = RendererEventPayloads['remote_control_action'];
export type SessionBusyLongtasksEvent = RendererEventPayloads['session_busy_longtasks'];
export type SessionOpenTimingEvent = RendererEventPayloads['session_open_timing'];
