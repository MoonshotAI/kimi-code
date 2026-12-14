import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { ImageCompressEvent, ImageCropEvent } from '#/app/telemetry/events';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import { DEFAULT_INLINE_IMAGE_BYTE_BUDGET } from '@moonshot-ai/core/llm/protocol/kit/media';

import { sniffImageDimensions } from './file-type';
import {
  buildMalformedImageNotice,
  buildUnsupportedImageNotice,
  decodeBase64Prefix,
  isDataUrl,
  isModelAcceptedImageMime,
  normalizeImageMime,
  parseImageDataUrl,
  providerImagePolicy,
  resolveEffectiveImageMime,
  unsupportedImageMimeFromUrl,
} from './image-format-policy';
import { decodeWebp, isAnimatedWebp } from './webp-decode';

export const MAX_IMAGE_EDGE_PX = 2000;

export const IMAGE_BYTE_BUDGET = DEFAULT_INLINE_IMAGE_BYTE_BUDGET;

export const READ_IMAGE_BYTE_BUDGET = 500 * 1024;

const JPEG_MAX_QUALITY = 90;

const JPEG_MIN_QUALITY = 1;

const DOWNSCALE_RATIO = 0.75;

const MIN_DOWNSCALE_EDGE_PX = 256;

const PNG_COLOR_TYPE_RGB = 2;

const PNG_COLOR_TYPE_RGBA = 6;

const MAX_DECODE_PIXELS = 100_000_000;

export const MAX_IMAGE_DECODE_BYTES = 64 * 1024 * 1024;

const RECODABLE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

export function isRecodableImage(bytes: Uint8Array, mimeType: string): boolean {
  const normalizedMime = normalizeImageMime(mimeType);
  if (!RECODABLE_MIME.has(normalizedMime)) return false;
  return normalizedMime !== 'image/webp' || !isAnimatedWebp(bytes);
}

export interface CompressImageOptions {
  readonly maxEdge?: number;
  readonly byteBudget?: number;
  readonly maxDecodeBytes?: number;
  readonly providerType?: string;
  readonly signal?: AbortSignal;
  readonly telemetry?: ITelemetryService;
  readonly telemetrySource?: string;
}

export type ImageTransformKind = 'untouched' | 'lossless' | 'reencoded' | 'downsampled';

type CompressOutcome =
  | 'compressed'
  | 'passthrough_fast'
  | 'passthrough_guard'
  | 'passthrough_unsupported'
  | 'passthrough_unhelpful'
  | 'passthrough_error';

export interface CompressImageResult {
  readonly data: Uint8Array;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly originalWidth: number;
  readonly originalHeight: number;
  readonly changed: boolean;
  readonly kind: ImageTransformKind;
  readonly originalByteLength: number;
  readonly finalByteLength: number;
}

