import { describe, expect, it } from 'vitest';

import { rendererTrackEventSchema } from '../../src/shared/track-events';

describe('plugin capability guide telemetry schema', () => {
  it('accepts the five PRD guide events with valid payloads', () => {
    const samples = [
      {
        event: 'webbridge_guide_show',
        properties: { plugin_id: 'kimi-webbridge', entry: 'install' },
      },
      {
        event: 'webbridge_guide_click',
        properties: { plugin_id: 'kimi-webbridge', action: 'chrome', connected: false },
      },
      {
        event: 'webbridge_guide_click',
        properties: { plugin_id: 'kimi-webbridge', action: 'done', connected: true },
      },
      {
        event: 'webbridge_connect_result',
        properties: { plugin_id: 'kimi-webbridge', connected: true, duration_ms: 4_200 },
      },
      {
        event: 'webbridge_connect_result',
        properties: { plugin_id: 'kimi-webbridge', connected: false },
      },
      {
        event: 'cu_permission_click',
        properties: { plugin_id: 'kimi-cu', entry: 'detail' },
      },
      {
        event: 'cu_permission_result',
        properties: {
          plugin_id: 'kimi-cu',
          accessibility_granted: true,
          screen_granted: false,
          result: 'partial',
        },
      },
    ];

    for (const sample of samples) {
      expect(rendererTrackEventSchema.safeParse(sample).success, sample.event).toBe(true);
    }
  });

  it('rejects invalid plugin ids, actions, and missing required booleans', () => {
    const invalid = [
      {
        event: 'webbridge_guide_show',
        properties: { plugin_id: 'other', entry: 'install' },
      },
      {
        event: 'webbridge_guide_click',
        properties: { plugin_id: 'kimi-webbridge', action: 'firefox', connected: false },
      },
      {
        event: 'webbridge_guide_click',
        properties: { plugin_id: 'kimi-webbridge', action: 'done' },
      },
      {
        event: 'cu_permission_result',
        properties: {
          plugin_id: 'kimi-cu',
          accessibility_granted: false,
          screen_granted: false,
          result: 'denied',
        },
      },
    ];

    for (const sample of invalid) {
      expect(rendererTrackEventSchema.safeParse(sample).success, sample.event).toBe(false);
    }
  });

  it('accepts the extension management events including status_badge guide entries and strips undeclared fields', () => {
    const samples = [
      { event: 'webbridge_guide_show', properties: { plugin_id: 'kimi-webbridge', entry: 'status_badge' } },
      { event: 'cu_permission_click', properties: { plugin_id: 'kimi-cu', entry: 'status_badge' } },
      { event: 'extension_manage_viewed', properties: { source: 'sidebar' } },
      { event: 'extension_manage_tab_switched', properties: { level: 'primary', target_tab: 'market' } },
      { event: 'extension_manage_tab_switched', properties: { level: 'secondary', target_tab: 'mcp' } },
      { event: 'extension_manage_scope_filtered', properties: { tab: 'skill', scope: 'project' } },
      {
        event: 'extension_manage_detail_viewed',
        properties: { object_type: 'skill', target_id: 'code-review', origin: 'custom', source: 'installed' },
      },
      { event: 'plugin_install_gate_view', properties: { plugin_id: 'kimi-datasource', gate_type: 'quota_ok' } },
      {
        event: 'plugin_install_gate_click',
        properties: { plugin_id: 'kimi-datasource', gate_type: 'upgrade_required', action: 'upgrade' },
      },
      {
        event: 'plugin_install_finished',
        properties: { plugin_id: 'github', channel: 'official', outcome: 'error', failure_reason: 'network_error' },
      },
      {
        event: 'plugin_update_finished',
        properties: { plugin_id: 'team-kit', origin: 'custom', outcome: 'error', failure_reason: 'other', error_code: 40001 },
      },
      { event: 'extension_manage_custom_add_view', properties: { object_type: 'mcp', entry: 'top_button' } },
      { event: 'extension_manage_custom_add_submit', properties: { object_type: 'mcp', source_type: 'stdio' } },
      {
        event: 'extension_manage_custom_add_finished',
        properties: { object_type: 'mcp', source_type: 'http', outcome: 'error', failure_reason: 'invalid_config' },
      },
      {
        event: 'extension_manage_oauth_finished',
        properties: { object_type: 'plugin', entry: 'detail_button', target_id: 'github', origin: 'marketplace', outcome: 'cancelled' },
      },
      {
        event: 'extension_manage_item_action',
        properties: { object_type: 'mcp', target_id: 'context7', origin: 'custom', action: 'remove', outcome: 'ok' },
      },
      {
        event: 'extension_manage_item_action',
        properties: { object_type: 'skill', target_id: 'notes', origin: 'custom', action: 'enable', outcome: 'ok' },
      },
      {
        event: 'extension_manage_mcp_test_finished',
        properties: { mode: 'create', source_type: 'http', outcome: 'ok', server_count: 1, duration_ms: 120 },
      },
      {
        event: 'extension_manage_overwrite_dialog',
        properties: { target_type: 'project_conflict', action: 'cancel' },
      },
    ];

    for (const sample of samples) {
      expect(rendererTrackEventSchema.safeParse(sample).success, sample.event).toBe(true);
    }

    const stripped = rendererTrackEventSchema.safeParse({
      event: 'extension_manage_custom_add_finished',
      properties: {
        object_type: 'plugin',
        source_type: 'local_path',
        outcome: 'error',
        failure_reason: 'other',
        path: '/Users/secret/plugin',
        raw_error: 'ENOENT /Users/secret/plugin',
      },
    });
    expect(stripped.success).toBe(true);
    expect(stripped.data?.properties).not.toHaveProperty('path');
    expect(stripped.data?.properties).not.toHaveProperty('raw_error');
  });
});
