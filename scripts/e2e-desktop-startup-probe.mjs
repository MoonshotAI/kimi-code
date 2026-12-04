import { appendFileSync } from 'node:fs';

import { app, BaseWindow, screen } from 'electron';

const log = process.env.E2E_ISSUE_110_LOG;
const prefix = '[issue-110-probe] ';
const mainUrl = 'app://renderer/index.html';

function record(event, data) {
  appendFileSync(log, `${JSON.stringify({ event, time: Date.now(), pid: process.pid, ...data })}\n`);
}

function measureRenderer(prefix) {
  const start = performance.now();
  const sampleInterval = 250;
  let frames = 0;
  let previousFrame = start;
  let longestFrameGap = 0;
  let heartbeat = 0;
  let previousHeartbeat = start;
  let longestHeartbeatGap = 0;
  let frameHandle;
  const frame = (now) => {
    frames++;
    longestFrameGap = Math.max(longestFrameGap, now - previousFrame);
    previousFrame = now;
    frameHandle = requestAnimationFrame(frame);
  };
  frameHandle = requestAnimationFrame(frame);
  const timer = setInterval(() => {
    const now = performance.now();
    heartbeat++;
    longestHeartbeatGap = Math.max(longestHeartbeatGap, now - previousHeartbeat);
    previousHeartbeat = now;
    const splash = document.querySelector('[aria-label="Connecting…"]');
    console.debug(prefix + JSON.stringify({
      now, frames, lastFrameAgoMs: Math.round(now - previousFrame), longestFrameGap, heartbeat, longestHeartbeatGap,
      visibility: document.visibilityState, splashClass: splash?.className, focus: document.hasFocus(),
    }));
    if (now - start >= 16_000) {
      clearInterval(timer);
      cancelAnimationFrame(frameHandle);
    }
  }, sampleInterval);
}

async function startProbe(contents) {
  const win = BaseWindow.getAllWindows().find((window) => window.contentView.children.some((view) => view.webContents === contents));
  record('native-window', {
    id: contents.id, bounds: win?.getBounds(), display: screen.getPrimaryDisplay().bounds,
    visible: win?.isVisible(), minimized: win?.isMinimized(), opacity: win?.getOpacity(),
    focused: win?.isFocused(), backgroundThrottling: contents.getBackgroundThrottling(),
  });
  try {
    await contents.executeJavaScript(`(${measureRenderer.toString()})(${JSON.stringify(prefix)})`);
  } catch (error) {
    record('injection-error', { message: String(error) });
  }
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (event) => {
    if (!event.message.startsWith(prefix)) return;
    record('renderer-sample', JSON.parse(event.message.slice(prefix.length)));
  });
  contents.on('dom-ready', () => {
    if (contents.getURL() === mainUrl) void startProbe(contents);
  });
});
