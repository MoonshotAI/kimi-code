/**
 * Bun's runtime accepts `zstd` on `DecompressionStream` and bun-types declares
 * `Bun.CompressionFormat` with it, but lib.dom's `CompressionFormat` does not.
 * A program that loads lib.dom therefore resolves the ambient global to
 * lib.dom's narrower constructor — the desktop main-process program does,
 * through `/// <reference lib="dom" />` in `apps/desktop/src/main/browser` —
 * so the ambient type cannot be trusted here. The constructor is referenced
 * once, against the format Bun actually supports.
 */
const ZstdDecompressionStream = DecompressionStream as unknown as new (
  format: 'zstd',
) => DecompressionStream;

export function zstdDecompressionStream(): DecompressionStream {
  return new ZstdDecompressionStream('zstd');
}
