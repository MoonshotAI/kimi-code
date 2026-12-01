export function closeDevServer(
  server: { close(): Promise<void> | void },
  write?: (message: string) => void,
): Promise<boolean>;
