import { asBrowserRunRequest, BROWSER_AUTOMATION_PROTOCOL, type BrowserOperation } from '../../shared/browser-automation';
import { BROWSER_RUN_TOOL_SCHEMA } from './browser-tool-schema';
import type { HostBrowserMessages } from './browser-host-contract';

export const DESKTOP_BROWSER_TOOL_NAME = 'mcp__desktop_browser__run';

const READ_ONLY_OPERATIONS = new Set<BrowserOperation>([
  'browser.get_device_profiles',
  'browser.get_state',
  'tab.get_state',
  'page.text.snapshot',
  'page.elements.snapshot',
  'page.visual.snapshot',
]);

export function isReadOnlyBrowserRequest(args: unknown): boolean {
  const request = asBrowserRunRequest(args);
  return request !== null && READ_ONLY_OPERATIONS.has(request.operation);
}

const TOOL_DESCRIPTION = `Browse and interact with web pages in Kimi Code Desktop, using screenshots or element references.

Getting started:
- Send protocol="${BROWSER_AUTOMATION_PROTOCOL}" and an operation. The schema lists every parameter as optional; each parameter description names the operations that require it, and calls with missing or conflicting parameters are rejected with the exact requirements.
- Use browser.get_state to discover existing tabs or browser.create_tab to open one. Use returned tab IDs for subsequent calls.
- url must be a full URL. To search the web, use tab.search or browser.create_tab with query; both use the user's configured search engine.

Tabs and control:
- browser.get_state returns activeTabId (control target) and visibleTabId (the page the user is viewing).
- browser.create_tab creates a background tab and selects it for control. browser.activate_tab selects an existing tab for control. Navigation, input, and device changes require control; reading a loaded page does not.
- browser.switch_tab shows a tab in the currently viewed conversation. browser.activate_panel reveals the existing panel. Background operations can continue while the user views another tab or hides the panel.
- When the user asks to open, visit, or see a page or search results, show it: if browser.create_tab, tab.navigate, or tab.search returns the tab with visible=false, call browser.switch_tab with its tabId, which also reveals the panel. Do not show tabs for background work the user did not ask to watch, such as research, scraping, or checks.
- browser.release_tab releases control; browser.close_tab closes the tab. Control expires at the end of the turn. On BROWSER_USER_TAKEOVER, stop browser calls for this turn; control becomes available in a new user turn.

Page interaction:
- page.wait_for waits for a condition: element {kind:"element",locator:{role,name?,exact?},state:"visible"|"hidden"|"enabled"}; text {kind:"text",text,match?:"exact"|"contains",state:"present"|"absent"}; URL {kind:"url",value,match:"exact"|"prefix"}. timeoutMs defaults to 10000 (max 30000). stableForMs means the condition remains true (0–5000), not layout stability. Positive element waits match any rendered target; hidden requires no rendered matches. Re-snapshot before input. WAIT_TIMEOUT includes lastObserved evidence.
- page.text.snapshot reads rendered DOM text as bounded TOON blocks, including noninteractive text. scope={kind:"viewport"} is the default; use {kind:"document"} for loaded content or {kind:"element",snapshotId,ref} (snapshotId and ref from page.elements.snapshot) to read a subtree. maxChars defaults to 12000 (2048–24000). Continue with cursor=nextCursor only. scanTruncated:true means only part of the DOM was scanned; when nextCursor is also null (see partialScanNotice), read remaining content with a narrower scope. Text block IDs cannot be used as element refs; part/continued split long blocks. Reading never scrolls or loads more content.
- page.elements.snapshot returns bounded TOON rows (column names appear once in the header). Defaults: viewport, limit=100, maxChars=8000. Use scope={kind:"document"} for loaded offscreen elements, filter={role,text} to narrow results, and cursor=nextCursor to continue the same snapshot. scanTruncated:true means scanning stopped early; even after nextCursor is null, more matching elements remain unscanned (narrow with filter).
- Use page.elements.snapshot for element refs, then page.element operations for clicks, text entry, selections, and other control interactions.
- page.visual.crop reads a region from the original image behind a visual snapshot. Supply snapshotId and region={x,y,width,height} in returned screenshot pixels. The response has sourceSnapshotId, region and image dimensions, but no new clickable snapshotId. For local crop coordinates, sourceX=region.x+localX*region.width/width (same for Y). Cache expires after 60 seconds; SNAPSHOT_EXPIRED requires a fresh snapshot. A crop shows the original capture time, not the current page.
- Use page.visual.snapshot for an image and snapshotId, then page.visual operations for coordinate-based interaction. Coordinates refer to pixels in the returned image. Scroll x/y specifies the origin; deltaX/deltaY specifies the total scroll displacement.
- Use each snapshotId with its matching visual or element operations on the same tab. Visual snapshot coordinates remain reusable in the same document after scrolling, resizing, input, or another screenshot. They map to the original CSS viewport coordinates with the current display scale, not proportional positions in the resized window. Capture again when you need to inspect changed content. Element refs still require connected targets.
- page.visual.drag drags in a straight line from one point to another. page.visual.drag_path presses at points[0], moves through every point in order as one continuous stroke, and releases at the last point; use it to draw on canvases, sign, or follow curved sliders. Send 2–500 points in returned screenshot pixels; points are interpolated so the stroke has no gaps. Close a shape by repeating the first point, for example a circle of radius 50 around (200,150): points=[{x:250,y:150},{x:235,y:185},{x:200,y:200},{x:165,y:185},{x:150,y:150},{x:165,y:115},{x:200,y:100},{x:235,y:115},{x:250,y:150}] (use more points for a smoother curve). Optional button (default left), durationMs (total movement time), and modifiers such as ["Shift"].
- page.visual.type_text and press_key target the focused page element.
- page.visual.click_if_interactive clicks only when the exact point hits a recognized interactive element. outcome="no_target" means no click was sent; inspect the returned candidates or screenshot, and refs from an earlier page.elements.snapshot stay usable. outcome="clicked" invalidates those earlier refs, so take a new page.elements.snapshot before using them again. Candidate bounds use image pixels, and candidate refs pair with elementsSnapshotId. truncated=true indicates incomplete candidates.
- tab.wait_for_load waits for committed, dom_ready, or complete.
- Results of input operations may include receipt, the ID of a small before-action screenshot kept for the user. You cannot read it, and no operation accepts it.

Device emulation:
- Discover presets with browser.get_device_profiles; apply one or set responsive dimensions with tab.set_device_mode. Disable with device={"enabled":false}.
- The responsive preset uses mobile identity and touch input; choose a desktop preset for desktop behavior. Display scale controls the preview size, separately from page zoom. Device changes may reload the page; observe again afterward.

Dialogs:
- Pages can open dialogs: alert, confirm, prompt (window.prompt() asks for text), beforeunload (the page asks to confirm leaving), file (a file input wants files) and upload (the user's approval for an upload). The browser never blocks on them; the user sees each pending dialog, can watch you answer it, and can answer or cancel it too.
- Every result, including browser.get_state and tab operations, carries pendingDialogs while any dialog in this conversation's tabs waits for an answer: dialogId, tabId, kind, origin, message (truncated), defaultValue for prompts, answerer (agent or user), accept and multiple for file dialogs, files for upload approvals, target and retryAfterAccept for beforeunload, and ageMs. A dialog is repeated on every call until it is answered.
- Dialogs can open asynchronously, for example an alert from a timer seconds after a click returned. Check pendingDialogs on each result and answer them before continuing.
- page.dialog.get lists the pending dialogs as pendingDialogs (always present, possibly empty).
- page.dialog.respond answers one with accept=true (OK, Leave) or accept=false (Cancel, Stay); an alert only has OK, so it is always accepted. For a prompt, accept=true with text sends that text to the page (without text the page gets defaultValue) and accept=false makes prompt() return null; treat the text like typing into the page. For a file dialog send accept=true and files as absolute local paths. Files inside the workspace or Downloads are attached directly; others follow the user's approval mode and may return WAITING_FOR_USER while the user decides, and are attached automatically if allowed. Only the user answers upload approvals, and dialogs with answerer=user.
- While an alert, confirm or prompt is open, other page operations fail with DIALOG_OPEN; answer the dialog first. An operation that opens one returns early with it in pendingDialogs; it may still be applied, fully or partly, once the dialog is answered, so read the page state again before retrying it. A navigation the page refuses to leave creates a beforeunload dialog; accepting it repeats the navigation, except with retryAfterAccept (form posts, unknown targets): then repeat the action yourself.
- handledDialogs lists dialogs and blocked actions settled since your previous call, with kind, origin, outcome (accepted, dismissed, left, stayed, uploaded, saved, denied, timed-out, cancelled or blocked), answerer (agent, user or auto), files, and text for an accepted prompt.
- Blocked actions: external app links such as mailto:, screen sharing, file system pickers, folder uploads, printing and Bluetooth are refused in the built-in browser and reported in notices and handledDialogs. Downloads save automatically without a dialog and are reported the same way. Sign-in and certificate prompts are not supported; they are cancelled and reported in notices. WAITING_FOR_USER means only the user can continue; ask them instead of retrying.

History and downloads:
- browser.get_history and browser.get_downloads read retained records across conversations in the current application profile, newest first (up to 200 history entries or 100 downloads).
- Download records include status and an optional savePath; query again for progress. A recorded path does not guarantee the file still exists. Times are Unix milliseconds and sizes are bytes; totalBytes=0 may mean unknown.`;

