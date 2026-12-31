import { solidPng } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from 'vitest';

import { compressBase64ForModel, compressImageForModel } from '#/index';

import { recordingTelemetry, type TelemetryRecord } from './telemetry';

test('an image is scaled down to the edge the program asks for, as bytes or as base64, and each run is counted under its source', async () => {
  const records: TelemetryRecord[] = [];
  const image = solidPng(400, 100);
  const options = { maxEdge: 200, telemetry: { client: recordingTelemetry(records), source: 'attachment' } };

  const fromBytes = await compressImageForModel(image, 'image/png', options);
  const fromBase64 = await compressBase64ForModel(Buffer.from(image).toString('base64'), 'image/png', options);

  expect(fromBytes).toMatchObject({ changed: true, width: 200, height: 50, originalWidth: 400, originalHeight: 100 });
  expect(fromBase64).toMatchObject({ changed: true, width: 200, height: 50 });
  expect(records.map(({ event, properties }) => [event, properties?.['source']])).toEqual([
    ['image_compress', 'attachment'],
    ['image_compress', 'attachment'],
  ]);
  expect(await compressImageForModel(image, 'image/png')).toMatchObject({ changed: false, width: 400, height: 100 });
});
