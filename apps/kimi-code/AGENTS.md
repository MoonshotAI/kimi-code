# CLI 与 TUI

终端交互由 `KimiTUI` 协调。可独立测试的业务逻辑放在 controller；组件只处理展示和局部交互。DOM 组件写法遵循 [自定义组件最佳实践](../../packages/pi-tui/CUSTOM_ELEMENTS.md) 与 [术语表](../../packages/pi-tui/GLOSSARY.md)。组件文案放在所属组件旁，中英文一起写，写法见 [write-tui](../../contributing/skills/write-tui/SKILL.md) 的 Interface text 一节。选择器和对话框沿用 [交互规范](../../contributing/skills/write-tui/DESIGN.md)。

渲染时从当前主题取得样式，确保切换主题能刷新已显示的组件。新视觉语义优先复用已有 token。避免直接使用命名颜色或缓存模块级样式。

展示工作区信任提示之前，确需启动外部程序时用 `resolveCommandPath` 取得工作区以外的绝对路径。Windows 会在当前目录查找裸命令名。