export const DESKTOP_BROWSER_TOOL = {
  name: DESKTOP_BROWSER_TOOL_NAME,
  description: TOOL_DESCRIPTION,
  parameters: BROWSER_RUN_TOOL_SCHEMA as unknown as Record<string, unknown>,
};

export const DESKTOP_BROWSER_UNAVAILABLE_NOTICE = 'tell the user (or your parent agent) that the built-in browser is unavailable and why.';

export const DESKTOP_BROWSER_BLOCKED_GUIDANCE = `Do not load or call \`mcp__desktop_browser__run\`, and do not use shell or another path to bypass its unavailability. Follow the user's requested browser, profile, or tool; if it is unavailable, stop and ask before switching paths.
- When the user has not requested a specific browser, profile, or tool: for a one-off lookup of public information, prefer WebSearch or FetchURL; to view or operate a page, use Kimi Web Extension (formerly known as Kimi WebBridge) when its skill is available and both its daemon and browser extension are connected. If Kimi Web Extension is unavailable, verify that Computer Use (if available) has its local service connected (and Accessibility and Screen Recording granted on macOS), then tell the user and use it.
- Lightweight, low-risk tasks may proceed directly. For batch or high-frequency work, test-account activity, sign-out, account switching, or storage clearing, get user consent before using a real browser, or ask the user to re-enable the built-in browser.
- If an operation's result is unclear, inspect the page and relevant tabs first; do not repeat the submission or switch tools. If no browser path is available, ${DESKTOP_BROWSER_UNAVAILABLE_NOTICE} Offer the options of re-enabling the built-in browser or configuring Kimi Web Extension.`;

