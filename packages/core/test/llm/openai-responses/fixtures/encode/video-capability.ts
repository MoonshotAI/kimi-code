import { TEST_MODEL, testModule } from '../../../harness';
import type { OpenAIResponsesEncodeFixture } from '../types';

const INLINE_VIDEO_CASES = [
  { url: 'data:video/mp4;base64,AQID', ext: 'mp4' },
  { url: 'data:video/x-ms-wmv;base64,AQID', ext: 'wmv' },
  { url: 'data:video/mp4;codecs=avc1;base64,AQID', ext: 'mp4' },
  { url: 'DATA:Video/MP4;codecs=avc1;base64,AQID', ext: 'mp4' },
  { url: 'data:video/x-m4v;base64,AQID', ext: 'm4v' },
  { url: 'data:video/ogg;base64,AQID', ext: 'ogv' },
  { url: 'data:video/3gpp2;base64,AQID', ext: '3g2' },
  { url: 'data:video/mp2t;base64,AQID', ext: 'ts' },
] as const;

const videoMessages = [
  {
    role: 'user' as const,
    content: [
      ...INLINE_VIDEO_CASES.map(({ url }) => ({
        type: 'video_url' as const,
        videoUrl: { url },
      })),
      { type: 'video_url' as const, videoUrl: { url: 'ms://file-1', id: 'file-1' } },
    ],
  },
];

export const videoInlineFixture = {
  name: 'video-capability-inline',
  module: testModule({ messages: videoMessages }),
  expected: {
    params: {
      model: 'test-model',
      input: [
        {
          type: 'message',
          role: 'user',
          content: [
            ...INLINE_VIDEO_CASES.map(({ url, ext }) => ({
              type: 'input_file',
              file_data: url,
              filename: `inline.${ext}`,
            })),
            { type: 'input_file', file_url: 'ms://file-1' },
          ],
        },
      ],
      store: false,
    },
  },
} satisfies OpenAIResponsesEncodeFixture;

export const videoOmittedFixture = {
  name: 'video-capability-omitted',
  module: testModule({
    model: {
      ...TEST_MODEL,
      spec: {
        ...TEST_MODEL.spec,
        capability: { ...TEST_MODEL.spec.capability, video_in: false },
      },
    },
    messages: videoMessages,
  }),
  expected: {
    params: {
      model: 'test-model',
      input: [
        {
          type: 'message',
          role: 'user',
          content: Array.from({ length: INLINE_VIDEO_CASES.length + 1 }, () => ({
            type: 'input_text',
            text: '(video omitted: not supported by this provider)',
          })),
        },
      ],
      store: false,
    },
  },
} satisfies OpenAIResponsesEncodeFixture;
