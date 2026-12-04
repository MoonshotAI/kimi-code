import { appendFileSync, existsSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';

import { app, BaseWindow, contentTracing, screen } from 'electron';

const log = process.env.E2E_ISSUE_110_LOG;
const prefix = '[issue-110-probe] ';
const mainUrl = 'app://renderer/index.html';
const relocateFile = `${log}.${process.pid}.relocate`;
const recoveredFile = `${log}.${process.pid}.recovered`;
const relocateEarly = process.env.E2E_ISSUE_110_RELOCATE_EARLY === '1';
const control = process.env.E2E_ISSUE_110_CONTROL ?? 'original';
const traceFlag = `${log}.viz-tracing`;
let tracing;

if (control === 'no-frame-limit') app.commandLine.appendSwitch('disable-frame-rate-limit');
if (control === 'no-gpu') app.commandLine.appendSwitch('disable-gpu');
if (control !== 'original' && !existsSync(traceFlag)) {
  writeFileSync(traceFlag, '');
  tracing = recordCompositor();
}

app.on('gpu-info-update', () => record('gpu-info-update', { status: app.getGPUFeatureStatus() }));
app.on('child-process-gone', (_event, details) => record('child-process-gone', { details }));

function record(event, data) {
  appendFileSync(log, `${JSON.stringify({ event, time: Date.now(), pid: process.pid, ...data })}\n`);
}

async function recordCompositor() {
  try {
    await app.whenReady();
    await contentTracing.startRecording({ categoryFilter: 'cc,gpu,viz,benchmark,devtools.timeline,disabled-by-default-cc.debug,disabled-by-default-gpu.service', traceOptions: 'record-until-full' });
    record('compositor-trace-start', { control });
    return true;
  } catch (error) {
    record('compositor-trace-error', { error: String(error) });
    return false;
  }
}

async function stopCompositorTrace(recording) {
  if (!(await recording)) return;
  try {
    await contentTracing.stopRecording(`${log}.${process.pid}.viz.json`);
    record('compositor-trace-stop', { control });
  } catch (error) {
    record('compositor-trace-error', { error: String(error) });
  }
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
    focused: win?.isFocused(), backgroundThrottling: contents.getBackgroundThrottling(), control,
    disableGpu: app.commandLine.hasSwitch('disable-gpu'),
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
    if (tracing !== undefined && (sample.frames >= 2 || sample.heartbeat >= 42)) {
      void stopCompositorTrace(tracing);
      tracing = undefined;
    }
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