export async function verifyImageDecodable(
  bytes: Uint8Array,
  mimeType: string,
  signal?: AbortSignal,
): Promise<{ readonly width: number; readonly height: number } | null> {
  signal?.throwIfAborted();
  const normalizedMime = normalizeImageMime(mimeType);
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_DECODE_BYTES || !isRecodableImage(bytes, normalizedMime)) {
    return null;
  }
  const dims = sniffImageDimensions(bytes);
  if (dims && dims.width * dims.height > MAX_DECODE_PIXELS) return null;
  try {
    const image = await decodeToJimp(bytes, normalizedMime);
    signal?.throwIfAborted();
    return { width: image.width, height: image.height };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

interface PreparedCompressOptions {
  readonly signal?: AbortSignal;
  readonly startedAt: number;
  readonly maxEdge: number;
  readonly byteBudget: number;
  readonly maxDecodeBytes: number;
  readonly normalizedMime: string;
}

function prepareCompressOptions(mimeType: string, options: CompressImageOptions): PreparedCompressOptions {
  options.signal?.throwIfAborted();
  return {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    startedAt: Date.now(),
    maxEdge: options.maxEdge ?? MAX_IMAGE_EDGE_PX,
    byteBudget: options.byteBudget ?? providerImagePolicy(options.providerType).inlineByteBudget,
    maxDecodeBytes: options.maxDecodeBytes ?? MAX_IMAGE_DECODE_BYTES,
    normalizedMime: normalizeImageMime(mimeType),
  };
}

export async function compressImageForModel(
  bytes: Uint8Array,
  mimeType: string,
  options: CompressImageOptions = {},
): Promise<CompressImageResult> {
  const { signal, startedAt, maxEdge, byteBudget, maxDecodeBytes, normalizedMime } = prepareCompressOptions(
    mimeType,
    options,
  );
  const dims = sniffImageDimensions(bytes);

  const passthrough = (): CompressImageResult => ({
    data: bytes,
    mimeType,
    width: dims?.width ?? 0,
    height: dims?.height ?? 0,
    originalWidth: dims?.width ?? 0,
    originalHeight: dims?.height ?? 0,
    changed: false,
    kind: 'untouched',
    originalByteLength: bytes.length,
    finalByteLength: bytes.length,
  });
  const finish = (
    outcome: CompressOutcome,
    result: CompressImageResult,
    jpegQuality?: number,
  ): CompressImageResult => {
    reportCompressEvent(options.telemetry, options.telemetrySource, {
      outcome,
      startedAt,
      inputMime: normalizedMime,
      exifTransposed: dims?.transposed === true,
      jpegQuality,
      result,
    });
    return result;
  };

  if (bytes.length === 0 || !isRecodableImage(bytes, normalizedMime)) {
    return finish('passthrough_unsupported', passthrough());
  }

  const longestEdge = dims ? Math.max(dims.width, dims.height) : 0;
  const withinBytes = bytes.length <= byteBudget;
  const withinEdge = longestEdge > 0 && longestEdge <= maxEdge;
  if (withinBytes && (withinEdge || longestEdge === 0)) {
    return finish('passthrough_fast', passthrough());
  }

  if (dims && dims.width * dims.height > MAX_DECODE_PIXELS) {
    return finish('passthrough_guard', passthrough());
  }
  if (bytes.length > maxDecodeBytes) return finish('passthrough_guard', passthrough());

  try {
    const image = await decodeToJimp(bytes, normalizedMime);
    signal?.throwIfAborted();
    const preferLossless = normalizedMime !== 'image/jpeg';
    const decodedWidth = image.width;
    const decodedHeight = image.height;

    fitWithinEdge(image, maxEdge);

    const encoded = await encodeWithinBudget(image, {
      preferLossless,
      byteBudget,
      signal,
    });

    const originalPixels = decodedWidth * decodedHeight;
    const finalPixels = encoded.width * encoded.height;
    const shrankBytes = encoded.data.length < bytes.length;
    const shrankPixels = finalPixels < originalPixels;
    if (!shrankBytes && !shrankPixels) return finish('passthrough_unhelpful', passthrough());

    const keptResolution = encoded.width === decodedWidth && encoded.height === decodedHeight;
    const kind: ImageTransformKind = !keptResolution
      ? 'downsampled'
      : encoded.mimeType === 'image/png'
        ? 'lossless'
        : 'reencoded';

    return finish(
      'compressed',
      {
        data: encoded.data,
        mimeType: encoded.mimeType,
        width: encoded.width,
        height: encoded.height,
        originalWidth: decodedWidth,
        originalHeight: decodedHeight,
        changed: true,
        kind,
        originalByteLength: bytes.length,
        finalByteLength: encoded.data.length,
      },
      encoded.jpegQuality,
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    return finish('passthrough_error', passthrough());
  }
}

export interface CompressBase64Result {
  readonly base64: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly originalWidth: number;
  readonly originalHeight: number;
  readonly changed: boolean;
  readonly kind: ImageTransformKind;
  readonly originalByteLength: number;
  readonly finalByteLength: number;
}

export async function compressBase64ForModel(
  base64: string,
  mimeType: string,
  options: CompressImageOptions = {},
): Promise<CompressBase64Result> {
  options.signal?.throwIfAborted();
  const startedAt = Date.now();
  const maxDecodeBytes = options.maxDecodeBytes ?? MAX_IMAGE_DECODE_BYTES;
  const approxBytes = Math.floor((base64.length * 3) / 4);
  if (approxBytes > maxDecodeBytes) {
    const result: CompressBase64Result = {
      base64,
      mimeType,
      width: 0,
      height: 0,
      originalWidth: 0,
      originalHeight: 0,
      changed: false,
      kind: 'untouched',
      originalByteLength: approxBytes,
      finalByteLength: approxBytes,
    };
    reportCompressEvent(options.telemetry, options.telemetrySource, {
      outcome: 'passthrough_guard',
      startedAt,
      inputMime: normalizeImageMime(mimeType),
      exifTransposed: false,
      result,
    });
    return result;
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(base64, 'base64');
  } catch {
    const result: CompressBase64Result = {
      base64,
      mimeType,
      width: 0,
      height: 0,
      originalWidth: 0,
      originalHeight: 0,
      changed: false,
      kind: 'untouched',
      originalByteLength: 0,
      finalByteLength: 0,
    };
    reportCompressEvent(options.telemetry, options.telemetrySource, {
      outcome: 'passthrough_error',
      startedAt,
      inputMime: normalizeImageMime(mimeType),
      exifTransposed: false,
      result,
    });
    return result;
  }
  const result = await compressImageForModel(bytes, mimeType, options);
  if (!result.changed) {
    return {
      base64,
      mimeType,
      width: result.width,
      height: result.height,
      originalWidth: result.originalWidth,
      originalHeight: result.originalHeight,
      changed: false,
      kind: result.kind,
      originalByteLength: result.originalByteLength,
      finalByteLength: result.finalByteLength,
    };
  }
  return {
    base64: Buffer.from(result.data).toString('base64'),
    mimeType: result.mimeType,
    width: result.width,
    height: result.height,
    originalWidth: result.originalWidth,
    originalHeight: result.originalHeight,
    changed: true,
    kind: result.kind,
    originalByteLength: result.originalByteLength,
    finalByteLength: result.finalByteLength,
  };
}

export interface CompressedContentParts {
  readonly parts: ContentPart[];
  readonly captions: readonly string[];
}

export function gateImageFormatParts(
  parts: readonly ContentPart[],
  providerType?: string,
): ContentPart[] {
  const out: ContentPart[] = [];
  for (const part of parts) {
    if (part.type === 'image_url') {
      const parsed = parseImageDataUrl(part.imageUrl.url);
      if (parsed === null) {
        if (isDataUrl(part.imageUrl.url)) {
          out.push({ type: 'text', text: buildMalformedImageNotice(part.imageUrl.url) });
          continue;
        }
        const extMime = unsupportedImageMimeFromUrl(part.imageUrl.url, providerType);
        if (extMime !== null) {
          out.push({
            type: 'text',
            text: buildUnsupportedImageNotice(extMime, part.imageUrl.url, providerType),
          });
          continue;
        }
        out.push(part);
        continue;
      }
      const effectiveMime = resolveEffectiveImageMime(
        parsed.mimeType,
        decodeBase64Prefix(parsed.base64),
      );
      if (!isModelAcceptedImageMime(effectiveMime, providerType)) {
        out.push({
          type: 'text',
          text: buildUnsupportedImageNotice(effectiveMime, undefined, providerType),
        });
        continue;
      }
      const canonicalUrl = `data:${normalizeImageMime(effectiveMime)};base64,${parsed.base64}`;
      if (part.imageUrl.url !== canonicalUrl) {
        out.push({ type: 'image_url', imageUrl: { ...part.imageUrl, url: canonicalUrl } });
        continue;
      }
    }
    out.push(part);
  }
  return out;
}

export async function compressImageContentParts(
  parts: readonly ContentPart[],
  options: CompressImageOptions & {
    readonly annotate?: CompressAnnotateOptions;
    readonly providerType?: string;
    readonly signal?: AbortSignal;
  } = {},
): Promise<CompressedContentParts> {
  const { annotate, ...compressOptions } = options;
  const { providerType, signal } = compressOptions;
  signal?.throwIfAborted();
  const out: ContentPart[] = [];
  const captions: string[] = [];
  for (const part of gateImageFormatParts(parts, providerType)) {
    signal?.throwIfAborted();
    if (part.type === 'image_url') {
      const parsed = parseImageDataUrl(part.imageUrl.url);
      if (parsed !== null) {
        const result = await compressBase64ForModel(parsed.base64, parsed.mimeType, compressOptions);
        signal?.throwIfAborted();
        if (result.changed) {
          if (annotate !== undefined) {
            let originalPath: string | null = null;
            if (annotate.persistOriginal !== undefined) {
              try {
                originalPath = await annotate.persistOriginal(
                  Buffer.from(parsed.base64, 'base64'),
                  parsed.mimeType,
                );
              } catch {
                signal?.throwIfAborted();
                originalPath = null;
              }
            }
            captions.push(buildCompressedImageCaption(result, parsed.mimeType, originalPath));
          }
          out.push({
            type: 'image_url',
            imageUrl: { ...part.imageUrl, url: `data:${result.mimeType};base64,${result.base64}` },
          });
          continue;
        }
      }
    }
    out.push(part);
  }
  return { parts: out, captions };
}

export interface CompressAnnotateOptions {
  readonly persistOriginal?: (bytes: Uint8Array, mimeType: string) => Promise<string | null>;
}

export interface ImageCropRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CropImageOptions extends CompressImageOptions {
  readonly skipResize?: boolean;
}

export interface CropImageSuccess {
  readonly ok: true;
  readonly data: Uint8Array;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly originalWidth: number;
  readonly originalHeight: number;
  readonly region: ImageCropRegion;
  readonly resized: boolean;
  readonly originalByteLength: number;
  readonly finalByteLength: number;
}

export interface CropImageFailure {
  readonly ok: false;
  readonly error: string;
}

export type CropImageOutcome = CropImageSuccess | CropImageFailure;

export async function cropImageForModel(
  bytes: Uint8Array,
  mimeType: string,
  region: ImageCropRegion,
  options: CropImageOptions = {},
): Promise<CropImageOutcome> {
  const { signal, startedAt, maxEdge, byteBudget, maxDecodeBytes, normalizedMime } = prepareCompressOptions(
    mimeType,
    options,
  );

  const fail = (errorKind: CropErrorKind, error: string): CropImageFailure => {
    reportCropEvent(options.telemetry, options.telemetrySource, { startedAt, ok: false, errorKind });
    return { ok: false, error };
  };
  const succeed = (result: CropImageSuccess): CropImageSuccess => {
    reportCropEvent(options.telemetry, options.telemetrySource, { startedAt, ok: true, result });
    return result;
  };

  if (bytes.length === 0) {
    return fail('empty', 'The image is empty.');
  }
  if (!RECODABLE_MIME.has(normalizedMime)) {
    return fail(
      'unsupported_format',
      `Cropping is only supported for PNG, JPEG, and WebP images; got ${mimeType}.`,
    );
  }
  if (normalizedMime === 'image/webp' && isAnimatedWebp(bytes)) {
    return fail('unsupported_format', 'Cropping is not supported for animated WebP images.');
  }
  if (
    ![region.x, region.y, region.width, region.height].every((value) => Number.isFinite(value))
  ) {
    return fail(
      'region_invalid',
      `Region coordinates must be finite numbers; got x=${String(region.x)}, ` +
        `y=${String(region.y)}, width=${String(region.width)}, height=${String(region.height)}.`,
    );
  }
  const dims = sniffImageDimensions(bytes);
  if (dims && dims.width * dims.height > MAX_DECODE_PIXELS) {
    return fail(
      'too_large',
      `The image (${String(dims.width)}x${String(dims.height)} pixels) is too large to decode for cropping.`,
    );
  }
  if (bytes.length > maxDecodeBytes) {
    return fail('too_large', 'The image is too large to decode for cropping.');
  }

  try {
    const image = await decodeToJimp(bytes, normalizedMime);
    signal?.throwIfAborted();
    const originalWidth = image.width;
    const originalHeight = image.height;

    const x = Math.floor(region.x);
    const y = Math.floor(region.y);
    if (x < 0 || y < 0 || x >= originalWidth || y >= originalHeight || region.width < 1 || region.height < 1) {
      return fail(
        'out_of_bounds',
        `Region (x=${String(region.x)}, y=${String(region.y)}, width=${String(region.width)}, ` +
          `height=${String(region.height)}) lies outside the ${String(originalWidth)}x${String(originalHeight)} image.`,
      );
    }
    const w = Math.min(Math.floor(region.width), originalWidth - x);
    const h = Math.min(Math.floor(region.height), originalHeight - y);
    const applied: ImageCropRegion = { x, y, width: w, height: h };
    image.crop({ x, y, w, h });
    const preferLossless = normalizedMime !== 'image/jpeg';

    if (options.skipResize === true) {
      const buffer = preferLossless
        ? await image.getBuffer('image/png', { deflateLevel: 9 })
        : await image.getBuffer('image/jpeg', { quality: 90 });
      if (buffer.length > byteBudget) {
        return fail(
          'budget',
          `The cropped region encodes to ${String(buffer.length)} bytes ` +
            `(${formatByteSize(buffer.length)}), over the ${String(byteBudget)}-byte ` +
            `(${formatByteSize(byteBudget)}) per-image limit. ` +
            'Choose a smaller region, or allow downscaling.',
        );
      }
      return succeed({
        ok: true,
        data: new Uint8Array(buffer),
        mimeType: preferLossless ? 'image/png' : 'image/jpeg',
        width: image.width,
        height: image.height,
        originalWidth,
        originalHeight,
        region: applied,
        resized: false,
        originalByteLength: bytes.length,
        finalByteLength: buffer.length,
      });
    }

    fitWithinEdge(image, maxEdge);
    const encoded = await encodeWithinBudget(image, {
      preferLossless,
      byteBudget,
      signal,
    });
    return succeed({
      ok: true,
      data: new Uint8Array(encoded.data),
      mimeType: encoded.mimeType,
      width: encoded.width,
      height: encoded.height,
      originalWidth,
      originalHeight,
      region: applied,
      resized: encoded.width !== w || encoded.height !== h,
      originalByteLength: bytes.length,
      finalByteLength: encoded.data.length,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return fail(
      'decode_failed',
      `Failed to decode the image for cropping: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export interface ImageVariantDescription {
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly mimeType: string;
}

export interface ImageCompressionCaptionInput {
  readonly original: ImageVariantDescription;
  readonly final: ImageVariantDescription;
  readonly originalPath?: string | null;
}

const IMAGE_COMPRESSION_CAPTION_LEAD = 'Image compressed to fit model limits:';

export const IMAGE_COMPRESSION_CAPTION_OPENING = `<system>${IMAGE_COMPRESSION_CAPTION_LEAD}`;

export function buildImageCompressionCaption(input: ImageCompressionCaptionInput): string {
  const sentences = [
    `${IMAGE_COMPRESSION_CAPTION_LEAD} original ${describeImageVariant(input.original)} -> ` +
      `sent ${describeImageVariant(input.final)}.`,
    'Fine detail may be lost.',
  ];
  if (typeof input.originalPath === 'string' && input.originalPath.length > 0) {
    sentences.push(`The uncompressed original is saved at "${input.originalPath}".`);
  } else {
    sentences.push('The uncompressed original was not preserved.');
  }
  return `<system>${sentences.join(' ')}</system>`;
}

export type CompressedImageSizes = Pick<
  CompressImageResult,
  'width' | 'height' | 'originalWidth' | 'originalHeight' | 'originalByteLength' | 'finalByteLength' | 'mimeType'
>;

export function buildCompressedImageCaption(
  result: CompressedImageSizes,
  originalMimeType: string,
  originalPath: string | null,
): string {
  return buildImageCompressionCaption({
    original: {
      width: result.originalWidth,
      height: result.originalHeight,
      byteLength: result.originalByteLength,
      mimeType: originalMimeType,
    },
    final: {
      width: result.width,
      height: result.height,
      byteLength: result.finalByteLength,
      mimeType: result.mimeType,
    },
    originalPath,
  });
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CAPTION_PATTERN = new RegExp(String.raw`<system>(${escapeRegExp(IMAGE_COMPRESSION_CAPTION_LEAD)}[\s\S]*?)</system>`, 'g');

export interface ImageCompressionCaptionExtraction {
  readonly captions: readonly string[];
  readonly text: string;
}

export function extractImageCompressionCaptions(text: string): ImageCompressionCaptionExtraction {
  if (!text.includes(IMAGE_COMPRESSION_CAPTION_OPENING)) return { captions: [], text };
  const captions: string[] = [];
  const remainder = text.replace(CAPTION_PATTERN, (_match, body: string) => {
    captions.push(body);
    return '';
  });
  return { captions, text: remainder };
}

function describeImageVariant(variant: ImageVariantDescription): string {
  const size = `${variant.mimeType} (${formatByteSize(variant.byteLength)})`;
  if (variant.width > 0 && variant.height > 0) {
    return `${String(variant.width)}x${String(variant.height)} ${size}`;
  }
  return size;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type JimpImage = Awaited<ReturnType<(typeof import('jimp'))['Jimp']['fromBuffer']>>;

interface EncodedImage {
  readonly data: Buffer;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly jpegQuality?: number;
}

interface EncodeOptions {
  readonly preferLossless: boolean;
  readonly byteBudget: number;
  readonly signal?: AbortSignal;
}

async function decodeToJimp(bytes: Uint8Array, normalizedMime: string): Promise<JimpImage> {
  const { Jimp } = await import('jimp');
  if (normalizedMime === 'image/webp') {
    const decoded = await decodeWebp(bytes);
    return Jimp.fromBitmap({
      data: Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength),
      width: decoded.width,
      height: decoded.height,
    });
  }
  return Jimp.fromBuffer(Buffer.from(bytes));
}

async function encodeWithinBudget(image: JimpImage, opts: EncodeOptions): Promise<EncodedImage> {
  const { preferLossless, byteBudget, signal } = opts;
  let smallest: EncodedImage | null = null;

  const consider = (candidate: EncodedImage): EncodedImage | null => {
    if (smallest === null || candidate.data.length < smallest.data.length) {
      smallest = candidate;
    }
    return candidate.data.length <= byteBudget ? candidate : null;
  };

  if (preferLossless) {
    signal?.throwIfAborted();
    const png = consider({
      data: await image.getBuffer('image/png', {
        deflateLevel: 9,
        colorType: image.hasAlpha() ? PNG_COLOR_TYPE_RGBA : PNG_COLOR_TYPE_RGB,
      }),
      mimeType: 'image/png',
      width: image.width,
      height: image.height,
    });
    if (png !== null) return png;
  }

  signal?.throwIfAborted();
  const opaque = image.hasAlpha() ? flattenOntoWhite(image) : image;
  for (const edge of downscaleEdges(Math.max(opaque.width, opaque.height))) {
    signal?.throwIfAborted();
    const jpeg = await searchJpegQuality(scaledToEdge(opaque, edge), consider, signal);
    if (jpeg !== null) return jpeg;
  }

  return smallest!;
}

async function searchJpegQuality(
  image: JimpImage,
  consider: (candidate: EncodedImage) => EncodedImage | null,
  signal?: AbortSignal,
): Promise<EncodedImage | null> {
  const encodeAt = async (quality: number): Promise<EncodedImage | null> => {
    signal?.throwIfAborted();
    return consider({
      data: await image.getBuffer('image/jpeg', { quality }),
      mimeType: 'image/jpeg',
      width: image.width,
      height: image.height,
      jpegQuality: quality,
    });
  };

  const top = await encodeAt(JPEG_MAX_QUALITY);
  if (top !== null) return top;
  let best: EncodedImage | null = null;
  let low = JPEG_MIN_QUALITY;
  let high = JPEG_MAX_QUALITY - 1;
  while (low <= high) {
    const quality = Math.floor((low + high) / 2);
    const fitted = await encodeAt(quality);
    if (fitted === null) {
      high = quality - 1;
    } else {
      best = fitted;
      low = quality + 1;
    }
  }
  return best;
}

function flattenOntoWhite(image: JimpImage): JimpImage {
  const flattened = image.clone();
  const data = flattened.bitmap.data;
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3]! / 255;
    for (let channel = offset; channel < offset + 3; channel++) {
      data[channel] = Math.round(data[channel]! * alpha + 255 * (1 - alpha));
    }
    data[offset + 3] = 255;
  }
  return flattened;
}

function downscaleEdges(longest: number): number[] {
  const edges = [longest];
  let edge = longest;
  while (edge > MIN_DOWNSCALE_EDGE_PX) {
    edge = Math.max(MIN_DOWNSCALE_EDGE_PX, Math.floor(edge * DOWNSCALE_RATIO));
    edges.push(edge);
  }
  return edges;
}

function scaledToEdge(image: JimpImage, edge: number): JimpImage {
  if (Math.max(image.width, image.height) <= edge) return image;
  const scaled = image.clone();
  fitWithinEdge(scaled, edge);
  return scaled;
}

function fitWithinEdge(image: JimpImage, edge: number): boolean {
  const longest = Math.max(image.width, image.height);
  if (longest <= edge) return false;
  const factor = edge / longest;
  image.resize({
    w: Math.max(1, Math.round(image.width * factor)),
    h: Math.max(1, Math.round(image.height * factor)),
  });
  return true;
}

type CropErrorKind =
  | 'empty'
  | 'unsupported_format'
  | 'region_invalid'
  | 'too_large'
  | 'out_of_bounds'
  | 'budget'
  | 'decode_failed';

interface CompressEventResult {
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly originalWidth: number;
  readonly originalHeight: number;
  readonly originalByteLength: number;
  readonly finalByteLength: number;
}

function reportCompressEvent(
  telemetry: ITelemetryService | undefined,
  source: string | undefined,
  input: {
    readonly outcome: CompressOutcome;
    readonly startedAt: number;
    readonly inputMime: string;
    readonly exifTransposed: boolean;
    readonly jpegQuality?: number;
    readonly result: CompressEventResult;
  },
): void {
  if (telemetry === undefined || source === undefined) return;
  try {
    const event: ImageCompressEvent = {
      source,
      outcome: input.outcome,
      input_mime: input.inputMime,
      output_mime: normalizeImageMime(input.result.mimeType),
      original_bytes: input.result.originalByteLength,
      final_bytes: input.result.finalByteLength,
      original_width: input.result.originalWidth,
      original_height: input.result.originalHeight,
      final_width: input.result.width,
      final_height: input.result.height,
      exif_transposed: input.exifTransposed,
      jpeg_quality: input.jpegQuality,
      duration_ms: Date.now() - input.startedAt,
    };
    telemetry.track2('image_compress', event);
  } catch {
  }
}

function reportCropEvent(
  telemetry: ITelemetryService | undefined,
  source: string | undefined,
  input: {
    readonly startedAt: number;
    readonly ok: boolean;
    readonly errorKind?: CropErrorKind;
    readonly result?: CropImageSuccess;
  },
): void {
  if (telemetry === undefined || source === undefined) return;
  try {
    const { result } = input;
    const originalPixels =
      result === undefined ? 0 : result.originalWidth * result.originalHeight;
    const event: ImageCropEvent = {
      source,
      ok: input.ok,
      error_kind: input.errorKind,
      resized: result?.resized,
      original_width: result?.originalWidth,
      original_height: result?.originalHeight,
      region_area_ratio:
        result === undefined || originalPixels === 0
          ? undefined
          : (result.region.width * result.region.height) / originalPixels,
      final_bytes: result?.finalByteLength,
      duration_ms: Date.now() - input.startedAt,
    };
    telemetry.track2('image_crop', event);
  } catch {
  }
}
