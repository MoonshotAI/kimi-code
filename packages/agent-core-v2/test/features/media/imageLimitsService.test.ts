import { describe, expect, it } from 'vitest';

import { IMAGE_SECTION } from '#/features/media/configSection';
import { MAX_IMAGE_EDGE_PX, READ_IMAGE_BYTE_BUDGET } from '#/features/media/image-compress';
import { ImageLimitsService } from '#/features/media/imageLimitsService';

import { stubConfigService } from '../../app/config/stubs';

describe('ImageLimitsService', () => {
  it('falls back to the built-in limits when the image section is unset', () => {
    const limits = new ImageLimitsService(stubConfigService());

    expect(limits.maxEdgePx()).toBe(MAX_IMAGE_EDGE_PX);
    expect(limits.readByteBudget()).toBe(READ_IMAGE_BYTE_BUDGET);
  });

  it('resolves the configured longest-edge ceiling and read byte budget', () => {
    const limits = new ImageLimitsService(
      stubConfigService({ [IMAGE_SECTION]: { maxEdgePx: 1500, readByteBudget: 128 * 1024 } }),
    );

    expect(limits.maxEdgePx()).toBe(1500);
    expect(limits.readByteBudget()).toBe(128 * 1024);
  });

  it('reads the current config on every call so section changes apply without a restart', () => {
    const sections: Record<string, unknown> = {};
    const limits = new ImageLimitsService(stubConfigService(sections));
    expect(limits.maxEdgePx()).toBe(MAX_IMAGE_EDGE_PX);

    sections[IMAGE_SECTION] = { maxEdgePx: 1500 };
    expect(limits.maxEdgePx()).toBe(1500);

    sections[IMAGE_SECTION] = {};
    expect(limits.maxEdgePx()).toBe(MAX_IMAGE_EDGE_PX);
  });

  it.each([0, -5, 1.5])('ignores the non-positive-integer value %s', (value) => {
    const limits = new ImageLimitsService(
      stubConfigService({ [IMAGE_SECTION]: { maxEdgePx: value, readByteBudget: value } }),
    );

    expect(limits.maxEdgePx()).toBe(MAX_IMAGE_EDGE_PX);
    expect(limits.readByteBudget()).toBe(READ_IMAGE_BYTE_BUDGET);
  });
});
