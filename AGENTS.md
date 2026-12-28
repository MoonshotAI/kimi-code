用用户的语言回复。以已发布的契约核对行为变化。修改或删除守护对外契约的测试、写 major changeset、上传 CDN 或修改路由之前，先取得维护者确认。提交不加共同作者署名。

本地优先跑与改动相关的测试，全量测试和完整 lint 可以交给 CI。

实验开关阶段 `'canary'` 表示 Canary 先行转正：在 Canary / Preview / 本地开发构建中默认开启，不在「设置 → 实验室」展示，正式版强制关闭，集中在 Canary 菜单（`apps/desktop/src/renderer/components/DebugMenu.vue`）中显式查看与调试切换。

编写或修改 `pi-tui/dom` 与 `apps/kimi-code/src/tui` 的 DOM 组件时，先读 `packages/pi-tui/CUSTOM_ELEMENTS.md` 与 `packages/pi-tui/GLOSSARY.md`。
