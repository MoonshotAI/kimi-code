import { describe, expect, it } from 'vitest';

import { formatThreadTurnReportHeadline } from '#/features/project/sessionThreadsService';

// The desktop UI recognises these exact strings and shows them translated
// (packages/app-components/test/projectRenderers.test.ts, AGENT_CORE_THREAD_REPORT_HEADLINES).
// Changing the format here means changing that matcher too.
describe('formatThreadTurnReportHeadline', () => {
  it('keeps the English text the coordinator model reads', () => {
    for (const status of ['working', 'waiting_on_you', 'idle', 'done'] as const) {
      expect(formatThreadTurnReportHeadline({ title: 'Frontend UI', id: 'thread_fe', status })).toBe(
        `Thread "Frontend UI" (thread_fe) finished its turn (status: ${status}).`,
      );
    }
  });
});
