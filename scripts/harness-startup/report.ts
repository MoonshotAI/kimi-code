export const identity = { productName: 'startup-measurement', version: '0.0.0', platform: 'startup-measurement' };

export function report(loadedAt: number, createdAt: number): void {
  const sessionAt = performance.now();
  const memory = process.memoryUsage();
  process.stdout.write(
    `${JSON.stringify({
      load_ms: loadedAt,
      create_ms: createdAt - loadedAt,
      first_session_ms: sessionAt - createdAt,
      total_ms: sessionAt,
      rss_mb: memory.rss / 1024 / 1024,
      heap_used_mb: memory.heapUsed / 1024 / 1024,
    })}\n`,
  );
}
