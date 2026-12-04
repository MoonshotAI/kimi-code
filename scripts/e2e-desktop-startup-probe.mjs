import { appendFileSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';

import { app, BaseWindow, screen } from 'electron';

const log = process.env.E2E_ISSUE_110_LOG;
const prefix = '[issue-110-probe] ';
const mainUrl = 'app://renderer/index.html';
const relocateFile = `${log}.${process.pid}.relocate`;
const recoveredFile = `${log}.${process.pid}.recovered`;
const relocateEarly = process.env.E2E_ISSUE_110_RELOCATE_EARLY === '1';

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
    if (now - start >= 25_000) {
      clearInterval(timer);
      cancelAnimationFrame(frameHandle);
    }
  }, sampleInterval);
}

async function startProbe(contents) {
  const win = BaseWindow.getAllWindows().find((window) => window.contentView.children.some((view) => view.webContents === contents));
  let currentFrames = 0;
  let framesAtMove;
  let moved = false;
  record('native-window', {
    id: contents.id, bounds: win?.getBounds(), display: screen.getPrimaryDisplay().bounds,
    visible: win?.isVisible(), minimized: win?.isMinimized(), opacity: win?.getOpacity(),
    focused: win?.isFocused(), backgroundThrottling: contents.getBackgroundThrottling(),
  });
  const relocate = (trigger) => {
    if (moved || win === undefined || win.isDestroyed()) return;
    moved = true;
    watcher.close();
    framesAtMove = currentFrames;
    const before = win.getBounds();
    const { x, y } = screen.getPrimaryDisplay().bounds;
    win.setPosition(x, y);
    record('window-relocated', { before, after: win.getBounds(), frames: currentFrames, trigger });
  };
  const watcher = watch(dirname(log), { persistent: false }, (_event, name) => {
    if (name === basename(relocateFile)) relocate('click-failed');
  });
  contents.on('console-message', (event) => {
    if (!event.message.startsWith(prefix)) return;
    const sample = JSON.parse(event.message.slice(prefix.length));
    record('renderer-sample', sample);
    currentFrames = sample.frames;
    if (framesAtMove !== undefined && currentFrames >= framesAtMove + 2) {
      record('frames-recovered', { framesAtMove, frames: currentFrames });
      writeFileSync(recoveredFile, '');
      framesAtMove = undefined;
    }
    if (relocateEarly && sample.frames === 0 && sample.heartbeat >= 6) relocate('no-initial-frame');
  });
  contents.once('destroyed', () => watcher.close());
  try {
    await contents.executeJavaScript(`(${measureRenderer.toString()})(${JSON.stringify(prefix)})`);
  } catch (error) {
    record('injection-error', { message: String(error) });
  }
}

app.on('web-contents-created', (_event, contents) => {
  let started = false;
  contents.on('dom-ready', () => {
    if (started || contents.getURL().split('?')[0] !== mainUrl) return;
    started = true;
    void startProbe(contents);
  });
});