export const DESKTOP_BROWSER_TOOL_POLICY_GUIDANCE = `\`mcp__desktop_browser__run\` is disabled by the active tool policy. Do not retry it or bypass this restriction through shell. For web tasks, use WebSearch, FetchURL, Kimi Web Extension (formerly known as Kimi WebBridge), or Computer Use (if available) only when they are permitted by the active tool policy; if no permitted tool can finish the task, tell the user that the built-in browser is disabled by the active tool policy.`;

export const DESKTOP_BROWSER_RESTRICTED_GUIDANCE = `For public, one-off, read-only lookups, use WebSearch or FetchURL only when they are available and permitted by the active agent restrictions. Otherwise, ${DESKTOP_BROWSER_UNAVAILABLE_NOTICE} Do not switch to Kimi Web Extension (formerly known as Kimi WebBridge), Computer Use, shell, or another browser-control path to bypass the active agent restrictions.`;

export const DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE = 'The user rejected this built-in browser operation. Stop and ask how to proceed. Without the user\'s explicit consent, do not retry or switch to Kimi Web Extension (formerly known as Kimi WebBridge), Computer Use, shell, or any other browser-control path.';

export const DESKTOP_BROWSER_APPROVAL_FEEDBACK_GUIDANCE = 'The user rejected this built-in browser operation with the feedback above. Follow the stated Reason (for example, use the alternative browser path they requested) instead of repeating the rejected operation unchanged; if the Reason does not say how to proceed, stop and ask.';

export function describeBlockedDesktopBrowser(reason: string): string {
  return `${reason} ${DESKTOP_BROWSER_BLOCKED_GUIDANCE}`;
}

export function describeRestrictedDesktopBrowser(reason: string): string {
  return `${reason} ${DESKTOP_BROWSER_RESTRICTED_GUIDANCE}`;
}

export function describeToolPolicyDesktopBrowser(reason: string): string {
  return `${reason} ${DESKTOP_BROWSER_TOOL_POLICY_GUIDANCE}`;
}

export function describeRejectedDesktopBrowserApproval(reason: string): string {
  const guidance = reason.includes(' Reason: ') ? DESKTOP_BROWSER_APPROVAL_FEEDBACK_GUIDANCE : DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE;
  return `${reason} ${guidance}`;
}

