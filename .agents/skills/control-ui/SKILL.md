---
name: control-ui
description: 搭建或改造本地浏览器或 CDP 测试工具，操作和检查 Web、IDE 或 Electron 界面。用于本地 UI 验证、截图、无障碍快照、性能分析、视觉对比，或者复现 UI bug。
---

# 操作 UI

用本地浏览器自动化来验证 UI 行为，并留下证据。如果仓库已有自己的 Playwright、浏览器或 Electron 工具，先用它。没有时，再针对应用的开发服务器或 Chromium 调试端口，搭一个临时的本地工具。

## 用途

- 复现依赖真实浏览器的 UI bug，例如焦点、键盘输入、滚动、调整窗口大小或渲染。
- 用截图和快照验证视觉或无障碍方面的改动。
- 交付之前检查本地 Web、IDE 或 Electron 的行为。
- 收集控制台日志、网络日志、CPU 分析、跟踪记录或堆快照。
- 为 `verify-this` 收集前后对比的证据。

## 准备步骤

1. 用仓库文档里写的开发命令，在本地启动应用。
2. 查找现有的本地工具：Playwright 测试、Cypress 测试、Storybook、浏览器脚本、Electron 启动脚本或快照工具。
3. 如果是 Web 应用，用现有的浏览器工具连接本地 URL。
4. 如果是 Electron 或 Chromium，在支持的情况下打开远程调试端口。
5. 用应用中稳定的标识来选择正确的页面，不要只靠标签页的顺序。
6. 优先使用无障碍角色、标签和稳定的 `data-*` 选择器，没有时才用坐标。

## 通用 Web 工具

尽量使用仓库已安装的浏览器工具。如果仓库已有 Playwright，最小的一次性检查脚本是这样的：

```javascript
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto("http://127.0.0.1:<port>");
await page.getByRole("button", { name: /submit/i }).click();
await page.screenshot({ path: "/tmp/ui-harness-after.png", fullPage: true });
await browser.close();
```

除非用户要求，不要只为了这次检查就把 Playwright 加进项目依赖。优先使用现有的开发依赖，或环境中已有的外部浏览器工具。

## 通用 CDP 工具

如果 Electron 或 Chromium 应用用 `--remote-debugging-port=<port>` 启动，就通过 CDP 连接：

```javascript
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:<debug-port>");
const pages = browser.contexts().flatMap((context) => context.pages());
let page;
for (const candidate of pages) {
  if (await candidate.locator("<app-root-selector>").count()) {
    page = candidate;
    break;
  }
}

if (!page) {
  console.log(await Promise.all(pages.map(async (p) => ({
    title: await p.title(),
    url: p.url(),
  }))));
  throw new Error("No matching app page found");
}

await page.screenshot({ path: "/tmp/ui-harness-cdp.png", fullPage: true });
await browser.close();
```

把 `<app-root-selector>` 换成当前仓库中稳定的标识，例如应用的根节点、landmark，或产品专用的 `data-*` 属性。

## 操作步骤

1. 操作之前，先保存一份页面快照或截图。
2. 根据最新的页面结构选择目标。
3. 每次只做一个操作：点击、输入、按键、拖动、滚动、导航或调整窗口大小。
4. 再保存一份新的快照或截图。
5. 验证状态按预期变化。
6. 用户要求证明时，保存前后对比的产物。

## CDP 能做什么

只有高层的浏览器 API 不够用时，才直接使用 CDP：

- 性能：CPU 分析、跟踪记录、重绘高亮、FPS 显示、布局偏移检查。
- 内存：调查内存泄漏时使用堆快照和强制 GC。
- 网络：拦截请求、限速、关闭缓存、记录请求和响应。
- 渲染：修改视口、模拟颜色模式和“减少动态效果”设置、无障碍检查。
- 调试：实时查看控制台输出、捕获异常、DOM 快照。

## 选择页面

如果多个应用窗口或标签页共用一个调试端口：

- 优先用要测试的界面特有的标识来选择，例如应用的根选择器。
- 需要时，用其他界面特有的标识来排除错误的界面。
- 如果没有匹配的页面，就列出现有页面的标题和 URL，不要猜。

## 限制

- 页面导航或结构变化之后，不要继续使用旧的元素引用。
- 不要用坐标点击，除非在点击之前刚刚截取了新的截图。
- 测试数据只放在本地，并且只用丢了也没关系的数据。
- 除非用户明确同意，不要保存涉及隐私的工作区的截图或堆快照。
- 不要照搬其他仓库的选择器、端口或脚本路径。在当前仓库中查找应用的标识。
- 完成后，清理开发服务器、调试会话和临时的用户配置。
