export async function closeDevServer(server, write = (message) => process.stderr.write(`${message}\n`)) {
  try {
    await server.close();
    return true;
  } catch (error) {
    write(`[dev] failed to close the renderer dev server: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