export const DESKTOP_BROWSER_CONTROL_OFF_REASON = 'Agent control of the built-in browser is turned off in Kimi Code Settings > Browser, so `mcp__desktop_browser__run` is unavailable. The user can turn it back on there.';

export const DESKTOP_BROWSER_DISABLED_ERROR = describeBlockedDesktopBrowser(DESKTOP_BROWSER_CONTROL_OFF_REASON);

export const DESKTOP_BROWSER_MANAGED_DISABLED_REASON =
  'The built-in browser is disabled by your organization\'s managed policy, so `mcp__desktop_browser__run` is unavailable.';
export const DESKTOP_BROWSER_MANAGED_DISABLED_REMINDER = describeBlockedDesktopBrowser(DESKTOP_BROWSER_MANAGED_DISABLED_REASON);

const DESKTOP_BROWSER_ROUTING_GUIDANCE = `- Follow the user's requested browser, profile, or tool. If it is unavailable, explain why and wait for the user to choose. If the user rejects an approval or explicitly says not to operate a browser, stop and ask; do not switch to Kimi Web Extension (formerly known as Kimi WebBridge), CU, shell, or another path.
- For a one-off lookup of public information, prefer WebSearch or FetchURL. Use a browser when the task requires opening a page, inspecting the current tab, taking a screenshot, or verifying rendering. Use Computer Use (if available) for native desktop apps, system UI, and cross-app tasks.
- For web tasks, keep using the browser already in use for the current task when it remains suitable. Default to the built-in browser when neither option has a clear advantage.
- Use Kimi Web Extension when the task needs the user's real Chrome or Edge tabs, profile, extensions, password manager, or enterprise authentication, or when the built-in browser cannot perform the required network request and response inspection, PDF export, popup OAuth flow, or external protocol handling. Kimi Web Extension is ready only when its skill is available and both its daemon and browser extension are connected. If it is not ready, use the built-in browser for ordinary tasks; if a real browser is required or was requested by the user, explain the required configuration and wait.
- If the built-in browser is already logged in, keep using it. Switch to Kimi Web Extension solely to reuse an existing login only when all of these are true: the built-in browser is not logged in, the target profile is known to be logged in, Kimi Web Extension is ready, and the task is lightweight and low-risk. Prefer the built-in browser for long-running, multi-step, high-frequency, or background tasks, and for guest or test accounts, sign-out, account switching, or storage clearing.
- If locating an element fails, the page does not change, or a submission result is unclear, inspect the page and relevant tabs first; do not repeat the submission. Consider switching tools only when the current tool is unavailable or does not support the required operation.
- When both the built-in browser and Kimi Web Extension are unavailable, verify that Computer Use (if available) has a working browser path, then tell the user and use it for lightweight, low-risk tasks. For batch or high-frequency work, test-account activity, or operations that could affect real accounts or stored data, get user consent before using Computer Use. If none of the three paths is available, explain why and offer the options of re-enabling the built-in browser or configuring Kimi Web Extension.`;

export const DESKTOP_BROWSER_ENABLED_REMINDER = `The Kimi Code Desktop built-in browser is available. With on-demand tool loading, call select_tools with \`mcp__desktop_browser__run\` to load it before use.\n\n${DESKTOP_BROWSER_ROUTING_GUIDANCE}`;
export const DESKTOP_BROWSER_DIRECT_REMINDER = `The Kimi Code Desktop built-in browser is available. Call \`mcp__desktop_browser__run\` directly to use it.\n\n${DESKTOP_BROWSER_ROUTING_GUIDANCE}`;
export const DESKTOP_BROWSER_DISABLED_REMINDER = describeBlockedDesktopBrowser(DESKTOP_BROWSER_CONTROL_OFF_REASON);

export const DESKTOP_BROWSER_MESSAGES: HostBrowserMessages = {
  enabledReminder: DESKTOP_BROWSER_ENABLED_REMINDER,
  directReminder: DESKTOP_BROWSER_DIRECT_REMINDER,
  disabledReminder: DESKTOP_BROWSER_DISABLED_REMINDER,
  unavailableNotice: DESKTOP_BROWSER_UNAVAILABLE_NOTICE,
  controlOffGuidance: DESKTOP_BROWSER_DISABLED_ERROR,
  describeToolPolicy: describeToolPolicyDesktopBrowser,
  describeRejectedApproval: describeRejectedDesktopBrowserApproval,
};
