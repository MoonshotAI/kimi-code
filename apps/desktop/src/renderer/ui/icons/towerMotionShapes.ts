export interface TowerMotionSpec {
  act?: true;
  loop?: true;
  whileRunning?: true;
  parts?: string;
  draw?: string;
}

export const TOWER_MOTION: Readonly<Record<string, TowerMotionSpec>> = {
  'tower-project': {
    act: true,
    parts:
      '<path d="M2.2 6.2H13M3.2 6.2L4.21 10.93A1.1 1.1 0 0 0 5.29 11.8L9.91 11.8A1.1 1.1 0 0 0 10.99 10.93L12 6.2M7.6 6.2V3M6 11.8L5.63 19.62A0.6 0.6 0 0 0 6.23 20.25L8.97 20.25A0.6 0.6 0 0 0 9.57 19.62L9.2 11.8"/><path class="tmi-t tmi-a" style="--L:5.01px;--G:7.01px" d="M16.2 8.2H21.2"/><path class="tmi-t tmi-b" style="--L:3.62px;--G:5.62px" d="M15 13.2H18.6"/><path class="tmi-t tmi-c" style="--L:6.82px;--G:8.82px" d="M14.4 18.2H21.2"/>',
  },
  'tower-project-selected': {
    act: true,
    parts:
      '<path d="M2.2 5.3H13a0.9 0.9 0 0 1 0 1.8H2.2a0.9 0.9 0 0 1 0-1.8ZM2.3 6.21A0.01 0.01 0 0 1 2.31 6.2L12.89 6.2A0.01 0.01 0 0 1 12.9 6.21L11.74 11.23A1.9 1.9 0 0 1 9.89 12.7L5.31 12.7A1.9 1.9 0 0 1 3.46 11.23ZM6.7 3a.9.9 0 0 1 1.8 0V6.2H6.7ZM4.54 7.85A0.35 0.35 0 0 0 4.19 8.27L4.73 10.77A0.35 0.35 0 0 0 5.07 11.05L10.13 11.05A0.35 0.35 0 0 0 10.47 10.77L11.01 8.27A0.35 0.35 0 0 0 10.66 7.85ZM5.1 11.81A0.01 0.01 0 0 1 5.11 11.8L10.09 11.8A0.01 0.01 0 0 1 10.1 11.81L10.43 19.59A1.5 1.5 0 0 1 8.93 21.15L6.27 21.15A1.5 1.5 0 0 1 4.77 19.59Z" fill="currentColor" stroke="none"/><path class="tmi-t tmi-a" style="--L:5.01px;--G:7.01px" d="M16.2 8.2H21.2"/><path class="tmi-t tmi-b" style="--L:3.62px;--G:5.62px" d="M15 13.2H18.6"/><path class="tmi-t tmi-c" style="--L:6.82px;--G:8.82px" d="M14.4 18.2H21.2"/>',
  },
  'tower-new-project': {
    act: true,
    parts:
      '<path d="M2.2 6.2H13M3.2 6.2L4.21 10.93A1.1 1.1 0 0 0 5.29 11.8L9.91 11.8A1.1 1.1 0 0 0 10.99 10.93L12 6.2M7.6 6.2V3M6 11.8L5.63 19.62A0.6 0.6 0 0 0 6.23 20.25L8.97 20.25A0.6 0.6 0 0 0 9.57 19.62L9.2 11.8"/><path class="tmi-plus" d="M17.6 10.8V17.2M14.4 14H20.8"/>',
  },
  'tower-start-thread': {
    act: true,
    parts:
      '<g class="tmi-pl"><path d="M2.49 9.81L7.01 13.94L18.75 8.72A1.94 1.94 0 0 0 17.18 5.17L13.91 6.63L7.03 4.45L9.91 8.41L6.18 10.07L4.26 9.03Z"/></g><path class="tmi-rw" d="M3.1 20.4H20.9"/>',
    draw:
      '<path class="tmi-takein" d="M2.49 9.81L7.01 13.94L18.75 8.72A1.94 1.94 0 0 0 17.18 5.17L13.91 6.63L7.03 4.45L9.91 8.41L6.18 10.07L4.26 9.03Z"/><path class="tmi-d" style="--L:2.82px;--dl:0ms;--du:160ms" d="M3.1 20.4H5.9"/><path class="tmi-d" style="--L:2.81px;--dl:70ms;--du:160ms" d="M10.6 20.4H13.4"/><path class="tmi-d" style="--L:2.81px;--dl:140ms;--du:160ms" d="M18.1 20.4H20.9"/>',
  },
  'tower-stop-thread': {
    act: true,
    parts:
      '<path class="tmi-sq" d="M8.8 4H15.2a1.6 1.6 0 0 1 1.6 1.6V12a1.6 1.6 0 0 1-1.6 1.6H8.8A1.6 1.6 0 0 1 7.2 12V5.6A1.6 1.6 0 0 1 8.8 4Z"/><path class="tmi-rw" d="M3.1 20.4H20.9"/>',
    draw:
      '<path class="tmi-d" style="--L:2.82px;--dl:0ms;--du:160ms" d="M3.1 20.4H5.9"/><path class="tmi-d" style="--L:2.81px;--dl:70ms;--du:160ms" d="M10.6 20.4H13.4"/><path class="tmi-d" style="--L:2.81px;--dl:140ms;--du:160ms" d="M18.1 20.4H20.9"/><path class="tmi-d" style="--L:35.67px;--dl:120ms;--du:400ms" d="M8.8 4H15.2a1.6 1.6 0 0 1 1.6 1.6V12a1.6 1.6 0 0 1-1.6 1.6H8.8A1.6 1.6 0 0 1 7.2 12V5.6A1.6 1.6 0 0 1 8.8 4Z"/>',
  },
  'tower-continue-thread': {
    act: true,
    parts:
      '<path class="tmi-tri" d="M8 4.7V13.7a1.2 1.2 0 0 0 1.8 1L17.4 10.2a1.2 1.2 0 0 0 0-2L9.8 3.7A1.2 1.2 0 0 0 8 4.7Z"/><path class="tmi-rw" d="M3.1 20.4H20.9"/>',
  },
  'tower-continue-in-worktree': {
    act: true,
    parts:
      '<path d="M8.4 3.2 4.1 20.8M15.6 3.2 17 9M9.75 16.6V20.8"/><path class="tmi-cl" d="M12 3.8V12.4"/><path class="tmi-tri" d="M14.4 13.9V20.1a.8.8 0 0 0 1.2.7L20.5 17.7a.8.8 0 0 0 0-1.4L15.6 13.2a.8.8 0 0 0-1.2.7Z"/>',
  },
  'tower-retry-thread': {
    act: true,
    parts:
      '<path class="tmi-ar" d="M16.9 5.2A6.2 6.2 0 1 0 18.2 9.4M17.6 2.6V5.9H14.3"/><path d="M3.1 20.4H5.9M10.6 20.4H13.4M18.1 20.4H20.9"/>',
  },
  'tower-mark-done': {
    act: true,
    parts:
      '<path class="tmi-t tmi-a" style="--L:18.12px;--G:20.12px" d="M5.6 9.4 10 13.8 18.4 5.4"/><path d="M3.1 20.4H5.9M10.6 20.4H13.4M18.1 20.4H20.9"/>',
  },
  'tower-reopen-thread': {
    act: true,
    parts:
      '<path class="tmi-t tmi-a" style="--L:33.36px;--G:35.36px" d="M9.4 14.6H15.2a3.9 3.9 0 0 0 0-7.8H5L8.6 3.2M9.4 14.6H15.2a3.9 3.9 0 0 0 0-7.8H5L8.6 10.4"/><path d="M3.1 20.4H5.9M10.6 20.4H13.4M18.1 20.4H20.9"/>',
  },
  'tower-send-now': {
    act: true,
    parts:
      '<path class="tmi-t tmi-a" style="--L:22.72px;--G:24.72px" d="M3.1 6.6H20.5L16.7 2.9M3.1 6.6H20.5L16.7 10.3"/><path d="M5.3 13.8H18.7a2.2 2.2 0 0 1 2.2 2.2V18.4a2.2 2.2 0 0 1-2.2 2.2H5.3a2.2 2.2 0 0 1-2.2-2.2V16A2.2 2.2 0 0 1 5.3 13.8ZM8.8 13.8V20.6"/>',
  },
  'tower-ask-coordinator': {
    act: true,
    parts:
      '<path d="M18 5.9A8.8 8.8 0 1 0 5.3 17.6L3.8 20.8 8.4 20A8.8 8.8 0 0 0 20.6 9.8"/><path class="tmi-hd" d="M12 11.9 18 5.9"/>',
  },
  'tower-add-role': {
    act: true,
    parts:
      '<path d="M12 20.9H8a3 3 0 0 1-3-3V9.3a3 3 0 0 1 3-3H16a3 3 0 0 1 3 3V11M9.8 6.3V4.6a1.5 1.5 0 0 1 1.5-1.5h1.4a1.5 1.5 0 0 1 1.5 1.5V6.3M9.4 12.4a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0Z"/><path class="tmi-plus" d="M18 14.8V20.8M15 17.8H21"/>',
    draw:
      '<path class="tmi-d" style="--L:36.45px;--dl:0ms;--du:380ms" d="M12 20.9H8a3 3 0 0 1-3-3V9.3a3 3 0 0 1 3-3H16a3 3 0 0 1 3 3V11"/><path class="tmi-d" style="--L:9.53px;--dl:150ms;--du:220ms" d="M9.8 6.3V4.6a1.5 1.5 0 0 1 1.5-1.5h1.4a1.5 1.5 0 0 1 1.5 1.5V6.3"/><path class="tmi-d" style="--L:13.85px;--dl:220ms;--du:240ms" d="M9.4 12.4a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0Z"/><path class="tmi-pop" style="transform-origin:18px 17.8px;--dl:340ms;--du:280ms" d="M18 14.8V20.8M15 17.8H21"/>',
  },
  'tower-add-file': {
    act: true,
    parts:
      '<path d="M11 20.9H6.8a3 3 0 0 1-3-3V6.1a3 3 0 0 1 3-3H11.8L17.4 8.7V10.8M11.8 3.1V7.2a1.5 1.5 0 0 0 1.5 1.5H17.4"/><path class="tmi-plus" d="M17.4 14.1V20.9M14 17.5H20.8"/>',
  },
  'tower-remove-file': {
    act: true,
    parts:
      '<path d="M11 20.9H6.8a3 3 0 0 1-3-3V6.1a3 3 0 0 1 3-3H11.8L17.4 8.7V10.8M11.8 3.1V7.2a1.5 1.5 0 0 0 1.5 1.5H17.4"/><path class="tmi-mi" d="M17.4 17.5H14M17.4 17.5H20.8"/>',
  },
  'tower-add-note': {
    act: true,
    parts:
      '<path d="M20.9 10.8V6.2a3 3 0 0 0-3-3H8.2a3 3 0 0 0-3 3V17.8a3 3 0 0 0 3 3H11.4M3.1 7.8H7.3M3.1 12H7.3M3.1 16.2H7.3"/><path class="tmi-t tmi-a" style="--L:5.01px;--G:7.01px" d="M11.6 8.6h5"/><path class="tmi-plus" d="M17.6 14.4V20.8M14.4 17.6H20.8"/>',
  },
  'tower-locate-folder': {
    act: true,
    parts:
      '<path d="M9.6 19.4H6.1a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3H8.4a2 2 0 0 1 1.5.7L11.7 6.8H17.9a3 3 0 0 1 3 3V10"/><path class="tmi-gl" d="M12.6 15.6a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0-6.8 0ZM18.5 18.1 20.9 20.5"/>',
  },
  'tower-free-up-space': {
    act: true,
    parts:
      '<path d="M6.1 13.2H17.9a3 3 0 0 1 3 3V17.6a3 3 0 0 1-3 3H6.1a3 3 0 0 1-3-3V16.2a3 3 0 0 1 3-3ZM16.8 16.9H16.9"/><path class="tmi-t tmi-a" style="--L:10.74px;--G:12.74px" d="M12 9.4V3.2L8.8 6.4M12 9.4V3.2L15.2 6.4"/>',
  },
  'tower-remove-worktree': {
    act: true,
    parts:
      '<path d="M8.4 3.2 4.1 20.8M15.6 3.2 19.9 20.8"/><path class="tmi-t tmi-a" style="--L:7.37px;--G:9.37px" d="M9.4 9.8 14.6 15M14.6 9.8 9.4 15"/>',
  },
  'tower-review-script': {
    act: true,
    parts:
      '<path d="M9.8 20.8H7.4a3 3 0 0 1-3-3V6.2a3 3 0 0 1 3-3H15a3 3 0 0 1 3 3V9.4"/><path class="tmi-pr" d="M8.4 7.6 11 10 8.4 12.4"/><path class="tmi-gl" d="M12.6 15.8a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0-6.8 0ZM18.5 18.3 20.9 20.7"/>',
  },
  'tower-memory': {
    act: true,
    parts:
      '<path d="M8.2 3.2H17.9a3 3 0 0 1 3 3V17.8a3 3 0 0 1-3 3H8.2a3 3 0 0 1-3-3V6.2a3 3 0 0 1 3-3ZM3.1 7.8H7.3M3.1 12H7.3M3.1 16.2H7.3"/><path class="tmi-t tmi-a" style="--L:5.01px;--G:7.01px" d="M11.6 8.6h5"/><path class="tmi-t tmi-b" style="--L:2.82px;--G:4.82px" d="M11.6 12.8h2.8"/>',
  },
  'tower-worktree': {
    act: true,
    parts:
      '<path d="M8.4 3.2 4.1 20.8M15.6 3.2 19.9 20.8M9.75 16.6V20.8M14.25 16.6V20.8"/><path class="tmi-cl" d="M12 3.8V12.4"/>',
  },
  thread: {
    act: true,
    parts:
      '<path class="tmi-t tmi-a" style="--L:28.41px;--G:7px" d="M3.1 17.6a2.6 2.6 0 0 1 5.2 0C15 17.6 9.4 6.4 16.2 6.4H20.9M3.1 17.6a2.6 2.6 0 0 0 5.2 0C15 17.6 9.4 6.4 16.2 6.4H20.9"/>',
  },
  'tower-waiting-its-turn': {
    loop: true,
    parts:
      '<path class="tmi-hold" d="M8.9 5.4H15.1a5.8 6.6 0 0 1 0 13.2H8.9a5.8 6.6 0 0 1 0-13.2Z"/><path d="M12 8.8V12.2L14.6 13.9"/>',
  },
  'tower-new-worktree': {
    loop: true,
    parts:
      '<path d="M8.4 3.2 4.1 20.8M15.6 3.2 17.4 10.6M10.2 16.6V20.8"/><path class="tmi-c1" d="M12 3.8V6"/><path class="tmi-c2" d="M12 10V12.4"/><path class="tmi-plus" d="M17.6 14.4V20.8M14.4 17.6H20.8"/>',
  },
  'tower-setting-up': {
    loop: true,
    parts:
      '<path d="M10.4 4.6A1.4 1.4 0 0 1 11.7 3.6H12.3A1.4 1.4 0 0 1 13.6 4.6L18.6 20.4M10.4 4.6 5.4 20.4M3.1 20.4H20.9"/><path class="tmi-r1" stroke="none" fill="currentColor" d="M8.42 13.7H15.58L16.15 15.5H7.85Z"/><path class="tmi-r2" stroke="none" fill="currentColor" d="M10.07 8.5H13.93L14.5 10.3H9.5Z"/>',
  },
  'tower-queued-message': {
    loop: true,
    parts:
      '<path d="M5.3 13H18.7a2.2 2.2 0 0 1 2.2 2.2V18.2a2.2 2.2 0 0 1-2.2 2.2H5.3a2.2 2.2 0 0 1-2.2-2.2V15.2A2.2 2.2 0 0 1 5.3 13ZM8.8 13V20.4"/><path class="tmi-q1" d="M5.4 8.6H18.6"/><path class="tmi-q2" d="M12 4.2H5.4M12 4.2H18.6"/><path class="tmi-q3" d="M7.6 4.2H16.4"/>',
  },
  'tower-waiting-for-network': {
    loop: true,
    parts:
      '<path d="M10.4 19.4H10.5"/><path class="tmi-w1" d="M6.7 15.2a5.6 5.6 0 0 1 7.5 0"/><path class="tmi-w2" d="M3.1 11.2a11 11 0 0 1 9.4-2.7"/><path d="M15.4 3.6 20.9 9.1M20.9 3.6 15.4 9.1"/>',
  },
  'tower-usage-limit': {
    loop: true,
    parts:
      '<path d="M4 17.6A8.9 8.9 0 1 1 20 17.6"/><path class="tmi-nd" d="M12 13.6 7.9 9.9"/>',
  },
  'tower-needs-disk-space': {
    loop: true,
    parts:
      '<path d="M5.9 14.4H18.1a2.8 2.8 0 0 1 2.8 2.8V18.1a2.8 2.8 0 0 1-2.8 2.8H5.9A2.8 2.8 0 0 1 3.1 18.1V17.2a2.8 2.8 0 0 1 2.8-2.8Z"/><path class="tmi-led" d="M17.2 17.65H17.3"/><path class="tmi-warn" stroke-width="2.5" d="M12 3.45V5.9M12 10.2V10.3"/>',
  },
  'tower-compact-context': {
    loop: true,
    whileRunning: true,
    parts:
      '<path class="tmi-ct" d="M8.2 3.2 12 6.4 15.8 3.2"/><path class="tmi-cb" d="M8.2 20.8 12 17.6 15.8 20.8"/><path class="tmi-ca" d="M4 10.1H20"/><path class="tmi-cc" d="M4 13.9H20"/>',
  },
  'tower-plan-steps': {
    draw:
      '<path class="tmi-d" style="--L:13.84px;--dl:0ms;--du:260ms" d="M3.1 5.4a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0Z"/><path class="tmi-d" style="--L:8.81px;--dl:140ms;--du:220ms" d="M5.3 7.6V16.4"/><path class="tmi-d" style="--L:13.84px;--dl:300ms;--du:260ms" d="M3.1 18.6a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0Z"/><path class="tmi-d" style="--L:9.31px;--dl:100ms;--du:260ms" d="M11.6 5.4H20.9"/><path class="tmi-d" style="--L:6.41px;--dl:230ms;--du:240ms" d="M11.6 12H18"/><path class="tmi-d" style="--L:9.31px;--dl:360ms;--du:260ms" d="M11.6 18.6H20.9"/>',
  },
  'tower-check-threads': {
    draw:
      '<path class="tmi-d" style="--L:55.67px;--dl:0ms;--du:380ms" d="M6.1 3.6H17.9a3 3 0 0 1 3 3V13.2a3 3 0 0 1-3 3H6.1a3 3 0 0 1-3-3V6.6a3 3 0 0 1 3-3Z"/><path class="tmi-d" style="--L:4.21px;--dl:240ms;--du:140ms" d="M12 16.2V20.4"/><path class="tmi-d" style="--L:3.82px;--dl:320ms;--du:200ms" d="M12 20.4H8.2M12 20.4H15.8"/><path class="tmi-d" style="--L:0.12px;--dl:260ms;--du:60ms" d="M7.2 7.9H7.3"/><path class="tmi-d" style="--L:5.81px;--dl:300ms;--du:240ms" d="M11 7.9H16.8"/><path class="tmi-d" style="--L:0.12px;--dl:380ms;--du:60ms" d="M7.2 11.9H7.3"/><path class="tmi-d" style="--L:3.41px;--dl:420ms;--du:200ms" d="M11 11.9H14.4"/>',
  },
  'tower-answer-thread': {
    draw:
      '<path class="tmi-d" style="--L:61.36px;--dl:0ms;--du:420ms" d="M6.4 3.6H17.6a3.3 3.3 0 0 1 3.3 3.3V13.5a3.3 3.3 0 0 1-3.3 3.3H11L6.4 20.5V16.8A3.3 3.3 0 0 1 3.1 13.5V6.9A3.3 3.3 0 0 1 6.4 3.6Z"/><path class="tmi-d" style="--L:10.48px;--dl:300ms;--du:300ms" d="M8.4 10.4 10.9 12.9 15.8 8"/>',
  },
  'tower-approve': {
    draw:
      '<path class="tmi-d" style="--L:57.67px;--dl:0ms;--du:400ms" d="M6.1 5.2H17.9a3 3 0 0 1 3 3V15.8a3 3 0 0 1-3 3H6.1a3 3 0 0 1-3-3V8.2a3 3 0 0 1 3-3Z"/><path class="tmi-d" style="--L:13.61px;--dl:160ms;--du:220ms" d="M7.6 5.2V18.8"/><path class="tmi-d" style="--L:9.21px;--dl:320ms;--du:280ms" d="M11 12.2 13.2 14.4 17.4 10"/>',
  },
  'tower-reject': {
    draw:
      '<path class="tmi-d" style="--L:57.67px;--dl:0ms;--du:400ms" d="M6.1 5.2H17.9a3 3 0 0 1 3 3V15.8a3 3 0 0 1-3 3H6.1a3 3 0 0 1-3-3V8.2a3 3 0 0 1 3-3Z"/><path class="tmi-d" style="--L:13.61px;--dl:160ms;--du:220ms" d="M7.6 5.2V18.8"/><path class="tmi-d" style="--L:6.8px;--dl:300ms;--du:180ms" d="M11.8 9.6 16.6 14.4"/><path class="tmi-d" style="--L:6.8px;--dl:420ms;--du:180ms" d="M16.6 9.6 11.8 14.4"/>',
  },
  'tower-merge': {
    draw:
      '<path class="tmi-d" style="--L:23.26px;--dl:0ms;--du:620ms" d="M3.1 5.6H4.4C10.2 5.6 8.6 12 15.5 12a2.7 2.7 0 0 1 5.4 0M3.1 18.4H4.4C10.2 18.4 8.6 12 15.5 12a2.7 2.7 0 0 0 5.4 0"/>',
  },
  'tower-report-landed': {
    draw:
      '<path class="tmi-land" d="M5.63 3.16L5.25 9.35L10.42 10.83L6.7 14.06L9.28 14.8L15.03 12.15L17.8 12.95A1.82 1.82 0 0 0 18.81 9.44L8.29 6.42L7.38 3.67Z"/><path class="tmi-d" style="--L:2.82px;--dl:120ms;--du:160ms" d="M3.1 20.4H5.9"/><path class="tmi-d" style="--L:2.81px;--dl:190ms;--du:160ms" d="M10.6 20.4H13.4"/><path class="tmi-d" style="--L:2.81px;--dl:260ms;--du:160ms" d="M18.1 20.4H20.9"/>',
  },
  'tower-message-to-several': {
    draw:
      '<path class="tmi-d" style="--L:19.18px;--dl:0ms;--du:280ms" d="M12 3.2H16.6a2.6 2.6 0 0 1 2.6 2.6V7.6a2.6 2.6 0 0 1-2.6 2.6H12M12 3.2H7.4A2.6 2.6 0 0 0 4.8 5.8V7.6A2.6 2.6 0 0 0 7.4 10.2H12"/><path class="tmi-d" style="--L:12.06px;--dl:240ms;--du:220ms" d="M12 10.2V13.4H7.3a2 2 0 0 0-2 2V16.4"/><path class="tmi-d" style="--L:6.21px;--dl:240ms;--du:220ms" d="M12 10.2V16.4"/><path class="tmi-d" style="--L:12.06px;--dl:240ms;--du:220ms" d="M12 10.2V13.4H16.7a2 2 0 0 1 2 2V16.4"/><path class="tmi-pop" style="transform-origin:5.3px 18.6px;--dl:420ms;--du:240ms" d="M3.1 18.6a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0Z"/><path class="tmi-pop" style="transform-origin:12px 18.6px;--dl:420ms;--du:240ms" d="M9.8 18.6a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0Z"/><path class="tmi-pop" style="transform-origin:18.7px 18.6px;--dl:420ms;--du:240ms" d="M16.5 18.6a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0Z"/>',
  },
  'tower-forwarded-message': {
    draw:
      '<path class="tmi-d" style="--L:61.36px;--dl:0ms;--du:400ms" d="M6.4 3.6H17.6a3.3 3.3 0 0 1 3.3 3.3V13.5a3.3 3.3 0 0 1-3.3 3.3H11L6.4 20.5V16.8A3.3 3.3 0 0 1 3.1 13.5V6.9A3.3 3.3 0 0 1 6.4 3.6Z"/><path class="tmi-d" style="--L:11.77px;--dl:260ms;--du:320ms" d="M8 10.2H15.8L13 7.4M8 10.2H15.8L13 13"/>',
  },
  'tower-made-by-threads': {
    draw:
      '<path class="tmi-d" style="--L:36.2px;--dl:0ms;--du:560ms" d="M3.1 20.4C8.8 20.4 4.4 10 10.4 10V5.7a2.5 2.5 0 0 1 2.5-2.5H18.4a2.5 2.5 0 0 1 2.5 2.5V10M3.1 20.4C8.8 20.4 4.4 10 10.4 10V14.3a2.5 2.5 0 0 0 2.5 2.5H18.4a2.5 2.5 0 0 0 2.5-2.5V10"/><path class="tmi-d" style="--L:3.31px;--dl:400ms;--du:180ms" d="M14 8h3.3"/><path class="tmi-d" style="--L:3.31px;--dl:460ms;--du:180ms" d="M14 12h3.3"/>',
  },
  'tower-pin-file': {
    draw:
      '<path class="tmi-d" style="--L:43.75px;--dl:0ms;--du:400ms" d="M12.6 5.2H7.4a3 3 0 0 0-3 3V17.8a3 3 0 0 0 3 3H15.8a3 3 0 0 0 3-3V11.4"/><path class="tmi-d" style="--L:6.01px;--dl:220ms;--du:200ms" d="M8.6 16.4H14.6"/><path class="tmi-pinin" d="M15.6 5.4a2.4 2.4 0 1 0 4.8 0a2.4 2.4 0 1 0-4.8 0ZM16.3 7.1 11.8 11.6"/>',
  },
  'tower-unpin-file': {
    draw:
      '<path class="tmi-d" style="--L:20.73px;--dl:0ms;--du:320ms" d="M4.4 9.2V17.8a3 3 0 0 0 3 3H14.8"/><path class="tmi-d" style="--L:1.42px;--dl:60ms;--du:100ms" d="M10.4 5.2H11.8"/><path class="tmi-d" style="--L:2.82px;--dl:200ms;--du:120ms" d="M18.8 11.4V14.2"/><path class="tmi-pinout" d="M15.6 5.4a2.4 2.4 0 1 0 4.8 0a2.4 2.4 0 1 0-4.8 0ZM16.3 7.1 14.4 9"/><path class="tmi-d" style="--L:23.77px;--dl:340ms;--du:280ms" d="M3.6 4 20.4 20.8"/>',
  },
  'tower-next-model': {
    draw:
      '<path class="tmi-d" style="--L:6.8px;--dl:0ms;--du:140ms" d="M3.6 3.6 8.4 8.4"/><path class="tmi-d" style="--L:6.8px;--dl:90ms;--du:140ms" d="M8.4 3.6 3.6 8.4"/><path class="tmi-d" style="--L:27.92px;--dl:120ms;--du:400ms" d="M12.6 6H14.9a6 6 0 0 1 0 12H12.6L15.8 14.9M12.6 6H14.9a6 6 0 0 1 0 12H12.6L15.8 21.1"/><path class="tmi-d" style="--L:16.98px;--dl:400ms;--du:240ms" d="M8.7 18a2.7 2.7 0 1 1-5.4 0a2.7 2.7 0 1 1 5.4 0"/>',
  },
  'tower-back-to-first-model': {
    draw:
      '<path class="tmi-d" style="--L:4.81px;--dl:0ms;--du:160ms" d="M3.6 18H8.4"/><path class="tmi-d" style="--L:27.92px;--dl:100ms;--du:400ms" d="M12.6 18H14.9a6 6 0 0 0 0-12H12.6L15.8 2.9M12.6 18H14.9a6 6 0 0 0 0-12H12.6L15.8 9.1"/><path class="tmi-d" style="--L:16.98px;--dl:400ms;--du:240ms" d="M8.7 6a2.7 2.7 0 1 1-5.4 0a2.7 2.7 0 1 1 5.4 0"/>',
  },
  coordinator: {
    draw:
      '<path class="tmi-d" style="--L:60.17px;--dl:0ms;--du:640ms" d="M12 12 18.29 5.71A8.9 8.9 0 1 0 20.6 9.7"/><path class="tmi-d" style="--L:25.92px;--dl:160ms;--du:440ms" d="M15.18 8.82A4.5 4.5 0 1 0 16.35 10.85"/>',
  },
};
