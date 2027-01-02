import { extractPluginKimiUiClassNames } from '@moonshot-ai/agent-core-v2';

export const PLUGIN_KIMI_UI_CSS = `:root,
html[data-color-scheme="light"] {
  color-scheme: light;
  --color-bg: #ffffff;
  --color-surface: #f5f5f5;
  --color-surface-raised: #ffffff;
  --color-surface-overlay: #ffffff;
  --color-surface-sunken: #f5f5f5;
  --color-well: #f5f5f5;
  --color-text: rgba(0, 0, 0, 0.9);
  --color-text-strong: #000000;
  --color-text-muted: rgba(0, 0, 0, 0.6);
  --color-text-faint: rgba(0, 0, 0, 0.45);
  --color-text-quaternary: rgba(0, 0, 0, 0.3);
  --color-text-on-accent: #ffffff;
  --color-line: rgba(0, 0, 0, 0.2);
  --color-line-strong: rgba(0, 0, 0, 0.24);
  --color-border: var(--color-line);
  --color-subtle: rgba(0, 0, 0, 0.05);
  --color-hover: rgba(0, 0, 0, 0.03);
  --color-selected: rgba(0, 0, 0, 0.05);
  --color-selected-hover: rgba(0, 0, 0, 0.08);
  --color-fill-1: rgba(0, 0, 0, 0.03);
  --color-fill-2: rgba(0, 0, 0, 0.05);
  --color-fill-3: rgba(0, 0, 0, 0.15);
  --color-scrim: rgba(0, 0, 0, 0.4);
  --color-accent: #1783ff;
  --color-accent-hover: #167ff7;
  --color-accent-soft: #e8f3ff;
  --color-accent-bd: rgba(23, 131, 255, 0.25);
  --color-success: #0e7a38;
  --color-success-soft: #e7f6ee;
  --color-success-bd: #bfe3cc;
  --color-warning: #96590a;
  --color-warning-soft: #fbf1e0;
  --color-warning-bd: #f0d9b8;
  --color-danger: #c0392b;
  --color-danger-soft: #fbeaea;
  --color-danger-bd: #f0cccc;
  --space-05: 2px;
  --space-1: 4px;
  --space-1-5: 6px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-10: 40px;
  --space-12: 48px;
  --radius-xs: 4px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-button: 10px;
  --radius-lg: 12px;
  --radius-xl: 16px;
  --radius-2xl: 20px;
  --radius-full: 999px;
  --p-hairline: 1px;
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  --text-xs: 12px;
  --text-sm: 13px;
  --text-base: 14px;
  --text-lg: 16px;
  --weight-regular: 400;
  --weight-medium: 500;
  --weight-semibold: 600;
  --duration-fast: 120ms;
  --duration-base: 160ms;
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --shadow-xs: 0 1px 2px rgba(16, 24, 40, 0.04);
  --shadow-lg: 0 12px 32px rgba(16, 24, 40, 0.12), 0 4px 10px rgba(16, 24, 40, 0.08);
  --p-focus-ring: 0 0 0 2px var(--color-accent-bd);
}

@media (min-resolution: 2dppx) {
  :root {
    --p-hairline: 0.5px;
  }
}

html[data-color-scheme="dark"] {
  color-scheme: dark;
  --color-bg: #121212;
  --color-surface: #1f1f1f;
  --color-surface-raised: #292929;
  --color-surface-overlay: rgba(255, 255, 255, 0.1);
  --color-surface-sunken: #121212;
  --color-well: #1f1f1f;
  --color-text: rgba(255, 255, 255, 0.84);
  --color-text-strong: #ffffff;
  --color-text-muted: rgba(255, 255, 255, 0.56);
  --color-text-faint: rgba(255, 255, 255, 0.42);
  --color-text-quaternary: rgba(255, 255, 255, 0.28);
  --color-text-on-accent: #ffffff;
  --color-line: rgba(255, 255, 255, 0.18);
  --color-line-strong: rgba(255, 255, 255, 0.26);
  --color-subtle: rgba(255, 255, 255, 0.05);
  --color-hover: rgba(255, 255, 255, 0.05);
  --color-selected: rgba(255, 255, 255, 0.1);
  --color-selected-hover: rgba(255, 255, 255, 0.14);
  --color-fill-1: rgba(255, 255, 255, 0.05);
  --color-fill-2: rgba(255, 255, 255, 0.1);
  --color-fill-3: rgba(255, 255, 255, 0.15);
  --color-scrim: rgba(0, 0, 0, 0.56);
  --color-accent: #1a88ff;
  --color-accent-hover: #258eff;
  --color-accent-soft: rgba(26, 136, 255, 0.1);
  --color-accent-bd: rgba(26, 136, 255, 0.28);
  --color-success: #3fb950;
  --color-success-soft: rgba(63, 185, 80, 0.14);
  --color-success-bd: rgba(63, 185, 80, 0.28);
  --color-warning: #d29922;
  --color-warning-soft: rgba(210, 153, 34, 0.14);
  --color-warning-bd: rgba(210, 153, 34, 0.28);
  --color-danger: #f85149;
  --color-danger-soft: rgba(248, 81, 73, 0.14);
  --color-danger-bd: rgba(248, 81, 73, 0.28);
}

@media (prefers-color-scheme: dark) {
  html:not([data-color-scheme="light"]) {
    color-scheme: dark;
    --color-bg: #121212;
    --color-surface: #1f1f1f;
    --color-surface-raised: #292929;
    --color-surface-overlay: rgba(255, 255, 255, 0.1);
    --color-surface-sunken: #121212;
    --color-well: #1f1f1f;
    --color-text: rgba(255, 255, 255, 0.84);
    --color-text-strong: #ffffff;
    --color-text-muted: rgba(255, 255, 255, 0.56);
    --color-text-faint: rgba(255, 255, 255, 0.42);
    --color-text-quaternary: rgba(255, 255, 255, 0.28);
    --color-line: rgba(255, 255, 255, 0.18);
    --color-line-strong: rgba(255, 255, 255, 0.26);
    --color-subtle: rgba(255, 255, 255, 0.05);
    --color-hover: rgba(255, 255, 255, 0.05);
    --color-selected: rgba(255, 255, 255, 0.1);
    --color-selected-hover: rgba(255, 255, 255, 0.14);
    --color-fill-1: rgba(255, 255, 255, 0.05);
    --color-fill-2: rgba(255, 255, 255, 0.1);
    --color-fill-3: rgba(255, 255, 255, 0.15);
    --color-scrim: rgba(0, 0, 0, 0.56);
    --color-accent: #1a88ff;
    --color-accent-hover: #258eff;
    --color-accent-soft: rgba(26, 136, 255, 0.1);
    --color-accent-bd: rgba(26, 136, 255, 0.28);
    --color-success: #3fb950;
    --color-success-soft: rgba(63, 185, 80, 0.14);
    --color-success-bd: rgba(63, 185, 80, 0.28);
    --color-warning: #d29922;
    --color-warning-soft: rgba(210, 153, 34, 0.14);
    --color-warning-bd: rgba(210, 153, 34, 0.28);
    --color-danger: #f85149;
    --color-danger-soft: rgba(248, 81, 73, 0.14);
    --color-danger-bd: rgba(248, 81, 73, 0.28);
  }
}

*, *::before, *::after {
  box-sizing: border-box;
}

::-webkit-scrollbar {
  width: 4px;
  height: 4px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  border-radius: var(--radius-full);
  background: var(--color-fill-3);
}

::-webkit-scrollbar-thumb:hover {
  background: var(--color-text-faint);
}

html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

html[data-kimi-view-mode="sessionCard"] body { padding: 0 8px; display: flow-root; }
html[data-kimi-view-mode="sessionCard"] #kimi-plugin-root,
html[data-kimi-view-mode="sessionCard"] #kimi-plugin-root > [data-kimi-slot] { display: flow-root; }

.kc-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: 100%;
  max-width: 928px;
  min-height: 100%;
  margin: 0 auto;
  padding: 24px 24px 48px;
  overflow-y: auto;
  scrollbar-gutter: stable;
  background: var(--color-bg);
  color: var(--color-text);
}

.kc-page--full {
  max-width: none;
}

.kc-container {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: 100%;
  max-width: 928px;
  margin: 0 auto;
  padding: 24px 24px 48px;
}

.kc-page > .kc-container {
  padding: 0;
}

.kc-workbench {
  display: flex;
  width: 100%;
  height: 100vh;
  height: 100dvh;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 0;
  overflow: hidden;
  background: var(--color-bg);
  color: var(--color-text);
}

.kc-workbench-rail {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: var(--space-1);
  width: var(--kc-rail-width, 240px);
  min-width: 0;
  height: 100%;
  padding: 12px;
  border-right: var(--p-hairline) solid var(--color-border);
  overflow-y: auto;
  background: var(--color-bg);
}

.kc-workbench-item {
  appearance: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
  min-height: 32px;
  padding: 6px 10px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: 20px;
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.kc-workbench-item:hover:not(.is-active):not([aria-selected="true"]):not([data-active="true"]) {
  background: var(--color-hover);
  color: var(--color-text);
}

.kc-workbench-item.is-active,
.kc-workbench-item[aria-selected="true"],
.kc-workbench-item[data-active="true"] {
  background: var(--color-selected);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.kc-workbench-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.kc-workbench-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
  padding: 16px 24px 40px;
}

.kc-header,
.kc-workbench-header,
.kc-page-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
  min-height: 28px;
  border: none;
}

.kc-workbench-main > .kc-workbench-header,
.kc-workbench-main > .kc-page-header {
  min-height: 44px;
  padding: 10px 24px;
  border-bottom: var(--p-hairline) solid var(--color-border);
}

.kc-page-header-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-width: 0;
}

.kc-header h1,
.kc-header h2,
.kc-header h3,
.kc-workbench-header h1,
.kc-workbench-header h2,
.kc-workbench-header h3,
.kc-page-header h1,
.kc-page-header h2,
.kc-page-header h3,
.kc-page-title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
  color: var(--color-text);
}

.kc-page-subtitle {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.kc-page-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-2);
}

.kc-page-tabs {
  display: flex;
  align-items: center;
  gap: 20px;
  border: none;
  background: transparent;
}

.kc-page-tab {
  appearance: none;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out);
}

.kc-page-tab:hover:not(.is-active):not([aria-selected="true"]):not([data-active="true"]) {
  color: var(--color-text-muted);
}

.kc-page-tab.is-active,
.kc-page-tab[aria-selected="true"],
.kc-page-tab[data-active="true"] {
  color: var(--color-text);
}

.kc-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
}

.kc-search {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  outline: none;
  transition: border-color var(--duration-fast) var(--ease-out);
}

.kc-search:focus,
.kc-search:focus-within {
  border-color: var(--color-accent);
}

.kc-search::placeholder,
.kc-search input::placeholder,
.kc-search-input::placeholder {
  color: var(--color-text-faint);
}

.kc-search input,
.kc-search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
}

.kc-search-icon {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--color-text-faint);
}

.kc-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.kc-pill {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  padding: 0 12px;
  border: none;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  line-height: 20px;
  cursor: pointer;
  box-shadow: none;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.kc-pill:hover:not(.is-active):not([aria-selected="true"]):not([data-active="true"]) {
  color: var(--color-text);
}

.kc-pill.is-active,
.kc-pill[aria-selected="true"],
.kc-pill[data-active="true"] {
  background: var(--color-fill-1);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.kc-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.kc-section-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.kc-row-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.kc-row-list > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}

.kc-row-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 32px;
}

.kc-row-grid > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}

.kc-row-grid > *:nth-child(2) {
  border-top: none;
}

@media (max-width: 720px) {
  .kc-row-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .kc-row-grid > *:nth-child(2) {
    border-top: var(--p-hairline) solid var(--color-line);
  }
}

.kc-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  background: transparent;
}

.kc-row::before {
  content: "";
  position: absolute;
  inset: 0 -8px;
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-base) var(--ease-out);
}

.kc-row:not(.kc-row--static):hover::before,
.kc-row:not(.kc-row--static):focus-within::before {
  opacity: 1;
}

.kc-row > * {
  position: relative;
}

.kc-row-main {
  appearance: none;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: 1;
  min-width: 0;
  padding: 12px 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  text-align: left;
  cursor: pointer;
}

.kc-row--static .kc-row-main {
  cursor: default;
}

.kc-row > .kc-item-icon {
  margin: 12px 0;
}

.kc-row > .kc-row-body {
  padding: 12px 0;
}

.kc-row-body,
.kc-row-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.kc-row-head,
.kc-row-title-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  line-height: 20px;
}

.kc-row-title {
  margin: 0;
  overflow: hidden;
  min-width: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kc-row-meta {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.kc-row-desc {
  margin: 0;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kc-row-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  padding: 12px 0 12px 8px;
}

.kc-reveal {
  display: inline-flex;
  align-items: center;
  flex: none;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-base) var(--ease-out);
}

.kc-row:hover .kc-reveal,
.kc-row:focus-within .kc-reveal {
  opacity: 1;
  pointer-events: auto;
}

@media (hover: none) {
  .kc-reveal {
    opacity: 1;
    pointer-events: auto;
  }
}

.kc-list-item {
  appearance: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: calc(100% + 16px);
  min-width: 0;
  min-height: 28px;
  margin: 0 -8px;
  padding: 5px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.kc-list-item:hover:not(:disabled):not([aria-disabled="true"]) { background: var(--color-hover); color: var(--color-text); }
.kc-list-item:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.kc-list-item:disabled,
.kc-list-item[aria-disabled="true"] { color: var(--color-text-faint); opacity: 0.55; cursor: not-allowed; }
.kc-list-item > svg,
.kc-list-item-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  color: var(--color-text-faint);
  transition: color var(--duration-fast) var(--ease-out);
}
.kc-list-item-icon > svg { width: 16px; height: 16px; }
.kc-list-item:hover:not(:disabled):not([aria-disabled="true"]) > svg,
.kc-list-item:hover:not(:disabled):not([aria-disabled="true"]) .kc-list-item-icon { color: currentColor; }
.kc-list-item-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kc-list-item-meta { flex: none; color: var(--color-text-faint); font-size: var(--text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
.kc-list-item-action { flex: none; display: inline-flex; align-items: center; gap: var(--space-1); color: var(--color-text-muted); }

.kc-item-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  overflow: hidden;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}

.kc-item-icon--lg {
  width: 48px;
  height: 48px;
  font-size: var(--text-base);
}

.kc-item-icon img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.kc-item-icon svg {
  width: 18px;
  height: 18px;
}

.kc-item-icon--lg svg {
  width: 24px;
  height: 24px;
}

.kc-group {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: none;
  border-radius: var(--radius-xl);
  background: var(--color-surface);
}

.kc-group > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}

.kc-group-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 12px 16px;
  min-width: 0;
}

.kc-status {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 6px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.kc-status:not(:has(.kc-status-dot))::before,
.kc-status-dot {
  content: "";
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-full);
  background: currentColor;
}

.kc-status--success:not(:has(.kc-status-dot))::before,
.kc-status.is-success:not(:has(.kc-status-dot))::before,
.kc-status[data-tone="success"]:not(:has(.kc-status-dot))::before,
.kc-status--success .kc-status-dot,
.kc-status.is-success .kc-status-dot,
.kc-status[data-tone="success"] .kc-status-dot {
  background: var(--color-success);
}

.kc-status--warning:not(:has(.kc-status-dot))::before,
.kc-status.is-warning:not(:has(.kc-status-dot))::before,
.kc-status[data-tone="warning"]:not(:has(.kc-status-dot))::before,
.kc-status--warning .kc-status-dot,
.kc-status.is-warning .kc-status-dot,
.kc-status[data-tone="warning"] .kc-status-dot {
  background: var(--color-warning);
}

.kc-status--danger:not(:has(.kc-status-dot))::before,
.kc-status.is-danger:not(:has(.kc-status-dot))::before,
.kc-status[data-tone="danger"]:not(:has(.kc-status-dot))::before,
.kc-status--danger .kc-status-dot,
.kc-status.is-danger .kc-status-dot,
.kc-status[data-tone="danger"] .kc-status-dot {
  background: var(--color-danger);
}

.kc-status--info:not(:has(.kc-status-dot))::before,
.kc-status.is-info:not(:has(.kc-status-dot))::before,
.kc-status[data-tone="info"]:not(:has(.kc-status-dot))::before,
.kc-status--info .kc-status-dot,
.kc-status.is-info .kc-status-dot,
.kc-status[data-tone="info"] .kc-status-dot {
  background: var(--color-accent);
}

.kc-status--muted,
.kc-status.is-muted,
.kc-status[data-tone="muted"] {
  color: var(--color-text-faint);
}

.kc-breadcrumb {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
}

.kc-breadcrumb-back {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  cursor: pointer;
}

.kc-breadcrumb-back:hover {
  color: var(--color-text);
}

.kc-breadcrumb-sep {
  color: var(--color-text-faint);
}

.kc-breadcrumb-current {
  overflow: hidden;
  color: var(--color-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kc-detail-hero {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-4);
  margin-bottom: 32px;
}

.kc-detail-identity {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.kc-detail-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.kc-detail-title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
}

.kc-detail-tagline {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.kc-detail-content {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.kc-detail-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.kc-detail-section-title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.kc-detail-text {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
  white-space: pre-wrap;
}

.kc-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid transparent;
  background: var(--color-fill-1);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: background var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.kc-btn--md {
  height: 32px;
  padding: 0 12px;
  border-radius: var(--radius-button);
  font-size: var(--text-base);
  line-height: 20px;
}

.kc-btn:hover:not(:disabled) {
  background: var(--color-fill-2);
}

.kc-btn:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.kc-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.kc-btn-outline {
  background: transparent;
  border-color: var(--color-line);
  color: var(--color-text);
}

.kc-btn-outline:hover:not(:disabled) {
  background: var(--color-fill-1);
  border-color: var(--color-line-strong);
}

.kc-btn-primary {
  background: var(--color-accent);
  border-color: transparent;
  color: var(--color-text-on-accent);
}

.kc-btn-primary:hover:not(:disabled) {
  background: var(--color-accent-hover);
  border-color: transparent;
}

.kc-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--color-text-muted);
}

.kc-btn-ghost:hover:not(:disabled) {
  background: var(--color-fill-1);
  border-color: transparent;
  color: var(--color-text);
}

.kc-btn-danger {
  background: var(--color-fill-1);
  border-color: transparent;
  color: var(--color-danger);
}

.kc-btn-danger:hover:not(:disabled) {
  background: var(--color-danger-soft);
}

.kc-input,
.kc-select {
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  background: var(--color-fill-1);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  outline: none;
  transition: border-color var(--duration-fast) var(--ease-out);
}

.kc-input::placeholder {
  color: var(--color-text-faint);
}

.kc-input:focus,
.kc-select:focus,
.kc-textarea:focus {
  border-color: var(--color-accent);
}

.kc-textarea {
  width: 100%;
  min-height: 80px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  background: var(--color-fill-1);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 1.5;
  resize: vertical;
  outline: none;
  transition: border-color var(--duration-fast) var(--ease-out);
}

.kc-textarea::placeholder {
  color: var(--color-text-faint);
}

.kc-prose {
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.kc-prose > :first-child {
  margin-top: 0;
}

.kc-prose > :last-child {
  margin-bottom: 0;
}

.kc-prose p,
.kc-prose ul,
.kc-prose ol,
.kc-prose pre {
  margin: 0 0 12px;
}

.kc-prose code {
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}

.kc-prose pre {
  padding: 12px;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  overflow-x: auto;
}

.kc-prose pre code {
  padding: 0;
  background: transparent;
}

.kc-kv {
  display: grid;
  grid-template-columns: minmax(120px, max-content) minmax(0, 1fr);
  gap: 8px 20px;
  align-items: baseline;
  margin: 0;
  font-size: var(--text-sm);
  line-height: 20px;
}

.kc-kv-row {
  display: contents;
}

.kc-kv dt,
.kc-kv-key {
  margin: 0;
  color: var(--color-text-muted);
}

.kc-kv dd,
.kc-kv-value {
  margin: 0;
  min-width: 0;
  color: var(--color-text);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.kc-tag,
.kc-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  border: none;
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.kc-badge-info,
.kc-badge--info,
.kc-badge.is-info,
.kc-badge[data-tone="info"] {
  color: var(--color-accent);
}

.kc-badge-success,
.kc-badge--success,
.kc-badge.is-success,
.kc-badge[data-tone="success"] {
  color: var(--color-success);
}

.kc-badge-warning,
.kc-badge--warning,
.kc-badge.is-warning,
.kc-badge[data-tone="warning"] {
  color: var(--color-warning);
}

.kc-badge-danger,
.kc-badge--danger,
.kc-badge.is-danger,
.kc-badge[data-tone="danger"] {
  color: var(--color-danger);
}

.kc-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 400;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: var(--color-scrim);
}

.kc-modal {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(380px, 100%);
  padding: 16px;
  border-radius: var(--radius-2xl);
  background: var(--color-surface-raised);
  color: var(--color-text);
  box-shadow: var(--shadow-lg);
}

.kc-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.kc-modal-title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
}

.kc-modal-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

.kc-seg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: transparent;
}

.kc-seg-item {
  appearance: none;
  height: 32px;
  padding: 0 12px;
  border: none;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.kc-seg-item:hover:not(.is-active):not([aria-selected="true"]):not([data-active="true"]) {
  color: var(--color-text);
}

.kc-seg-item.is-active,
.kc-seg-item[aria-selected="true"],
.kc-seg-item[data-active="true"] {
  background: var(--color-fill-1);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.kc-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 32px;
}

@media (max-width: 720px) {
  .kc-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.kc-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-xl);
  border: none;
  background: var(--color-surface);
  color: var(--color-text);
}

.kc-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.kc-table th,
.kc-table td {
  padding: 10px 12px;
  text-align: left;
  border-bottom: var(--p-hairline) solid var(--color-line);
}

.kc-table th {
  color: var(--color-text-muted);
  font-weight: var(--weight-medium);
}

.kc-table tbody tr:hover {
  background: var(--color-fill-1);
}

.kc-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 32px 16px;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
  text-align: center;
}
`;

export const PLUGIN_KIMI_UI_CLASS_NAMES: readonly string[] =
  extractPluginKimiUiClassNames(PLUGIN_KIMI_UI_CSS);

export const PLUGIN_KIMI_UI_CLASS_SET: ReadonlySet<string> = new Set(
  PLUGIN_KIMI_UI_CLASS_NAMES,
);
